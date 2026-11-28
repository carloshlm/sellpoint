import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import {
  almacenInicial,
  bearer,
  cargarStock,
  makePlatformAdmin,
  registerTenant,
  setTenantMarket,
  type TenantFixture,
} from "./support/billing-scenario";
import {
  abrirCuenta,
  type CuentaHttp,
  cobrar,
  crearMesa,
  dividir,
  encenderMesas,
  leerCuenta,
  paraVender,
  pedirRonda,
} from "./support/restaurant-http";
import { startTestApp } from "./support/start-test-app";

/**
 * F9-RESTO-30 — el restaurante de punta a punta, por HTTP: de la mesa a la
 * caja y de regreso.
 *
 * Una mesa de dos personas pide en dos rondas (tacos, que se arman con pollo y
 * tortillas; agua de jamaica, con flor y azúcar; y un refresco, que se vende
 * tal cual), pide la cuenta por persona y la caja cobra cada cuenta por su
 * folio. Lo que fija:
 *  - sin el módulo (un negocio en Pro), las mesas responden 402;
 *  - la caja encuentra cada `COT-` aunque su lista abra en «Del mostrador», y
 *    la carga para vender con el canal de mesa ya elegido;
 *  - tras la primera venta, la mesa sigue por cobrar y solo bajaron las
 *    existencias de los componentes de ESA cuenta;
 *  - tras la segunda, la cuenta queda `closed` y la mesa libre (el gancho del
 *    módulo, dentro de la venta);
 *  - cada renglón de venta conserva su origen (`source_module`, y en
 *    `source_ref` el renglón de la cuenta), cada venta lleva el canal de mesa
 *    y sus movimientos de inventario son los componentes de cada receta;
 *  - una cuenta con algo cobrado no se cancela (409), ni antes ni después de
 *    cerrarse.
 */
