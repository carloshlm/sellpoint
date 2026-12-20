#!/usr/bin/env bash
# F10-SEC2-12 — el filtro de `pnpm audit` que solo mira el API.
set -euo pipefail

AQUI="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$AQUI/audit-api.py"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

FALLOS=0
fallo() {
  echo "FALLO: $1" >&2
  FALLOS=$((FALLOS + 1))
}

# Un aviso alto del API, uno alto que solo llega al web y uno moderado del API.
cat >"$TMP/con-avisos.json" <<'JSON'
{"advisories": {
  "1": {"module_name": "multer", "severity": "high", "url": "https://example.com/1",
        "findings": [{"version": "2.2.0", "paths": ["apps__api>@nestjs/platform-express>multer"]}]},
  "2": {"module_name": "axios", "severity": "high", "url": "https://example.com/2",
        "findings": [{"version": "1.0.0", "paths": ["apps__web>axios"]}]},
  "3": {"module_name": "qs", "severity": "moderate", "url": "https://example.com/3",
        "findings": [{"version": "6.0.0", "paths": ["apps__api>qs"]}]}
}}
JSON
echo '{"advisories": {}}' >"$TMP/limpio.json"
echo 'no es json' >"$TMP/roto.json"

correr() {
  set +e
  python3 "$SCRIPT" "$1" >"$TMP/salida.log" 2>&1
  local codigo=$?
  set -e
  return "$codigo"
}

# 1. Con un aviso alto del API: lo marca y termina en 1.
codigo=0
correr "$TMP/con-avisos.json" || codigo=$?
[ "$codigo" -eq 1 ] || fallo "con avisos: terminó en $codigo"
grep -q "::warning::.*multer@2.2.0" "$TMP/salida.log" || fallo "con avisos: no marcó multer"
if grep -q "axios" "$TMP/salida.log"; then fallo "con avisos: marcó un aviso que solo es del web"; fi
if grep -q "qs@" "$TMP/salida.log"; then fallo "con avisos: marcó un aviso moderado"; fi

# 2. Sin avisos: termina en 0 y lo dice.
codigo=0
correr "$TMP/limpio.json" || codigo=$?
[ "$codigo" -eq 0 ] || fallo "limpio: terminó en $codigo"
grep -q "ningún aviso" "$TMP/salida.log" || fallo "limpio: no lo dice"

# 3. Un reporte que no se puede leer: avisa y termina en 1.
codigo=0
correr "$TMP/roto.json" || codigo=$?
[ "$codigo" -eq 1 ] || fallo "roto: terminó en $codigo"
grep -q "::warning::No se pudo leer" "$TMP/salida.log" || fallo "roto: no avisa"

if [ "$FALLOS" -gt 0 ]; then
  echo "audit-api: $FALLOS fallos" >&2
  exit 1
fi
echo "audit-api: OK"
