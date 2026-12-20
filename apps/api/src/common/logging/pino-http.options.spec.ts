import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Writable } from "node:stream";
import pinoHttp from "pino-http";
import request from "supertest";
import { PINO_HTTP_OPTIONS } from "./pino-http.options";

/** Lo que interesa de la línea `request completed`. */
type LogEntry = {
  req: Record<string, unknown> & { url: string; headers: Record<string, string> };
  res: { statusCode: number };
  responseTime: number;
};

/**
 * F10-SEC2 lote 6 (S1, r1-5 y r2-2) — lo que queda escrito en el log de cada
 * petición, con el `pino-http` de verdad y las opciones que monta
 * `app.module.ts`.
 *
 * En Recepción y en el Consultorio lo que se busca ES el dato personal
 * (`/reception/customers?query=+5255…`, el nombre de un paciente). nginx ya
 * quita la query de su log; el API la volvía a escribir dos veces: en `url` y
 * en `query`.
 */
describe("log de cada petición (pino-http)", () => {
  const PHONE = "525512345678";

  /**
   * Hace una petición real y devuelve la línea `request completed` ya
   * parseada, junto con el texto crudo para buscar fugas.
   */
  async function logLineOf(
    path: string,
    headers: Record<string, string> = {},
  ): Promise<{ raw: string; entry: LogEntry }> {
    const lines: string[] = [];
    let written: () => void = () => undefined;
    const firstLine = new Promise<void>((resolve) => {
      written = resolve;
    });
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(String(chunk));
        written();
        callback();
      },
    });
    const logger = pinoHttp(PINO_HTTP_OPTIONS, stream);

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      // Lo que agrega Express antes de que nestjs-pino serialice: la ruta
      // original y la consulta ya interpretada.
      const raw = req as IncomingMessage & { originalUrl?: string; query?: unknown };
      raw.originalUrl = req.url;
      raw.query = Object.fromEntries(new URL(req.url ?? "/", "http://api").searchParams);
      logger(req, res);
      res.end("ok");
    });

    let pending = request(server).get(path);
    for (const [name, value] of Object.entries(headers)) {
      pending = pending.set(name, value);
    }
    await pending.expect(200);
    await firstLine;

    const raw = lines.find((line) => line.includes("request completed")) ?? "";
    return { raw, entry: JSON.parse(raw) as LogEntry };
  }

  it("guarda la ruta sin la query string y no guarda la consulta", async () => {
    const { raw, entry } = await logLineOf(`/reception/customers?query=%2B${PHONE}&page=2`);

    expect(entry.req.url).toBe("/reception/customers");
    expect(entry.req).not.toHaveProperty("query");
    expect(raw).not.toContain(PHONE);
  });

  it("conserva lo útil de la petición: id, método, ruta, cabeceras, dirección y respuesta", async () => {
    const { entry } = await logLineOf("/products?search=aspirina", { "user-agent": "prueba/1.0" });

    expect(entry.req).toEqual(
      expect.objectContaining({
        id: expect.anything(),
        method: "GET",
        url: "/products",
        headers: expect.objectContaining({ "user-agent": "prueba/1.0" }),
        remoteAddress: expect.any(String),
        remotePort: expect.any(Number),
      }),
    );
    expect(entry.res.statusCode).toBe(200);
    expect(entry.responseTime).toEqual(expect.any(Number));
  });

  it("sigue tapando la autorización, las cookies y el Referer como antes", async () => {
    const { raw, entry } = await logLineOf("/me", {
      authorization: "Bearer secreto.del.token",
      cookie: "refresh_token=secreto-de-la-cookie",
      referer: "https://app.example/accept-invitation?token=secreto-del-enlace",
    });

    expect(entry.req.headers.authorization).toBe("[REDACTED]");
    expect(entry.req.headers.cookie).toBe("[REDACTED]");
    expect(entry.req.headers.referer).toBe("[REDACTED]");
    expect(raw).not.toContain("secreto");
  });
});
