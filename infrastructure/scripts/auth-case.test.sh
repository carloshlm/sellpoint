#!/usr/bin/env bash
# /api/auth/ se cuida igual aunque la ruta venga con mayúsculas (F10-SEC2-11).
#
# Por qué existe: nginx distingue mayúsculas en `location` y Express no. Una
# variante como /api/Auth/login caía en `location /api/`, sin el límite de
# ritmo ni el tope de cuerpo de las rutas de acceso, y el API la atendía como
# si fuera /auth/login. Lo que esta barrera cuida, en los DOS vhosts
# (producción y sandbox):
#
#   · `location ^~ /api/auth/`: el prefijo exacto gana y nginx ya no busca
#     expresiones regulares para esas rutas;
#   · `location ~* ^/api/auth/` responde 404 a cualquier otra forma de escribir
#     la ruta (mayúsculas, %41…), y nunca llega al API.
#
# Y lo comprueba en un nginx de verdad (la imagen de producción, la que fija
# el compose)
# con los vhosts del repo y un API y un web de mentira que contestan qué ruta
# recibieron:
#
#   · /api/auth/login, /api/auth/refresh y el resto de /api/ llegan al API;
#   · /api/Auth/login, /api/AUTH/refresh, /api/%41uth/login… responden 404;
#   · pasada la ráfaga, /api/auth/login recibe el 429 de nginx.
#
# Sin Docker, la parte en vivo se salta con un aviso; en el CI (CI=true) falla.
set -euo pipefail

AQUI="$(cd "$(dirname "$0")" && pwd)"
RAIZ="$(cd "$AQUI/../.." && pwd)"
CONF="$RAIZ/infrastructure/nginx/conf.d"
SNIPPETS="$RAIZ/infrastructure/nginx/snippets"
fallas=0

falla() {
  printf 'FALLA: %s\n' "$1"
  fallas=$((fallas + 1))
}

# Imprime las directivas (sin comentarios) del bloque «location <cabecera>»,
# unidas con espacios. Cierra en la primera llave sola con la sangría del
# bloque (4 espacios), que es como están escritos los dos vhosts.
bloque() {
  local archivo="$1" cabecera="$2" dentro=0 linea texto=""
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
    texto="$texto ${linea%%#*}"
  done < "$archivo"
  if [ "$dentro" -eq 0 ]; then
    return 1
  fi
  printf '%s' "$texto"
}

# --- lo que dicen los archivos ------------------------------------------------
for vhost in app sandbox; do
  archivo="$CONF/$vhost.sellpointy.com.conf"
  if [ ! -f "$archivo" ]; then
    falla "no existe ${archivo}"
    continue
  fi

  if ! texto="$(bloque "$archivo" "^~ /api/auth/")"; then
    falla "${vhost}: no encuentro «location ^~ /api/auth/» (sin ^~, una expresión regular le gana al prefijo)"
  else
    case "$texto" in
      *"limit_req zone=auth_ip "*) ;;
      *) falla "${vhost}: «location ^~ /api/auth/» perdió su «limit_req zone=auth_ip»" ;;
    esac
  fi

  if ! texto="$(bloque "$archivo" "~* ^/api/auth/")"; then
    falla "${vhost}: no encuentro «location ~* ^/api/auth/» (la que responde 404 a /api/Auth/…)"
  else
    case " $texto " in
      *" return 404;"*) ;;
      *) falla "${vhost}: «location ~* ^/api/auth/» no responde «return 404;»" ;;
    esac
    case "$texto" in
      *proxy_pass*) falla "${vhost}: «location ~* ^/api/auth/» no debe llevar al API" ;;
    esac
  fi
done

