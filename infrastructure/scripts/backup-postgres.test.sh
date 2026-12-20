#!/usr/bin/env bash
# F10-SEC2-13 — un respaldo que no se puede cifrar no se sube: falla y avisa.
#
# Corre `backup-postgres.sh` con un `docker`, un `rclone`, un `curl` y un
# `age` FALSOS. Cada falso anota lo que le pidieron, y la prueba revisa qué
# habría llegado a R2 y si salió el correo de aviso.
set -euo pipefail

AQUI="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$AQUI/backup-postgres.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

FALLOS=0
fallo() {
  echo "FALLO: $1" >&2
  FALLOS=$((FALLOS + 1))
}

mkdir -p "$TMP/bin"
# docker: `compose … exec -T postgres sh -c 'pg_dump …'` imprime un dump.
cat >"$TMP/bin/docker" <<'FALSO'
#!/usr/bin/env bash
printf 'PGDMP-contenido-de-prueba'
FALSO
# rclone: anota cada subida y cada borrado.
cat >"$TMP/bin/rclone" <<FALSO
#!/usr/bin/env bash
echo "\$*" >>"$TMP/rclone.log"
FALSO
# curl: el único curl del script es el correo de aviso. Guarda el cuerpo
# (-d) aparte para revisar que sea JSON válido.
cat >"$TMP/bin/curl" <<FALSO
#!/usr/bin/env bash
echo "\$*" >>"$TMP/curl.log"
while [ "\$#" -gt 0 ]; do
  if [ "\$1" = "-d" ]; then printf '%s' "\$2" >"$TMP/body.json"; shift 2; else shift; fi
done
FALSO
# age: «cifra» copiando, con -o <salida> <entrada> al final.
cat >"$TMP/bin/age" <<'FALSO'
#!/usr/bin/env bash
while [ "$#" -gt 2 ]; do
  if [ "$1" = "-o" ]; then salida="$2"; shift 2; else shift; fi
done
cp "$1" "$salida"
FALSO
chmod +x "$TMP/bin/"*

printf 'RESEND_API_KEY=re_prueba\nMAIL_FROM=backups@example.com\nALERT_EMAIL=dueno@example.com\n' >"$TMP/env"
echo "age1pq1clavepublicadeprueba" >"$TMP/recipient.txt"
# Como el .env real del servidor: el remitente entre comillas y con nombre.
printf 'RESEND_API_KEY=re_prueba\nMAIL_FROM="SellPointy <avisos@example.com>"\nALERT_EMAIL=dueno@example.com\n' \
  >"$TMP/env-con-comillas"
ENV_ACTUAL="$TMP/env"

# El cuerpo del correo es JSON válido y lleva el remitente esperado.
revisar_cuerpo() {
  local caso="$1" remitente="$2"
  python3 - "$TMP/body.json" "$remitente" <<'PY' || fallo "$caso: el cuerpo del correo no es JSON válido o el remitente no es «${remitente}»"
import json, sys
cuerpo = json.load(open(sys.argv[1]))
assert cuerpo["from"] == sys.argv[2], cuerpo["from"]
assert cuerpo["to"] == ["dueno@example.com"], cuerpo["to"]
PY
}

# Corre el script con una clave y un binario dados. Devuelve su código de
# salida sin cortar la prueba.
correr() {
  local age="$1" recipient="$2"
  : >"$TMP/rclone.log"
  : >"$TMP/curl.log"
  rm -f "$TMP/body.json"
  mkdir -p "$TMP/dumps"
  set +e
  PATH="$TMP/bin:$PATH" COMPOSE_FILE="$TMP/compose.yml" RCLONE="$TMP/bin/rclone" \
    AGE="$age" AGE_RECIPIENT_FILE="$recipient" ENV_FILE="$ENV_ACTUAL" DUMP_DIR="$TMP/dumps" \
    bash "$SCRIPT" >"$TMP/salida.log" 2>&1
  local codigo=$?
  set -e
  return "$codigo"
}

revisar_sin_subir() {
  local caso="$1" codigo="$2"
  [ "$codigo" -ne 0 ] || fallo "$caso: el script terminó en 0"
  if grep -q "copy" "$TMP/rclone.log"; then
    fallo "$caso: subió algo a R2: $(cat "$TMP/rclone.log")"
  fi
  grep -q "NO se sube sin cifrar" "$TMP/salida.log" || fallo "$caso: el registro no lo dice"
  grep -q "api.resend.com" "$TMP/curl.log" || fallo "$caso: no salió el correo de aviso"
  grep -q "NO se subi" "$TMP/curl.log" || fallo "$caso: el correo no dice que no se subió"
  [ -z "$(ls -A "$TMP/dumps")" ] || fallo "$caso: el dump sin cifrar se quedó en disco"
}

# 1. Sin el binario de age.
codigo=0
correr "$TMP/bin/no-existe" "$TMP/recipient.txt" || codigo=$?
revisar_sin_subir "sin binario" "$codigo"
revisar_cuerpo "sin binario" "SellPointy Backups <backups@example.com>"

# 2. Sin la clave pública.
codigo=0
correr "$TMP/bin/age" "$TMP/no-existe.txt" || codigo=$?
revisar_sin_subir "sin clave" "$codigo"

# 3. Con clave y binario: sube solo el cifrado, como antes.
codigo=0
correr "$TMP/bin/age" "$TMP/recipient.txt" || codigo=$?
[ "$codigo" -eq 0 ] || fallo "con cifrado: el script terminó en $codigo: $(tail -5 "$TMP/salida.log")"
grep -qE "^copy .*\.dump\.age r2:sellpoint-backups" "$TMP/rclone.log" || fallo "con cifrado: no subió el .age"
if grep -qE "^copy .*\.dump r2:" "$TMP/rclone.log"; then
  fallo "con cifrado: subió el dump sin cifrar"
fi
[ ! -s "$TMP/curl.log" ] || fallo "con cifrado: mandó un correo de aviso sin motivo"

# 4. El remitente del .env viene entre comillas y con nombre, como en el
#    servidor: el correo sale con JSON válido y ese mismo remitente.
ENV_ACTUAL="$TMP/env-con-comillas"
codigo=0
correr "$TMP/bin/age" "$TMP/no-existe.txt" || codigo=$?
revisar_sin_subir "remitente con comillas" "$codigo"
revisar_cuerpo "remitente con comillas" "SellPointy <avisos@example.com>"
ENV_ACTUAL="$TMP/env"

if [ "$FALLOS" -gt 0 ]; then
  echo "backup-postgres.test.sh: $FALLOS fallos" >&2
  exit 1
fi
echo "backup-postgres.test.sh: OK"
