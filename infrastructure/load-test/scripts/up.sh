#!/usr/bin/env bash
# Levanta el entorno en el orden de un deploy de producción: Postgres y Redis,
# las migraciones (`prisma migrate deploy`, la imagen one-shot), la contraseña
# del rol de la aplicación (el paso manual del primer deploy, ver
# infrastructure/env.prod.example) y al final el API, hasta que /health
# responde.
#
# Es idempotente: correrlo con todo arriba solo vuelve a migrar (no hace nada
# si no hay migraciones nuevas) y espera el /health.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="${LOADTEST_WORK_DIR:-$HERE/../.work}"
ENV_FILE="$WORK/.env"
[[ -f "$ENV_FILE" ]] || {
  echo "Falta $ENV_FILE: corre primero scripts/prepare-env.sh" >&2
  exit 1
}
set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

compose() {
  docker compose -p "${LOADTEST_PROJECT:-sellpoint-loadtest}" --env-file "$ENV_FILE" \
    -f "$HERE/../docker-compose.yml" "$@"
}

compose up -d --wait postgres redis
compose run --rm migrate
compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -q \
  -c "ALTER ROLE sellpoint_app WITH LOGIN PASSWORD '$SELLPOINT_APP_PASSWORD'"
compose up -d --wait api

URL="http://127.0.0.1:${API_PORT:-3900}/health"
if [[ "${API_BIND:-127.0.0.1}" != "127.0.0.1" ]]; then URL="http://${API_BIND}:${API_PORT:-3900}/health"; fi
curl -fsS "$URL" && echo
compose ps --format 'table {{.Service}}\t{{.Status}}'
