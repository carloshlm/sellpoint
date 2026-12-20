#!/usr/bin/env bash
# Contenedores endurecidos, sitios PHP separados e imágenes fijadas (F10-SEC2-30).
#
# Por qué existe: si alguien lograra ejecutar código dentro de un contenedor,
# lo que decide el daño es lo que ese contenedor puede hacer. Esta barrera
# cuida tres decisiones que un cambio descuidado del compose deshace sin que
# nada falle a la vista:
#
#   · producción y sandbox: todo servicio corre con `no-new-privileges`, con
#     tope de procesos (`pids_limit`) y sin capacidades de Linux (`cap_drop:
#     ALL`), devolviendo SOLO las que su arranque necesita. La lista de cada
#     servicio está fija aquí: agregar una capacidad, o un servicio nuevo,
#     obliga a pasar por esta prueba. certbot es la única excepción a
#     `cap_drop` (ver su comentario en el compose);
#   · nginx, Postgres y Redis van por digest (`imagen:versión@sha256:…`),
#     certbot por versión exacta, y Dependabot propone las versiones nuevas;
#   · cada sitio PHP corre con su propio usuario y su propio directorio
#     temporal (sin `/tmp` compartido), y `putenv` está deshabilitada.
#
# Lee el compose ya resuelto (`docker compose config --format json`). Sin
# `docker compose` esa parte se salta con aviso, salvo en el CI (CI=true),
# donde falla. Lo de PHP y Dependabot se revisa siempre.
set -euo pipefail

AQUI="$(cd "$(dirname "$0")" && pwd)"
RAIZ="$(cd "$AQUI/../.." && pwd)"
fallas=0

falla() {
  printf 'FALLA: %s\n' "$1"
  fallas=$((fallas + 1))
}

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
: > "$tmp/vacio.env"

# ── Sitios PHP y Dependabot (archivos, sin Docker) ──────────────────────────
while IFS= read -r linea; do
  [ -n "$linea" ] && falla "${linea#FALLA: }"
done < <(python3 -I - "$RAIZ" <<'PY'
import glob, os, re, sys

raiz = sys.argv[1]
fallas = []
pools = sorted(glob.glob(os.path.join(raiz, "infrastructure/php-fpm/pool.d/*.conf")))
dockerfile = open(os.path.join(raiz, "infrastructure/docker/php-fpm.Dockerfile")).read()
usuarios, temporales = {}, {}

for ruta in pools:
    nombre = os.path.basename(ruta)
    valores = {}
    for linea in open(ruta):
        linea = linea.strip()
        if not linea or linea.startswith(";") or "=" not in linea:
            continue
        clave, valor = (parte.strip() for parte in linea.split("=", 1))
        valores[clave] = valor
    if "user" not in valores:
        continue  # 00-global.conf no es un pool
    usuario = valores.get("user")
    if usuario in ("www-data", "root", ""):
        fallas.append(f"{nombre}: el pool corre como {usuario!r}; cada sitio necesita su propio usuario")
    elif usuario in usuarios:
        fallas.append(f"{nombre}: comparte el usuario {usuario!r} con {usuarios[usuario]}")
    else:
        usuarios[usuario] = nombre
    if valores.get("group") in ("www-data", "root", ""):
        fallas.append(f"{nombre}: el grupo principal del pool es {valores.get('group')!r}")
    basedir = [p for p in valores.get("php_admin_value[open_basedir]", "").split(":") if p]
    if not basedir:
        fallas.append(f"{nombre}: sin open_basedir")
    if any(p.rstrip("/") == "/tmp" for p in basedir):
        fallas.append(f"{nombre}: open_basedir incluye /tmp, que es el mismo para todos los sitios")
    temporal = valores.get("php_admin_value[sys_temp_dir]")
    for clave in ("sys_temp_dir", "upload_tmp_dir", "session.save_path"):
        valor = valores.get(f"php_admin_value[{clave}]")
        if not valor:
            fallas.append(f"{nombre}: falta php_admin_value[{clave}] (caería en /tmp)")
        elif valor != temporal:
            fallas.append(f"{nombre}: {clave} no apunta al directorio temporal del pool ({valor})")
    if temporal:
        if temporal not in basedir:
            fallas.append(f"{nombre}: su directorio temporal {temporal} no está en su open_basedir")
        if temporal in temporales:
            fallas.append(f"{nombre}: comparte el directorio temporal con {temporales[temporal]}")
        temporales[temporal] = nombre
        dominio = os.path.basename(temporal.rstrip("/"))
        if not temporal.startswith("/var/lib/php-sites/") or dominio not in dockerfile:
            fallas.append(f"{nombre}: la imagen no crea {temporal}")
    if usuario and usuario not in ("www-data", "root") and f"{usuario}:" not in dockerfile:
        fallas.append(f"{nombre}: la imagen no crea el usuario {usuario}")

if len(usuarios) < 2:
    fallas.append(f"esperaba al menos dos pools con usuario propio y encontré {len(usuarios)}")
if "-m 0700" not in dockerfile:
    fallas.append("php-fpm.Dockerfile: los directorios temporales no se crean con permisos 0700")

endurecido = open(os.path.join(raiz, "infrastructure/php-fpm/conf.d/99-hardening.ini")).read()
m = re.search(r"^disable_functions\s*=\s*(.+)$", endurecido, re.M)
funciones = {f.strip() for f in (m.group(1) if m else "").split(",")}
for funcion in ("exec", "passthru", "shell_exec", "system", "proc_open", "popen", "dl", "pcntl_exec", "putenv"):
    if funcion not in funciones:
        fallas.append(f"99-hardening.ini: {funcion} no está en disable_functions")

dependabot = open(os.path.join(raiz, ".github/dependabot.yml")).read()
bloque = re.search(r'package-ecosystem:\s*"docker-compose"\s*\n\s*directory:\s*"([^"]+)"', dependabot)
if not bloque or bloque.group(1) != "/infrastructure":
    fallas.append("dependabot.yml: no revisa las imágenes de los compose de /infrastructure")

for f in fallas:
    print("FALLA: " + f)
PY
)

