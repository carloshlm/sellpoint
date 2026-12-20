#!/usr/bin/env bash
# F10-SEC2-25 — confiar en el servidor por su huella, no «al primer uso».
#
# Antes, cada despliegue corría `ssh-keyscan` y agregaba a known_hosts la llave
# que el servidor presentara, fuera cual fuera: quien se metiera en medio
# durante el despliegue habría recibido el compose, los scripts y la sesión SSH
# del pipeline. Ahora la llave tiene que coincidir con la huella fijada en el
# repo; si no coincide, el despliegue se detiene ANTES de conectarse.
#
# Uso: pin-host-key.sh <host> <archivo-de-huella> [known_hosts]
#   host               el servidor (en el CI, el secreto DEPLOY_HOST)
#   archivo-de-huella  infrastructure/ssh/host-key.sha256
#   known_hosts        por omisión ~/.ssh/known_hosts
#
# El host nunca se imprime: en el CI es un secreto.
set -euo pipefail

HOST="${1:?Uso: pin-host-key.sh <host> <archivo-de-huella> [known_hosts]}"
ARCHIVO_HUELLA="${2:?Uso: pin-host-key.sh <host> <archivo-de-huella> [known_hosts]}"
KNOWN_HOSTS="${3:-$HOME/.ssh/known_hosts}"
# Solo para las pruebas: cuánto esperar entre intentos.
ESPERA="${PIN_HOST_KEY_RETRY_SLEEP:-5}"

esperada=""
if [ -f "$ARCHIVO_HUELLA" ]; then
  while IFS= read -r linea || [ -n "$linea" ]; do
    case "$linea" in
      SHA256:*) esperada="$linea"; break ;;
    esac
  done < "$ARCHIVO_HUELLA"
fi
if [ -z "$esperada" ]; then
  echo "ERROR: no hay una huella SHA256:… en ${ARCHIVO_HUELLA}." >&2
  exit 1
fi

TEMPORAL="$(mktemp)"
trap 'rm -f "$TEMPORAL"' EXIT

# Tres intentos: un arranque lento del servidor no debe tumbar el despliegue.
for intento in 1 2 3; do
  if ssh-keyscan -T 10 -t ed25519 -H "$HOST" > "$TEMPORAL" 2>/dev/null && [ -s "$TEMPORAL" ]; then
    break
  fi
  : > "$TEMPORAL"
  [ "$intento" -lt 3 ] && sleep "$ESPERA"
done
if [ ! -s "$TEMPORAL" ]; then
  echo "ERROR: el servidor no entregó su llave ed25519 después de 3 intentos." >&2
  exit 1
fi

# Todas las llaves que devolvió tienen que ser la fijada (con -t ed25519 es una).
recibidas="$(ssh-keygen -lf "$TEMPORAL" | awk '{print $2}' | sort -u)"
if [ "$recibidas" != "$esperada" ]; then
  echo "ERROR: la llave del servidor NO coincide con la huella fijada en ${ARCHIVO_HUELLA}." >&2
  echo "       Recibida: ${recibidas:-ninguna}" >&2
  echo "       Esperada: ${esperada}" >&2
  echo "       Si el servidor se reconstruyó, actualiza la huella (RUNBOOK.md, §0); si no, no despliegues." >&2
  exit 1
fi

mkdir -p "$(dirname "$KNOWN_HOSTS")"
cat "$TEMPORAL" >> "$KNOWN_HOSTS"
echo "OK: la llave del servidor coincide con la huella fijada (${esperada})."
