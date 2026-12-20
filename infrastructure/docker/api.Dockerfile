# Contexto de build: raíz del monorepo
# docker build -f infrastructure/docker/api.Dockerfile .

# F10-SEC2-25: la imagen base va fijada por digest, como la de php-fpm: una
# imagen que cambia sola bajo el mismo tag es un cambio que nadie revisó.
# Dependabot (ecosistema docker) propone el digest nuevo cada semana.
FROM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4 AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo

# --- Etapa de build: instala workspace, genera prisma client y compila ---
FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
COPY packages/api-client/package.json packages/api-client/
RUN pnpm install --frozen-lockfile --filter api... --ignore-scripts=false

COPY tsconfig.base.json biome.json ./
COPY packages ./packages
COPY apps/api ./apps/api

RUN pnpm --filter api exec prisma generate
RUN pnpm --filter api... build

# node_modules de producción autocontenido para el deploy
RUN pnpm --filter api deploy --prod --legacy /prod/api

# --- Etapa de runtime: imagen mínima solo con dist + deps de producción ---
FROM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4 AS runtime
ENV NODE_ENV=production
# F6-RELEASE-04: la versión (package.json raíz) y el build (sha corto) que
# corren, para /health y Sentry. Default local: 0.0.0 / local.
ARG APP_VERSION=0.0.0
ARG APP_BUILD=local
ENV APP_VERSION=${APP_VERSION} APP_BUILD=${APP_BUILD}

# El runtime solo ejecuta `node dist/main`: npm, npx y corepack sobran, y el
# node-tar embebido del npm de la imagen base fue el único CRITICAL del primer
# escaneo de Trivy (CVE-2026-59873). Fuera el gestor, fuera la CVE.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

WORKDIR /app

COPY --from=build /prod/api/node_modules ./node_modules
COPY --from=build /prod/api/package.json ./package.json
COPY --from=build /repo/apps/api/dist ./dist

EXPOSE 3000
USER node
CMD ["node", "dist/main"]

# --- Etapa de migraciones: imagen dedicada solo para `prisma migrate deploy` ---
# Prisma es devDependency de apps/api (no existe en la etapa runtime de arriba,
# D11 del proposal f0-deploy). Se instala el CLI + dotenv como deps locales de
# esta imagen (no globales: prisma.config.ts hace `import "dotenv/config"` y
# necesita resolverlo en node_modules relativo, no en el global de npm).
# Versión pineada = la misma que apps/api/package.json (mantener en sync).
FROM base AS migrate
WORKDIR /app
ARG APP_VERSION=0.0.0
ARG APP_BUILD=local
ENV APP_VERSION=${APP_VERSION} APP_BUILD=${APP_BUILD}

RUN npm install --no-save --no-audit --no-fund prisma@7.9.0 dotenv@17.4.2

COPY apps/api/prisma ./prisma
COPY apps/api/prisma.config.ts ./prisma.config.ts

# F6-SUPPLY-02: el one-shot tampoco corre como root — solo LEE el schema.
USER node
CMD ["npx", "prisma", "migrate", "deploy"]
