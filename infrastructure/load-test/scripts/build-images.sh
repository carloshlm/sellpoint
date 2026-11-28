#!/usr/bin/env bash
# Construye las dos imágenes de la prueba de carga desde el MISMO Dockerfile de
# producción (infrastructure/docker/api.Dockerfile): la del API (etapa
# `runtime`) y la de las migraciones (etapa `migrate`).
#
# Se construyen en la máquina que las va a correr, así salen para su
# arquitectura: arm64 en la Mac (Colima), amd64 en Vultr. Las de GHCR son
# amd64 y en la Mac correrían emuladas, con cifras que no dicen nada.
#
# No necesita buildx: el builder clásico manda TODO el contexto al daemon, y la
# raíz del repo trae `tmp/` (gigas de video). Por eso se arma un contexto
# mínimo, con solo lo que el Dockerfile copia, en un directorio temporal que se
# borra al terminar. Las llaves de desarrollo (`apps/api/keys`) y los `.env`
# nunca entran.
#
# Variables (todas opcionales):
#   API_IMAGE      etiqueta de la imagen del API       (sellpoint-api:loadtest)
#   MIGRATE_IMAGE  etiqueta de la imagen de migración  (sellpoint-migrate:loadtest)
#   DOCKER_HOST    el daemon a usar; en la Mac, el del perfil `loadtest` de Colima
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
API_IMAGE="${API_IMAGE:-sellpoint-api:loadtest}"
MIGRATE_IMAGE="${MIGRATE_IMAGE:-sellpoint-migrate:loadtest}"
APP_VERSION="$(node -p "require('$REPO/package.json').version" 2>/dev/null || echo 0.0.0)"

CONTEXT="$(mktemp -d "${TMPDIR:-/tmp}/sellpoint-loadtest-context.XXXXXX")"
trap 'rm -rf "$CONTEXT"' EXIT

echo "Contexto mínimo en $CONTEXT"
cp "$REPO/package.json" "$REPO/pnpm-lock.yaml" "$REPO/pnpm-workspace.yaml" \
  "$REPO/tsconfig.base.json" "$REPO/biome.json" "$REPO/.dockerignore" "$CONTEXT/"
mkdir -p "$CONTEXT/apps"
EXCLUDES=(--exclude node_modules --exclude dist --exclude coverage --exclude .turbo
  --exclude '.env' --exclude '.env.*' --exclude '*.tsbuildinfo')
rsync -a "${EXCLUDES[@]}" "$REPO/packages/" "$CONTEXT/packages/"
rsync -a "${EXCLUDES[@]}" --exclude /keys "$REPO/apps/api/" "$CONTEXT/apps/api/"
du -sh "$CONTEXT" | awk '{print "Tamaño del contexto: " $1}'

build() {
  local target="$1" tag="$2"
  echo "Construyendo $tag (etapa $target)…"
  DOCKER_BUILDKIT="${DOCKER_BUILDKIT:-0}" docker build \
    -f "$REPO/infrastructure/docker/api.Dockerfile" \
    --target "$target" \
    --build-arg "APP_VERSION=$APP_VERSION" \
    --build-arg "APP_BUILD=loadtest" \
    -t "$tag" \
    "$CONTEXT"
}

build migrate "$MIGRATE_IMAGE"
build runtime "$API_IMAGE"

docker image ls --format '{{.Repository}}:{{.Tag}}  {{.Size}}' | grep -E "^(${API_IMAGE}|${MIGRATE_IMAGE})" || true