describe("Restaurante de punta a punta: de la mesa a la caja (F9-RESTO-30)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: TenantFixture;
  const http = () => request(app.getHttpServer());

  /** Un producto del catálogo por HTTP, con su unidad base y su precio. */
  async function producto(
    token: string,
    datos: { name: string; baseUnit: string; price: number; isComposite?: boolean },
  ): Promise<string> {
    const creado = await http()
      .post("/products")
      .set("Authorization", bearer(token))
      .send({ sku: `RES-${randomUUID().slice(0, 8)}`, ...datos })
      .expect(201);
    return (creado.body as { id: string }).id;
  }

  /** La receta de un compuesto, por el camino real (deja `is_composite` en sincronía). */
  async function receta(
    token: string,
    compuestoId: string,
    lines: { componentId: string; quantity: number }[],
  ): Promise<void> {
    await http()
      .post(`/products/${compuestoId}/composition`)
      .set("Authorization", bearer(token))
      .send({ lines })
      .expect(200);
  }

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await startTestApp(app);
    prisma = app.get(PrismaService);

    admin = await registerTenant(app, "resto-e2e-admin");
    await makePlatformAdmin(app, prisma, admin);
  });

  afterAll(async () => {
    await app.close();
  });

  it("un negocio en Pro no tiene mesas: ver el salón y abrir una cuenta responden 402", async () => {
    const negocio = await registerTenant(app, "resto-e2e-pro");
    await setTenantMarket(prisma, negocio.tenantId, "MX");
    await http()
      .patch(`/admin/billing/tenants/${negocio.tenantId}/subscription`)
      .set("Authorization", bearer(admin.token))
      .send({ planCode: "pro", reason: "e2e restaurante en Pro" })
      .expect(200);

    const salon = await http()
      .get("/restaurant/tables")
      .set("Authorization", bearer(negocio.token))
      .expect(402);
    expect(salon.body).toMatchObject({ code: "billing.module_not_enabled" });
    const apertura = await http()
      .post("/restaurant/orders")
      .set("Authorization", bearer(negocio.token))
      .send({ tableId: randomUUID(), guests: 2 })
      .expect(402);
    expect(apertura.body).toMatchObject({ code: "billing.module_not_enabled" });
  });

  it("dos rondas, la cuenta por persona y cada una cobrada en caja: la mesa se libera con la última y el inventario baja por receta", async () => {
    // ── Un restaurante en prueba Plus, con las mesas encendidas ────────────
    const fx = await registerTenant(app, "resto-e2e");
    await encenderMesas(app, fx.token);
    const almacen = await almacenInicial(prisma, fx.tenantId);
    const canal = await http()
      .post("/pos/sale-channels")
      .set("Authorization", bearer(fx.token))
      .send({ name: "En mesa", kind: "dine_in" })
      .expect(201);
    const canalId = (canal.body as { id: string }).id;
    await http()
      .put("/restaurant/settings")
      .set("Authorization", bearer(fx.token))
      .send({ dineInChannelId: canalId })
      .expect(200);

    const pollo = await producto(fx.token, {
      name: "Pollo deshebrado",
      baseUnit: "kg",
      price: 180,
    });
    const tortilla = await producto(fx.token, { name: "Tortilla", baseUnit: "unit", price: 2 });
    const flor = await producto(fx.token, { name: "Flor de jamaica", baseUnit: "gr", price: 1 });
    const azucar = await producto(fx.token, { name: "Azúcar", baseUnit: "gr", price: 1 });
    const refresco = await producto(fx.token, { name: "Refresco", baseUnit: "unit", price: 25 });
    const tacos = await producto(fx.token, {
      name: "Tacos de pollo",
      baseUnit: "unit",
      price: 90,
      isComposite: true,
    });
    const agua = await producto(fx.token, {
      name: "Agua de jamaica",
      baseUnit: "unit",
      price: 35,
      isComposite: true,
    });
    await receta(fx.token, tacos, [
      { componentId: pollo, quantity: 0.12 },
      { componentId: tortilla, quantity: 3 },
    ]);
    await receta(fx.token, agua, [
      { componentId: flor, quantity: 20 },
      { componentId: azucar, quantity: 30 },
    ]);
    await cargarStock(app, fx.token, almacen, pollo, 10);
    await cargarStock(app, fx.token, almacen, tortilla, 100);
    await cargarStock(app, fx.token, almacen, flor, 1000);
    await cargarStock(app, fx.token, almacen, azucar, 1000);
    await cargarStock(app, fx.token, almacen, refresco, 24);

    const existencias = async () => {
      const filas = await prisma.withTenantContext(fx.tenantId, (tx) =>
        tx.stockByWarehouse.findMany({
          where: {
            warehouseId: almacen,
            productId: { in: [pollo, tortilla, flor, azucar, refresco] },
          },
          select: { productId: true, quantity: true },
        }),
      );
      const de = (id: string) => filas.find((f) => f.productId === id)?.quantity.toString();
      return {
        pollo: de(pollo),
        tortilla: de(tortilla),
        flor: de(flor),
        azucar: de(azucar),
        refresco: de(refresco),
      };
    };
    const estadoDeLaMesa = async (mesaId: string) => {
      const mesas = await http()
        .get("/restaurant/tables")
        .set("Authorization", bearer(fx.token))
        .expect(200);
      return (mesas.body as { id: string; state: string }[]).find((m) => m.id === mesaId)?.state;
    };
    const cancelar = (orderId: string) =>
      http()
        .post(`/restaurant/orders/${orderId}/cancel`)
        .set("Authorization", bearer(fx.token))
        .send({ reason: "se quiso cancelar" })
        .expect(409);

    // ── La mesa: se abre, pide en dos rondas y pide la cuenta por persona ──
    const mesaId = await crearMesa(app, fx.token, almacen, "Mesa 4");
    await http().post("/pos/session").set("Authorization", bearer(fx.token)).send({}).expect(201);
    const orderId = await abrirCuenta(app, fx.token, mesaId, 2);
    expect(await estadoDeLaMesa(mesaId)).toBe("occupied");
    await pedirRonda(app, fx.token, orderId, [
      { productId: tacos, quantity: 1, seat: 1 },
      { productId: agua, quantity: 1, seat: 2 },
    ]);
    const conDosRondas = (await pedirRonda(app, fx.token, orderId, [
      { productId: tacos, quantity: 1, seat: 1 },
      { productId: refresco, quantity: 1, seat: 2 },
    ])) as CuentaHttp & { seats: { seat: number | null; lines: { id: string }[] }[] };
    const renglonesDe = (seat: number) =>
      (conDosRondas.seats.find((s) => s.seat === seat)?.lines ?? []).map((l) => l.id).sort();
    expect([renglonesDe(1).length, renglonesDe(2).length]).toEqual([2, 2]);

    const dividida = await dividir(app, fx.token, orderId, { mode: "by_seat" });
    expect(dividida.checks.map((c) => [c.checkNo, c.folio, c.status])).toEqual([
      [1, "COT-000001", "pending"],
      [2, "COT-000002", "pending"],
    ]);
    const [deLaUno, deLaDos] = dividida.checks;
    if (deLaUno === undefined || deLaDos === undefined) throw new Error("Faltan cuentas a pagar");

    // ── La caja encuentra cada COT- aunque su lista abra en «Del mostrador» ──
    for (const check of dividida.checks) {
      const lista = await http()
        .get("/pos/quotes")
        .query({ origin: "direct", folio: check.folio })
        .set("Authorization", bearer(fx.token))
        .expect(200);
      expect((lista.body as { rows: { folio: string }[] }).rows.map((r) => r.folio)).toEqual([
        check.folio,
      ]);
    }
    const inicial = await existencias();
    expect(inicial).toEqual({
      pollo: "10",
      tortilla: "100",
      flor: "1000",
      azucar: "1000",
      refresco: "24",
    });

    // ── La primera venta: la cuenta de la persona 1 (los tacos) ────────────
    const carga1 = await paraVender(app, fx.token, deLaUno.folio);
    expect(carga1.channel?.id).toBe(canalId);
    const venta1 = await cobrar(app, fx.token, carga1).expect(201);
    const venta1Id = (venta1.body as { id: string }).id;

    expect((await leerCuenta(app, fx.token, orderId)).status).toBe("open");
    expect(await estadoDeLaMesa(mesaId)).toBe("billing");
    expect(await existencias()).toEqual({ ...inicial, pollo: "9.76", tortilla: "94" });

    // Con una cuenta cobrada, la cuenta ya no se cancela, y nada cambia.
    const conCobro = await cancelar(orderId);
    expect(conCobro.body).toMatchObject({ code: "restaurant.order_has_charges" });
    const trasNegarla = await leerCuenta(app, fx.token, orderId);
    expect({
      status: trasNegarla.status,
      checks: trasNegarla.checks.map((c) => c.status),
    }).toEqual({ status: "open", checks: ["charged", "pending"] });

    // ── La segunda venta: la de la persona 2 cierra la cuenta ──────────────
    const carga2 = await paraVender(app, fx.token, deLaDos.folio);
    expect(carga2.channel?.id).toBe(canalId);
    const venta2 = await cobrar(app, fx.token, carga2).expect(201);
    const venta2Id = (venta2.body as { id: string }).id;

    const cerrada = await leerCuenta(app, fx.token, orderId);
    expect({ status: cerrada.status, checks: cerrada.checks.map((c) => c.status) }).toEqual({
      status: "closed",
      checks: ["charged", "charged"],
    });
    expect(await estadoDeLaMesa(mesaId)).toBe("free");
    expect(await existencias()).toEqual({
      pollo: "9.76",
      tortilla: "94",
      flor: "980",
      azucar: "970",
      refresco: "23",
    });
    const yaCerrada = await cancelar(orderId);
    expect(yaCerrada.body).toMatchObject({ code: "restaurant.order_not_open" });

    // ── Lo que quedó escrito en cada venta ─────────────────────────────────
    const escrito = await prisma.withTenantContext(fx.tenantId, async (tx) => {
      const ventas = await tx.sale.findMany({
        where: { id: { in: [venta1Id, venta2Id] } },
        orderBy: { folio: "asc" },
        select: {
          id: true,
          channelId: true,
          quoteId: true,
          items: {
            orderBy: { lineNo: "asc" },
            select: { productId: true, sourceModule: true, sourceRef: true },
          },
        },
      });
      const movimientos = await tx.stockMovement.findMany({
        where: { saleId: { in: [venta1Id, venta2Id] } },
        orderBy: { seq: "asc" },
        select: { saleId: true, productId: true, parentProductId: true, quantity: true },
      });
      return { ventas, movimientos };
    });
    expect(escrito.ventas.map((v) => [v.id, v.channelId, v.quoteId])).toEqual([
      [venta1Id, canalId, deLaUno.quoteId],
      [venta2Id, canalId, deLaDos.quoteId],
    ]);
    for (const [venta, seat] of [
      [escrito.ventas[0], 1],
      [escrito.ventas[1], 2],
    ] as const) {
      expect(venta?.items.every((i) => i.sourceModule === "restaurant")).toBe(true);
      expect(venta?.items.map((i) => i.sourceRef).sort()).toEqual(renglonesDe(seat));
    }

    // Los movimientos son los componentes de cada receta (el compuesto nunca
    // tiene existencias), cada uno con el compuesto que lo originó.
    const sumaPor = (saleId: string) => {
      const suma = new Map<string, { parent: string | null; total: number }>();
      for (const m of escrito.movimientos.filter((x) => x.saleId === saleId)) {
        const previo = suma.get(m.productId);
        suma.set(m.productId, {
          parent: m.parentProductId,
          total: (previo?.total ?? 0) + Number(m.quantity),
        });
      }
      return Object.fromEntries(
        [...suma.entries()].map(([id, v]) => [id, { parent: v.parent, total: v.total }]),
      );
    };
    expect(sumaPor(venta1Id)).toEqual({
      [pollo]: { parent: tacos, total: 0.24 },
      [tortilla]: { parent: tacos, total: 6 },
    });
    expect(sumaPor(venta2Id)).toEqual({
      [flor]: { parent: agua, total: 20 },
      [azucar]: { parent: agua, total: 30 },
      [refresco]: { parent: null, total: 1 },
    });
  });
});
