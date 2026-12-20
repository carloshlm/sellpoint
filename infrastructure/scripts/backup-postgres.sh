#!/usr/bin/env bash
#
# backup-postgres.sh — Dump nocturno de Postgres a Cloudflare R2 (D12 del
# proposal f0-deploy).
#
# Instalado en /opt/sellpoint/scripts/backup-postgres.sh, corre vía cron de
# `deploy` a las 09:15 UTC (03:15 CDMX) — el server queda en UTC a propósito,
# así el cron no tiene sorpresas con el cambio de horario de verano.
# rclone.conf (token R2 scoped a `sellpoint-backups`) fue escrito por Carlos
# directo en el server (nunca por el chat, D12/M5).
#
# Uso esperado en el server (una vez instalado):
#   /opt/sellpoint/scripts/backup-postgres.sh
#
#
# ── RESTORE (probado el 2026-08-27, F6-DRILL-01 — RTO 19 s con DB de 388 KB) ──
# 1. Bajar el dump:   RCLONE_CONFIG=~/.config/rclone/rclone.conf \
#      /home/deploy/bin/rclone copy r2:sellpoint-backups/<dump> /tmp/restore/
# 2. Parar el api del ambiente destino (nadie escribe durante el restore):
#      docker stop <container-api>
# 3. DESCIFRAR (F6-BACKUPS-02: los dumps en R2 van cifrados con age; la
#    clave privada la guarda Carlos FUERA del server). Desde el 2026-12-18 la
#    clave es poscuántica (ML-KEM-768 + X25519) y pide age 1.3 o más nuevo;
#    los dumps anteriores se abren con la clave clásica (ver RUNBOOK.md):
#      age -d -i <archivo-con-la-clave-privada> < <dump>.age > <dump>
# 4. Restaurar POR STDIN, conservando owners (los roles sellpoint/sellpoint_app
#    existen en ambos clusters; sus passwords NO viajan en el dump):
#      docker exec -i <container-postgres> pg_restore -U sellpoint \
#        -d <db-destino> --clean --if-exists < /tmp/restore/<dump>
# 5. docker start <container-api> y esperar healthy.
# OJO: --clean deja el destino como ESPEJO del dump — todo lo previo se pierde.
set -euo pipefail

# Cada ruta se puede cambiar por variable de entorno SOLO para la prueba del
# script (backup-postgres.test.sh); el cron no define ninguna.
COMPOSE_FILE="${COMPOSE_FILE:-/opt/sellpoint/docker-compose.prod.yml}"
# Ruta absoluta a propósito: el binario es estático (batch 3, sin sudo en el
# server) instalado en /home/deploy/bin/rclone, y cron NO carga el PATH de
# una sesión de login — un `rclone` a secas fallaría con "command not found"
# silenciosamente en cada corrida nocturna.
RCLONE="${RCLONE:-/home/deploy/bin/rclone}"
# age 1.3 o más nuevo: la clave pública es poscuántica (age1pq1…) desde el
# 2026-12-18 y la 1.2 no la entiende. En el server es la 1.3.1; la 1.2.1 quedó
# en /home/deploy/bin/age-1.2.1.
AGE="${AGE:-/home/deploy/bin/age}"
BUCKET="r2:sellpoint-backups"
RETENTION_DAYS="14"
# F6-BACKUPS-02: la clave PÚBLICA de age (la privada vive con Carlos, fuera
# del server). F10-SEC2-13: si falta la clave o el binario, el respaldo NO se
# sube: un dump sin cifrar en R2 es la base entera para quien lo baje.
AGE_RECIPIENT_FILE="${AGE_RECIPIENT_FILE:-/opt/sellpoint/age-recipient.txt}"
ENV_FILE="${ENV_FILE:-/opt/sellpoint/.env}"
TIMESTAMP="$(date -u +%Y%m%d-%H%M)"
DUMP_NAME="sellpoint-${TIMESTAMP}.dump"
DUMP_PATH="${DUMP_DIR:-/tmp}/${DUMP_NAME}"

