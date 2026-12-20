#!/usr/bin/env bash
# F10-SEC2-21 — aviso por correo cuando el disco del servidor llega al 80 %.
#
# Corre diario por cron en el server como `deploy` (ver RUNBOOK, «Lo que corre
# solo»). Revisa el disco de `/` y el de /opt/sellpoint, que guarda la base,
# los respaldos locales y las imágenes de Docker. Si alguno está en el umbral o
# más arriba, manda un correo por la API de Resend con las mismas llaves que
# usa la app.
#
# Igual que cert-expiry-check.sh: si falta RESEND_API_KEY, ALERT_EMAIL o
# MAIL_FROM en el .env, deja el aviso solo en el registro y no falla.
# Umbral cambiable por argumento para probar el aviso de verdad:
#   disk-usage-check.sh 10   # avisa con el disco al 10 % o más
set -u

APP_DIR="${APP_DIR:-/opt/sellpoint}"
ENV_FILE="${ENV_FILE:-${APP_DIR}/.env}"
THRESHOLD="${1:-80}"

case "${THRESHOLD}" in
  '' | *[!0-9]*)
    echo "ERROR: el umbral tiene que ser un número entero (llegó «${THRESHOLD}»)"
    exit 2
    ;;
esac

echo "=== disk-usage-check $(date -u '+%Y-%m-%d %H:%M:%S') UTC (umbral: ${THRESHOLD} %) ==="

RUTAS="/"
[ -d "${APP_DIR}" ] && RUTAS="${RUTAS} ${APP_DIR}"

# df -P: una línea por ruta, con «Capacity» (ej. 83%) en la columna 5 y el
# punto de montaje en la 6. Si las dos rutas están en el mismo disco, sale
# dos veces el mismo montaje: se cuenta una sola.
# shellcheck disable=SC2086
SALIDA="$(df -P ${RUTAS} 2>/dev/null)"
if [ -z "${SALIDA}" ]; then
  echo "ERROR: df no devolvió salida"
  exit 1
fi

ALERTAS=""
VISTOS=" "
while read -r _fs _bloques _usado _libre capacidad montaje; do
  case "${capacidad}" in *%) ;; *) continue ;; esac
  case "${VISTOS}" in *" ${montaje} "*) continue ;; esac
  VISTOS="${VISTOS}${montaje} "
  uso="${capacidad%\%}"
  if [ "${uso}" -ge "${THRESHOLD}" ]; then
    ALERTAS="${ALERTAS}\n- ${montaje}: ${uso} % usado"
  fi
done <<EOF
${SALIDA}
EOF

if [ -z "${ALERTAS}" ]; then
  echo "OK: ningún disco llega al ${THRESHOLD} %"
  exit 0
fi

SERVIDOR="$(hostname 2>/dev/null || echo servidor)"
MENSAJE="El disco del servidor ${SERVIDOR} llegó al umbral de ${THRESHOLD} %:$(printf '%b' "${ALERTAS}")

Qué revisar primero (RUNBOOK, §6.1 «Disco lleno»):
- docker system df     (qué ocupa; lee §6.1 antes de borrar imágenes)
- du -sh ${APP_DIR}/backups ${APP_DIR}/logs"

printf 'ALERTA:%b\n' "${ALERTAS}"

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

# Credenciales: solo del .env del server, nunca escritas aquí.
RESEND_API_KEY="$(env_value RESEND_API_KEY)"
MAIL_FROM="$(env_value MAIL_FROM)"
ALERT_EMAIL="$(env_value ALERT_EMAIL)"

if [ -z "${RESEND_API_KEY}" ] || [ -z "${ALERT_EMAIL}" ] || [ -z "${MAIL_FROM}" ]; then
  echo "AVISO: RESEND_API_KEY, ALERT_EMAIL o MAIL_FROM ausentes en .env — alerta solo por log"
  exit 0
fi

RESPUESTA="$(mktemp)"
trap 'rm -f "${RESPUESTA}"' EXIT
HTTP_CODE="$(curl -s -o "${RESPUESTA}" -w '%{http_code}' \
  -X POST https://api.resend.com/emails \
  -H "Authorization: Bearer ${RESEND_API_KEY}" \
  -H "Content-Type: application/json" \
  -d "$(cuerpo_correo "${MAIL_FROM}" "${ALERT_EMAIL}" "[${SERVIDOR}] Disco al ${THRESHOLD} % o más" "${MENSAJE}")")"

if [ "${HTTP_CODE}" = "200" ]; then
  echo "Correo de aviso enviado a ${ALERT_EMAIL}"
else
  echo "ERROR enviando el correo (HTTP ${HTTP_CODE}): $(head -c 300 "${RESPUESTA}" 2>/dev/null)"
fi
