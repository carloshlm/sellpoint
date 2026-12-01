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
  crearProducto,
  registerTenant,
  type TenantFixture,
} from "./support/billing-scenario";
import { textoDelPdf } from "./support/pdf-text";
import { startTestApp } from "./support/start-test-app";

/**
 * F9-RESTO-14 a 17 por HTTP — pedir la cuenta, imprimirla, cobrarla en caja y
 * que la venta cierre la cuenta de la mesa.
 *
 * Lo que fija:
 *  - `POST /restaurant/orders/:id/checks` emite una cotización por persona,
 *    que la caja encuentra por su folio y cobra;
 *  - la primera venta deja la cuenta abierta y la mesa ocupada; la última la
 *    cierra y libera la mesa (el gancho del módulo, dentro de la venta);
 *  - el ticket de la venta dice la mesa, «Cuenta 1 de 2» y «Cobradas: 1 de 2»
 *    (F10-RESTO-CUENTAS), también al reimprimirlo (las anotaciones se
 *    guardan en la venta);
 *  - la reintentada con la misma `Idempotency-Key` devuelve la venta guardada
 *    sin volver a correr el gancho;
 *  - cobrar la cuenta de una mesa desde una caja de OTRA sucursal → 409
 *    `restaurant.wrong_warehouse` y la venta no existe: ni folio, ni
 *    existencias movidas, y la cotización sigue esperando.
 */