# --- un nginx de verdad ---------------------------------------------------------
en_vivo() {
  local tmp nombre red puerto host ruta codigo cuerpo hubo429 intento
  tmp="$(mktemp -d)"
  nombre="sellpoint-auth-case-$$"
  red="sellpoint-auth-case-$$"
  # shellcheck disable=SC2064  # los nombres se fijan ahora, a propósito
  trap "docker rm -f '$nombre' >/dev/null 2>&1 || true; docker network rm '$red' >/dev/null 2>&1 || true; rm -rf '$tmp'" EXIT

  mkdir -p "$tmp/conf.d" "$tmp/letsencrypt/live/app.sellpointy.com"
  # Lo que los dos vhosts necesitan para arrancar: el formato del log y las
  # zonas de ritmo. 03-tls-groups.conf no hace falta para enrutar.
  cp "$CONF/01-noquery-log.conf" "$CONF/02-ratelimit.conf" \
    "$CONF/app.sellpointy.com.conf" "$CONF/sandbox.sellpointy.com.conf" "$tmp/conf.d/"
  cat > "$tmp/conf.d/zz-falsos.conf" <<'FALSOS'
# El API y el web de mentira: contestan quién recibió la petición y con qué ruta.
server { listen 3000; location / { default_type text/plain; return 200 "api $request_uri"; } }
server { listen 8080; location / { default_type text/plain; return 200 "web $request_uri"; } }
FALSOS
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=app.sellpointy.com" \
    -keyout "$tmp/letsencrypt/live/app.sellpointy.com/privkey.pem" \
    -out "$tmp/letsencrypt/live/app.sellpointy.com/fullchain.pem" >/dev/null 2>&1

  # Una red propia: su DNS (127.0.0.11, el `resolver` del sandbox) resuelve
  # api, web, sandbox-api y sandbox-web a este mismo contenedor. Los archivos
  # entran con `docker cp` y no con volúmenes, para que funcione igual en el
  # runner y en una Mac con Colima (que solo comparte la carpeta del usuario).
  # La imagen se baja antes, con tres intentos: un tropiezo pasajero de
  # Docker Hub (un 502) no debe frenar el despliegue. Si ya está, no se baja.
  # La imagen sale del compose de producción (versión y digest), así que sigue
  # a Dependabot sin tocar esta prueba.
  imagen_nginx="$(grep -m1 -oE 'nginx:[^ @]+@sha256:[0-9a-f]{64}' "$RAIZ/infrastructure/docker-compose.prod.yml")"
  for intento in 1 2 3; do
    if docker image inspect "$imagen_nginx" >/dev/null 2>&1 || docker pull -q "$imagen_nginx" >/dev/null 2>&1; then
      break
    fi
    if [ "$intento" -lt 3 ]; then
      sleep 10
    fi
  done
  docker network create "$red" >/dev/null
  docker create --name "$nombre" --network "$red" \
    --network-alias api --network-alias web \
    --network-alias sandbox-api --network-alias sandbox-web \
    -p 127.0.0.1::443 "$imagen_nginx" \
    sh -c 'rm -f /etc/nginx/conf.d/default.conf && exec nginx -g "daemon off;"' >/dev/null
  docker cp "$tmp/conf.d/." "$nombre:/etc/nginx/conf.d/"
  docker cp "$SNIPPETS" "$nombre:/etc/nginx/snippets"
  docker cp "$tmp/letsencrypt" "$nombre:/etc/letsencrypt"
  docker start "$nombre" >/dev/null

  puerto=""
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    puerto="$(docker port "$nombre" 443/tcp 2>/dev/null || true)"
    puerto="${puerto##*:}"
    if [ -n "$puerto" ] && curl -sk -o /dev/null --max-time 2 \
      --resolve "app.sellpointy.com:${puerto}:127.0.0.1" "https://app.sellpointy.com:${puerto}/"; then
      break
    fi
    puerto=""
    sleep 1
  done
  if [ -z "$puerto" ]; then
    falla "nginx no arrancó con los vhosts del repo:"
    docker logs "$nombre" 2>&1 | tail -n 20
    return
  fi

  # pedir HOST RUTA → deja el código en $codigo y el cuerpo en $cuerpo.
  pedir() {
    local salida
    salida="$(curl -sk --path-as-is --max-time 5 -w '\n%{http_code}' \
      --resolve "$1:${puerto}:127.0.0.1" "https://$1:${puerto}$2" || true)"
    codigo="${salida##*$'\n'}"
    cuerpo="${salida%$'\n'*}"
  }

  for host in app.sellpointy.com sandbox.sellpointy.com; do
    for ruta in /api/Auth/login /api/AUTH/refresh /api/aUtH/forgot-password /api/%41uth/login; do
      pedir "$host" "$ruta"
      if [ "$codigo" != "404" ]; then
        falla "${host}${ruta} respondió ${codigo} (${cuerpo:0:40}); debía ser 404 de nginx"
      fi
      case "$cuerpo" in
        api\ *) falla "${host}${ruta} llegó al API" ;;
      esac
    done

    for ruta in /api/auth/refresh /api/pos/sales; do
      pedir "$host" "$ruta"
      if [ "$codigo" != "200" ] || [ "$cuerpo" != "api ${ruta#/api}" ]; then
        falla "${host}${ruta} no llegó al API como ${ruta#/api} (${codigo}: ${cuerpo:0:40})"
      fi
    done
  done

  # Al final, porque gasta la zona auth_ip (es de las dos, por IP): la ruta bien
  # escrita llega al API y, pasada la ráfaga de 10, nginx corta con 429.
  for host in app.sellpointy.com sandbox.sellpointy.com; do
    pedir "$host" /api/auth/login
    if [ "$codigo" = "200" ] && [ "$cuerpo" != "api /auth/login" ]; then
      falla "${host}/api/auth/login llegó al API como «${cuerpo:0:40}»"
    fi
  done
  hubo429=0
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    pedir app.sellpointy.com /api/auth/login
    if [ "$codigo" = "429" ]; then
      hubo429=1
      break
    fi
  done
  [ "$hubo429" -eq 1 ] || falla "/api/auth/login nunca recibió el 429 de nginx: perdió su límite de ritmo"
}

if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  en_vivo
elif [ "${CI:-}" = "true" ]; then
  falla "en el CI se necesita Docker para probar nginx de verdad"
else
  printf 'auth-case: sin Docker, solo se revisaron los archivos (en el CI se prueba nginx de verdad).\n'
fi

if [ "$fallas" -gt 0 ]; then
  printf '%s falla(s) en las rutas de acceso de nginx.\n' "$fallas"
  exit 1
fi
printf 'auth-case: /api/auth/ conserva su límite y sus variantes con mayúsculas mueren en nginx.\n'