# ── Compose resuelto (necesita docker compose) ──────────────────────────────
if ! docker compose version >/dev/null 2>&1; then
  if [ "${CI:-}" = "true" ]; then
    echo "FALLA: el CI no tiene docker compose para revisar los contenedores"
    exit 1
  fi
  echo "compose-hardening: sin docker compose, se omite la parte de contenedores (en el CI es obligatoria)"
else
  resuelto() {
    local archivo="$1" copia
    copia="$tmp/$(basename "$archivo")"
    python3 -I - "$archivo" "$copia" "$tmp/vacio.env" <<'PY'
import sys
origen, destino, vacio = sys.argv[1:4]
texto = open(origen).read()
for ruta in ("/opt/sellpoint/.env", "/opt/sellpoint-sandbox/.env"):
    texto = texto.replace(ruta, vacio)
open(destino, "w").write(texto)
PY
    env -u REDIS_PASSWORD IMAGE_TAG=prueba REDIS_PASSWORD=clave-de-prueba \
      docker compose -f "$copia" --project-directory "$tmp" --profile '*' config --format json
  }

  revisa() {
    python3 -I - "$1" "$2" <<'PY'
import json, re, sys

compose = json.load(open(sys.argv[1]))
ambiente = sys.argv[2]
servicios = compose.get("services", {})

POSTGRES = {"CHOWN", "DAC_OVERRIDE", "FOWNER", "SETUID", "SETGID"}
REDIS = {"CHOWN", "DAC_READ_SEARCH", "SETUID", "SETGID"}
# Lo que cada servicio puede pedir de vuelta tras `cap_drop: ALL`. None =
# conserva sus capacidades (certbot). Cada lista se probó arrancando la
# imagen con solo esas capacidades y, en php-fpm, también recargándolo.
CAPACIDADES = {
    "produccion": {
        "nginx-edge": {"CHOWN", "SETUID", "SETGID", "NET_BIND_SERVICE"},
        "web": set(),
        "api": set(),
        "postgres": POSTGRES,
        "redis": REDIS,
        "php-fpm": {"SETUID", "SETGID", "KILL"},
        "migrate": set(),
        "certbot": None,
    },
    "sandbox": {
        "sandbox-web": set(),
        "sandbox-api": set(),
        "postgres": POSTGRES,
        "redis": REDIS,
        "migrate": set(),
    },
}[ambiente]
PROPIAS = ("ghcr.io/carloshlm/", "sellpoint-php-fpm:")
DIGEST = re.compile(r"^[^@\s]+:[^@\s]+@sha256:[0-9a-f]{64}$")
# certbot va por versión exacta sin digest: nunca tiene un contenedor vivo y,
# con solo digest, el `docker image prune` del despliegue se la podría llevar.
VERSION_EXACTA = re.compile(r"^certbot/certbot:v\d+\.\d+\.\d+$")

def normaliza(lista):
    return {str(c).upper().removeprefix("CAP_") for c in (lista or [])}

fallas = []
for nombre, servicio in sorted(servicios.items()):
    if nombre not in CAPACIDADES:
        fallas.append(f"{ambiente}: el servicio {nombre} es nuevo; agrega sus capacidades a compose-hardening.test.sh")
        continue
    opciones = servicio.get("security_opt") or []
    if "no-new-privileges:true" not in opciones:
        fallas.append(f"{ambiente}: {nombre} corre sin no-new-privileges")
    if any(o.replace("=", ":").endswith(":unconfined") for o in opciones):
        fallas.append(f"{ambiente}: {nombre} apaga seccomp o AppArmor ({opciones})")
    if servicio.get("privileged"):
        fallas.append(f"{ambiente}: {nombre} corre como privileged")
    tope = servicio.get("pids_limit")
    if not isinstance(tope, int) or tope <= 0:
        fallas.append(f"{ambiente}: {nombre} no tiene tope de procesos (pids_limit)")
    esperadas = CAPACIDADES[nombre]
    if esperadas is not None:
        if normaliza(servicio.get("cap_drop")) != {"ALL"}:
            fallas.append(f"{ambiente}: {nombre} conserva las capacidades por omisión (falta cap_drop: [ALL])")
            continue
        sobran = normaliza(servicio.get("cap_add")) - esperadas
        faltan = esperadas - normaliza(servicio.get("cap_add"))
        if sobran:
            fallas.append(f"{ambiente}: {nombre} pide capacidades de más: {sorted(sobran)}")
        if faltan:
            fallas.append(f"{ambiente}: {nombre} necesita {sorted(faltan)} para arrancar o manejar sus procesos (se probó en local)")
    imagen = servicio.get("image", "")
    if nombre == "certbot":
        if not VERSION_EXACTA.match(imagen):
            fallas.append(f"{ambiente}: certbot usa la imagen {imagen!r}; va por versión exacta (vX.Y.Z)")
    elif not imagen.startswith(PROPIAS) and not DIGEST.match(imagen):
        fallas.append(f"{ambiente}: {nombre} usa la imagen {imagen!r} sin versión fija por digest")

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
  done
fi

if [ "$fallas" -gt 0 ]; then
  printf 'compose-hardening: %s falla(s)\n' "$fallas"
  exit 1
fi
echo "compose-hardening: contenedores endurecidos, sitios PHP separados e imágenes fijadas."
