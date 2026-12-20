#!/usr/bin/env bash
# El intercambio de claves poscuántico sigue fijado (conf.d/03-tls-groups.conf).
#
# Por qué existe: la lista de algoritmos solo manda en el nivel http (ver el
# comentario del .conf). Lo que esta barrera cuida son las decisiones, no la
# sintaxis, que ya revisa `nginx -t` en el deploy:
#
#   · la lista existe y empieza con X25519MLKEM768 (el híbrido es el preferido);
#   · conserva X25519 y P-256 de respaldo para los clientes viejos;
#   · el archivo no abre ningún `server {` (si lo hiciera, la lista dejaría de
#     ser del nivel http);
#   · ningún vhost ni snippet define otra lista que aparente mandar sin hacerlo;
#   · (F10-SEC2-25) las suites de TLS 1.2 son solo ECDHE con AES-GCM o
#     ChaCha20-Poly1305: ninguna CBC, ninguna con SHA-1, ninguna sin secreto
#     hacia adelante, en ningún vhost ni snippet.
#
# Solo bash: sin grep ni sed, para que corra igual en el runner y en una Mac.
set -euo pipefail

AQUI="$(cd "$(dirname "$0")" && pwd)"
RAIZ="$(cd "$AQUI/../.." && pwd)"
CONFD="$RAIZ/infrastructure/nginx/conf.d"
SNIPPETS="$RAIZ/infrastructure/nginx/snippets"
GRUPOS="$CONFD/03-tls-groups.conf"
fallas=0

falla() {
  printf 'FALLA: %s\n' "$1"
  fallas=$((fallas + 1))
}

# directivas ARCHIVO → las líneas que no son comentario ni vacías.
directivas() {
  local linea
  while IFS= read -r linea || [ -n "$linea" ]; do
    linea="${linea%%#*}"
    linea="${linea#"${linea%%[![:space:]]*}"}"
    [ -n "$linea" ] && printf '%s\n' "$linea"
  done < "$1"
}

if [ ! -f "$GRUPOS" ]; then
  falla "no existe $GRUPOS"
else
  lista=""
  while IFS= read -r d; do
    case "$d" in
      ssl_ecdh_curve\ *)
        lista="${d#ssl_ecdh_curve }"
        lista="${lista%;}"
        ;;
      *server*\{*) falla "03-tls-groups.conf abre un bloque server: la lista ya no sería del nivel http" ;;
    esac
  done < <(directivas "$GRUPOS")

  if [ -z "$lista" ]; then
    falla "03-tls-groups.conf no tiene ssl_ecdh_curve"
  else
    case "$lista" in
      X25519MLKEM768:*) ;;
      *) falla "la lista no empieza con X25519MLKEM768: «${lista}»" ;;
    esac
    case ":$lista:" in
      *:X25519:*) ;;
      *) falla "la lista perdió X25519 de respaldo: «${lista}»" ;;
    esac
    case ":$lista:" in
      *:prime256v1:*) ;;
      *) falla "la lista perdió P-256 (prime256v1) de respaldo: «${lista}»" ;;
    esac
  fi
fi

for archivo in "$CONFD"/*.conf "$SNIPPETS"/*.inc; do
  [ "$archivo" = "$GRUPOS" ] && continue
  while IFS= read -r d; do
    case "$d" in
      ssl_ecdh_curve*) falla "$(basename "$archivo") define su propia ssl_ecdh_curve, que no manda en el saludo TLS" ;;
    esac
  done < <(directivas "$archivo")
done

# Suites de TLS 1.2 (F10-SEC2-25). ssl-params.inc tiene que fijarlas, y
# cualquier `ssl_ciphers` del repo solo puede nombrar suites de la lista fuerte.
suite_fuerte() {
  case "$1" in
    ECDHE-ECDSA-AES128-GCM-SHA256 | ECDHE-RSA-AES128-GCM-SHA256 | \
      ECDHE-ECDSA-AES256-GCM-SHA384 | ECDHE-RSA-AES256-GCM-SHA384 | \
      ECDHE-ECDSA-CHACHA20-POLY1305 | ECDHE-RSA-CHACHA20-POLY1305) return 0 ;;
    *) return 1 ;;
  esac
}
params_con_suites=0
for archivo in "$CONFD"/*.conf "$SNIPPETS"/*.inc; do
  while IFS= read -r d; do
    case "$d" in
      ssl_ciphers\ *)
        valor="${d#ssl_ciphers }"
        valor="${valor%;}"
        [ "$archivo" = "$SNIPPETS/ssl-params.inc" ] && params_con_suites=1
        IFS=':' read -r -a suites <<< "$valor"
        for suite in "${suites[@]}"; do
          suite_fuerte "$suite" || falla "$(basename "$archivo") permite la suite «${suite}» en TLS 1.2"
        done
        ;;
    esac
  done < <(directivas "$archivo")
done
[ "$params_con_suites" = 1 ] || falla "ssl-params.inc no fija ssl_ciphers"

if [ "$fallas" -gt 0 ]; then
  printf '%s falla(s) en el intercambio de claves poscuántico o en las suites de TLS 1.2.\n' "$fallas"
  exit 1
fi
printf 'tls-groups: el intercambio poscuántico sigue fijado y TLS 1.2 solo usa suites fuertes.\n'
