import type { ErrorEvent } from "@sentry/react";
import { scrubBrowserEvent, sentryWebOptions, shouldEnableSentry, sinSesiones } from "./sentry";

/**
 * F6-WATCH-02: Sentry SOLO en producción real. La MISMA imagen del front
 * sirve en prod y sandbox (VITE_API_URL relativo), así que el DSN viaja
 * bakeado en ambas — el gate es el HOSTNAME en runtime, igual que el banner
 * de sandbox. Sin gate, cada experimento del sandbox ensuciaría el proyecto
 * de Sentry con errores que nadie debe atender.
 */
describe("shouldEnableSentry", () => {
  const DSN = "https://abc123@o000.ingest.sentry.io/000";

  it("solo con DSN presente Y el hostname de producción", () => {
    expect(shouldEnableSentry("app.sellpointy.com", DSN)).toBe(true);
  });

  it("el sandbox NUNCA reporta, ni con DSN bakeado", () => {
    expect(shouldEnableSentry("sandbox.sellpointy.com", DSN)).toBe(false);
  });

  it("localhost y dominios viejos tampoco", () => {
    expect(shouldEnableSentry("localhost", DSN)).toBe(false);
    expect(shouldEnableSentry("system.laradoc.com", DSN)).toBe(false);
  });

  it("sin DSN no hay Sentry en ningún lado", () => {
    expect(shouldEnableSentry("app.sellpointy.com", "")).toBe(false);
    expect(shouldEnableSentry("app.sellpointy.com", undefined)).toBe(false);
  });
});

/**
 * Carlos (2026-09-14): la LEY es «solo errores», y `@sentry/browser` 10 trae
 * de fábrica un aviso de sesión en cada carga de página. Se quita ESE y nada
 * más: lo que captura errores tiene que seguir.
 */
describe("sinSesiones", () => {
  const deFabrica = [
    { name: "InboundFilters" },
    { name: "BrowserApiErrors" },
    { name: "GlobalHandlers" },
    { name: "LinkedErrors" },
    { name: "Dedupe" },
    { name: "BrowserSession" },
  ];

  it("quita el aviso de sesión", () => {
    expect(sinSesiones(deFabrica).map((i) => i.name)).not.toContain("BrowserSession");
  });

  it("conserva TODO lo que captura errores, en su orden", () => {
    expect(sinSesiones(deFabrica).map((i) => i.name)).toEqual([
      "InboundFilters",
      "BrowserApiErrors",
      "GlobalHandlers",
      "LinkedErrors",
      "Dedupe",
    ]);
  });
});

/**
 * 2026-12-20 — lo que se busca viaja en la query (`/reception/customers?query=+5255…`,
 * el nombre de un paciente en el buscador del Consultorio) y ahí lo buscado ES
 * el dato personal. El API ya no se lo manda a Sentry; el navegador lo mandaba
 * en la URL de la página, en el Referer y en las migas de navegación y de
 * peticiones que acompañan cada error.
 */
describe("scrubBrowserEvent (lo que sale a Sentry desde el navegador)", () => {
  const conDatos = (): ErrorEvent => ({
    type: undefined,
    message: "Falló la pantalla",
    request: {
      url: "https://app.sellpointy.com/reception/customers?query=5512345678#arriba",
      query_string: "query=5512345678",
      cookies: { sesion: "secreta" },
      headers: {
        Referer: "https://app.sellpointy.com/pos/sales?search=Rosa%20Luna",
        "User-Agent": "Mozilla/5.0",
      },
    },
    breadcrumbs: [
      {
        category: "navigation",
        data: {
          from: "/pos/sales?search=Rosa",
          to: "/reception/customers?query=5512345678#arriba",
        },
      },
      {
        category: "fetch",
        type: "http",
        data: { method: "GET", url: "/api/customers?search=Rosa%20Luna", status_code: 200 },
      },
      {
        category: "xhr",
        type: "http",
        data: { method: "POST", url: "https://app.sellpointy.com/api/x?telefono=5512345678" },
      },
      { category: "console", level: "info", message: "[barcode-scanner] capabilities" },
    ],
  });

  it("la URL de la página sale sin lo que se buscó, y sin cookies, Referer ni query suelta", () => {
    const { request } = scrubBrowserEvent(conDatos());

    expect(request).toEqual({
      url: "https://app.sellpointy.com/reception/customers",
      headers: { "User-Agent": "Mozilla/5.0" },
    });
  });

  it("las migas de navegación y de peticiones salen sin la query, con lo demás intacto", () => {
    const { breadcrumbs } = scrubBrowserEvent(conDatos());

    expect(breadcrumbs).toEqual([
      { category: "navigation", data: { from: "/pos/sales", to: "/reception/customers" } },
      {
        category: "fetch",
        type: "http",
        data: { method: "GET", url: "/api/customers", status_code: 200 },
      },
      {
        category: "xhr",
        type: "http",
        data: { method: "POST", url: "https://app.sellpointy.com/api/x" },
      },
      { category: "console", level: "info", message: "[barcode-scanner] capabilities" },
    ]);
  });

  it("lo buscado no sale por ningún lado del evento", () => {
    const enviado = JSON.stringify(scrubBrowserEvent(conDatos()));

    expect(enviado).not.toContain("5512345678");
    expect(enviado).not.toContain("Rosa");
    expect(enviado).not.toContain("secreta");
  });

  it("un evento sin petición ni migas sale igual", () => {
    const evento: ErrorEvent = { type: undefined, message: "Sin contexto" };

    expect(scrubBrowserEvent(evento)).toEqual(evento);
  });

  it("Sentry.init recibe el filtro, sin sesiones y sin trazas", () => {
    const opciones = sentryWebOptions("https://abc123@o000.ingest.sentry.io/000", "1.10.0");

    expect(opciones.beforeSend).toBe(scrubBrowserEvent);
    expect(opciones.integrations).toBe(sinSesiones);
    expect(opciones.tracesSampleRate).toBe(0);
    expect(opciones.release).toBe("sellpoint@1.10.0");
  });
});

/**
 * F10-SCREENERR — lo que atrapa una pantalla de error nunca llega a los
 * oyentes globales de Sentry: hay que mandarlo a mano. Hasta el 2026-12-25 no
 * se mandaba, y la falla la supimos por la foto de un cliente.
 */
describe("reportError", () => {
  const info = { componentStack: "\n    at Panel" };

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
    vi.doUnmock("@sentry/react");
  });

  async function cargar(hostname: string) {
    const captureReactException = vi.fn();
    vi.resetModules();
    vi.doMock("@sentry/react", () => ({ init: vi.fn(), captureReactException }));
    vi.stubEnv("VITE_SENTRY_DSN", "https://abc123@o000.ingest.sentry.io/000");
    vi.stubGlobal("location", { ...window.location, hostname });
    const sentry = await import("./sentry");
    sentry.installSentry();
    return { captureReactException, reportError: sentry.reportError };
  }

  it("en producción manda la falla con el lugar donde pasó", async () => {
    const { captureReactException, reportError } = await cargar("app.sellpointy.com");
    const error = new Error("tronó el panel");

    reportError(error, info);

    await vi.waitFor(() => expect(captureReactException).toHaveBeenCalledWith(error, info));
  });

  it("en sandbox o en la demo no manda nada, ni truena", async () => {
    const { captureReactException, reportError } = await cargar("sandbox.sellpointy.com");

    expect(() => reportError(new Error("x"), info)).not.toThrow();
    await Promise.resolve();
    expect(captureReactException).not.toHaveBeenCalled();
  });
});
