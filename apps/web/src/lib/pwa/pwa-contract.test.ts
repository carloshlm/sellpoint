import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * BARRERA: el contrato de la app instalable.
 *
 * Nada de esto se puede probar con `render()`: un manifest y un service worker
 * son archivos estáticos que el navegador lee, no código que la app importe.
 * Sin este test, romperlos no pone nada rojo — el fallo aparece semanas
 * después, cuando alguien nota que la app ya no se instala o, peor, que el POS
 * está vendiendo contra stock cacheado.
 */
const PUBLIC = join(__dirname, "../../../public");

const manifest = (): Record<string, unknown> =>
  JSON.parse(readFileSync(join(PUBLIC, "manifest.webmanifest"), "utf8")) as Record<string, unknown>;

const serviceWorker = (): string => readFileSync(join(PUBLIC, "sw.js"), "utf8");

describe("El manifest hace la app INSTALABLE (F4-PWA-01)", () => {
  it("declara nombre, arranque y `standalone`", () => {
    const m = manifest();

    expect(m.name).toBeTruthy();
    expect(m.short_name).toBeTruthy();
    expect(m.start_url).toBe("/");
    // Sin `standalone` el navegador la abre en una pestaña con barra de
    // direcciones: se ve como una web, no como la app de la caja.
    expect(m.display).toBe("standalone");
  });

  /**
   * F10-MANFIX-09 — el nombre con el que la app queda instalada (el ícono
   * del escritorio o del teléfono) es la MARCA. Decía «SellPoint».
   */
  it("se instala con el nombre de la marca: SellPointy", () => {
    const m = manifest();

    expect(m.name).toBe("SellPointy");
    expect(m.short_name).toBe("SellPointy");
  });

  /**
   * ⚠ Android RECORTA el icono con la forma que el fabricante elija. Sin un
   * icono `maskable`, el sistema recorta el normal y se lleva las puntas del
   * logo — o peor, deja esquinas transparentes.
   */
  it("trae un icono `maskable` además del normal", () => {
    const icons = manifest().icons as { purpose?: string; src: string }[];

    expect(icons.some((i) => i.purpose === "any")).toBe(true);
    expect(icons.some((i) => i.purpose === "maskable")).toBe(true);
  });

  it("cada icono declarado EXISTE en disco", () => {
    const icons = manifest().icons as { src: string }[];
    const faltan = icons
      .map((i) => i.src.replace(/^\//, ""))
      .filter((src) => {
        try {
          readFileSync(join(PUBLIC, src));
          return false;
        } catch {
          return true;
        }
      });

    // Un icono declarado y ausente hace que la instalación falle en silencio.
    expect({ faltan }).toEqual({ faltan: [] });
  });
});

/**
 * ── EJECUTAR el worker, no leerlo (2026-08-23) ────────────────────────────
 *
 * La versión anterior de estas pruebas buscaba el TEXTO `"esApi"` y los
 * nombres de las rutas dentro del archivo. Pasaba en verde mientras el worker
 * cacheaba `/api/pos/lookup` **en producción**: la guarda existía, decía
 * `/^\/(pos|inventory|…)/` sobre el pathname… y en producción el API vive en
 * `/api/pos/...`, que no empieza con `/pos`. Comprobar que una guarda ESTÁ
 * escrita no comprueba que FUNCIONE.
 *
 * Ahora el worker se ejecuta de verdad: se le inyecta un `self` falso, se le
 * pide el manejador de `fetch` y se le pasan peticiones reales. Lo que se
 * afirma es la DECISIÓN — responder desde el worker o dejar pasar a la red —
 * que es lo único que le importa a la caja.
 */
interface EventoFalso {
  request: { url: string; method: string; mode: string };
  respondWith: (r: unknown) => void;
  waitUntil: (p: unknown) => void;
}

function manejadorFetch(): (evento: EventoFalso) => void {
  const oyentes: Record<string, (e: EventoFalso) => void> = {};
  const selfFalso = {
    addEventListener: (evento: string, fn: (e: EventoFalso) => void) => {
      oyentes[evento] = fn;
    },
    location: { origin: "https://system.laradoc.com" },
    skipWaiting: () => Promise.resolve(),
    clients: { claim: () => Promise.resolve() },
  };
  const cachesFalso = {
    open: () => Promise.resolve({ addAll: () => Promise.resolve(), put: () => Promise.resolve() }),
    match: () => Promise.resolve(undefined),
    keys: () => Promise.resolve([]),
    delete: () => Promise.resolve(true),
  };
  new Function("self", "caches", "fetch", "Response", serviceWorker())(
    selfFalso,
    cachesFalso,
    () => Promise.resolve(new Response("")),
    Response,
  );
  const manejador = oyentes.fetch;
  if (manejador === undefined) {
    throw new Error("el worker no registró un manejador de `fetch`");
  }
  return manejador;
}

/** `true` si el worker DECIDE responder (o sea: puede servir de su caché). */
function elWorkerIntercepta(url: string, method = "GET", mode = "cors"): boolean {
  let intercepto = false;
  manejadorFetch()({
    request: { url, method, mode },
    respondWith: () => {
      intercepto = true;
    },
    waitUntil: () => undefined,
  });
  return intercepto;
}

const BASE = "https://system.laradoc.com";

describe("El service worker NO cachea el API (F4-PWA-01)", () => {
  /**
   * ⚠ LA INVARIANTE DEL MÓDULO, y la única que puede costar dinero.
   *
   * Un worker que sirve una respuesta guardada de `/api/pos/lookup` muestra el
   * stock de hace una hora, y el cajero vende mercancía que ya no está. Pasó:
   * medido en producción el 2026-08-23, con `/api/pos/lookup`,
   * `/api/pos/session` y `/api/me` dentro de la caché del worker.
   */
  it.each([
    "/api/pos/lookup?q=750",
    "/api/pos/session",
    "/api/pos/sales",
    "/api/inventory/expiring",
    "/api/products",
    "/api/warehouses",
    "/api/me",
    "/api/auth/refresh",
  ])("deja pasar %s a la red, sin tocarlo", (ruta) => {
    expect(elWorkerIntercepta(BASE + ruta)).toBe(false);
  });

  /**
   * El complemento del anterior: una lista de rutas prohibidas se queda corta
   * en cuanto nace un módulo nuevo. Lo que se fija es el criterio INVERSO —
   * solo el cascarón se cachea, y lo desconocido va a la red.
   */
  it("una ruta de API que todavía no existe TAMPOCO se cachea", () => {
    expect(elWorkerIntercepta(`${BASE}/api/reports/stock`)).toBe(false);
    expect(elWorkerIntercepta(`${BASE}/lo-que-sea`)).toBe(false);
  });

  it("sí sirve el cascarón: los assets con hash y el manifest", () => {
    expect(elWorkerIntercepta(`${BASE}/assets/index-A1b2C3.js`)).toBe(true);
    expect(elWorkerIntercepta(`${BASE}/manifest.webmanifest`)).toBe(true);
  });

  it("descarta todo lo que no sea GET", () => {
    // Un POST cacheado sería una venta fantasma que se reenvía sola.
    expect(elWorkerIntercepta(`${BASE}/assets/index-A1b2C3.js`, "POST")).toBe(false);
  });

  it("no toca otros dominios", () => {
    expect(elWorkerIntercepta("https://fonts.googleapis.com/css2?family=Inter")).toBe(false);
  });

  it("la navegación va a la RED primero", () => {
    const sw = serviceWorker();

    // Caché primero en la navegación serviría la versión de ayer a alguien que
    // tiene red perfecta. El caché es la red de emergencia, no la fuente.
    const navegacion = sw.slice(sw.indexOf('request.mode === "navigate"'));
    expect(navegacion.indexOf("fetch(request)")).toBeLessThan(navegacion.indexOf("caches.match"));
  });

  it("limpia las versiones viejas del caché al activarse", () => {
    // Sin esto, cada despliegue deja un caché huérfano ocupando espacio en el
    // dispositivo para siempre. Y ahora además es lo que PURGA las cachés
    // envenenadas con respuestas del API: por eso la versión tuvo que subir.
    expect(serviceWorker()).toContain("caches.delete");
    expect(serviceWorker()).not.toContain("sellpoint-shell-v1");
  });
});

/**
 * F10-OFFLINE-04 (2026-12-24) — abrir la app sin red, en la pantalla que sea.
 *
 * Hasta la v4 el worker solo atendía la navegación a «/»: recargar en `/pos`
 * sin red daba la página de error del navegador. Y el «/» se guardaba una sola
 * vez, al instalarse, así que tras un despliegue apuntaba a archivos que ya no
 * existían: pantalla en blanco.
 *
 * Aquí el worker corre completo, con una caché en memoria y un servidor de
 * mentira, y lo que se afirma es qué VE la persona y qué queda guardado.
 */
const page = (version: string) => `<!doctype html>
<html><head>
<link rel="icon" href="/favicon.svg" />
<script src="/zod-jitless.js"></script>
<script type="module" crossorigin src="/assets/index-${version}.js"></script>
<link rel="stylesheet" crossorigin href="/assets/index-${version}.css">
</head><body><div id="root"></div></body></html>`;

/** Un despliegue: el HTML, su archivo de entrada y lo que ese archivo importa. */
const deploy = (version: string): Record<string, string> => ({
  "/": page(version),
  "/manifest.webmanifest": "{}",
  "/favicon-32.png": "icono",
  "/zod-jitless.js": `zod-${version}`,
  [`/assets/index-${version}.js`]: `import{a}from"./vendor-${version}.js";import"./side-${version}.js";const p=()=>import("./pos-${version}.js");`,
  [`/assets/vendor-${version}.js`]: `import{b}from"./deep-${version}.js";export{b as a};`,
  [`/assets/side-${version}.js`]: "",
  [`/assets/deep-${version}.js`]: "",
  [`/assets/pos-${version}.js`]: "",
  [`/assets/index-${version}.css`]: "",
});

const TYPES: Record<string, string> = { js: "text/javascript", css: "text/css" };

/** Lo que el worker pide por su cuenta es un texto; lo que pide la página lleva su origen. */
type FakeRequest = string | { url: string; origin?: string };

function runWorker(files: Record<string, string>, { vary }: { vary?: string } = {}) {
  const network = { files, online: true, failing: new Set<string>() };
  const stores = new Map<string, Map<string, { response: Response; origin?: string }>>();
  const key = (request: FakeRequest) =>
    new URL(typeof request === "string" ? request : request.url, BASE).href;
  const originOf = (request: FakeRequest) =>
    typeof request === "string" ? undefined : request.origin;

  /** Como el navegador: con `Vary: Origin`, otro origen es otra respuesta. */
  const find = (
    store: Map<string, { response: Response; origin?: string }> | undefined,
    request: FakeRequest,
    options?: { ignoreVary?: boolean },
  ) => {
    const saved = store?.get(key(request));
    const varies = saved?.response.headers.get("vary") === "Origin";
    if (varies && !options?.ignoreVary && saved?.origin !== originOf(request)) return undefined;
    return saved?.response.clone();
  };

  const fetchFake = (request: FakeRequest): Promise<Response> => {
    const { pathname } = new URL(key(request));
    if (!network.online || network.failing.has(pathname)) {
      return Promise.reject(new TypeError("Failed to fetch"));
    }
    // Como el nginx de la app: un archivo que falta es 404 y una pantalla es el HTML.
    const isFile = pathname.startsWith("/assets/") || /\.\w+$/.test(pathname);
    const body = network.files[pathname] ?? (isFile ? undefined : network.files["/"]);
    if (body === undefined) return Promise.resolve(new Response("404", { status: 404 }));
    const type = isFile ? (TYPES[pathname.split(".").pop() ?? ""] ?? "text/plain") : "text/html";
    const headers = { "content-type": type, ...(vary && { vary }) };
    return Promise.resolve(new Response(body, { headers }));
  };

  const open = (name: string) => {
    const store = stores.get(name) ?? new Map<string, { response: Response; origin?: string }>();
    stores.set(name, store);
    const cache = {
      match: async (request: FakeRequest, options?: { ignoreVary?: boolean }) =>
        find(store, request, options),
      put: async (request: FakeRequest, response: Response) => {
        store.set(key(request), { response, origin: originOf(request) });
      },
      addAll: async (requests: string[]) => {
        for (const request of requests) {
          const response = await fetchFake(request);
          if (!response.ok) throw new TypeError("addAll");
          store.set(key(request), { response });
        }
      },
    };
    return cache;
  };
  const cachesFake = {
    open: async (name: string) => open(name),
    match: async (request: FakeRequest, options?: { ignoreVary?: boolean }) => {
      for (const store of stores.values()) {
        const found = find(store, request, options);
        if (found !== undefined) return found;
      }
      return undefined;
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
  };

  const listeners: Record<string, (event: unknown) => void> = {};
  new Function("self", "caches", "fetch", "Response", serviceWorker())(
    {
      addEventListener: (name: string, fn: (event: unknown) => void) => {
        listeners[name] = fn;
      },
      location: { origin: BASE },
      skipWaiting: () => Promise.resolve(),
      clients: { claim: () => Promise.resolve() },
    },
    cachesFake,
    fetchFake,
    Response,
  );

  /** Dispara un evento y espera TODO lo que dejó pendiente, también lo de fondo. */
  async function dispatch(
    name: string,
    request?: { url: string; method: string; mode: string; origin?: string },
  ) {
    const pending: Promise<unknown>[] = [];
    let answer: Promise<Response> | undefined;
    listeners[name]?.({
      request,
      respondWith: (response: Promise<Response>) => {
        answer = Promise.resolve(response);
        pending.push(answer);
      },
      waitUntil: (work: Promise<unknown>) => pending.push(work),
    });
    for (let i = 0; i < pending.length; i += 1) await pending[i];
    return answer;
  }

  return {
    network,
    install: () => dispatch("install"),
    /** `undefined` si el worker no se metió: la petición sigue sola a la red. */
    visit: (path: string) =>
      dispatch("fetch", { url: BASE + path, method: "GET", mode: "navigate" }),
    /** Un archivo que pide la página con `crossorigin`, como los de Vite. */
    request: (path: string) =>
      dispatch("fetch", { url: BASE + path, method: "GET", mode: "cors", origin: BASE }),
    saved: () =>
      [...stores.values()].flatMap((s) => [...s.keys()].map((url) => new URL(url).pathname)),
  };
}

describe("La app abre sin red en cualquier pantalla (F10-OFFLINE-04)", () => {
  it.each(["/", "/pos", "/price-check", "/pos?folio=COT-1"])(
    "recargar en %s sin red da la app guardada",
    async (path) => {
      const worker = runWorker(deploy("A"));
      await worker.install();
      worker.network.online = false;

      const response = await worker.visit(path);

      expect(await response?.text()).toBe(page("A"));
    },
  );

  // El worker guarda el archivo pidiéndolo él, sin origen, y la página lo pide
  // con `crossorigin`. Si el servidor contesta `Vary: Origin`, el navegador los
  // toma por respuestas distintas: el archivo está y no aparece, y sin red la
  // pantalla sale en blanco. Lo encontró la demo del manual (2026-12-24).
  it("los archivos guardados sirven aunque el servidor conteste `Vary: Origin`", async () => {
    const worker = runWorker(deploy("A"), { vary: "Origin" });
    await worker.install();
    worker.network.online = false;

    expect(await (await worker.visit("/pos"))?.text()).toBe(page("A"));
    const response = await worker.request("/assets/index-A.js");

    expect(response?.ok).toBe(true);
  });

  it("con red, la persona ve lo que contesta el servidor y no lo guardado", async () => {
    const worker = runWorker(deploy("A"));
    await worker.install();
    worker.network.files = deploy("B");

    expect(await (await worker.visit("/pos"))?.text()).toBe(page("B"));
  });

  it("una respuesta de error del servidor no se tapa, ni se guarda", async () => {
    const worker = runWorker(deploy("A"));
    await worker.install();
    // Sin HTML que dar, el servidor de mentira contesta 404 en toda pantalla.
    worker.network.files = {};

    const response = await worker.visit("/pos");
    expect(response?.status).toBe(404);

    worker.network.online = false;
    expect(await (await worker.visit("/pos"))?.text()).toBe(page("A"));
  });

  it("el API no se atiende nunca, tampoco al abrirlo como página", async () => {
    const worker = runWorker(deploy("A"));
    await worker.install();
    const before = worker.saved();

    for (const path of [
      "/api",
      "/api/",
      "/api/pos/sales/1/ticket",
      "/api/pos/price-snapshot",
      "/api/tenant/logo.png",
    ]) {
      expect(await worker.visit(path)).toBeUndefined();
      expect(await worker.request(path)).toBeUndefined();
    }

    expect(worker.saved()).toEqual(before);
    expect(worker.saved().filter((path) => path.startsWith("/api"))).toEqual([]);
  });

  it("al instalarse guarda el HTML con TODO lo que pide para arrancar", async () => {
    const worker = runWorker(deploy("A"));
    await worker.install();

    expect(worker.saved().sort()).toEqual(
      [
        "/",
        "/manifest.webmanifest",
        "/favicon-32.png",
        "/zod-jitless.js",
        "/assets/index-A.js",
        "/assets/index-A.css",
        // Lo que el de entrada importa, y lo que importa lo importado. Sin uno
        // solo de estos, la pantalla sale en blanco. `pos-A.js` no: se pide al
        // entrar a la caja.
        "/assets/vendor-A.js",
        "/assets/side-A.js",
        "/assets/deep-A.js",
      ].sort(),
    );
  });

  it("tras un despliegue, sin red abre la última versión que se abrió con red", async () => {
    const worker = runWorker(deploy("A"));
    await worker.install();
    worker.network.files = deploy("B");
    // Entró directo a la caja, no a «/»: el HTML es el mismo en toda pantalla.
    await worker.visit("/pos");
    worker.network.online = false;

    expect(await (await worker.visit("/"))?.text()).toBe(page("B"));
    for (const path of ["index-B.js", "index-B.css", "vendor-B.js", "side-B.js", "deep-B.js"]) {
      expect((await worker.request(`/assets/${path}`))?.status).toBe(200);
    }
    // Este no lleva hash: tiene que ser el de la versión nueva.
    expect(await (await worker.request("/zod-jitless.js"))?.text()).toBe("zod-B");
  });

  it("si un archivo de la versión nueva no bajó, se queda la anterior completa", async () => {
    const worker = runWorker(deploy("A"));
    await worker.install();
    worker.network.files = deploy("B");
    worker.network.failing.add("/assets/deep-B.js");
    await worker.visit("/pos");
    worker.network.online = false;

    expect(await (await worker.visit("/pos"))?.text()).toBe(page("A"));
    expect(await (await worker.request("/zod-jitless.js"))?.text()).toBe("zod-A");
    expect((await worker.request("/assets/deep-A.js"))?.status).toBe(200);
  });

  it("una página que no es la app (un aviso del servidor) no ocupa su lugar", async () => {
    const worker = runWorker(deploy("A"));
    await worker.install();
    worker.network.files = { "/": "<html><body>En mantenimiento</body></html>" };
    expect(await (await worker.visit("/pos"))?.text()).toContain("mantenimiento");
    worker.network.online = false;

    expect(await (await worker.visit("/pos"))?.text()).toBe(page("A"));
  });

  it("el «/» solo se guarda con sus archivos: pedirlo suelto no pasa por el worker", async () => {
    const worker = runWorker(deploy("A"));
    await worker.install();
    expect(await worker.request("/")).toBeUndefined();
  });

  /**
   * `autoCodeSplitting` parte cada ruta en su archivo, y el worker solo guarda
   * lo que ve pasar: una ruta que nadie abrió no existe sin red. La consulta va
   * en el de entrada, que el worker guarda con el HTML.
   */
  it("la consulta de precios no depende de un archivo aparte", () => {
    const route = readFileSync(join(__dirname, "../../routes/price-check.tsx"), "utf8");
    expect(route).toMatch(/\bcodeSplitGroupings: \[\]/);
  });
});

/**
 * Carlos (2026-09-14): con el service worker controlando la página, Chrome
 * avisaba «A preload for … is not used because it is a cross-world service
 * worker resource mismatch». La precarga y la carga real del mismo chunk se
 * resolvían por caminos distintos (red y Cache Storage) y el archivo se pedía
 * dos veces. Sin precargas no hay nada que pueda chocar con el service worker.
 *
 * Se lee `vite.config.ts` como TEXTO a propósito: importarlo metería la
 * configuración de Node en el código de la app.
 */
describe("el build no emite precargas que choquen con el service worker", () => {
  it("vite.config.ts desactiva `modulePreload`", () => {
    const config = readFileSync(join(__dirname, "..", "..", "..", "vite.config.ts"), "utf8");
    expect(config).toMatch(/\bmodulePreload:\s*false\b/);
  });
});
