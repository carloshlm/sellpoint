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
import {
  abrirCuenta,
  type CuentaHttp,
  cobrar,
  conPlazo,
  crearMesa,
  dividir,
  encenderMesas,
  esperarDetenidoPor,
  leerCuenta,
  paraVender,
  pedirRonda,
  retenerCuenta,
  retenerSerie,
} from "./support/restaurant-http";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-RESTO-CUENTAS — «Anular cobro» en el MISMO instante que otra cosa
 * toca el turno, la cotización o la cuenta de la mesa.
 *
 * Anular toma los candados en el orden de un cobro: turno → venta →
 * inventario (la caja, `anularParaModulo`) → cotización → cuenta abierta (el
 * módulo). Lo que fija, sin pausas a ciegas (cada petición se ve llegar a su
 * candado en `pg_blocking_pids` antes de soltar el siguiente):
 *  - anular mientras la caja cobra OTRA cuenta del mismo turno, llegue quien
 *    llegue primero al turno: 200 y 201, nunca 40P01 (un 500);
 *  - si esa venta cobra la última cuenta y cierra la mesa primero, la
 *    anulación responde 409 y se deshace ENTERA: la venta sigue cobrada, el
 *    inventario y el efectivo no se mueven;
 *  - contra «Rehacer» de la misma cuenta: la anulación 200 y el rehacer
 *    encuentra la cuenta ya cancelada y responde 200 sin cambiar nada;
 *  - el doble clic: uno 200 y el otro 409 `restaurant.check_not_charged`; la
 *    venta se anula y el inventario regresa UNA vez.
 */
