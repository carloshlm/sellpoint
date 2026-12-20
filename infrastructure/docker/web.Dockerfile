# Contexto de build: raíz del monorepo
# docker build -f infrastructure/docker/web.Dockerfile .

# F10-SEC2-25: la imagen base va fijada por digest, como la de php-fpm: una
# imagen que cambia sola bajo el mismo tag es un cambio que nadie revisó.
# Dependabot (ecosistema docker) propone el digest nuevo cada semana.
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/api-client/package.json packages/api-client/
RUN pnpm install --frozen-lockfile --filter web...

COPY tsconfig.base.json biome.json ./
COPY packages ./packages
COPY apps/web ./apps/web

# URL del API bakeada en build (override: --build-arg VITE_API_URL=...)
ARG VITE_API_URL=http://localhost:3000
ENV VITE_API_URL=$VITE_API_URL
# DSN de Sentry (publico por diseno: vive en el JS del cliente); vacio = apagado. F6-WATCH-02.
ARG VITE_SENTRY_DSN=
ENV VITE_SENTRY_DSN=${VITE_SENTRY_DSN}
# F6-RELEASE-04: versión y build bakeados en el bundle (pie del menú, Sentry release).
ARG VITE_APP_VERSION=0.0.0
ARG VITE_APP_BUILD=local
ENV VITE_APP_VERSION=${VITE_APP_VERSION} VITE_APP_BUILD=${VITE_APP_BUILD}

RUN pnpm --filter web build

# F10-SEC2-08: la app viaja comprimida. Cada archivo de texto del build queda
# con su .gz al lado (máxima compresión, una sola vez al construir); nginx lo
# entrega con gzip_static sin gastar procesador por petición, y el original se
# queda para el navegador que no acepta gzip. Los menores de 1 KB no ganan nada.
RUN find apps/web/dist -type f \( -name '*.js' -o -name '*.css' -o -name '*.html' \
      -o -name '*.svg' -o -name '*.json' -o -name '*.webmanifest' -o -name '*.wasm' \) \
      -size +1k -exec gzip -9 -k {} +

# --- Runtime: nginx sirviendo el build estático ---
# F6-SUPPLY-02: la variante UNPRIVILEGED corre como usuario nginx (101) sin
# root en ningún proceso — a cambio escucha en 8080 (los puertos <1024 piden
# privilegio). Los vhosts del edge apuntan a web:8080/sandbox-web:8080.
FROM nginxinc/nginx-unprivileged:alpine@sha256:b5047b9b76845eac124358373c6852377c52e4b05834a47647e955dd91cb8f1e AS runtime
COPY infrastructure/docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
