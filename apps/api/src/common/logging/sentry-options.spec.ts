import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { ErrorEvent } from "@sentry/node";
import * as Sentry from "@sentry/node";
import { buildSentryOptions, scrubSentryEvent } from "./sentry-options";

/**
 * F10-SEC2 lote 6 (S1, r1-5 y r2-2) — lo que el API le manda a Sentry de una
 * petición que terminó en error.
 *
 * `@sentry/node` 10.71 guarda el cuerpo de cada petición entrante hasta 10 KB
 * por omisión, sin mirar `sendDefaultPii`, y lo adjunta a cada evento junto
 * con la query string. Un 500 en una orden médica mandaba fuera de México el
 * diagnóstico; un 500 en el buscador de Recepción, el teléfono buscado.
 *
 * Esta prueba arranca el SDK de verdad con las opciones de `main.ts`, un
 * servidor HTTP real y un transporte que se queda con los eventos en vez de
 * mandarlos. Va sola en su archivo: el SDK se instala una vez por proceso.
 */
describe("Sentry del API: lo que sale de una petición con error", () => {
  const events: ErrorEvent[] = [];
  /** El cuerpo que el SDK guardó de la última petición, si guardó alguno. */
  let bodyKeptBySdk: unknown;
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    Sentry.init({
      ...buildSentryOptions({ dsn: "https://clave@o0.ingest.sentry.io/0", appVersion: "9.9.9" }),
      transport: () => ({
        send: async (envelope) => {
          for (const [header, payload] of envelope[1]) {
            if ((header as { type?: string }).type === "event") {
              events.push(payload as ErrorEvent);
            }
          }
          return {};
        },
        flush: async () => true,
      }),
    });

    server = createServer((req, res) => {
      // Como Nest: se lee el cuerpo entero y después algo truena.
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        bodyKeptBySdk =
          Sentry.getIsolationScope().getScopeData().sdkProcessingMetadata.normalizedRequest?.data;
        Sentry.captureException(new Error("se rompió algo al guardar la orden"));
        res.statusCode = 500;
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await Sentry.close(2000);
    // El SDK se suscribe a las peticiones de TODO el proceso; sin cliente, deja
    // pasar las de los archivos que corran después en el mismo proceso.
    Sentry.getCurrentScope().setClient(undefined);
  });

  async function eventOf(path: string, body: unknown, headers: Record<string, string> = {}) {
    events.length = 0;
    await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    await Sentry.flush(2000);
    expect(events).toHaveLength(1);
    return events[0] as ErrorEvent;
  }

  it("el error llega a Sentry con la versión, el método y la ruta", async () => {
    const event = await eventOf("/api/medical-clinic/orders", { diagnosis: "x" });

    expect(event.exception?.values?.[0]?.value).toBe("se rompió algo al guardar la orden");
    expect(event.release).toBe("sellpoint@9.9.9");
    expect(event.request?.method).toBe("POST");
    expect(event.request?.url).toBe(`${baseUrl}/api/medical-clinic/orders`);
  });

  it("no lleva el cuerpo de la petición", async () => {
    const event = await eventOf("/api/medical-clinic/orders", {
      diagnosis: "Diabetes tipo 2 descompensada",
    });

    expect(event.request).not.toHaveProperty("data");
    expect(JSON.stringify(event)).not.toContain("Diabetes");
  });

  it("el SDK ni siquiera guarda el cuerpo: no depende solo del filtro final", async () => {
    await eventOf("/api/medical-clinic/orders", { diagnosis: "Diabetes tipo 2 descompensada" });

    expect(bodyKeptBySdk).toBeUndefined();
  });

  it("no lleva la query string, ni sola ni dentro de la URL", async () => {
    const event = await eventOf("/api/reception/customers?query=%2B525512345678", {});

    expect(event.request).not.toHaveProperty("query_string");
    expect(event.request?.url).toBe(`${baseUrl}/api/reception/customers`);
    expect(JSON.stringify(event)).not.toContain("525512345678");
  });

  it("no lleva las cookies, la autorización ni el Referer, pero sí las demás cabeceras", async () => {
    const event = await eventOf(
      "/api/pos/sales",
      {},
      {
        authorization: "Bearer secreto.del.token",
        cookie: "refresh_token=secreto-de-la-cookie",
        referer: "https://app.example/reception/customers?query=secreto-buscado",
        "user-agent": "prueba/1.0",
      },
    );

    expect(event.request).not.toHaveProperty("cookies");
    expect(event.request?.headers).toEqual(expect.objectContaining({ "user-agent": "prueba/1.0" }));
    expect(JSON.stringify(event)).not.toContain("secreto");
  });
});

describe("scrubSentryEvent", () => {
  it("un evento sin petición (un cron, el arranque) sale tal cual", () => {
    const event: ErrorEvent = {
      type: undefined,
      message: "falló el cobro programado",
      tags: { job: "billing" },
    };

    expect(scrubSentryEvent(event)).toEqual(event);
  });
});
