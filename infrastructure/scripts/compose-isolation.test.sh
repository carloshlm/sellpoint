#!/usr/bin/env bash
# Los sitios PHP viven en su propia red y Redis pide contraseña (F10-SEC2-06).
#
# Por qué existe: php-fpm corre código de terceros sin pruebas. Si comparte red
# con Redis, Postgres y el API, quien logre ejecutar PHP en un sitio vecino le
# habla directo a Redis (permisos del plan, contadores de intentos, sesiones
# revocadas) y a Postgres. Esta barrera cuida las decisiones del compose:
#
#   · producción: php-fpm está SOLO en la red `sites`; nginx-edge también está
#     en ella (es quien le pasa las peticiones); ni Redis, ni Postgres, ni el
#     API, ni el web, ni migrate están en `sites`;
#   · producción y sandbox: Redis arranca con `--requirepass`, su healthcheck se
#     autentica y la contraseña sale de REDIS_PASSWORD;
#   · sin REDIS_PASSWORD en el .env el compose no arranca (falla claro en vez de
#     levantar un Redis abierto).
#
# Lee el compose ya resuelto (`docker compose config --format json`), así que
# no depende de cómo esté escrito el YAML. Sin `docker compose` se salta con
# aviso, salvo en el CI (CI=true), donde falla.
set -euo pipefail

AQUI="$(cd "$(dirname "$0")" && pwd)"
RAIZ="$(cd "$AQUI/../.." && pwd)"
fallas=0

falla() {
  printf 'FALLA: %s\n' "$1"
  fallas=$((fallas + 1))
}

if ! docker compose version >/dev/null 2>&1; then
  if [ "${CI:-}" = "true" ]; then
    echo "FALLA: el CI no tiene docker compose para revisar el aislamiento"
    exit 1
  fi
  echo "compose-isolation: sin docker compose, se omite (en el CI es obligatorio)"
  exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
: > "$tmp/vacio.env"

# resuelto ARCHIVO [CON_CONTRASEÑA] → el compose resuelto en JSON. Copia el
# compose a un directorio temporal con el env_file del servidor apuntando a un
# archivo vacío (en el repo no existe /opt/sellpoint/.env).
resuelto() {
  local archivo="$1" con_clave="${2:-si}" copia
  copia="$tmp/$(basename "$archivo")"
  python3 -I - "$archivo" "$copia" "$tmp/vacio.env" <<'PY'
import sys
origen, destino, vacio = sys.argv[1:4]
texto = open(origen).read()
for ruta in ("/opt/sellpoint/.env", "/opt/sellpoint-sandbox/.env"):
    texto = texto.replace(ruta, vacio)
open(destino, "w").write(texto)
PY
  if [ "$con_clave" = "si" ]; then
    env -u REDIS_PASSWORD IMAGE_TAG=prueba REDIS_PASSWORD=clave-de-prueba \
      docker compose -f "$copia" --project-directory "$tmp" config --format json
  else
    env -u REDIS_PASSWORD IMAGE_TAG=prueba \
      docker compose -f "$copia" --project-directory "$tmp" config --format json
  fi
}

# revisa JSON AMBIENTE → imprime una línea «FALLA: …» por cada regla rota.
revisa() {
  python3 -I - "$1" "$2" <<'PY'
import json, sys

compose = json.load(open(sys.argv[1]))
ambiente = sys.argv[2]
servicios = compose.get("services", {})
fallas = []

def redes(nombre):
    return set((servicios.get(nombre, {}).get("networks") or {}).keys())

redis = servicios.get("redis")
if redis is None:
    fallas.append(f"{ambiente}: no encuentro el servicio redis")
else:
    comando = redis.get("command") or []
    if isinstance(comando, str):
        comando = comando.split()
    if "--requirepass" not in comando:
        fallas.append(f"{ambiente}: redis arranca sin --requirepass")
    else:
        valor = comando[comando.index("--requirepass") + 1] if comando.index("--requirepass") + 1 < len(comando) else ""
        if valor != "clave-de-prueba":
            fallas.append(f"{ambiente}: la contraseña de redis no sale de REDIS_PASSWORD")
    if (redis.get("environment") or {}).get("REDIS_PASSWORD") != "clave-de-prueba":
        fallas.append(f"{ambiente}: redis no recibe REDIS_PASSWORD (lo usan su healthcheck y los scripts)")
    prueba = " ".join((redis.get("healthcheck") or {}).get("test") or [])
    if "REDISCLI_AUTH" not in prueba or "PONG" not in prueba:
        fallas.append(f"{ambiente}: el healthcheck de redis no se autentica o no espera PONG")

if ambiente == "produccion":
    if redes("php-fpm") != {"sites"}:
        fallas.append(f"produccion: php-fpm debe estar SOLO en la red sites (está en {sorted(redes('php-fpm'))})")
    if "sites" not in redes("nginx-edge"):
        fallas.append("produccion: nginx-edge no está en la red sites: no podría pasarle las peticiones a php-fpm")
    for nombre in ("redis", "postgres", "api", "web", "migrate"):
        if nombre in servicios and "sites" in redes(nombre):
            fallas.append(f"produccion: {nombre} está en la red sites, al alcance de php-fpm")
else:
    if "php-fpm" in servicios:
        fallas.append("sandbox: no debe tener php-fpm propio")

for f in fallas:
    print("FALLA: " + f)
PY
}

for par in "produccion:infrastructure/docker-compose.prod.yml" "sandbox:infrastructure/docker-compose.sandbox.yml"; do
  ambiente="${par%%:*}"
  archivo="$RAIZ/${par#*:}"
  if ! resuelto "$archivo" > "$tmp/${ambiente}.json" 2> "$tmp/${ambiente}.err"; then
    falla "${ambiente}: docker compose config no pudo resolver el compose: $(tail -n 3 "$tmp/${ambiente}.err")"
    continue
  fi
  while IFS= read -r linea; do
    [ -n "$linea" ] && falla "${linea#FALLA: }"
  done < <(revisa "$tmp/${ambiente}.json" "$ambiente")

  if resuelto "$archivo" no > /dev/null 2>&1; then
    falla "${ambiente}: sin REDIS_PASSWORD el compose arranca igual (debe fallar en vez de levantar un Redis abierto)"
  fi
done

if [ "$fallas" -gt 0 ]; then
  printf 'compose-isolation: %s falla(s)\n' "$fallas"
  exit 1
fi
echo "compose-isolation: PHP sigue en su propia red y Redis pide contraseña."
