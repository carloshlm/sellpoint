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
  retenerCandado,
  retenerSerie,
} from "./support/restaurant-http";
import { startTestApp } from "./support/start-test-app";

/**
 * F9-RESTO-15 y 16 — la caja cobra una cuenta a pagar en el MISMO instante en
 * que el mesero rehace la división o cancela la cuenta.
 *
 * La venta toma la cotización (la marca `loaded`) y, ya en el gancho del
 * módulo, la cuenta abierta. Si el mesero tomara la cuenta abierta y después
 * la cotización, los dos quedarían esperándose: Postgres aborta a uno (40P01)
 * y alguien recibe un 500 (casi siempre el mesero; a veces la cajera). El
 * contrato es otro: la venta que ya tomó la cotización termina (201) y el
 * mesero recibe el 409 de siempre.
 *
 * El cruce se fuerza sin pausas a ciegas: otra transacción retiene la fila de
 * la serie `sale`, así la venta se detiene con la cotización ya tomada, y la
 * prueba espera a ver en `pg_blocking_pids` que cada petición llegó a su
 * candado antes de soltar el siguiente.
 */
describe("Restaurante: la caja cobra mientras el mesero rehace o cancela la cuenta", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());

  interface Mesa {
    fx: TenantFixture;
    productoId: string;
    orderId: string;
  }

  /** Un negocio en prueba Plus con mesas, un platillo con existencias, el turno abierto y una cuenta abierta. */
  async function mesaAbierta(prefijo: string): Promise<Mesa> {
    const fx = await registerTenant(app, prefijo);
    await encenderMesas(app, fx.token);
    const almacen = await almacenInicial(prisma, fx.tenantId);
    const productoId = (await crearProducto(app, fx.token, 50)).id;
    await cargarStock(app, fx.token, almacen, productoId, 100);
    const mesaId = await crearMesa(app, fx.token, almacen);
    await http().post("/pos/session").set("Authorization", bearer(fx.token)).send({}).expect(201);
    const orderId = await abrirCuenta(app, fx.token, mesaId, 2);
    return { fx, productoId, orderId };
  }

  const ventasDe = (m: Mesa, quoteId: string) =>
    prisma.withTenantContext(m.fx.tenantId, (tx) => tx.sale.count({ where: { quoteId } }));

  const estadoDeCotizacion = async (m: Mesa, quoteId: string) =>
    (
      await prisma.withTenantContext(m.fx.tenantId, (tx) =>
        tx.quote.findUniqueOrThrow({ where: { id: quoteId }, select: { status: true } }),
      )
    ).status;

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

  const casos = [
    {
      accion: "rehace la cuenta a pagar",
      codigo: "restaurant.check_already_charged",
      mesero: (m: Mesa, cuenta: CuentaHttp) =>
        http()
          .delete(`/restaurant/orders/${m.orderId}/checks/${cuenta.checks[0]?.id}`)
          .set("Authorization", bearer(m.fx.token)),
    },
    {
      accion: "cancela la cuenta",
      codigo: "restaurant.order_has_charges",
      mesero: (m: Mesa) =>
        http()
          .post(`/restaurant/orders/${m.orderId}/cancel`)
          .set("Authorization", bearer(m.fx.token))
          .send({ reason: "se fueron sin pedir más" }),
    },
  ] as const;

  for (const caso of casos) {
    it(`la caja ya tomó la cuenta a pagar y el mesero ${caso.accion}: la venta 201 y el mesero 409 ${caso.codigo}, nunca 500`, async () => {
      const m = await mesaAbierta("resto-cruce");
      await pedirRonda(app, m.fx.token, m.orderId, [
        { productId: m.productoId, quantity: 1, seat: 1 },
        { productId: m.productoId, quantity: 2, seat: 2 },
      ]);
      const cuenta = await dividir(app, m.fx.token, m.orderId, { mode: "by_seat" });
      const [primera, segunda] = cuenta.checks;
      if (primera === undefined || segunda === undefined) throw new Error("Faltan cuentas a pagar");
      const carga = await paraVender(app, m.fx.token, primera.folio);

      // La venta marca la cotización y se detiene en la serie de folios.
      const serie = await retenerSerie(prisma, m.fx.tenantId, "sale");
      const venta = cobrar(app, m.fx.token, carga).then((r) => r);
      const pidVenta = await esperarDetenidoPor(prisma, serie.pid);

      // El mesero llega a la cotización que la venta tiene tomada.
      const mesero = caso.mesero(m, cuenta).then((r) => r);
      await esperarDetenidoPor(prisma, pidVenta);

      await serie.soltar();
      const [rv, rm] = await conPlazo(Promise.all([venta, mesero]), 15_000, "la venta y el mesero");

      expect({
        venta: rv.status,
        mesero: rm.status,
        codigo: (rm.body as { code?: string }).code,
      }).toEqual({ venta: 201, mesero: 409, codigo: caso.codigo });
      // La venta existe y la cuenta sigue abierta con la otra cuenta por cobrar.
      expect(await ventasDe(m, primera.quoteId)).toBe(1);
      const despues = await leerCuenta(app, m.fx.token, m.orderId);
      expect({ status: despues.status, checks: despues.checks.map((c) => c.status) }).toEqual({
        status: "open",
        checks: ["charged", "pending"],
      });
      expect(await estadoDeCotizacion(m, segunda.quoteId)).toBe("open");
    }, 60_000);
  }

  it("el mesero cancela mientras la caja cobra una cuenta a pagar que se pidió después de que empezó: la venta 201 y el mesero 409", async () => {
    const m = await mesaAbierta("resto-cruce-nueva");
    await pedirRonda(app, m.fx.token, m.orderId, [
      { productId: m.productoId, quantity: 1, seat: 1 },
    ]);
    const vieja = (await dividir(app, m.fx.token, m.orderId, { mode: "single" })).checks[0];
    if (vieja === undefined) throw new Error("Falta la primera cuenta a pagar");
    await pedirRonda(app, m.fx.token, m.orderId, [
      { productId: m.productoId, quantity: 2, seat: 2 },
    ]);

    // El mesero cancela: ya leyó la cuenta a pagar que había y espera por ella.
    const candadoVieja = await retenerCandado(
      prisma,
      m.fx.tenantId,
      (tx) => tx.$queryRaw`SELECT id FROM quotes WHERE id = ${vieja.quoteId}::uuid FOR UPDATE`,
    );
    const mesero = http()
      .post(`/restaurant/orders/${m.orderId}/cancel`)
      .set("Authorization", bearer(m.fx.token))
      .send({ reason: "se fueron" })
      .then((r) => r);
    let meseroEsperando = true;
    const yaContesto = () => {
      meseroEsperando = false;
    };
    mesero.then(yaContesto, yaContesto);
    await esperarDetenidoPor(prisma, candadoVieja.pid);

    // Mientras, otro mesero pide la cuenta de lo nuevo y la caja la cobra.
    const nueva = (
      await conPlazo(
        dividir(app, m.fx.token, m.orderId, { mode: "single" }),
        10_000,
        "la división mientras el mesero cancela",
      )
    ).checks.find((c) => c.status === "pending" && c.id !== vieja.id);
    if (nueva === undefined) throw new Error("Falta la cuenta a pagar nueva");
    const carga = await paraVender(app, m.fx.token, nueva.folio);
    const serie = await retenerSerie(prisma, m.fx.tenantId, "sale");
    const venta = cobrar(app, m.fx.token, carga).then((r) => r);
    const pidVenta = await esperarDetenidoPor(prisma, serie.pid);

    // El mesero sigue y encuentra la cuenta a pagar nueva tomada por la venta:
    // o contesta ya, o se queda esperándola (y ahí la venta se cruzaría con él).
    await candadoVieja.soltar();
    await esperarDetenidoPor(prisma, pidVenta, () => meseroEsperando);
    await serie.soltar();
    const [rv, rm] = await conPlazo(Promise.all([venta, mesero]), 15_000, "la venta y el mesero");

    expect({
      venta: rv.status,
      mesero: rm.status,
      codigo: (rm.body as { code?: string }).code,
    }).toEqual({ venta: 201, mesero: 409, codigo: "restaurant.order_has_charges" });
    expect(await ventasDe(m, nueva.quoteId)).toBe(1);
    const despues = await leerCuenta(app, m.fx.token, m.orderId);
    expect(despues.status).toBe("open");
    expect(await estadoDeCotizacion(m, vieja.quoteId)).toBe("open");
  }, 60_000);
});
