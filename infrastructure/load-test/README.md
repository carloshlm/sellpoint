# Prueba de carga: cuántos cajeros cobran a la vez

Mide cuántos cajeros pueden cobrar al mismo tiempo antes de que una venta tarde
más de un segundo (p95) o empiece a fallar, y qué se rompe primero: el
procesador, Postgres, la memoria del API o el PDF del ticket. El entorno copia
los límites de `infrastructure/docker-compose.prod.yml` y corre igual en la Mac
(para preparar la prueba y encontrar los cuellos de botella) y en un servidor
temporal de Vultr igual al de producción (para el número real).

> **Las cifras de la Mac salen infladas.** Su procesador es más rápido que un
> vCPU de Vultr. El número que vale para producción es el de Vultr; para
> estimar la diferencia está el [cálculo de referencia de CPU](#cálculo-de-referencia-de-cpu).

## Camino rápido (Mac)

Todo desde `infrastructure/load-test/`. Necesitas Colima, el CLI de Docker con
compose, Node 22, k6 (`brew install k6`), openssl y rsync.

```bash
# 1. Una máquina virtual APARTE, del tamaño del VPS: 1 procesador y 2 GB.
#    --activate=false: no cambia el contexto de Docker de las otras sesiones.
colima start loadtest --cpu 1 --memory 2 --activate=false
export DOCKER_HOST=unix://$HOME/.colima/loadtest/docker.sock

# 2. Las imágenes, construidas aquí para arm64 desde el Dockerfile de producción.
scripts/build-images.sh

# 3. El .env de la prueba (contraseñas y llaves JWT nuevas) y el entorno arriba.
scripts/prepare-env.sh
scripts/up.sh

# 4. Los datos: 50 negocios ficticios (unos 2-3 minutos).
SEED_HISTORY_SALES=150 node seed.mjs

# 5. Humo: 2 cajeros, 1 minuto. Debe salir con 0 % de errores.
STEPS=2 STEP_DURATION=1m WARMUP_S=10 node run-steps.mjs

# 6. La prueba por escalones (de 5 cajeros hasta que algo se rompa).
node run-steps.mjs

# 7. Al terminar: detener la máquina (no se borra; las imágenes y la base se quedan).
colima stop loadtest
```

Todo lo generado (`.env`, `tenants.json`, resultados) va a `.work/`, que git
ignora. Para mandarlo a otro lado: `LOADTEST_WORK_DIR=/ruta`.

## Qué hace cada pieza

| Archivo | Qué hace |
|---|---|
| `docker-compose.yml` | API, Postgres 16 y Redis con los límites de producción. Todo por variables. |
| `scripts/build-images.sh` | Construye `sellpoint-api:loadtest` y `sellpoint-migrate:loadtest` desde `infrastructure/docker/api.Dockerfile`. |
| `scripts/prepare-env.sh` | Escribe `.work/.env` con contraseñas al azar y un par de llaves JWT nuevas. |
| `scripts/up.sh` | Levanta en el orden de un deploy: base, migraciones, contraseña del rol `sellpoint_app`, API. |
| `seed.mjs` | Crea los negocios por el API y escribe `.work/tenants.json`, lo que lee k6. |
| `scenario.js` | El escenario de k6: el ciclo del cajero durante un escalón. |
| `run-steps.mjs` | Corre los escalones con el monitor encendido y se detiene en el primero que rompe. |
| `monitor.mjs` | Cada 2.5 s: CPU de la máquina y de cada contenedor, memoria, conexiones de Postgres, `/health`, reinicios y OOM. |
| `cost.mjs` | Cuánto CPU gasta cada petición, en el API y en Postgres (del `cpu.stat` de cada contenedor). |
| `export-probe.mjs` | Si una descarga frena a las cajas: cuánto tarda la búsqueda de un cajero mientras la dueña baja un Excel (o lo que diga `EXPORT_PATH`), contra la misma búsqueda sin descarga. |
| `report/build-report.mjs` | Arma un reporte en PDF (con sus gráficas) a partir de un `.md` y un JSON de datos. |
| `cpu-bench.mjs` | El cálculo de referencia de CPU, para comparar la Mac con Vultr. |
| `lib.mjs` | Lo común: el `.env`, `docker compose` y `psql` dentro del contenedor. |

## Qué se mide

**El ciclo del cajero.** Cada cajero simulado repite, cada 20 a 30 segundos (al
azar, de inicio a inicio):

1. busca un producto por código de barras (`GET /pos/lookup?q=…`);
2. cobra la venta (`POST /pos/sales`, con su `Idempotency-Key`);
3. imprime su ticket (`GET /pos/sales/:id/ticket?width=80mm`, el PDF).

Más o menos una de cada cinco vueltas, además, abre el **panel** o el
**historial** (`GET /pos/sales?page=1&pageSize=20`). El panel es el que pide la
pantalla según quién entra: la dueña (con `reports:read`) pide a la vez los seis
datos del tablero y las caducidades; un cajero, su turno y su arqueo.

**Quién vende.** Los VU se reparten primero uno por negocio, alternando dueñas y
cajeros; con 50 negocios hay 125 personas (50 dueñas y 75 cajeros). Con más VU
que personas, una persona tiene dos terminales sobre el mismo turno.

**El corte.** Un escalón rompe si el p95 de la venta pasa de 1 s, si más del 1 %
de las peticiones falla, o si un contenedor se reinicia o se queda sin memoria.
`run-steps.mjs` se detiene ahí (`BROKEN_STEPS_MAX=2` para correr uno más pasado el
corte; `KEEP_GOING=1` para seguir hasta el último y ver cómo se degrada).

**La ventana.** Cada escalón dura `STEP_DURATION` (3 min). Los primeros
`WARMUP_S` (30 s), mientras los cajeros van llegando, no cuentan; el inicio de
sesión de todos (en `setup`) tampoco.

### Los datos

`seed.mjs` crea por el API, por los mismos caminos que la app: el registro, el
asistente de alta, la importación del catálogo (un archivo CSV), una entrada de
inventario confirmada, la invitación de cada cajero y la apertura de cada turno.

| Qué | Cuánto |
|---|---|
| Negocios | 50, en su prueba gratis de Plus (la que trae todo negocio nuevo, 14 días) |
| Productos | de 300 a 500 por negocio, con código de barras EAN-13 ficticio (`75099…`) y precio |
| Existencias | 5,000 de cada producto en la sucursal |
| Equipo | la dueña y 1 o 2 cajeros (alternando), cada quien con su turno abierto |
| Ventas previas | `SEED_HISTORY_SALES` por negocio (0 por omisión; la corrida de la Mac usó 150) |

El único paso que no pasa por el API es **el buzón**: el API manda los enlaces
de verificación y de invitación por correo (y aquí ningún correo sale) y guarda
solo el hash del token. La siembra cambia ese hash por el de un token que conoce
y lo canjea por el API, que aplica sus reglas de siempre.

Si la siembra se interrumpe, se vuelve a correr: los negocios que ya están en
`tenants.json` se saltan. Para empezar de cero: `docker compose … down -v` (ver
[Limpieza](#limpieza)), `scripts/up.sh` y borrar `tenants.json`.

## Cómo leer los resultados

`run-steps.mjs` imprime una línea por escalón y al final la tabla. En el
directorio de resultados (`.work/results/<fecha>/`) quedan:

| Archivo | Qué trae |
|---|---|
| `results.md` | La tabla por escalón y el veredicto (último escalón sano, primero que rompe). |
| `results.json` | Lo mismo, completo, con los errores por petición y el panel de dueña y de cajero por separado. |
| `step-NNN.log` | La salida de k6 de ese escalón, con su resumen y los primeros errores de cada VU. |
| `step-NNN.json` | El resumen de k6 en JSON (`--summary-export`). |
| `samples.jsonl` | Las muestras del monitor (una por línea). |
| `events.jsonl` | Los `oom`, `die` y `restart` que reportó Docker. |

**Las columnas, y qué delatan:**

| Columna | Si sube, apunta a |
|---|---|
| Ventas/min | Cuántas ventas se cobraron de verdad. Si se queda por debajo de lo ofrecido (2.4 por cajero y minuto), el servidor ya no da abasto. |
| p50 / p95 por petición | Cuál se pone lenta primero. Si todas suben juntas, es el procesador (todo hace fila); si solo una, es lo suyo (el PDF en el ticket, las consultas en el panel). |
| CPU máquina | Todo el procesador de la máquina (con 2 vCPU, 100 % son los dos). Cerca de 100 % = procesador saturado. |
| CPU api / pg | De `docker stats`: 100 % es UN procesador. Con 2 vCPU el API puede pasar de 100 % (GC e hilos de libuv), pero su hilo principal no pasa de un procesador. |
| Mem api máx | Contra 512 MB. Cerca del tope, el siguiente paso es un OOM. |
| Conexiones pg (API / activas) | El pool del API llega a 20. Con las 20 activas, las peticiones esperan conexión. |
| /health p95 | Un `SELECT 1` y un `PING`. Si sube con la carga, el event loop del API está ocupado (procesador) o el pool está lleno. |
| Reinicios/OOM | Cualquier cosa distinta de «no» rompe el escalón. |

Las consultas de más de 500 ms quedan en el log de Postgres
(`docker compose … logs postgres | grep duration`).

## Los resultados

Los resultados de cada corrida **no se guardan en este repo**, que es público: dicen cuánto
aguanta el servidor de producción y qué peticiones son caras. Se guardan fuera de git. Lo que
genera la prueba (`.work/`) ya está en el `.gitignore`.

El reporte en PDF se arma con `report/build-report.mjs` a partir de un `.md` y un JSON de datos
(el uso, en su encabezado).

## En Vultr (T2)

El servidor temporal es una instalación nueva del mismo plan (`vhp-1c-2gb`),
nunca una foto del real. Así se corrió el 2026-11-28, con dos máquinas en la
misma VPC: **el servidor** (el que se mide: solo Docker y el entorno) y **la de
cajeros** (2 vCPU: construye las imágenes y corre k6, la siembra y el monitor).

En las dos, Ubuntu trae lo necesario: `apt-get install docker.io
docker-compose-v2` (y en la de cajeros, además, `docker-buildx nodejs`); k6 sale
del binario de su release en GitHub.

```bash
# En la de cajeros, con una copia del repo SIN secretos (lo que copia
# build-images.sh: sin apps/api/keys, sin .env, sin tmp/ ni node_modules).
cd infrastructure/load-test
DOCKER_BUILDKIT=1 scripts/build-images.sh  # amd64; con buildx, más rápido

# Una llave temporal de la de cajeros al servidor, solo desde la VPC
# (from="<ip privada de cajeros>" en el authorized_keys del servidor), y un
# túnel al socket de Docker del servidor: los `docker` de la siembra, del
# monitor y de run-steps corren AQUÍ y le hablan al daemon del servidor.
ssh -N -i ~/.ssh/loadtest_vpc -o StreamLocalBindUnlink=yes \
  -L /run/docker-servidor.sock:/var/run/docker.sock root@<ip privada del servidor> &

# Las imágenes, del Docker local al del servidor, por la VPC.
docker save sellpoint-api:loadtest sellpoint-migrate:loadtest |
  DOCKER_HOST=unix:///run/docker-servidor.sock docker load

# De aquí en adelante, todo `docker` es el del servidor.
export DOCKER_HOST=unix:///run/docker-servidor.sock
scripts/prepare-env.sh
# El puerto del API en la IP PRIVADA del servidor (nunca la pública).
sed -i 's/^API_BIND=.*/API_BIND=<ip privada del servidor>/' .work/.env
scripts/up.sh                                # por el túnel: el entorno queda en el servidor
export API_URL=http://<ip privada del servidor>:3900
SEED_HISTORY_SALES=150 node seed.mjs
node cost.mjs                                # CPU por petición, sin carga encima
node run-steps.mjs
```

Y el cálculo de referencia, en el servidor mismo (copiando `cpu-bench.mjs`):

```bash
docker run --rm --cpus 1 --entrypoint node -v "$PWD:/bench:ro" sellpoint-api:loadtest /bench/cpu-bench.mjs
```

**Por qué el túnel y no `DOCKER_HOST=ssh://`.** `run-steps.mjs`, `monitor.mjs`,
`cost.mjs` y la siembra llaman a `docker` (estadísticas, `psql`, `cpu.stat`).
Con `ssh://`, cada llamada abre una sesión que arranca un `docker system
dial-stdio` en el servidor, y correr el monitor en el servidor arranca allá el
CLI de Docker y el de compose cada 2.5 s: en una máquina de 1 vCPU, eso le roba
procesador al API que se mide. Con el túnel, los CLI corren en la de cajeros y
el servidor solo atiende al daemon, como en la Mac (donde el CLI corría en
macOS y el daemon en la VM de Colima). k6 en el mismo servidor también le
robaría procesador al API: por eso va en otra máquina.

Para medir 2 vCPU / 4 GB: el mismo procedimiento en el plan de 2 vCPU, sin
cambiar los límites de los contenedores. En la Mac:
`colima stop loadtest && colima start loadtest --cpu 2 --memory 4 --activate=false`.
En Vultr se invirtieron los papeles: el entorno en la máquina de 2 vCPU (con
una copia del volumen de Postgres ya medido) y k6 en la de 1 vCPU, con el
Docker de la de 2 vCPU por un túnel inverso (`ssh -R`).

## Variables

Van en `.work/.env` (o en el entorno). Por omisión, los valores de producción.

| Variable | Por omisión | Qué es |
|---|---|---|
| `API_MEM_LIMIT` | `512M` | Tope de memoria del API (sin swap) |
| `API_NODE_OPTIONS` | `--max-old-space-size=256` | El heap del API |
| `DATABASE_POOL_MAX` | `20` | Conexiones del pool del API |
| `PG_MEM_LIMIT` | `320M` | Tope de memoria de Postgres |
| `PG_SHARED_BUFFERS` | `128MB` | `shared_buffers` |
| `PG_EFFECTIVE_CACHE_SIZE` | `512MB` | `effective_cache_size` |
| `PG_WORK_MEM` | `4MB` | `work_mem` |
| `PG_MAX_CONNECTIONS` | `50` | `max_connections` |
| `PG_LOG_MIN_DURATION_MS` | `-1` (el `.env` generado: `500`) | Anota las consultas más lentas que esto |
| `REDIS_MEM_LIMIT` / `REDIS_MAXMEMORY` | `96M` / `64mb` | Topes de Redis |
| `THROTTLE_GLOBAL_LIMIT` | `300` | Peticiones por minuto y por IP |
| `API_PORT` / `API_BIND` | `3900` / `127.0.0.1` | Dónde escucha el API |

Del escenario y los escalones (`run-steps.mjs` las pasa a k6):

| Variable | Por omisión | Qué es |
|---|---|---|
| `STEPS` | `5,10,20,40,60,80,100,130,160,200,250,300` | Los escalones |
| `STEP_DURATION` / `WARMUP_S` | `3m` / `30` | Duración y calentamiento de cada uno |
| `PERIOD_MIN_S` / `PERIOD_MAX_S` | `20` / `30` | La pausa entre ventas de un cajero |
| `EXTRA_EVERY` | `5` | Una de cada N vueltas abre el panel o el historial |
| `ITEMS_PER_SALE` | `1` | Productos por venta: `1`, o un rango como `1-3` |
| `TICKET_WIDTH` | `80mm` | El ancho del ticket |
| `SALE_P95_LIMIT_MS` / `ERROR_RATE_LIMIT` | `1000` / `0.01` | El corte |

De `cost.mjs`: `COST_REQUESTS` (200), `COST_SET` (`cashier`, el ciclo del cajero, o
`reports`, las pantallas de Reportes y sus Excel), `COST_ONLY` (solo los tipos de la lista, por
ejemplo `lookup,sale`) y `DATA_FILE` (el `tenants.json` de la siembra).

De `export-probe.mjs`: `EXPORT_PATH` (el Excel de ventas del mes en curso), `EXPORT_ROUNDS` (3
descargas seguidas), `LOOKUP_EVERY_MS` (100), `BASELINE_S` (6 s de búsquedas sin descarga) y
`DATA_FILE`.

Y de la siembra: `SEED_TENANTS` (50), `SEED_PRODUCTS_MIN`/`MAX` (300/500),
`SEED_CASHIERS_MAX` (2), `SEED_STOCK` (5000), `SEED_HISTORY_SALES` (0),
`SEED_CONCURRENCY` (3), `SEED_PASSWORD`.

## En qué se distingue del servidor real

| Diferencia | Efecto en las cifras |
|---|---|
| **El procesador.** La Mac es más rápida que un vCPU de Vultr. | Infladas. Ver el cálculo de referencia. |
| **Sin nginx-edge, web ni php-fpm.** k6 le habla directo al API. | Infladas un poco: en producción nginx (TLS incluido) y los sitios PHP comparten el procesador. |
| **Sin el sandbox.** En producción el sandbox vive en la misma máquina (otro API, otra base, otro Redis). | Infladas: en el VPS queda menos memoria y procesador para producción. |
| **Sin internet de por medio.** Latencia de red casi cero. | Los tiempos son los del servidor; el cajero real suma su conexión. |
| **El token dura 8 horas** (`JWT_ACCESS_TTL_MIN=480`, producción 15 min) y k6 no renueva la sesión. | Despreciable: una renovación por usuario cada 15 minutos. |
| **Los límites de `/auth/*` subidos.** La siembra y cada escalón inician sesión con todos. | Ninguno: el ciclo del cajero no pasa por `/auth/*`. El límite global (300/min por IP) queda igual y cada negocio llega con su propia IP. |
| **Sin correos.** `api.resend.com` apunta al propio contenedor. | Ninguno: el ciclo del cajero no manda correos. |
| **Sin Sentry y sin los barridos nocturnos.** | Ninguno en el ciclo (Sentry solo captura errores). |
| **Base joven.** Negocios con días de ventas, no meses. | Panel e historial más rápidos que con meses de datos. |
| **El monitor corre en la misma máquina.** `docker stats` y `psql` cada 2.5 s. | Le quitan un poco de procesador al API. En Vultr, aun con el CLI en la otra máquina, el `docker exec` (runc) y el `psql` corren en el servidor: a 2.5 s ocupaban ~10 % del vCPU, y por eso allá se usó `INTERVAL_MS=5000` (~5 %). El ~5 % de «CPU redis», igual con 5 que con 115 cajeros, es casi todo ese `docker exec` (lo que se ejecuta con `exec` se cuenta en el contenedor), no Redis. |
| **En la Mac, Colima reenvía el puerto por SSH.** | Medido: ~9 % de un procesador a 2,700 peticiones/s; a la carga de la prueba (decenas por segundo), despreciable. |

## Cálculo de referencia de CPU

Un trabajo fijo, de un solo hilo, parecido a lo que hace el API (ordenar, JSON,
cadenas, un ciclo de JavaScript puro, SHA-256). Se corre dentro de un contenedor
con la imagen del API, para medir la misma versión de Node y el procesador de la
máquina virtual:

```bash
docker run --rm --cpus 1 --entrypoint node -v "$PWD:/bench:ro" sellpoint-api:loadtest /bench/cpu-bench.mjs
```

Imprime los milisegundos de cada parte y el `total` (menos es mejor). La razón
`total en Vultr / total en la Mac` estima cuánto más lento es el servidor para
el trabajo del API: si da 2, el techo de la Mac se divide, más o menos, entre
dos. Es una estimación: Postgres y el disco no escalan igual.

**Ojo:** en la primera medición este cálculo se quedó corto para el API (el ciclo real del
cajero salió bastante más caro de lo que decía). Para estimar el techo de otra máquina vale más
`cost.mjs`, que mide el CPU de cada petición.

## Limpieza

```bash
P="docker compose -p sellpoint-loadtest --env-file .work/.env -f docker-compose.yml"
$P down          # detiene y borra los contenedores; la base (volúmenes) se queda
$P down -v       # también borra la base y Redis
docker image rm sellpoint-api:loadtest sellpoint-migrate:loadtest
colima stop loadtest     # en la Mac; `colima delete loadtest` la borra entera
```