log() { printf '\n[%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1"; }

# ── F6-BACKUPS-01: si el backup muere, GRITA por correo ──────────────────
# Mismo patrón (y mismas credenciales del .env) que cert-expiry-check.sh.
# Fail-mode benigno: sin credenciales, la alerta queda solo en el log del
# cron — jamás rompe el backup por no poder avisar.
# Lee una variable del .env como la lee Docker: sin \r y sin las comillas que
# la envuelven. En el servidor MAIL_FROM es «"SellPointy <…>"»: con las
# comillas pegadas, el JSON del correo salía roto y Resend lo rechazaba.
env_value() {
  local valor
  valor="$(grep "^$1=" "${ENV_FILE}" 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d '\r')"
  case "${valor}" in
    \"*\") valor="${valor#\"}" && valor="${valor%\"}" ;;
    \'*\') valor="${valor#\'}" && valor="${valor%\'}" ;;
  esac
  printf '%s' "${valor}"
}

# El cuerpo del correo para Resend, armado entero por Python: así ningún
# carácter del remitente, del asunto o del texto puede romper el JSON.
cuerpo_correo() {
  CORREO_FROM="$1" CORREO_TO="$2" CORREO_SUBJECT="$3" CORREO_TEXT="$4" python3 -c '
import json, os
print(json.dumps({
    "from": os.environ["CORREO_FROM"],
    "to": [os.environ["CORREO_TO"]],
    "subject": os.environ["CORREO_SUBJECT"],
    "text": os.environ["CORREO_TEXT"],
}))'
}

alertar() {
  local mensaje="$1"
  local api_key from to
  api_key="$(env_value RESEND_API_KEY)"
  from="$(env_value MAIL_FROM)"
  to="$(env_value ALERT_EMAIL)"
  if [ -z "${api_key}" ] || [ -z "${from}" ] || [ -z "${to}" ]; then
    log "AVISO: sin credenciales de alerta en .env — el fallo queda solo en este log"
    return 0
  fi
  # Un MAIL_FROM que ya trae nombre («SellPointy <…>») va tal cual; una
  # dirección sola se presenta como «SellPointy Backups».
  case "${from}" in
    *"<"*) ;;
    *) from="SellPointy Backups <${from}>" ;;
  esac
  curl -s -o /dev/null -X POST https://api.resend.com/emails \
    -H "Authorization: Bearer ${api_key}" \
    -H "Content-Type: application/json" \
    -d "$(cuerpo_correo "${from}" "${to}" "FALLO el backup nocturno de Postgres" "${mensaje}")" || true
}

PASO="arranque"
on_error() {
  log "ERROR en el paso: ${PASO}"
  alertar "El backup nocturno de Postgres FALLÓ en el paso: ${PASO}. Revisa /opt/sellpoint/logs/backup.log en el server (ssh deploy@216.238.73.144). Sin backup de hoy hasta que se corrija."
}
trap on_error ERR

