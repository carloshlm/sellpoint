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

# Credenciales: solo del .env del server, nunca escritas aquí.
RESEND_API_KEY="$(grep '^RESEND_API_KEY=' "${ENV_FILE}" 2>/dev/null | cut -d= -f2-)"
MAIL_FROM="$(grep '^MAIL_FROM=' "${ENV_FILE}" 2>/dev/null | cut -d= -f2-)"
ALERT_EMAIL="$(grep '^ALERT_EMAIL=' "${ENV_FILE}" 2>/dev/null | cut -d= -f2-)"

if [ -z "${RESEND_API_KEY}" ] || [ -z "${ALERT_EMAIL}" ] || [ -z "${MAIL_FROM}" ]; then
  echo "AVISO: RESEND_API_KEY, ALERT_EMAIL o MAIL_FROM ausentes en .env — alerta solo por log"
  exit 0
fi

RESPUESTA="$(mktemp)"
trap 'rm -f "${RESPUESTA}"' EXIT
TEXTO="$(printf '%s' "${MENSAJE}" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))' 2>/dev/null || printf '"%s"' "${MENSAJE}")"
HTTP_CODE="$(curl -s -o "${RESPUESTA}" -w '%{http_code}' \
  -X POST https://api.resend.com/emails \
  -H "Authorization: Bearer ${RESEND_API_KEY}" \
  -H "Content-Type: application/json" \
  -d "$(printf '{"from":"%s","to":["%s"],"subject":"[%s] Disco al %s %% o más","text":%s}' \
    "${MAIL_FROM}" "${ALERT_EMAIL}" "${SERVIDOR}" "${THRESHOLD}" "${TEXTO}")")"

if [ "${HTTP_CODE}" = "200" ]; then
  echo "Correo de aviso enviado a ${ALERT_EMAIL}"
else
  echo "ERROR enviando el correo (HTTP ${HTTP_CODE}): $(head -c 300 "${RESPUESTA}" 2>/dev/null)"
fi
