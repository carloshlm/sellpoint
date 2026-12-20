import { randomInt, randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { RESTAURANT_POLL_LIMIT } from "../../src/modules/restaurant/restaurant-poll-throttle";
import { TableOccupancyService } from "../../src/modules/restaurant/table-occupancy.service";
import {
  almacenInicial,
  bearer,
  cargarStock,
  crearProducto,
  registerTenant,
  type TenantFixture,
} from "./support/billing-scenario";
import { usuarioConRol } from "./support/medical-clinic-scenario";
import {
  abrirCuenta,
  cobrar,
  crearMesa,
  dividir,
  encenderMesas,
  paraVender,
  pedirRonda,
} from "./support/restaurant-http";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-SEC2-17 — el salón del restaurante gasta menos (2026-12-19).
 *
 * «El refresco automático de muchos celulares en el mismo wifi no frena a la
 * caja ni llega a su límite. Verificar: 40 celulares simulados en local y la
 * caja cobra normal.»
 *
 * Los celulares de los meseros y la caja salen a internet por la misma IP, la
 * del wifi del local. Aquí cada «wifi» es una IP inventada en
 * `X-Forwarded-For` (con `trust proxy`, como `main.ts`), una distinta en cada
 * prueba: así ningún balde se comparte con otra prueba que corra a la vez.
 *
 * Las pruebas corren con el límite de peticiones apagado (test/setup-env.js);
 * las que miden el límite lo prenden solo mientras corren.
 */
jest.setTimeout(120_000);

/** Cuántos celulares simula la prueba: los que pidió Carlos. */
const PHONES = 40;

/** Una IP de prueba (198.18.0.0/15, reservada para mediciones) que no se repite. */
function newWifiIp(): string {
  return `198.18.${randomInt(0, 256)}.${randomInt(1, 255)}`;
}

describe("el salón del restaurante gasta menos (F10-SEC2-17)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let config: ConfigService;
  const http = () => request(app.getHttpServer());

  interface Restaurant {
    fx: TenantFixture;
    warehouseId: string;
    productId: string;
    tableIds: string[];
  }

  /** Un restaurante con las mesas encendidas, dos mesas, un platillo con existencias y la caja abierta. */
  async function setUpRestaurant(prefix: string): Promise<Restaurant> {
    const fx = await registerTenant(app, prefix);
    await encenderMesas(app, fx.token);
    const warehouseId = await almacenInicial(prisma, fx.tenantId);
    const productId = (await crearProducto(app, fx.token, 50)).id;
    await cargarStock(app, fx.token, warehouseId, productId, 100);
    const tableIds = [
      await crearMesa(app, fx.token, warehouseId, "Mesa 1"),
      await crearMesa(app, fx.token, warehouseId, "Mesa 2"),
    ];
    await http().post("/pos/session").set("Authorization", bearer(fx.token)).send({}).expect(201);
    return { fx, warehouseId, productId, tableIds };
  }

  /** El salón como lo pide el celular de un mesero: la sucursal y solo las mesas activas. */
  function fetchFloor(r: Restaurant, wifi?: string) {
    const req = http()
      .get(`/restaurant/tables?warehouseId=${r.warehouseId}&active=true`)
      .set("Authorization", bearer(r.fx.token));
    return wifi === undefined ? req : req.set("X-Forwarded-For", wifi);
  }

  async function tableStates(r: Restaurant): Promise<Record<string, string>> {
    const res = await fetchFloor(r).expect(200);
    return Object.fromEntries(
      (res.body as { id: string; state: string }[]).map((m) => [m.id, m.state]),
    );
  }

  /** Corre `total` peticiones en tandas de `batchSize` a la vez y devuelve sus códigos, en orden. */
  async function inBatches(
    total: number,
    batchSize: number,
    send: () => request.Test,
  ): Promise<number[]> {
    const statuses: number[] = [];
    for (let done = 0; done < total; done += batchSize) {
      const count = Math.min(batchSize, total - done);
      const responses = await Promise.all(Array.from({ length: count }, () => send()));
      statuses.push(...responses.map((r) => r.status));
    }
    return statuses;
  }

  /** Prende el límite de peticiones solo mientras corre `step`. */
  async function withThrottling<T>(step: () => Promise<T>): Promise<T> {
    config.set("THROTTLE_ENABLED", true);
    try {
      return await step();
    } finally {
      config.set("THROTTLE_ENABLED", false);
    }
  }

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    // Como main.ts: sin esto, Express ignora X-Forwarded-For y todas las
    // peticiones serían de 127.0.0.1, la IP que comparten todas las pruebas.
    (app as unknown as NestExpressApplication).set("trust proxy", 1);
    await startTestApp(app);
    prisma = app.get(PrismaService);
    config = app.get(ConfigService);
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("40 celulares en el mismo wifi refrescan el salón más veces que todo el límite de esa IP, y la caja del mismo wifi cobra normal", async () => {
    const r = await setUpRestaurant("salon-wifi");
    const wifi = newWifiIp();
    const globalLimit = config.get<number>("THROTTLE_GLOBAL_LIMIT") ?? 0;
    // Vueltas de los 40 celulares hasta pasar el límite global de la IP entero.
    const rounds = Math.ceil((globalLimit + 1) / PHONES);
    const reads = rounds * PHONES;
    expect(reads).toBeGreaterThan(globalLimit);
    expect(reads).toBeLessThan(RESTAURANT_POLL_LIMIT);

    const { floorStatuses, sale } = await withThrottling(async () => ({
      floorStatuses: await inBatches(reads, PHONES, () => fetchFloor(r, wifi)),
      sale: await http()
        .post("/pos/sales")
        .set("Authorization", bearer(r.fx.token))
        .set("X-Forwarded-For", wifi)
        .send({ paymentMethod: "cash", lines: [{ productId: r.productId, quantity: 2 }] }),
    }));

    expect(floorStatuses.filter((status) => status !== 200)).toEqual([]);
    expect(sale.status).toBe(201);
    expect((sale.body as { total: string }).total).toBe("100");
  });

  it("el resto de las rutas conserva el límite global por IP, y el salón sigue respondiendo cuando ese límite se agota", async () => {
    const wifi = newWifiIp();
    const r = await setUpRestaurant("salon-global");
    const globalLimit = config.get<number>("THROTTLE_GLOBAL_LIMIT") ?? 0;

    const { posStatuses, afterLimit, floorRead } = await withThrottling(async () => {
      // Sin sesión, para no gastar más que el conteo: cada una responde 401
      // hasta que la IP agota su límite.
      const posStatuses = await inBatches(globalLimit, 50, () =>
        http().get("/pos/session").set("X-Forwarded-For", wifi),
      );
      const afterLimit = await http()
        .get("/pos/session")
        .set("Authorization", bearer(r.fx.token))
        .set("X-Forwarded-For", wifi);
      const floorRead = await fetchFloor(r, wifi);
      return { posStatuses, afterLimit, floorRead };
    });

    expect(posStatuses.filter((status) => status !== 401)).toEqual([]);
    expect(afterLimit.status).toBe(429);
    expect(floorRead.status).toBe(200);
  });

  it("el refresco del salón también tiene su tope por IP: quien pega sin sesión no pasa sin límite", async () => {
    const wifi = newWifiIp();
    const r = await setUpRestaurant("salon-tope");

    const { withinCap, overCap } = await withThrottling(async () => ({
      withinCap: await inBatches(RESTAURANT_POLL_LIMIT, 50, () =>
        http()
          .get(`/restaurant/tables?warehouseId=${r.warehouseId}&active=true`)
          .set("X-Forwarded-For", wifi),
      ),
      overCap: await http()
        .get(`/restaurant/tables?warehouseId=${r.warehouseId}&active=true`)
        .set("X-Forwarded-For", wifi),
    }));

    expect(withinCap.filter((status) => status !== 401)).toEqual([]);
    expect(overCap.status).toBe(429);
  });

  it("cuarenta celulares que piden el salón a la vez cuestan un solo cálculo, y lo que cambia se ve en la siguiente lectura", async () => {
    const r = await setUpRestaurant("salon-memoria");
    const [table1] = r.tableIds as [string, string];
    const occupancySpy = jest.spyOn(app.get(TableOccupancyService), "occupancyOf");

    const floors = await Promise.all(
      Array.from({ length: PHONES }, () => fetchFloor(r).expect(200)),
    );

    expect(occupancySpy).toHaveBeenCalledTimes(1);
    const firstBody = JSON.stringify(floors[0]?.body);
    expect(floors.every((s) => JSON.stringify(s.body) === firstBody)).toBe(true);

    // Lo que hace el mesero se ve enseguida, sin esperar a que caduque nada.
    const orderId = await abrirCuenta(app, r.fx.token, table1, 2);
    expect((await tableStates(r))[table1]).toBe("occupied");
    await pedirRonda(app, r.fx.token, orderId, [{ productId: r.productId, quantity: 1, seat: 1 }]);
    const order = await dividir(app, r.fx.token, orderId, { mode: "single" });
    expect((await tableStates(r))[table1]).toBe("billing");

    // Y lo que cobra la caja, también: la mesa queda libre en la siguiente lectura.
    const folio = order.checks[0]?.folio ?? "";
    await cobrar(app, r.fx.token, await paraVender(app, r.fx.token, folio)).expect(201);
    expect((await tableStates(r))[table1]).toBe("free");
  });

  it("la memoria del salón no cruza negocios ni sucursales", async () => {
    const a = await setUpRestaurant("salon-negocio-a");
    const b = await setUpRestaurant("salon-negocio-b");

    // Dos negocios con la misma forma de pedir: cada uno ve solo sus mesas.
    const floorA = (await fetchFloor(a).expect(200)).body as { id: string }[];
    const floorB = (await fetchFloor(b).expect(200)).body as { id: string }[];
    expect(floorA.map((m) => m.id).sort()).toEqual([...a.tableIds].sort());
    expect(floorB.map((m) => m.id).sort()).toEqual([...b.tableIds].sort());

    // Una segunda sucursal, con su mesa, y alguien que solo ve la primera.
    const terrace = await prisma.withTenantContext(a.fx.tenantId, async (tx) => {
      const created = await tx.warehouse.create({
        data: { tenantId: a.fx.tenantId, code: `WH-${randomUUID().slice(0, 8)}`, name: "Terraza" },
        select: { id: true },
      });
      return created.id;
    });
    const terraceTable = await crearMesa(app, a.fx.token, terrace, "Terraza 1");
    const viewerToken = await usuarioConRol(app, a.fx, "viewer", "salon-consulta");
    const userIdOf = (token: string) =>
      (
        JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()) as {
          sub: string;
        }
      ).sub;
    await http()
      .put(`/users/${userIdOf(viewerToken)}/warehouse-scope`)
      .set("Authorization", bearer(a.fx.token))
      .send({ warehouseIds: [a.warehouseId] })
      .expect(200);

    const allTableIds = async (token: string) =>
      (
        (
          await http()
            .get("/restaurant/tables?active=true")
            .set("Authorization", bearer(token))
            .expect(200)
        ).body as { id: string }[]
      )
        .map((m) => m.id)
        .sort();

    // La dueña ve las dos sucursales; enseguida, quien solo ve la primera pide lo mismo.
    expect(await allTableIds(a.fx.token)).toEqual([...a.tableIds, terraceTable].sort());
    expect(await allTableIds(viewerToken)).toEqual([...a.tableIds].sort());

    // La dueña pide la otra sucursal; enseguida, quien no la ve recibe el 403 de siempre.
    await http()
      .get(`/restaurant/tables?warehouseId=${terrace}&active=true`)
      .set("Authorization", bearer(a.fx.token))
      .expect(200);
    await http()
      .get(`/restaurant/tables?warehouseId=${terrace}&active=true`)
      .set("Authorization", bearer(viewerToken))
      .expect(403);
  });
});
