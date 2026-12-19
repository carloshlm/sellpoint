import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { Logger } from "@nestjs/common";
import type { Redis } from "ioredis";
import { createRedisClient, RedisModule } from "./redis.module";

describe("RedisModule", () => {
  it("cierra la conexión de Redis en onModuleDestroy (sin esto, jest/el proceso nunca terminan — handle abierto)", async () => {
    const redisMock = { quit: jest.fn().mockResolvedValue("OK") };
    const module = new RedisModule(redisMock as never);

    await module.onModuleDestroy();

    expect(redisMock.quit).toHaveBeenCalledTimes(1);
  });
});

/**
 * F10-SEC2-05: Redis que se cuelga sin cortar la conexión (pausado, sin
 * memoria, un TCP a medias). Un servidor de mentiras contesta como Redis hasta
 * que `colgado` se prende, y desde ahí acepta consultas sin responder nunca.
 * Sin `socketTimeout`, cada consulta esperaría el tope completo, una tras otra.
 */
describe("createRedisClient con Redis colgado", () => {
  const INFO = "# Server\r\nloading:0\r\n";
  let servidor: Server;
  let sockets: Socket[];
  let colgado: boolean;
  let client: Redis;

  beforeEach(async () => {
    sockets = [];
    colgado = false;
    servidor = createServer((socket) => {
      sockets.push(socket);
      socket.on("data", (datos) => {
        if (colgado) return;
        // ioredis saluda con HELLO, CLIENT SETINFO e INFO, a veces en un solo
        // paquete: se contesta cada comando. Cualquier otro es un GET vacío.
        const comandos = [...datos.toString().matchAll(/\*\d+\r\n\$\d+\r\n([^\r]+)\r\n/g)].map(
          ([, nombre]) => (nombre ?? "").toLowerCase(),
        );
        for (const comando of comandos) {
          if (comando === "hello") socket.write("-ERR unknown command 'hello'\r\n");
          else if (comando === "client") socket.write("+OK\r\n");
          else if (comando === "info") socket.write(`$${INFO.length}\r\n${INFO}\r\n`);
          else socket.write("$-1\r\n");
        }
      });
    });
    await new Promise<void>((resolve) => servidor.listen(0, "127.0.0.1", resolve));
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
  });

  afterEach(async () => {
    client.disconnect();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => servidor.close(() => resolve()));
    jest.restoreAllMocks();
  });

  it("cuando Redis deja de contestar, la conexión se cierra y las consultas fallan al instante", async () => {
    const { port } = servidor.address() as AddressInfo;
    client = createRedisClient(`redis://127.0.0.1:${port}`);
    await new Promise<void>((resolve) => client.once("ready", () => resolve()));
    await expect(client.get("llave")).resolves.toBeNull();

    colgado = true;
    await expect(client.get("llave")).rejects.toThrow("Command timed out");
    await new Promise<void>((resolve) => client.once("error", () => resolve()));

    const inicio = Date.now();
    await expect(client.get("llave")).rejects.toThrow();
    expect(Date.now() - inicio).toBeLessThan(100);
    expect(Logger.prototype.warn).toHaveBeenCalledTimes(1);
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      expect.stringMatching(/^Redis inalcanzable, el API sigue sin él .*Socket timeout/),
    );
  }, 10_000);
});
