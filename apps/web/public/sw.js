/**
 * F4-PWA-01 — el service worker.
 *
 * ── La regla que lo gobierna: el API NUNCA se cachea ────────────────────
 *
 * Es la decisión entera de este archivo. Un service worker que sirve una
 * respuesta guardada de `/pos/lookup` mostraría el stock de hace una hora, y
 * el cajero vendería mercancía que ya no está. **Vender sin poder validar
 * stock es regalar inventario** — por eso, offline, las llamadas al API FALLAN
 * y la pantalla lo dice, en vez de mentir con datos viejos.
 *
 * Lo que sí se cachea es el CASCARÓN: el HTML, el JavaScript, el CSS y las
 * fuentes. Con eso la app abre sin red y puede explicar qué no puede hacer, en
 * lugar de mostrar el dinosaurio del navegador.
 *
 * ── Por qué a mano y no con `vite-plugin-pwa` ───────────────────────────
 *
 * El plugin precachea la lista de archivos que produce el build, con sus
 * hashes. Eso hace falta cuando se quiere que TODO esté disponible offline
 * desde el primer arranque. Acá no: lo que importa es que la app abra, y para
 * eso alcanza con guardar lo que el usuario ya visitó. A cambio, este archivo
 * se lee entero en dos minutos y no agrega una dependencia que hay que
 * mantener al día con el bundler.
 */

/**
 * Sube cuando cambie la estrategia. Al cambiar, el `activate` borra las
 * versiones viejas: sin eso, cada despliegue dejaría un caché huérfano
 * ocupando espacio en el dispositivo para siempre.
 *
 * **v5 (2026-12-24): la app abre sin red en cualquier pantalla
 * (F10-OFFLINE-04).** La v4 solo atendía la navegación a «/», y ese HTML se
 * guardaba una vez, al instalarse: tras un despliegue apuntaba a archivos que
 * ya no estaban y sin red salía una pantalla en blanco. Subir la versión tira
 * ese HTML viejo.
 *
 * **v4 (2026-09-18): la marca cambió de color (F11-SITE-BASE-07).** El mismo
 * caso que la v3, y por eso vale repetirlo: `/favicon-32.png` pasó de negro a
 * azul conservando su nombre, así que sin subir la versión los equipos ya
 * instalados seguirían pintando el icono negro en su pestaña.
 *
 * **v3 (2026-09-06): el favicon cambió de dibujo sin cambiar de nombre.**
 * `/favicon-32.png` vive en el SHELL, así que un equipo con la caché v2 seguiría
 * pintando el icono viejo en su pestaña para siempre. Subir la versión es lo
 * único que la purga.
 *
 * **v2 (2026-08-23) no es cosmética: PURGA las cachés envenenadas.** La v1
 * guardó respuestas de `/api/pos/lookup`, `/api/pos/session` y `/api/me` en
 * los dispositivos que ya abrieron la app. Sin subir la versión, esos equipos
 * seguirían sirviendo stock viejo aunque el código nuevo ya no cachee nada
 * del API.
 */
const CACHE = "sellpoint-shell-v5";

/**
 * Lo que acompaña a la app y no cambia con cada versión. El «/» no está aquí a
 * propósito: se guarda junto con sus archivos (`saveShell`) o no se guarda.
 */
const SHELL = ["/manifest.webmanifest", "/favicon-32.png"];

/**
 * Un archivo se busca por su dirección y nada más. El worker lo guarda
 * pidiéndolo él, sin `Origin`, y la página lo pide con `crossorigin`: si el
 * servidor contesta `Vary: Origin`, sin esto el archivo está guardado y no
 * aparece, y sin red la pantalla sale en blanco.
 */
const BY_URL = { ignoreVary: true };

/** La lista BLANCA de lo que se guarda. Ver el manejador de `fetch`. */
function isShellFile(pathname) {
  return (
    // Los assets de Vite llevan hash: su URL cambia cuando cambia el
    // contenido, así que cachearlos no puede servir código viejo.
    pathname.startsWith("/assets/") ||
    SHELL.includes(pathname) ||
    /\.(?:css|js|woff2?|ttf|svg|png|ico|webmanifest)$/.test(pathname)
  );
}

/** Los programas y estilos que un documento pide para arrancar. */
function documentFiles(html) {
  const tags = html.match(/<script\b[^>]*>|<link\b[^>]*rel="stylesheet"[^>]*>/g) ?? [];
  return tags
    .map((tag) => /\b(?:src|href)="(\/[^"]+)"/.exec(tag)?.[1])
    .filter((path) => path !== undefined && isShellFile(path));
}

/**
 * Lo que un archivo de Vite importa sí o sí al cargar: `from"./x.js"` e
 * `import"./x.js"`. Lo que se pide después, al entrar a una pantalla, lleva
 * paréntesis —`import("./x.js")`— y no cuenta.
 */
function staticImports(code, path) {
  return [...code.matchAll(/\b(?:from|import)\s*"(\.{1,2}\/[^"]+\.js)"/g)].map(
    ([, relative]) => new URL(relative, self.location.origin + path).pathname,
  );
}

/**
 * Guarda el HTML de la app JUNTO con todo lo que pide para arrancar, para que
 * sin red abra la última versión que la persona usó con red.
 *
 * Primero se baja todo y al final se escribe, con el HTML de último: si algo no
 * bajó, se queda la versión anterior completa. Un HTML con un solo archivo
 * faltante es una pantalla en blanco.
 */
