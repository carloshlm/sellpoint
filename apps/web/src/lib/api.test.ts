import { AxiosError, type AxiosResponse } from "axios";
import { i18n } from "@/i18n";
import { useAuthStore } from "@/stores/auth.store";
import { api } from "./api";
import { __resetRefreshStateForTests } from "./auth/refresh-interceptor";

const probe = await fetch("http://localhost:3000/health")
  .then((r) => r.ok)
  .catch(() => false);

describe("api instance", () => {
  it("tiene baseURL configurada", () => {
    expect(api.defaults.baseURL).toBe("http://localhost:3000");
  });
});

/**
 * W2: no alcanza con que el interceptor exista y esté testeado — tiene que
 * estar ENCHUFADO a la instancia que usa la app. Este test corre contra el
 * `api` exportado, con un adaptador por request (sin red).
 */
describe("api — declara el idioma de la UI (W2)", () => {
  const idiomaOriginal = i18n.language;

  afterAll(async () => {
    await i18n.changeLanguage(idiomaOriginal);
  });

  async function pedirYCapturarIdioma(): Promise<string> {
    let declarado = "";
    await api.get("/probe", {
      adapter: async (config) => {
        declarado = String(config.headers.get("Accept-Language") ?? "");
        return { data: {}, status: 200, statusText: "OK", headers: {}, config } as AxiosResponse;
      },
    });
    return declarado;
  }

  it("con la UI en español manda Accept-Language: es", async () => {
    await i18n.changeLanguage("es");

    expect(await pedirYCapturarIdioma()).toBe("es");
  });

  it("con la UI en inglés manda Accept-Language: en", async () => {
    await i18n.changeLanguage("en");

    expect(await pedirYCapturarIdioma()).toBe("en");
  });
});

/**
 * Un error que NO viene del API —nginx rebotando un cuerpo grande con su
 * 413 en HTML— llegaba a las pantallas como un string pelado: sin
 * `statusCode` ni `message`, imposible de explicar. El interceptor tiene que
 * normalizarlo al shape de `ApiError` con el status HTTP real.
 */
describe("api — un error del borde sin JSON conserva su status", () => {
  it("un 413 en HTML de nginx se rechaza como ApiError con statusCode 413", async () => {
    const rechazo = api
      .put(
        "/probe",
        {},
        {
          // El transporte real (xhr/http) hace `settle` y rechaza con un
          // AxiosError que lleva la respuesta; un adaptador a medida tiene
          // que hacerlo a mano o axios resuelve aunque el status sea 413.
          adapter: async (config) => {
            const response = {
              data: "<html><body><h1>413 Request Entity Too Large</h1></body></html>",
              status: 413,
              statusText: "Request Entity Too Large",
              headers: { "content-type": "text/html" },
              config,
            } as AxiosResponse;
            throw new AxiosError(
              "Request failed with status code 413",
              AxiosError.ERR_BAD_REQUEST,
              config,
              undefined,
              response,
            );
          },
        },
      )
      .then(() => "resolvió");

    await expect(rechazo).rejects.toMatchObject({ statusCode: 413 });
    await expect(rechazo).rejects.toHaveProperty("message", expect.any(String));
  });
});

// Integración real contra el API — se saltea si el API no está corriendo.
//
// Es la ÚNICA excepción a la barrera de red de src/test/setup.ts, y por eso
// pide el transporte real (`adapter: ["xhr", "http"]`) a propósito: salir a
// la red acá es la intención declarada del test, no un mock olvidado. Todo
// lo demás sigue bloqueado.
describe.runIf(probe)("api /health (integración)", () => {
  it("el frontend puede consumir /health", async () => {
    const { data } = await api.get("/health", { adapter: ["xhr", "http"] });

    // F6-RELEASE-04: además del estado, la versión y el build que corren.
    expect(data).toMatchObject({ status: "ok", db: "ok", redis: "ok" });
    expect(data).toMatchObject({ version: expect.any(String), build: expect.any(String) });
  });
});

/**
 * axios 1.22 busca la cookie `XSRF-TOKEN` con `cookieStore.get`, que es
 * asíncrono, ANTES de enviar cada petición al mismo origen. Aquí nadie usa esa
 * cookie, y la espera basta para que se pierda un «Guardar» si la persona
 * cierra la pestaña en ese instante. Se prueba con el adaptador real (XHR) y
 * pasa por los dos clientes: el principal y el que renueva la sesión.
 */
describe("api — ninguna petición espera a la cookie XSRF", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    __resetRefreshStateForTests();
    useAuthStore.getState().clearAuth();
  });

  it("ni la petición, ni la renovación de la sesión, ni el reintento la buscan", async () => {
    const readCookie = vi.fn(async () => null);
    vi.stubGlobal("cookieStore", { get: readCookie });

    const sent: string[] = [];
    class FakeXhr {
      status = 0;
      statusText = "";
      responseText = "";
      response = "";
      responseURL = "";
      readyState = 0;
      timeout = 0;
      withCredentials = false;
      onloadend: (() => void) | null = null;
      private url = "";
      private authorization = "";
      open(_method: string, url: string) {
        this.url = url;
      }
      setRequestHeader(name: string, value: string) {
        if (name.toLowerCase() === "authorization") this.authorization = value;
      }
      getAllResponseHeaders() {
        return "content-type: application/json";
      }
      abort() {}
      send() {
        const path = new URL(this.url).pathname;
        sent.push(path);
        const renewed = path === "/auth/refresh" || this.authorization === "Bearer nuevo";
        this.readyState = 4;
        this.status = renewed ? 200 : 401;
        this.responseText = JSON.stringify(
          renewed ? { accessToken: "nuevo", expiresIn: 900 } : { statusCode: 401 },
        );
        queueMicrotask(() => this.onloadend?.());
      }
    }
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    useAuthStore.getState().setToken("vencido");

    await api.post("/pos/sales", { total: 1 }, { adapter: "xhr" });

    expect(sent).toEqual(["/pos/sales", "/auth/refresh", "/pos/sales"]);
    expect(readCookie).not.toHaveBeenCalled();
  });
});
