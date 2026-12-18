#!/usr/bin/env bash
# La app sigue viajando comprimida (F10-SEC2-08).
#
# Por qué existe: si alguien quita una de estas piezas, la app sigue abriendo
# igual y nadie lo nota; solo pesa tres veces más. Lo que esta barrera cuida
# son las decisiones, no la sintaxis, que ya revisa nginx al arrancar:
#
#   · web.Dockerfile genera los .gz DESPUÉS de construir el web y ANTES de
#     copiar el build a la imagen de nginx (si no, la imagen no los lleva);
#   · el find comprime los .js, .css y .html de apps/web/dist;
#   · docker/nginx.conf entrega esos .gz (gzip_static on), comprime lo demás
#     (gzip on), avisa a los cachés (gzip_vary on) y comprime también lo que
#     llega en HTTP/1.0 (gzip_http_version 1.0; ver el comentario del .conf);
#   · gzip_types incluye JavaScript y CSS.
#
# Solo bash: sin grep ni sed, para que corra igual en el runner y en una Mac.
set -euo pipefail

AQUI="$(cd "$(dirname "$0")" && pwd)"
RAIZ="$(cd "$AQUI/../.." && pwd)"
DOCKERFILE="$RAIZ/infrastructure/docker/web.Dockerfile"
NGINX="$RAIZ/infrastructure/docker/nginx.conf"
fallas=0

falla() {
  printf 'FALLA: %s\n' "$1"
  fallas=$((fallas + 1))
}

# --- web.Dockerfile ---------------------------------------------------------
n=0
linea_build=0
linea_gzip=0
linea_runtime=0
comando_gzip=""
en_gzip=0
while IFS= read -r linea || [ -n "$linea" ]; do
  n=$((n + 1))
  case "$linea" in
    \#*) continue ;;
  esac
  case "$linea" in
    *"pnpm --filter web build"*) [ "$linea_build" -eq 0 ] && linea_build=$n ;;
  esac
  case "$linea" in
    "RUN find apps/web/dist"*) en_gzip=1 ;;
  esac
  if [ "$en_gzip" -eq 1 ]; then
    comando_gzip="$comando_gzip ${linea%\\}"
    case "$linea" in
      *\\) ;;
      *)
        en_gzip=0
        linea_gzip=$n
        ;;
    esac
  fi
  case "$linea" in
    "FROM nginxinc/nginx-unprivileged"*) linea_runtime=$n ;;
  esac
done < "$DOCKERFILE"

if [ "$linea_gzip" -eq 0 ]; then
  falla "web.Dockerfile ya no genera los .gz (RUN find apps/web/dist … gzip)"
else
  case "$comando_gzip" in
    *"gzip -9 -k"*) ;;
    *) falla "el find de web.Dockerfile ya no corre «gzip -9 -k» (sin -k se borra el original)" ;;
  esac
  for tipo in "'*.js'" "'*.css'" "'*.html'"; do
    case "$comando_gzip" in
      *"$tipo"*) ;;
      *) falla "el find de web.Dockerfile ya no comprime $tipo" ;;
    esac
  done
  if [ "$linea_build" -eq 0 ] || [ "$linea_gzip" -lt "$linea_build" ]; then
    falla "los .gz se generan antes de «pnpm --filter web build»: comprimirían un build viejo o nada"
  fi
  if [ "$linea_runtime" -eq 0 ] || [ "$linea_gzip" -gt "$linea_runtime" ]; then
    falla "los .gz se generan después del FROM de nginx: la imagen final no los lleva"
  fi
fi

# --- docker/nginx.conf --------------------------------------------------------
# Une las líneas sin comentarios y parte por «;», porque gzip_types ocupa dos.
texto=""
while IFS= read -r linea || [ -n "$linea" ]; do
  linea="${linea%%#*}"
  texto="$texto $linea"
done < "$NGINX"

v_gzip=""
v_static=""
v_vary=""
v_http=""
tipos=""
IFS=';' read -r -a sentencias <<< "$texto"
for s in "${sentencias[@]}"; do
  read -r -a palabras <<< "$s"
  [ "${#palabras[@]}" -eq 0 ] && continue
  case "${palabras[0]}" in
    gzip) v_gzip="${palabras[*]:1}" ;;
    gzip_static) v_static="${palabras[*]:1}" ;;
    gzip_vary) v_vary="${palabras[*]:1}" ;;
    gzip_http_version) v_http="${palabras[*]:1}" ;;
    gzip_types) tipos=" ${palabras[*]:1} " ;;
  esac
done

[ "$v_static" = "on" ] || falla "nginx.conf no tiene «gzip_static on»: los .gz de la imagen no se usan"
[ "$v_gzip" = "on" ] || falla "nginx.conf no tiene «gzip on»"
[ "$v_vary" = "on" ] || falla "nginx.conf no tiene «gzip_vary on»: un caché podría dar el .gz a quien no lo acepta"
[ "$v_http" = "1.0" ] || falla "nginx.conf no tiene «gzip_http_version 1.0»: lo que llegue en HTTP/1.0 viajaría sin comprimir"
case "$tipos" in
  *" application/javascript "*) ;;
  *) falla "gzip_types no incluye application/javascript" ;;
esac
case "$tipos" in
  *" text/css "*) ;;
  *) falla "gzip_types no incluye text/css" ;;
esac

if [ "$fallas" -gt 0 ]; then
  printf '%s falla(s) en la compresión de la app.\n' "$fallas"
  exit 1
fi
printf 'web-gzip: la app sigue viajando comprimida.\n'