async function saveShell(response) {
  const isHtml = (response.headers.get("content-type") ?? "").includes("text/html");
  if (!response.ok || response.redirected || !isHtml) {
    return;
  }
  const page = response.clone();
  const html = await response.text();
  // Un aviso de mantenimiento también es HTML y contesta 200.
  if (!html.includes('id="root"')) {
    return;
  }
  const cache = await caches.open(CACHE);
  const saved = await cache.match("/", BY_URL);
  if (saved !== undefined && (await saved.text()) === html) {
    return;
  }

  const downloaded = new Map();
  const download = async (path, required) => {
    if (downloaded.has(path)) {
      return;
    }
    downloaded.set(path, null);
    // Con hash en el nombre, lo guardado sirve tal cual. Sin hash
    // (`/zod-jitless.js`) hay que preguntar: pudo cambiar con la versión.
    const previous = path.startsWith("/assets/") ? await cache.match(path, BY_URL) : undefined;
    const file = previous ?? (await fetch(path, { cache: "no-cache" }));
    if (!file.ok) {
      // Un import que no existe es texto que solo lo parecía. Lo que pide el
      // documento, en cambio, tiene que estar.
      if (required) {
        throw new Error(`${path}: ${file.status}`);
      }
      return;
    }
    if (previous === undefined) {
      downloaded.set(path, file.clone());
    }
    if (path.endsWith(".js")) {
      const imports = staticImports(await file.text(), path);
      await Promise.all(imports.map((importedPath) => download(importedPath, false)));
    }
  };
  await Promise.all(documentFiles(html).map((path) => download(path, true)));

  await Promise.all(
    [...downloaded].filter(([, copy]) => copy).map(([path, copy]) => cache.put(path, copy)),
  );
  await cache.put("/", page);
}

self.addEventListener("install", (event) => {
  // `skipWaiting` para que una versión nueva tome control sin esperar a que se
  // cierren todas las pestañas: en una tablet de mostrador, esa espera puede
  // ser de días.
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => fetch("/", { cache: "no-cache" }))
      .then(saveShell)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;

  // Solo GET. Un POST cacheado sería una venta fantasma que se reenvía sola.
  if (request.method !== "GET") {
    return;
  }

  const url = new URL(request.url);

  // ── Solo el CASCARÓN se cachea; lo demás va a la red ─────────────────
  //
  // Esto era una lista NEGRA («todo se cachea salvo estas rutas») y costó
  // caro: se escribió cuando el API vivía en otro host, y en producción el
  // deploy lo dejó en `/api` del MISMO dominio. El patrón miraba
  // `/^\/(pos|inventory|…)/` sobre el pathname, y `/api/pos/lookup` no
  // empieza con `/pos` — así que el worker se puso a cachear el API entero.
  // Medido el 2026-08-23 en producción: `/api/pos/lookup`, `/api/pos/session`
  // y `/api/me` dentro de la caché, con el POS mostrando stock viejo hasta
  // recargar a mano. El docblock de arriba juraba que eso no podía pasar.
  //
  // La lección: **una lista negra falla en silencio y hacia el lado
  // peligroso.** Basta que nazca un módulo, cambie un prefijo o se mueva el
  // API para que algo nuevo entre a la caché sin que nadie lo decida. La
  // lista BLANCA falla hacia el lado seguro: lo que no está nombrado va a la
  // red, y el costo de equivocarse es una petición de más.
  //
  // Y el API queda fuera antes que nada, no solo por no estar en la lista: una
  // dirección suya que termine en `.png`, o un PDF que se abre como página,
  // pasarían por cascarón.
  if (
    url.origin !== self.location.origin ||
    url.pathname === "/api" ||
    url.pathname.startsWith("/api/")
  ) {
    return;
  }

  // ── Navegación: red primero, cascarón si no hay ───────────────────────
  //
  // Red primero y no caché primero: con red, el usuario tiene que ver la
  // versión desplegada hoy. El caché es la red de emergencia, no la fuente, y
  // solo entra si la red FALLA: un error que contesta el servidor se ve tal cual.
  //
  // Toda pantalla es el mismo HTML, así que la lista blanca no aplica por
  // nombre: se guarda siempre como «/», nunca con la dirección que se abrió
  // (`/verify-email?token=…` lleva un secreto).
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).then(
        (response) => {
          // De fondo: la persona no espera a que se guarde.
          event.waitUntil(saveShell(response.clone()).catch(() => undefined));
          return response;
        },
        () => caches.match("/", BY_URL).then((cached) => cached ?? Response.error()),
      ),
    );
    return;
  }

  if (!isShellFile(url.pathname)) {
    return;
  }

  // ── Cascarón: caché primero, y se refresca de fondo ───────────────────
  //
  // Acá ya solo llega lo que pasó la lista blanca de arriba: archivos con
  // hash o del cascarón. Un archivo cacheado NUNCA queda viejo, porque si el
  // contenido cambia, cambia la URL. Por eso el caché puede ir primero.
  event.respondWith(
    caches.match(request, BY_URL).then((cached) => {
      const deRed = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copia = response.clone();
            void caches.open(CACHE).then((cache) => cache.put(request, copia));
          }
          return response;
        })
        .catch(() => cached ?? Response.error());

      return cached ?? deRed;
    }),
  );
});
