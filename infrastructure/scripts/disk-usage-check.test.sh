#!/usr/bin/env bash
# F10-SEC2-21 — el aviso del disco al llegar al 80 %.
#
# Corre `disk-usage-check.sh` con un `df` y un `curl` FALSOS. El `df` devuelve
# el porcentaje que pide cada caso y el `curl` anota lo que le mandaron, así
# la prueba ve si habría salido el correo y qué decía.
set -euo pipefail

AQUI="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$AQUI/disk-usage-check.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

FALLOS=0
fallo() {
  echo "FALLO: $1" >&2
  FALLOS=$((FALLOS + 1))
}

mkdir -p "$TMP/bin"
# df -P: encabezado y un renglón por cada ruta, con el uso que diga USO_FALSO.
cat >"$TMP/bin/df" <<'FALSO'
#!/usr/bin/env bash
echo "Filesystem     1024-blocks     Used Available Capacity Mounted on"
echo "/dev/vda1         50000000 40000000  10000000      ${USO_FALSO}% /"
FALSO
# curl: el único curl del script es el correo; imprime el código HTTP.
cat >"$TMP/bin/curl" <<FALSO
#!/usr/bin/env bash
echo "\$*" >>"$TMP/curl.log"
while [ "\$#" -gt 0 ]; do
  if [ "\$1" = "-d" ]; then printf '%s' "\$2" >"$TMP/body.json"; shift 2; else shift; fi
done
printf '200'
FALSO
chmod +x "$TMP/bin/"*

printf 'RESEND_API_KEY=re_prueba\nMAIL_FROM=avisos@example.com\nALERT_EMAIL=dueno@example.com\n' \
  >"$TMP/env-completo"
printf 'MAIL_FROM=avisos@example.com\n' >"$TMP/env-sin-llave"
# Como el .env real del servidor: el remitente entre comillas y con nombre.
printf 'RESEND_API_KEY=re_prueba\nMAIL_FROM="SellPointy <avisos@example.com>"\nALERT_EMAIL=dueno@example.com\n' \
  >"$TMP/env-con-comillas"

# El cuerpo del correo es JSON válido, con el remitente y el porcentaje.
revisar_cuerpo() {
  local caso="$1" remitente="$2"
  python3 - "$TMP/body.json" "$remitente" <<'PY' || fallo "$caso: el cuerpo del correo no es JSON válido o el remitente no es «${remitente}»"
import json, sys
cuerpo = json.load(open(sys.argv[1]))
assert cuerpo["from"] == sys.argv[2], cuerpo["from"]
assert cuerpo["to"] == ["dueno@example.com"], cuerpo["to"]
assert "% usado" in cuerpo["text"], cuerpo["text"]
PY
}

# Corre el script con un uso de disco, un .env y un umbral opcional.
correr() {
  local uso="$1" env="$2"
  shift 2
  : >"$TMP/curl.log"
  rm -f "$TMP/body.json"
  set +e
  PATH="$TMP/bin:$PATH" USO_FALSO="$uso" ENV_FILE="$env" \
    bash "$SCRIPT" "$@" >"$TMP/salida.log" 2>&1
  local codigo=$?
  set -e
  return "$codigo"
}

# 1. Debajo del umbral: no avisa.
codigo=0
correr 79 "$TMP/env-completo" || codigo=$?
[ "$codigo" -eq 0 ] || fallo "79 %: terminó en $codigo"
[ ! -s "$TMP/curl.log" ] || fallo "79 %: mandó un correo sin pasar del umbral"
grep -q "OK" "$TMP/salida.log" || fallo "79 %: el registro no dice OK"

# 2. Justo en el umbral: avisa, y el correo dice el porcentaje y la ruta.
codigo=0
correr 80 "$TMP/env-completo" || codigo=$?
[ "$codigo" -eq 0 ] || fallo "80 %: terminó en $codigo"
grep -q "api.resend.com" "$TMP/curl.log" || fallo "80 %: no salió el correo"
grep -q "80 %" "$TMP/curl.log" || fallo "80 %: el correo no dice el porcentaje"
grep -q "dueno@example.com" "$TMP/curl.log" || fallo "80 %: el correo no va a ALERT_EMAIL"
grep -q "ALERTA" "$TMP/salida.log" || fallo "80 %: el registro no dice ALERTA"
revisar_cuerpo "80 %" "avisos@example.com"

# 3. El umbral se puede bajar por argumento, para probar el aviso de verdad.
codigo=0
correr 40 "$TMP/env-completo" 30 || codigo=$?
grep -q "api.resend.com" "$TMP/curl.log" || fallo "umbral 30: no salió el correo con 40 %"

# 4. Sin la llave de Resend: lo deja en el registro y no falla.
codigo=0
correr 95 "$TMP/env-sin-llave" || codigo=$?
[ "$codigo" -eq 0 ] || fallo "sin llave: terminó en $codigo"
[ ! -s "$TMP/curl.log" ] || fallo "sin llave: intentó mandar el correo"
grep -q "solo por log" "$TMP/salida.log" || fallo "sin llave: el registro no lo dice"

# 5. El remitente del .env viene entre comillas, como en el servidor.
codigo=0
correr 90 "$TMP/env-con-comillas" || codigo=$?
revisar_cuerpo "remitente con comillas" "SellPointy <avisos@example.com>"

# 6. Un umbral que no es número se rechaza.
codigo=0
correr 50 "$TMP/env-completo" ochenta || codigo=$?
[ "$codigo" -ne 0 ] || fallo "umbral inválido: terminó en 0"

if [ "$FALLOS" -gt 0 ]; then
  echo "disk-usage-check: $FALLOS fallos" >&2
  exit 1
fi
echo "disk-usage-check: OK"