describe("Restaurante: la venta cierra la cuenta de la mesa (F9-RESTO-16)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());

  interface Restaurante {
    fx: TenantFixture;
    almacen: string;
    productoId: string;
    mesaId: string;
  }

  interface Cuenta {
    id: string;
    status: string;
    checks: { id: string; quoteId: string; folio: string; checkNo: number; status: string }[];
  }

  /** Un negocio en prueba Plus con las mesas encendidas, un platillo con existencias y una mesa. */
  async function restaurante(prefijo: string): Promise<Restaurante> {
    const fx = await registerTenant(app, prefijo);
    await http()
      .patch("/tenants/me")
      .set("Authorization", bearer(fx.token))
      .send({ usesRestaurant: true })
      .expect(200);
    const almacen = await almacenInicial(prisma, fx.tenantId);
    const productoId = (await crearProducto(app, fx.token, 50)).id;
    await cargarStock(app, fx.token, almacen, productoId, 100);
    const mesa = await http()
      .post("/restaurant/tables")
      .set("Authorization", bearer(fx.token))
      .send({ warehouseId: almacen, name: "Mesa 1", seats: 4 })
      .expect(201);
    return { fx, almacen, productoId, mesaId: (mesa.body as { id: string }).id };
  }

  /** Abre la cuenta de la mesa, pide un platillo por persona y la divide por persona. */
  async function cuentaDividida(r: Restaurante, mesaId = r.mesaId): Promise<Cuenta> {
    const abierta = await http()
      .post("/restaurant/orders")
      .set("Authorization", bearer(r.fx.token))
      .send({ tableId: mesaId, guests: 2 })
      .expect(201);
    const orderId = (abierta.body as { id: string }).id;
    await http()
      .post(`/restaurant/orders/${orderId}/lines`)
      .set("Authorization", bearer(r.fx.token))
      .send({
        lines: [
          { productId: r.productoId, quantity: 1, seat: 1 },
          { productId: r.productoId, quantity: 2, seat: 2 },
        ],
      })
      .expect(201);
    const dividida = await http()
      .post(`/restaurant/orders/${orderId}/checks`)
      .set("Authorization", bearer(r.fx.token))
      .send({ mode: "by_seat" })
      .expect(201);
    return dividida.body as Cuenta;
  }

  /** Lo que hace la caja con un folio: lo carga para cobrar y lo cobra (y espera `status`). */
  async function cobrar(r: Restaurante, folio: string, status: number, idempotencyKey?: string) {
    const paraVender = await http()
      .get(`/pos/quotes/folio/${folio}/for-sale`)
      .set("Authorization", bearer(r.fx.token))
      .expect(200);
    const cuerpo = paraVender.body as {
      id: string;
      lines: { quantity: string; item: { quoteLineId: string } }[];
    };
    const req = http().post("/pos/sales").set("Authorization", bearer(r.fx.token));
    if (idempotencyKey !== undefined) req.set("Idempotency-Key", idempotencyKey);
    return req
      .send({
        paymentMethod: "cash",
        quoteId: cuerpo.id,
        lines: cuerpo.lines.map((l) => ({
          productId: r.productoId,
          quoteLineId: l.item.quoteLineId,
          quantity: Number(l.quantity),
        })),
      })
      .expect(status);
  }

  const cuenta = async (r: Restaurante, id: string) =>
    (
      await http()
        .get(`/restaurant/orders/${id}`)
        .set("Authorization", bearer(r.fx.token))
        .expect(200)
    ).body as Cuenta;

  const estadoDeLaMesa = async (r: Restaurante, mesaId = r.mesaId) => {
    const mesas = await http()
      .get("/restaurant/tables")
      .set("Authorization", bearer(r.fx.token))
      .expect(200);
    return (mesas.body as { id: string; state: string }[]).find((m) => m.id === mesaId)?.state;
  };

  const ticket = async (r: Restaurante, saleId: string) =>
    textoDelPdf(
      (
        await http()
          .get(`/pos/sales/${saleId}/ticket`)
          .set("Authorization", bearer(r.fx.token))
          .buffer(true)
          .parse((res, cb) => {
            const trozos: Buffer[] = [];
            res.on("data", (c: Buffer) => trozos.push(c));
            res.on("end", () => cb(null, Buffer.concat(trozos)));
          })
          .expect(200)
      ).body as Buffer,
    );

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await startTestApp(app);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  it("la primera cuenta deja la mesa ocupada; la última la cierra; el ticket dice la mesa, también al reimprimir", async () => {
    const r = await restaurante("resto-sale");
    await http().post("/pos/session").set("Authorization", bearer(r.fx.token)).send({}).expect(201);
    const dividida = await cuentaDividida(r);
    expect(dividida.checks.map((c) => [c.checkNo, c.folio, c.status])).toEqual([
      [1, "COT-000001", "pending"],
      [2, "COT-000002", "pending"],
    ]);

    // F9-RESTO-17: el papel de la cuenta antes de pagar, por HTTP.
    const papelDeLaCuenta = textoDelPdf(
      (
        await http()
          .get(`/restaurant/checks/${dividida.checks[0]?.id}/ticket?width=80`)
          .set("Authorization", bearer(r.fx.token))
          .buffer(true)
          .parse((res, cb) => {
            const trozos: Buffer[] = [];
            res.on("data", (c: Buffer) => trozos.push(c));
            res.on("end", () => cb(null, Buffer.concat(trozos)));
          })
          .expect(200)
      ).body as Buffer,
    );
    expect(papelDeLaCuenta).toContain("*** CUENTA ***");
    expect(papelDeLaCuenta).toContain("MESA 1");
    expect(papelDeLaCuenta).toContain("1 de 2");

    const primera = await cobrar(r, "COT-000001", 201);
    expect((primera.body as { annotations: unknown }).annotations).toEqual([
      {
        sourceModule: "restaurant",
        labelKey: "restaurant.saleAnnotation.table",
        value: "1",
        emphasis: true,
      },
      {
        sourceModule: "restaurant",
        labelKey: "restaurant.saleAnnotation.check",
        value: "1 de 2",
        emphasis: false,
      },
      {
        sourceModule: "restaurant",
        labelKey: "restaurant.saleAnnotation.charged",
        value: "1 de 2",
        emphasis: false,
        printed: false,
      },
    ]);
    expect((await cuenta(r, dividida.id)).status).toBe("open");
    expect(await estadoDeLaMesa(r)).toBe("billing");

    const clave = "resto-sale-ultima";
    const ultima = await cobrar(r, "COT-000002", 201, clave);
    const ultimaId = (ultima.body as { id: string }).id;
    expect(
      (ultima.body as { annotations: { labelKey: string; value: string }[] }).annotations.map(
        (a) => [a.labelKey, a.value],
      ),
    ).toEqual([
      ["restaurant.saleAnnotation.table", "1"],
      ["restaurant.saleAnnotation.check", "2 de 2"],
      ["restaurant.saleAnnotation.charged", "2 de 2"],
    ]);
    const cerrada = await cuenta(r, dividida.id);
    expect(cerrada.status).toBe("closed");
    expect(cerrada.checks.map((c) => c.status)).toEqual(["charged", "charged"]);
    expect(await estadoDeLaMesa(r)).toBe("free");

    // La reintentada devuelve la venta guardada y el gancho no vuelve a correr.
    const reintento = await http()
      .post("/pos/sales")
      .set("Authorization", bearer(r.fx.token))
      .set("Idempotency-Key", clave)
      .send({ paymentMethod: "cash", lines: [{ productId: r.productoId, quantity: 1 }] })
      .expect(201);
    expect((reintento.body as { id: string }).id).toBe(ultimaId);
    const cierres = await prisma.withTenantContext(r.fx.tenantId, (tx) =>
      tx.auditLog.count({ where: { action: "restaurant.order.close", resourceId: dividida.id } }),
    );
    expect(cierres).toBe(1);

    // El papel de la venta dice la mesa y de qué cuenta es; el reimpreso, igual.
    const papel = await ticket(r, (primera.body as { id: string }).id);
    expect(papel).toContain("MESA 1");
    expect(papel).toContain("Cuenta");
    expect(papel).toContain("1 de 2");
    // «Cobradas» es control interno (Carlos, 2026-12-01): se ve en la caja, no en el papel.
    expect(papel).not.toContain("Cobradas");
    expect(await ticket(r, (primera.body as { id: string }).id)).toBe(papel);
  });

  it("la cuenta de una mesa del Norte no se cobra en una caja del Centro: 409 y la venta no existe", async () => {
    const r = await restaurante("resto-wrong-wh");
    const norte = await prisma.withTenantContext(r.fx.tenantId, (tx) =>
      tx.warehouse.create({
        data: { tenantId: r.fx.tenantId, code: "NTE", name: "Norte" },
        select: { id: true },
      }),
    );
    await cargarStock(app, r.fx.token, norte.id, r.productoId, 100);
    const mesaNorte = await http()
      .post("/restaurant/tables")
      .set("Authorization", bearer(r.fx.token))
      .send({ warehouseId: norte.id, name: "Mesa 1", seats: 4 })
      .expect(201);
    // El turno es del almacén asignado (el Centro).
    await http().post("/pos/session").set("Authorization", bearer(r.fx.token)).send({}).expect(201);
    const dividida = await cuentaDividida(r, (mesaNorte.body as { id: string }).id);
    const ventasAntes = await prisma.withTenantContext(r.fx.tenantId, (tx) =>
      tx.sale.count({ where: { tenantId: r.fx.tenantId } }),
    );
    const movimientosAntes = await prisma.withTenantContext(r.fx.tenantId, (tx) =>
      tx.stockMovement.count({ where: { tenantId: r.fx.tenantId } }),
    );

    const res = await cobrar(r, dividida.checks[0]?.folio ?? "", 409);

    expect(res.body).toMatchObject({
      code: "restaurant.wrong_warehouse",
      message: "Esta cuenta es de la sucursal «Norte»: cóbrala en una caja de esa sucursal.",
    });
    const despues = await prisma.withTenantContext(r.fx.tenantId, async (tx) => ({
      ventas: await tx.sale.count({ where: { tenantId: r.fx.tenantId } }),
      movimientos: await tx.stockMovement.count({ where: { tenantId: r.fx.tenantId } }),
      cotizacion: (
        await tx.quote.findUniqueOrThrow({ where: { id: dividida.checks[0]?.quoteId ?? "" } })
      ).status,
    }));
    expect(despues).toEqual({
      ventas: ventasAntes,
      movimientos: movimientosAntes,
      cotizacion: "open",
    });
  });
});