describe("Restaurante: anular el cobro de una cuenta mientras otro toca la mesa o el turno", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());

  interface Mesa {
    fx: TenantFixture;
    almacen: string;
    productoId: string;
    orderId: string;
    cuenta: CuentaHttp;
    /** La venta que cobró la primera cuenta a pagar. */
    ventaId: string;
  }

  /**
   * Un negocio con el turno abierto (fondo $0) y una mesa de `personas`, un
   * platillo de $50 por persona, dividida por persona y con la primera cuenta
   * ya cobrada en efectivo.
   */
  async function mesaConUnaCobrada(prefijo: string, personas: number): Promise<Mesa> {
    const fx = await registerTenant(app, prefijo);
    await encenderMesas(app, fx.token);
    const almacen = await almacenInicial(prisma, fx.tenantId);
    const productoId = (await crearProducto(app, fx.token, 50)).id;
    await cargarStock(app, fx.token, almacen, productoId, 100);
    const mesaId = await crearMesa(app, fx.token, almacen);
    await http().post("/pos/session").set("Authorization", bearer(fx.token)).send({}).expect(201);
    const orderId = await abrirCuenta(app, fx.token, mesaId, personas);
    await pedirRonda(
      app,
      fx.token,
      orderId,
      Array.from({ length: personas }, (_, i) => ({
        productId: productoId,
        quantity: 1,
        seat: i + 1,
      })),
    );
    const cuenta = await dividir(app, fx.token, orderId, { mode: "by_seat" });
    const primera = cuenta.checks[0];
    if (primera === undefined) throw new Error("Falta la primera cuenta a pagar");
    const venta = await cobrar(
      app,
      fx.token,
      await paraVender(app, fx.token, primera.folio),
    ).expect(201);
    return {
      fx,
      almacen,
      productoId,
      orderId,
      cuenta,
      ventaId: (venta.body as { id: string }).id,
    };
  }

  const checkDe = (m: Mesa, i: number) => {
    const check = m.cuenta.checks[i];
    if (check === undefined) throw new Error(`Falta la cuenta a pagar ${i + 1}`);
    return check;
  };

  const anularCobro = (m: Mesa, checkId: string) =>
    http()
      .post(`/restaurant/orders/${m.orderId}/checks/${checkId}/void-charge`)
      .set("Authorization", bearer(m.fx.token))
      .send({ reason: "Cobró de más" })
      .then((r) => r);

  /** Lo que se mueve al anular, para ver que se movió una vez o ninguna. */
  const foto = (m: Mesa) =>
    prisma.withTenantContext(m.fx.tenantId, async (tx) => ({
      venta: (
        await tx.sale.findUniqueOrThrow({ where: { id: m.ventaId }, select: { status: true } })
      ).status,
      existencia: Number(
        (
          await tx.stockByWarehouse.findFirstOrThrow({
            where: { productId: m.productoId, warehouseId: m.almacen },
            select: { quantity: true },
          })
        ).quantity,
      ),
      devoluciones: await tx.stockMovement.count({
        where: { saleId: m.ventaId, reasonCode: "sale_return" },
      }),
      cotizaciones: await tx.quote.count({ where: { tenantId: m.fx.tenantId } }),
      anulacionesDeCobro: await tx.auditLog.count({
        where: { tenantId: m.fx.tenantId, action: "restaurant.check.void_charge" },
      }),
    }));

  const esperado = async (m: Mesa) =>
    Number(
      (
        (
          await http()
            .get("/pos/session/totals")
            .set("Authorization", bearer(m.fx.token))
            .expect(200)
        ).body as { expectedCash: string }
      ).expectedCash,
    );

  const estados = async (m: Mesa) => {
    const cuenta = await leerCuenta(app, m.fx.token, m.orderId);
    return { status: cuenta.status, checks: cuenta.checks.map((c) => [c.checkNo, c.status]) };
  };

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

  it("la caja cobra OTRA cuenta del mismo turno y llega primero al turno: la venta 201 y la anulación 200, nunca 500", async () => {
    const m = await mesaConUnaCobrada("resto-void-cruce-venta", 3);
    const carga = await paraVender(app, m.fx.token, checkDe(m, 1).folio);

    // La venta de la segunda sostiene el turno (FOR SHARE) y se detiene en la serie.
    const serie = await retenerSerie(prisma, m.fx.tenantId, "sale");
    const venta = cobrar(app, m.fx.token, carga).then((r) => r);
    const pidVenta = await esperarDetenidoPor(prisma, serie.pid);
    // La anulación llega al turno que la venta tiene tomado.
    const anulacion = anularCobro(m, checkDe(m, 0).id);
    await esperarDetenidoPor(prisma, pidVenta);

    await serie.soltar();
    const [rv, ra] = await conPlazo(Promise.all([venta, anulacion]), 15_000, "venta y anulación");

    expect({ venta: rv.status, anulacion: ra.status }).toEqual({ venta: 201, anulacion: 200 });
    expect(await estados(m)).toEqual({
      status: "open",
      checks: [
        [1, "canceled"],
        [1, "pending"],
        [2, "charged"],
        [3, "pending"],
      ],
    });
    expect((await foto(m)).venta).toBe("canceled");
    expect(await esperado(m)).toBe(50);
  }, 60_000);

  it("la anulación llega primero al turno y la caja cobra OTRA cuenta: la anulación 200 y la venta 201, nunca 500", async () => {
    const m = await mesaConUnaCobrada("resto-void-cruce-anula", 3);
    const carga = await paraVender(app, m.fx.token, checkDe(m, 1).folio);

    // La anulación ya tomó turno, venta e inventario y espera la cuenta de la mesa.
    const mesa = await retenerCuenta(prisma, m.fx.tenantId, m.orderId);
    const anulacion = anularCobro(m, checkDe(m, 0).id);
    const pidAnulacion = await esperarDetenidoPor(prisma, mesa.pid);
    // La venta llega al turno que la anulación tiene tomado.
    const venta = cobrar(app, m.fx.token, carga).then((r) => r);
    await esperarDetenidoPor(prisma, pidAnulacion);

    await mesa.soltar();
    const [ra, rv] = await conPlazo(Promise.all([anulacion, venta]), 15_000, "anulación y venta");

    expect({ anulacion: ra.status, venta: rv.status }).toEqual({ anulacion: 200, venta: 201 });
    expect(await estados(m)).toEqual({
      status: "open",
      checks: [
        [1, "canceled"],
        [1, "pending"],
        [2, "charged"],
        [3, "pending"],
      ],
    });
    expect(await esperado(m)).toBe(50);
  }, 60_000);

  it("si la venta de la otra cuenta cierra la mesa primero, la anulación responde 409 y se deshace entera", async () => {
    const m = await mesaConUnaCobrada("resto-void-cruce-cierra", 2);
    const carga = await paraVender(app, m.fx.token, checkDe(m, 1).folio);

    const serie = await retenerSerie(prisma, m.fx.tenantId, "sale");
    const venta = cobrar(app, m.fx.token, carga).then((r) => r);
    const pidVenta = await esperarDetenidoPor(prisma, serie.pid);
    const anulacion = anularCobro(m, checkDe(m, 0).id);
    await esperarDetenidoPor(prisma, pidVenta);
    const antes = await foto(m);

    await serie.soltar();
    const [rv, ra] = await conPlazo(Promise.all([venta, anulacion]), 15_000, "venta y anulación");

    expect({
      venta: rv.status,
      anulacion: ra.status,
      codigo: (ra.body as { code?: string }).code,
    }).toEqual({ venta: 201, anulacion: 409, codigo: "restaurant.order_not_open" });
    expect(await estados(m)).toEqual({
      status: "closed",
      checks: [
        [1, "charged"],
        [2, "charged"],
      ],
    });
    // La venta de la primera sigue cobrada: nada regresó, nada salió del cajón.
    expect(await foto(m)).toEqual({ ...antes, existencia: antes.existencia - 1 });
    expect((await foto(m)).venta).toBe("completed");
    expect(await esperado(m)).toBe(100);
  }, 60_000);

  it("contra «Rehacer» de la misma cuenta: la anulación 200 y el rehacer 200 sin cambiar nada", async () => {
    const m = await mesaConUnaCobrada("resto-void-cruce-rehacer", 2);
    const cobrada = checkDe(m, 0);

    const mesa = await retenerCuenta(prisma, m.fx.tenantId, m.orderId);
    const anulacion = anularCobro(m, cobrada.id);
    const pidAnulacion = await esperarDetenidoPor(prisma, mesa.pid);
    // El rehacer llega a la cotización que la anulación tiene tomada.
    const rehacer = http()
      .delete(`/restaurant/orders/${m.orderId}/checks/${cobrada.id}`)
      .set("Authorization", bearer(m.fx.token))
      .then((r) => r);
    await esperarDetenidoPor(prisma, pidAnulacion);

    await mesa.soltar();
    const [ra, rr] = await conPlazo(Promise.all([anulacion, rehacer]), 15_000, "los dos");

    expect({ anulacion: ra.status, rehacer: rr.status }).toEqual({ anulacion: 200, rehacer: 200 });
    expect(rr.body).toEqual(ra.body);
    expect(await estados(m)).toEqual({
      status: "open",
      checks: [
        [1, "canceled"],
        [1, "pending"],
        [2, "pending"],
      ],
    });
    const rehechas = await prisma.withTenantContext(m.fx.tenantId, (tx) =>
      tx.auditLog.count({ where: { tenantId: m.fx.tenantId, action: "restaurant.check.cancel" } }),
    );
    expect(rehechas).toBe(0);
  }, 60_000);

  it("el doble clic: uno 200 y el otro 409 check_not_charged; la venta se anula y el inventario regresa una vez", async () => {
    const m = await mesaConUnaCobrada("resto-void-doble-clic", 2);
    const antes = await foto(m);

    const mesa = await retenerCuenta(prisma, m.fx.tenantId, m.orderId);
    const primero = anularCobro(m, checkDe(m, 0).id);
    const pidPrimero = await esperarDetenidoPor(prisma, mesa.pid);
    // El segundo clic llega al turno que el primero tiene tomado.
    const segundo = anularCobro(m, checkDe(m, 0).id);
    await esperarDetenidoPor(prisma, pidPrimero);

    await mesa.soltar();
    const respuestas = await conPlazo(Promise.all([primero, segundo]), 15_000, "los dos clics");

    expect(
      respuestas
        .map((r) => [r.status, (r.body as { code?: string }).code ?? null])
        .sort(([a], [b]) => Number(a) - Number(b)),
    ).toEqual([
      [200, null],
      [409, "restaurant.check_not_charged"],
    ]);
    expect(await foto(m)).toEqual({
      venta: "canceled",
      existencia: antes.existencia + 1,
      devoluciones: 1,
      cotizaciones: antes.cotizaciones + 1,
      anulacionesDeCobro: 1,
    });
    expect(await esperado(m)).toBe(0);
    expect(await estados(m)).toEqual({
      status: "open",
      checks: [
        [1, "canceled"],
        [1, "pending"],
        [2, "pending"],
      ],
    });
  }, 60_000);
});
