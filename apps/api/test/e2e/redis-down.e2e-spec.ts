import { type INestApplication, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { createRedisClient, REDIS_CLIENT } from "../../src/infrastructure/redis/redis.module";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import {
  almacenInicial,
  bearer,
  cargarStock,
  crearProducto,
  registerTenant,
  type TenantFixture,
} from "./support/billing-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-SEC2-05 — si Redis se detiene, se sigue vendiendo (2026-12-19).
 *
 * Redis guarda en memoria lo que se puede reconstruir: los permisos del plan,
 * los contadores de intentos, la versión de los permisos. Con el cliente de
 * ioredis en sus valores por omisión, cada consulta a un Redis caído esperaba
 * hasta 20 reintentos: una ruta tardó más de un minuto y la siguiente respondió
 * 500. Aquí el API arranca con el MISMO cliente de producción apuntando a un
 * puerto donde no hay nada, y todo lo que hace falta para cobrar tiene que
 * funcionar: dar de alta el negocio, entrar, cargar existencias, abrir la caja
 * y cobrar. Abrir la caja y cobrar, en menos de 2 segundos cada uno.
 *
 * Las pruebas corren con el límite de peticiones apagado (test/setup-env.js);
 * aquí se prende, porque en producción ese conteo corre en CADA petición y es
 * lo primero que toca Redis al cobrar.
 */
jest.setTimeout(120_000);

describe("si Redis se detiene, se sigue vendiendo (F10-SEC2-05)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let avisos: jest.SpyInstance;
  const http = () => request(app.getHttpServer());

  /** Corre la petición y devuelve cuánto tardó, para revisar el tope de 2 s. */
  async function medir<T>(paso: () => Promise<T>): Promise<{ resultado: T; ms: number }> {
    const inicio = Date.now();
    const resultado = await paso();
    return { resultado, ms: Date.now() - inicio };
  }

  beforeAll(async () => {
    avisos = jest.spyOn(Logger.prototype, "warn");
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      // El puerto 1 no tiene a nadie escuchando: es Redis detenido.
      .overrideProvider(REDIS_CLIENT)
      .useFactory({ factory: () => createRedisClient("redis://127.0.0.1:1") })
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await startTestApp(app);
    app.get(ConfigService).set("THROTTLE_ENABLED", true);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
    avisos.mockRestore();
  });

  it("con Redis caído se da de alta un negocio, se abre la caja y se cobra en menos de 2 s", async () => {
    const alta = await medir(() => registerTenant(app, "sin-redis"));
    const fx: TenantFixture = alta.resultado;
    const almacen = await almacenInicial(prisma, fx.tenantId);
    const producto = await crearProducto(app, fx.token, 25);
    await cargarStock(app, fx.token, almacen, producto.id, 10);

    const caja = await medir(() =>
      http()
        .post("/pos/session")
        .set("Authorization", bearer(fx.token))
        .send({ warehouseId: almacen, openingCash: 500 }),
    );
    expect(caja.resultado.status).toBe(201);

    const venta = await medir(() =>
      http()
        .post("/pos/sales")
        .set("Authorization", bearer(fx.token))
        .send({ paymentMethod: "cash", lines: [{ productId: producto.id, quantity: 2 }] }),
    );
    expect(venta.resultado.status).toBe(201);
    expect((venta.resultado.body as { total: string }).total).toBe("50");
    expect(venta.ms).toBeLessThan(2000);
    expect(caja.ms).toBeLessThan(2000);

    // El registro avisa que Redis se cayó, una vez y no en cada reintento.
    const caidas = avisos.mock.calls.filter((llamada) =>
      String(llamada[0]).startsWith("Redis inalcanzable, el API sigue sin él"),
    );
    expect(caidas).toHaveLength(1);
    // El límite de peticiones sí corrió, y siguió sin Redis en lugar de fallar.
    const sinLimite = avisos.mock.calls.filter((llamada) =>
      String(llamada[0]).startsWith("Redis inalcanzable, el límite de peticiones queda en pausa"),
    );
    expect(sinLimite).toHaveLength(1);
  });

  it("/health contesta enseguida que Redis está caído, en lugar de quedarse esperando", async () => {
    const salud = await medir(() => http().get("/health"));

    expect(salud.resultado.status).toBe(503);
    expect(salud.ms).toBeLessThan(2000);
  });
});