cleanup() {
  rm -f "${DUMP_PATH}" "${DUMP_PATH}.age"
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# 1. Dump — formato custom (-Fc): ya viene comprimido y permite restaurar
#    selectivo con pg_restore (a diferencia de un dump plano de texto).
# ---------------------------------------------------------------------------
PASO="pg_dump"
log "Generando dump: ${DUMP_NAME}"
# ⚠️ POSTGRES_USER/POSTGRES_DB NO se leen del entorno de este script (que
# corre standalone por cron, sin sourcear /opt/sellpoint/.env) — se toman
# de las env vars que YA tiene el propio container `postgres` (inyectadas
# ahí por `env_file:` en el compose). Así el script no hardcodea ni
# duplica el nombre real de la DB (que en prod es `sellpoint_prod`, no
# `sellpoint`) y nunca hace falta imprimir ni exportar el password.
docker compose -f "${COMPOSE_FILE}" exec -T postgres \
  sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > "${DUMP_PATH}"

# ---------------------------------------------------------------------------
# 2. Verificación mínima: un dump de 0 bytes es peor que no tener backup
#    (da falsa sensación de seguridad). Se corta acá si pasa.
# ---------------------------------------------------------------------------
PASO="verificación de tamaño"
DUMP_SIZE="$(stat -c%s "${DUMP_PATH}" 2>/dev/null || stat -f%z "${DUMP_PATH}")"
if [ "${DUMP_SIZE}" -eq 0 ]; then
  log "ERROR: el dump salió con 0 bytes. Abortando sin subir a R2."
  alertar "El backup nocturno generó un dump de 0 BYTES — no se subió nada a R2. Revisa el estado de Postgres."
  exit 1
fi
log "Dump generado OK (${DUMP_SIZE} bytes)."

# ---------------------------------------------------------------------------
# 2b. Cifrado (F6-BACKUPS-02): age con la clave pública del server; nadie
#     sin la privada (que vive con Carlos) puede leer un dump robado de R2.
#     CPU una vez al día — despreciable.
#     F10-SEC2-13 (2026-12-19): sin clave o sin binario, el respaldo de hoy NO
#     se sube y el correo lo avisa. Antes subía sin cifrar: «degradarse» era
#     dejar la base entera legible en R2 para quien tuviera el token.
# ---------------------------------------------------------------------------
PASO="cifrado age"
if [ ! -f "${AGE_RECIPIENT_FILE}" ] || [ ! -x "${AGE}" ]; then
  log "ERROR: sin ${AGE_RECIPIENT_FILE} o sin binario age — el respaldo NO se sube sin cifrar."
  alertar "El backup nocturno NO se subió: falta la clave age (${AGE_RECIPIENT_FILE}) o el binario (${AGE}) en el server, y un respaldo sin cifrar no sale del server. Sin backup de hoy hasta que se corrija."
  exit 1
fi
"${AGE}" -R "${AGE_RECIPIENT_FILE}" -o "${DUMP_PATH}.age" "${DUMP_PATH}"
UPLOAD_PATH="${DUMP_PATH}.age"
log "Dump cifrado OK ($(stat -c%s "${UPLOAD_PATH}" 2>/dev/null || stat -f%z "${UPLOAD_PATH}") bytes)."

# ---------------------------------------------------------------------------
# 3. Subida a R2 vía rclone (binario estático, soporte nativo S3-compatible).
# ---------------------------------------------------------------------------
PASO="subida a R2"
log "Subiendo a ${BUCKET}…"
"${RCLONE}" copy "${UPLOAD_PATH}" "${BUCKET}" --quiet

# ---------------------------------------------------------------------------
# 4. Retención: 14 días, visible en git (no un lifecycle rule invisible en
#    un dashboard). Se borra por fecha directamente en el bucket.
# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# 3b. Respaldo cifrado de los .env (F6-SECRETS-01): si el server muere, las
#     credenciales y llaves JWT de ambos ambientes se recuperan de R2 con la
#     misma clave age de los dumps. Nombre FIJO (se sobrescribe): el .env no
#     necesita historial, necesita la última versión. Sin cifrado no viaja:
#     un .env plano en R2 sería regalar el reino.
# ---------------------------------------------------------------------------
PASO="respaldo de .env"
if [ -f "${AGE_RECIPIENT_FILE}" ] && [ -x "${AGE}" ]; then
  for ambiente in sellpoint sellpoint-sandbox; do
    if [ -f "/opt/${ambiente}/.env" ]; then
      "${AGE}" -R "${AGE_RECIPIENT_FILE}" -o "/tmp/${ambiente}.env.age" "/opt/${ambiente}/.env"
      "${RCLONE}" copyto "/tmp/${ambiente}.env.age" "${BUCKET}/env/${ambiente}.env.age" --quiet
      rm -f "/tmp/${ambiente}.env.age"
    fi
  done
  log "Respaldo de .env cifrados OK."
fi

PASO="retención"
# Los env/*.age sobreviven la retención porque se reescriben a diario (la
# fecha del objeto siempre es de hoy). Si el cron muriera >14 días, la
# alerta de arriba habría gritado mucho antes.
log "Borrando backups con más de ${RETENTION_DAYS} días…"
"${RCLONE}" delete "${BUCKET}" --min-age "${RETENTION_DAYS}d" --quiet

log "Backup completo: ${DUMP_NAME}"
