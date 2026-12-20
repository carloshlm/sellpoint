# Imagen de php-fpm para los sitios PHP del VPS (D4 del proposal
# vps-multidominio). Existe por UNA razón: la imagen oficial
# `php:8.3-fpm-alpine` NO trae `pdo_pgsql` — solo PDO + pdo_sqlite — así que
# sin esto ningún sitio puede hablar con Postgres.
#
# Se mantiene PINEADA por digest (nunca `latest`): una imagen base que cambia
# sola bajo los pies es un cambio de runtime que nadie revisó.
FROM php:8.3-fpm-alpine@sha256:bf90236449d333cef008b1f01c72a3d4f11a6470a74629665e4c6b6158f03fc8

# libpq: runtime de Postgres. postgresql-dev: headers para compilar la
# extensión — va en la MISMA capa que el build y se borra al final, así no
# queda un compilador dentro de la imagen de producción (superficie de
# ataque gratis en un container que sirve código de terceros).
RUN set -eux; \
    apk add --no-cache libpq; \
    apk add --no-cache --virtual .build-deps postgresql-dev $PHPIZE_DEPS; \
    docker-php-ext-install -j"$(nproc)" pdo_pgsql; \
    apk del --no-network .build-deps; \
    php -m | grep -q pdo_pgsql

# Un usuario y un directorio temporal por sitio (F10-SEC2-30). Antes los dos
# pools corrían como `www-data` y compartían `/tmp`: si un sitio se
# comprometía, podía leer y escribir lo que el otro dejara ahí y mandarle
# señales a sus procesos. Cada directorio es 0700 de su dueño, así que un
# sitio no puede ni listar el del otro (y su `open_basedir` tampoco lo deja).
#
# Los dos usuarios quedan además en el grupo `www-data`: así siguen leyendo
# el código de su sitio igual que antes, sean cuales sean los permisos con
# que se copió a /opt/sites. Ese código se monta solo lectura.
RUN set -eux; \
    for sitio in laradoc:1101:laradoc.com berrinchitos:1102:berrinchitosdent.com; do \
      usuario="${sitio%%:*}"; resto="${sitio#*:}"; uid="${resto%%:*}"; dominio="${resto#*:}"; \
      addgroup -S -g "$uid" "$usuario"; \
      adduser -S -D -H -h /nonexistent -s /sbin/nologin -u "$uid" -G "$usuario" "$usuario"; \
      addgroup "$usuario" www-data; \
      install -d -o "$usuario" -g "$usuario" -m 0700 "/var/lib/php-sites/$dominio"; \
    done

# Sin CMD/ENTRYPOINT propios: se hereda el de la imagen base (php-fpm en
# foreground). El hardening (php.ini) y las pools se montan desde el compose
# como bind-mounts read-only — no se hornean acá, así cambiarlos no exige
# rebuild ni pasa por el registry.
