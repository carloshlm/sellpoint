#!/usr/bin/env bash
# Los topes de tamaño del API también se cuidan en nginx (F10-SEC2-01).
#
# Por qué existe: nginx es la primera puerta y, sin estas líneas, deja pasar a
# cualquiera hasta 1 MB por petición en el login y a cualquier ritmo en el
# resto del API. Si alguien quita una de estas piezas, todo sigue funcionando
# y nadie lo nota. Lo que esta barrera cuida son las decisiones, en los DOS
# vhosts (producción y sandbox), no la sintaxis, que ya revisa nginx:
#
#   · /api/auth/ y = /api/auth/refresh: client_max_body_size 16k (un login
#     pesa unos cientos de bytes; el tope de fábrica es 1 MB);
#   · /api/: sigue en client_max_body_size 8m (las importaciones de archivos
#     viajan dentro del JSON y el API acepta hasta 7 MB) y tiene un limit_req
#     con la zona api_ip, con nodelay;
#   · 02-ratelimit.conf define la zona api_ip por IP con un ritmo SOBRE el del
#     throttler de Nest (300 por minuto = 5 por segundo): el borde no frena
#     antes que la app, solo corta a quien la satura.
#
# Solo bash (3.2 de la Mac incluido): sin grep, sed ni arreglos asociativos.
set -euo pipefail

AQUI="$(cd "$(dirname "$0")" && pwd)"
RAIZ="$(cd "$AQUI/../.." && pwd)"
CONF="$RAIZ/infrastructure/nginx/conf.d"
fallas=0

falla() {
  printf 'FALLA: %s\n' "$1"
  fallas=$((fallas + 1))
}

# Imprime las directivas (sin comentarios) del bloque «location <cabecera>»,
# unidas con espacios. Cierra en la primera llave sola con la sangría del
# bloque (4 espacios), que es como están escritos los dos vhosts.
bloque() {
  local archivo="$1" cabecera="$2" dentro=0 linea limpia texto=""
  while IFS= read -r linea || [ -n "$linea" ]; do
    if [ "$dentro" -eq 0 ]; then
      if [ "$linea" = "    location $cabecera {" ]; then
        dentro=1
      fi
      continue
    fi
    if [ "$linea" = "    }" ]; then
      break
    fi
    limpia="${linea%%#*}"
    texto="$texto $limpia"
  done < "$archivo"
  if [ "$dentro" -eq 0 ]; then
    return 1
  fi
  printf '%s' "$texto"
}

# ¿El texto contiene la directiva exacta (entre espacios, terminada en «;»)?
tiene() {
  local texto="$1" directiva="$2"
  case " $texto " in
    *" $directiva; "*) return 0 ;;
    *" $directiva;"*) return 0 ;;
  esac
  return 1
}

for vhost in app sandbox; do
  archivo="$CONF/$vhost.sellpointy.com.conf"
  if [ ! -f "$archivo" ]; then
    falla "no existe ${archivo}"
    continue
  fi

  for cabecera in "= /api/auth/refresh" "^~ /api/auth/"; do
    if ! texto="$(bloque "$archivo" "$cabecera")"; then
      falla "${vhost}: no encuentro «location ${cabecera}»"
      continue
    fi
    tiene "$texto" "client_max_body_size 16k" ||
      falla "${vhost}: «location ${cabecera}» no tiene «client_max_body_size 16k» (el tope de fábrica es 1 MB)"
  done

  if ! texto="$(bloque "$archivo" "/api/")"; then
    falla "${vhost}: no encuentro «location /api/»"
    continue
  fi
  tiene "$texto" "client_max_body_size 8m" ||
    falla "${vhost}: «location /api/» no tiene «client_max_body_size 8m» (las importaciones lo necesitan)"
  case "$texto" in
    *"limit_req zone=api_ip "*"nodelay;"*) ;;
    *) falla "${vhost}: «location /api/» no tiene «limit_req zone=api_ip … nodelay»" ;;
  esac
done

# --- zona api_ip ------------------------------------------------------------
zona=""
while IFS= read -r linea || [ -n "$linea" ]; do
  linea="${linea%%#*}"
  case "$linea" in
    *"limit_req_zone "*"zone=api_ip:"*) zona="$linea" ;;
  esac
done < "$CONF/02-ratelimit.conf"

if [ -z "$zona" ]; then
  falla "02-ratelimit.conf no define la zona api_ip"
else
  case "$zona" in
    *'$binary_remote_addr'*) ;;
    *) falla "la zona api_ip no es por IP (\$binary_remote_addr)" ;;
  esac
  ritmo="${zona#*rate=}"
  ritmo="${ritmo%%;*}"
  ritmo="${ritmo%% *}"
  case "$ritmo" in
    *r/s)
      numero="${ritmo%r/s}"
      case "$numero" in
        '' | *[!0-9]*) falla "el ritmo de api_ip no es un número de r/s: ${ritmo}" ;;
        *)
          [ "$numero" -ge 6 ] ||
            falla "api_ip va a ${ritmo}: debe quedar SOBRE los 5 r/s del throttler de Nest (300 por minuto)"
          ;;
      esac
      ;;
    *) falla "el ritmo de api_ip debe estar en r/s (está en: ${ritmo})" ;;
  esac
fi

if [ "$fallas" -gt 0 ]; then
  printf '%s falla(s) en los topes de tamaño de nginx.\n' "$fallas"
  exit 1
fi
printf 'api-body-limits: nginx sigue acotando el tamaño y el ritmo del API.\n'
