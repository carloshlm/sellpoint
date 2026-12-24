import { cacheLoadedAssets, forgetCachedAssets, OFFLINE_DOORS, warmShell } from "./warm-shell";

/**
 * F10-OFFLINE-04 — que sin red haya con qué abrir la app.
 *
 * El service worker solo guarda lo que ve pasar, y en la primera visita la
 * página carga antes que él: sus archivos no pasaron por ahí.
 */
const origin = window.location.origin;

function setWorker(controller: object | null) {
  Object.defineProperty(navigator, "serviceWorker", {
    value: { controller },
    configurable: true,
  });
}

function setLoaded(...urls: string[]) {
  vi.spyOn(performance, "getEntriesByType").mockReturnValue(
    urls.map((name) => ({ name }) as PerformanceEntry),
  );
}

describe("warmShell (F10-OFFLINE-04)", () => {
  const fetchMock = vi.fn(() => Promise.resolve(new Response("")));

  beforeEach(() => {
    forgetCachedAssets();
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator, "serviceWorker");
  });

  it("carga los archivos de las pantallas por las que se entra: el panel y la caja", async () => {
    setWorker({});
    setLoaded();
    const routesByPath = { "/dashboard": { id: "panel" }, "/pos": { id: "caja" }, "/otra": {} };
    const loadRouteChunk = vi.fn(() => Promise.resolve());

    await warmShell({ routesByPath, loadRouteChunk } as never);

    expect(OFFLINE_DOORS).toEqual(["/dashboard", "/pos"]);
    expect(loadRouteChunk.mock.calls).toEqual([
      [routesByPath["/dashboard"]],
      [routesByPath["/pos"]],
    ]);
  });

  it("vuelve a pedir, a través del worker, solo los archivos del sitio que ya cargaron", async () => {
    setWorker({});
    setLoaded(
      `${origin}/assets/index-A.js`,
      `${origin}/assets/index-A.css`,
      `${origin}/api/pos/lookup?q=a`,
      "https://otro.example/assets/x.js",
    );

    await cacheLoadedAssets();

    expect(fetchMock.mock.calls.flat()).toEqual([
      `${origin}/assets/index-A.js`,
      `${origin}/assets/index-A.css`,
    ]);
  });

  it("cada archivo una sola vez, aunque la copia se ponga al día todo el día", async () => {
    setWorker({});
    setLoaded(`${origin}/assets/index-A.js`);
    await cacheLoadedAssets();
    setLoaded(`${origin}/assets/index-A.js`, `${origin}/assets/pos-B.js`);
    await cacheLoadedAssets();

    expect(fetchMock.mock.calls.flat()).toEqual([
      `${origin}/assets/index-A.js`,
      `${origin}/assets/pos-B.js`,
    ]);
  });

  it("sin worker no pide nada, y cuando llega los pide todos", async () => {
    setLoaded(`${origin}/assets/index-A.js`);
    await cacheLoadedAssets();
    setWorker(null);
    await cacheLoadedAssets();
    expect(fetchMock).not.toHaveBeenCalled();

    setWorker({});
    await cacheLoadedAssets();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("un archivo que no bajó se vuelve a intentar, y no rompe nada", async () => {
    setWorker({});
    setLoaded(`${origin}/assets/index-A.js`);
    fetchMock.mockRejectedValueOnce(new TypeError("sin red"));

    await expect(cacheLoadedAssets()).resolves.toBeUndefined();
    await cacheLoadedAssets();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
