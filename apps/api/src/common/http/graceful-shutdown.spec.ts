import { EventEmitter } from "node:events";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { drainHttpServer, installGracefulShutdown } from "./graceful-shutdown";

/**
 * F10-SEC2-20 — un despliegue no corta una venta a la mitad. Al recibir
 * SIGTERM, el API deja de aceptar conexiones, espera a que terminen las
 * peticiones en curso y RECIÉN DESPUÉS cierra Nest (que desconecta la base y
 * Redis). Se prueba con un servidor HTTP real: una petición lenta en vuelo
 * termina con 200 aunque el apagado empiece a la mitad.
 */
function servidorLento(demoraMs: number): Promise<{ server: Server; port: number }> {
  const server = createServer((_req, res) => {
    setTimeout(() => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("venta cobrada");
    }, demoraMs);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: (server.address() as AddressInfo).port });
    });
  });
}

function pedir(port: number): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: "/pos/sales", method: "POST" }, (res) => {
      let body = "";
      res.on("data", (chunk: Buffer) => {
        body += chunk.toString();
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

const esperar = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("apagado sin cortar una venta (F10-SEC2-20)", () => {
  it("una petición en vuelo termina con 200 y el servidor deja de aceptar nuevas", async () => {
    const { server, port } = await servidorLento(300);
    const enVuelo = pedir(port);
    await esperar(50);

    const drenado = drainHttpServer(server, 5_000);
    await esperar(20);
    await expect(pedir(port)).rejects.toThrow();

    await expect(enVuelo).resolves.toEqual({ status: 200, body: "venta cobrada" });
    await expect(drenado).resolves.toBe("drained");
  });

  it("si una petición tarda más que el tope, corta y avisa que fue por tiempo", async () => {
    const { server, port } = await servidorLento(2_000);
    const enVuelo = pedir(port).catch(() => "cortada");
    await esperar(50);

    await expect(drainHttpServer(server, 200)).resolves.toBe("timeout");
    await expect(enVuelo).resolves.toBe("cortada");
  });

  it("con SIGTERM, Nest se cierra DESPUÉS de que termina la petición en vuelo", async () => {
    const { server, port } = await servidorLento(300);
    const orden: string[] = [];
    const app = {
      getHttpServer: () => server,
      close: jest.fn(async () => {
        orden.push("nest cerrado");
      }),
    };
    const salir = jest.fn();
    // Se espera a que salga, no un tiempo fijo: la conexión que terminó la suelta
    // un barrido cada 100 ms, así que cerrar puede tardar más que eso.
    const apagado = new Promise<void>((resolve) => salir.mockImplementation(() => resolve()));
    const avisos: string[] = [];
    const senales = new EventEmitter();
    installGracefulShutdown(app, {
      timeoutMs: 5_000,
      log: (mensaje) => avisos.push(mensaje),
      exit: salir,
      signals: senales,
    });

    const enVuelo = pedir(port).then((r) => {
      orden.push("venta respondida");
      return r;
    });
    await esperar(50);
    senales.emit("SIGTERM");
    senales.emit("SIGTERM"); // una segunda señal no repite el apagado

    await expect(enVuelo).resolves.toMatchObject({ status: 200 });
    await apagado;
    expect(orden).toEqual(["venta respondida", "nest cerrado"]);
    expect(app.close).toHaveBeenCalledTimes(1);
    expect(salir).toHaveBeenCalledWith(0);
    expect(avisos.join(" ")).toContain("SIGTERM");
  });
});
