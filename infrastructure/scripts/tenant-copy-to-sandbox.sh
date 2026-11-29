#!/usr/bin/env bash
# Copia la configuración y los catálogos de UN negocio de producción al sandbox
# (skill `sellpoint-copy-tenant-to-sandbox`). Sube `tenant-copy-to-sandbox-remote.sh`
# al servidor, lo corre allá y lo borra: los datos no pasan por esta máquina.
#
# Uso:
#   SELLPOINT_SSH=deploy@<servidor> infrastructure/scripts/tenant-copy-to-sandbox.sh <tenant-id | correo> [check|run]
#
# Primero SIEMPRE `check` (no cambia nada y dice qué entraría y qué se actualizaría);
# después `run`. El servidor no va en el repo, que es público.
set -euo pipefail

HOST="${SELLPOINT_SSH:?Define SELLPOINT_SSH=deploy@<servidor> (la skill sellpoint-copy-tenant-to-sandbox dice dónde está)}"
WHO="${1:?Uso: tenant-copy-to-sandbox.sh <tenant-id | correo> [check|run]}"
MODE="${2:-check}"

DIR="$(cd "$(dirname "$0")" && pwd)"
REMOTE="/tmp/tenant-copy-to-sandbox-$$.sh"

scp -q "$DIR/tenant-copy-to-sandbox-remote.sh" "$HOST:$REMOTE"
trap 'ssh -n "$HOST" "rm -f $REMOTE"' EXIT
# `ssh -n`: el guion remoto usa `docker exec -i` en tuberías; sin `-n` podría
# leer lo que no le toca (la misma razón que en deploy-remote.sh).
ssh -n "$HOST" "bash $REMOTE $(printf %q "$WHO") $(printf %q "$MODE")"
