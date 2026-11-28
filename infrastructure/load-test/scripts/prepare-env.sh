#!/usr/bin/env bash
# Genera el `.env` del entorno de prueba en el directorio de trabajo
# (LOADTEST_WORK_DIR, por omisión infrastructure/load-test/.work, que git
# ignora): contraseñas al azar y un par de llaves JWT nuevas, hechas aquí con
# openssl. Nada de esto sirve fuera de la prueba ni se parece a lo de
# producción. No sobrescribe un `.env` existente salvo con FORCE=1.
#
# Los tamaños (memoria, pool, conexiones) NO se escriben: el compose ya trae
# los de producción por omisión. Para cambiar uno, agrégalo al `.env` (la lista
# está en el README).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="${LOADTEST_WORK_DIR:-$HERE/../.work}"
ENV_FILE="$WORK/.env"

mkdir -p "$WORK"
if [[ -f "$ENV_FILE" && "${FORCE:-0}" != "1" ]]; then
  echo "Ya existe $ENV_FILE; no lo toco (FORCE=1 para regenerarlo)." >&2
  exit 1
fi

KEYS="$(mktemp -d "${TMPDIR:-/tmp}/sellpoint-loadtest-keys.XXXXXX")"
trap 'rm -rf "$KEYS"' EXIT
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$KEYS/private.pem" 2>/dev/null
openssl rsa -pubout -in "$KEYS/private.pem" -out "$KEYS/public.pem" 2>/dev/null

b64() { base64 <"$1" | tr -d '\n'; }
secret() { openssl rand -hex 24; }

umask 077
cat >"$ENV_FILE" <<EOF
# Generado por scripts/prepare-env.sh el $(date -u +%Y-%m-%dT%H:%M:%SZ). Solo para la prueba de carga.
LOADTEST_PROJECT=sellpoint-loadtest
POSTGRES_USER=sellpoint
POSTGRES_PASSWORD=$(secret)
POSTGRES_DB=sellpoint_loadtest
SELLPOINT_APP_PASSWORD=$(secret)
JWT_PRIVATE_KEY_BASE64=$(b64 "$KEYS/private.pem")
JWT_PUBLIC_KEY_BASE64=$(b64 "$KEYS/public.pem")
API_PORT=3900
API_BIND=127.0.0.1
# Anota en el log de Postgres las consultas de más de 500 ms (producción: -1).
PG_LOG_MIN_DURATION_MS=500
EOF

echo "Listo: $ENV_FILE"
