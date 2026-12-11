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
  setTenantMarket,
  type TenantFixture,
} from "./support/billing-scenario";
import { textoDelPdf } from "./support/pdf-text";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-SPLITPAY — cómo se pagó cada venta, de punta a punta.
 *
 * Toda venta guarda sus pagos en `sale_payments`: un cobro de un solo método
 * deja un pago por el total, con lo recibido si fue en efectivo. Un cobro con
 * varios métodos (`payments`) guarda uno por método: al cajón entra solo la
 * parte en efectivo, el ticket imprime un renglón por método, anular devuelve
 * del cajón solo esa parte y las reglas rechazan sin crear la venta.
 */
describe("Los pagos de la venta (F10-SPLITPAY)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());

  interface Caja {
    fx: TenantFixture;
    productoId: string;
  }

  interface PagoRespuesta {
    method: string;
    amount: string;
    received: string | null;
  }

  interface VentaRespuesta {
    id: string;
    total: string;
    paymentMethod: string | null;
    payments: PagoRespuesta[];
  }

  /** Un negocio mexicano con un producto de $100, existencia y turno abierto. */
  async function cajaAbierta(prefijo: string, propinas = false): Promise<Caja> {
    const fx = await registerTenant(app, prefijo);
    await setTenantMarket(prisma, fx.tenantId, "MX");
    if (propinas) {
      await prisma.tenant.update({
        where: { id: fx.tenantId },
        data: { showsTipCalculator: true },
      });
    }
    const almacen = await almacenInicial(prisma, fx.tenantId);
    const productoId = (await crearProducto(app, fx.token, 100)).id;
    await cargarStock(app, fx.token, almacen, productoId, 500);
    await http().post("/pos/session").set("Authorization", bearer(fx.token)).send({}).expect(201);
    return { fx, productoId };
  }

  const vender = (caja: Caja, extra: Record<string, unknown> = {}, clave?: string) => {
    const req = http().post("/pos/sales").set("Authorization", bearer(caja.fx.token));
    if (clave !== undefined) req.set("Idempotency-Key", clave);
    return req.send({
      paymentMethod: "cash",
      lines: [{ productId: caja.productoId, quantity: 1 }],
      ...extra,
    });
  };

  const cuerpo = (res: { body: unknown }) => res.body as VentaRespuesta;

  /** Cinco piezas de $100 (una venta de $500) pagadas con varios métodos. */
  const cobrarConVarios = (
    caja: Caja,
    payments: Record<string, unknown>[],
    extra: Record<string, unknown> = {},
  ) =>
    http()
      .post("/pos/sales")
      .set("Authorization", bearer(caja.fx.token))
      .send({ payments, lines: [{ productId: caja.productoId, quantity: 5 }], ...extra });

  const papel = async (caja: Caja, id: string): Promise<string> => {
    const res = await http()
      .get(`/pos/sales/${id}/ticket`)
      .query({ width: "80mm" })
      .set("Authorization", bearer(caja.fx.token))
      .expect(200);
    return textoDelPdf(res.body as Buffer);
  };

  interface Totales {
    totals: { method: string; total: string; count: number }[];
    expectedCash: string;
  }

  const totales = async (caja: Caja): Promise<Totales> =>
    (
      await http()
        .get("/pos/session/totals")
        .set("Authorization", bearer(caja.fx.token))
        .expect(200)
    ).body as Totales;

  const ventasDelNegocio = (caja: Caja) =>
    prisma.withTenantContext(caja.fx.tenantId, (tx) => tx.sale.count());

  const anular = (caja: Caja, id: string) =>
    http()
      .post(`/pos/sales/${id}/cancel`)
      .set("Authorization", bearer(caja.fx.token))
      .send({ reason: "Se cobró de más" });

  const efectivo300Tarjeta200 = [
    { method: "cash", amount: 300, received: 500 },
    { method: "card", amount: 200 },
  ];

  /** Los pagos guardados, leídos directo de la base y sin el id. */
  const pagosGuardados = (caja: Caja, saleId: string) =>
    prisma.withTenantContext(caja.fx.tenantId, async (tx) =>
      (await tx.salePayment.findMany({ where: { saleId }, orderBy: { method: "asc" } })).map(
        (p) => ({
          method: p.method,
          amount: p.amount.toString(),
          received: p.received?.toString() ?? null,
        }),
      ),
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

  describe("un cobro de un solo método", () => {
    let caja: Caja;

    beforeAll(async () => {
      caja = await cajaAbierta("splitpay-uno");
    });

    it("en efectivo guarda un pago por el total con lo recibido, y la venta lo devuelve", async () => {
      const venta = cuerpo(await vender(caja, { cashReceived: 200 }).expect(201));

      expect(venta.paymentMethod).toBe("cash");
      expect(venta.payments).toEqual([
        expect.objectContaining({ method: "cash", amount: "100", received: "200" }),
      ]);
      expect(await pagosGuardados(caja, venta.id)).toEqual([
        { method: "cash", amount: "100", received: "200" },
      ]);
    });

    it("en efectivo sin «Con cuánto paga» guarda el pago sin lo recibido", async () => {
      const venta = cuerpo(await vender(caja).expect(201));
      expect(await pagosGuardados(caja, venta.id)).toEqual([
        { method: "cash", amount: "100", received: null },
      ]);
    });

    it("con tarjeta y con transferencia guarda un pago por el total, sin lo recibido", async () => {
      const tarjeta = cuerpo(await vender(caja, { paymentMethod: "card" }).expect(201));
      const transferencia = cuerpo(await vender(caja, { paymentMethod: "transfer" }).expect(201));

      expect(await pagosGuardados(caja, tarjeta.id)).toEqual([
        { method: "card", amount: "100", received: null },
      ]);
      expect(await pagosGuardados(caja, transferencia.id)).toEqual([
        { method: "transfer", amount: "100", received: null },
      ]);
    });

    it("el detalle, el listado y el cobro repetido con la misma clave traen los mismos pagos", async () => {
      const clave = `splitpay-${Date.now()}`;
      const primera = cuerpo(await vender(caja, { cashReceived: 150 }, clave).expect(201));
      const repetida = cuerpo(await vender(caja, { cashReceived: 150 }, clave).expect(201));
      const detalle = cuerpo(
        await http()
          .get(`/pos/sales/${primera.id}`)
          .set("Authorization", bearer(caja.fx.token))
          .expect(200),
      );
      const listado = (
        await http().get("/pos/sales").set("Authorization", bearer(caja.fx.token)).expect(200)
      ).body as { rows: VentaRespuesta[] };
      const fila = listado.rows.find((r) => r.id === primera.id);

      const esperado = [
        expect.objectContaining({ method: "cash", amount: "100", received: "150" }),
      ];
      expect(repetida.id).toBe(primera.id);
      expect(repetida.payments).toEqual(esperado);
      expect(detalle.payments).toEqual(esperado);
      expect(fila?.payments).toEqual(esperado);
      // La clave repetida no escribe un segundo pago.
      expect(await pagosGuardados(caja, primera.id)).toHaveLength(1);
    });
  });
  describe("un cobro con varios métodos", () => {
    it("$500 = $300 en efectivo (paga con $500) + $200 con tarjeta: dos pagos, sin método único y el ticket con Cambio $200", async () => {
      const caja = await cajaAbierta("splitpay-cobro");
      const venta = cuerpo(await cobrarConVarios(caja, efectivo300Tarjeta200).expect(201));

      expect(venta.total).toBe("500");
      expect(venta.paymentMethod).toBeNull();
      expect(await pagosGuardados(caja, venta.id)).toEqual([
        { method: "cash", amount: "300", received: "500" },
        { method: "card", amount: "200", received: null },
      ]);
      const fila = await prisma.withTenantContext(caja.fx.tenantId, (tx) =>
        tx.sale.findUniqueOrThrow({ where: { id: venta.id }, select: { cashReceived: true } }),
      );
      expect(fila.cashReceived).toBeNull();

      const texto = await papel(caja, venta.id);
      expect(texto).toMatch(/Efectivo\s*\$300\.00/);
      expect(texto).toMatch(/Tarjeta\s*\$200\.00/);
      expect(texto).toMatch(/Recibido\s*\$500\.00/);
      expect(texto).toMatch(/Cambio\s*\$200\.00/);
    });

    it("los pagos llegan en el orden del catálogo aunque vengan desordenados", async () => {
      const caja = await cajaAbierta("splitpay-orden");
      const venta = cuerpo(
        await cobrarConVarios(caja, [
          { method: "transfer", amount: 100 },
          { method: "card", amount: 150 },
          { method: "cash", amount: 250 },
        ]).expect(201),
      );
      expect(venta.payments.map((p) => [p.method, p.amount])).toEqual([
        ["cash", "250"],
        ["card", "150"],
        ["transfer", "100"],
      ]);
    });

    it("un solo pago en `payments` es la venta de siempre: con su método y un pago", async () => {
      const caja = await cajaAbierta("splitpay-uno-en-lista");
      const venta = cuerpo(
        await cobrarConVarios(caja, [{ method: "card", amount: 500 }]).expect(201),
      );
      expect(venta.paymentMethod).toBe("card");
      expect(await pagosGuardados(caja, venta.id)).toEqual([
        { method: "card", amount: "500", received: null },
      ]);
    });
  });

  describe("el turno", () => {
    it("suma $300 al efectivo y $200 a la tarjeta, y el esperado sube $300, no $500", async () => {
      const caja = await cajaAbierta("splitpay-turno");
      const antes = await totales(caja);
      await cobrarConVarios(caja, efectivo300Tarjeta200).expect(201);
      const despues = await totales(caja);

      expect(despues.totals).toEqual([
        { method: "cash", total: "300", count: 1 },
        { method: "card", total: "200", count: 1 },
        { method: "transfer", total: "0", count: 0 },
      ]);
      expect(Number(despues.expectedCash) - Number(antes.expectedCash)).toBe(300);
    });
  });

  describe("anular", () => {
    it("devuelve del cajón solo la parte en efectivo: el esperado baja $300", async () => {
      const caja = await cajaAbierta("splitpay-anular");
      const venta = cuerpo(await cobrarConVarios(caja, efectivo300Tarjeta200).expect(201));
      const conVenta = await totales(caja);

      await anular(caja, venta.id).expect(200);
      const sinVenta = await totales(caja);

      expect(Number(conVenta.expectedCash) - Number(sinVenta.expectedCash)).toBe(300);
      expect(sinVenta.totals.map((t) => t.total)).toEqual(["0", "0", "0"]);
    });

    it("si el cajón no alcanza para la parte en efectivo: 422 del cajón y la venta sigue cobrada", async () => {
      const caja = await cajaAbierta("splitpay-anular-cajon");
      const venta = cuerpo(await cobrarConVarios(caja, efectivo300Tarjeta200).expect(201));
      const retiro = Number((await totales(caja)).expectedCash) - 100;
      await http()
        .post("/pos/session/movements")
        .set("Authorization", bearer(caja.fx.token))
        .send({ type: "out", reason: "safe", amount: retiro })
        .expect(201);

      const res = await anular(caja, venta.id).expect(422);

      expect((res.body as { code: string; message: string }).code).toBe(
        "pos.sale_cancel_exceeds_drawer",
      );
      expect((res.body as { message: string }).message).toContain("$300.00");
      const fila = await prisma.withTenantContext(caja.fx.tenantId, (tx) =>
        tx.sale.findUniqueOrThrow({ where: { id: venta.id }, select: { status: true } }),
      );
      expect(fila.status).toBe("completed");
    });
  });

  describe("las reglas rechazan sin crear la venta", () => {
    let caja: Caja;

    beforeAll(async () => {
      caja = await cajaAbierta("splitpay-reglas");
    });

    async function rechaza(
      payments: Record<string, unknown>[],
      estado: number,
      texto: string,
      extra: Record<string, unknown> = {},
    ) {
      const antes = await ventasDelNegocio(caja);
      const res = await cobrarConVarios(caja, payments, extra).expect(estado);
      expect((res.body as { message: string }).message).toContain(texto);
      expect(await ventasDelNegocio(caja)).toBe(antes);
    }

    it("los pagos que no suman el total, de menos o de más: 422", async () => {
      const texto = "Los pagos no suman el total de la venta";
      await rechaza(
        [
          { method: "cash", amount: 300 },
          { method: "card", amount: 100 },
        ],
        422,
        texto,
      );
      // Tarjeta y transferencia no pueden pasar del total.
      await rechaza(
        [
          { method: "card", amount: 400 },
          { method: "transfer", amount: 200 },
        ],
        422,
        texto,
      );
    });

    it("el mismo método dos veces: 400", async () => {
      await rechaza(
        [
          { method: "card", amount: 300 },
          { method: "card", amount: 200 },
        ],
        400,
        "Cada método de pago va una sola vez",
      );
    });

    it("lo recibido que no alcanza para la parte en efectivo: 422", async () => {
      await rechaza(
        [
          { method: "cash", amount: 300, received: 250 },
          { method: "card", amount: 200 },
        ],
        422,
        "no alcanza para lo que se paga en efectivo",
      );
    });

    it("paymentMethod y payments juntos: 400", async () => {
      await rechaza(efectivo300Tarjeta200, 400, "El método de pago no es válido", {
        paymentMethod: "cash",
      });
    });
  });

  describe("la propina", () => {
    let caja: Caja;

    beforeAll(async () => {
      caja = await cajaAbierta("splitpay-propina", true);
    });

    it("con tarjeta: el ticket marca en la terminal lo de la tarjeta más la propina", async () => {
      const venta = cuerpo(
        await cobrarConVarios(caja, efectivo300Tarjeta200, {
          tip: { amount: 30, method: "card" },
        }).expect(201),
      );
      const texto = await papel(caja, venta.id);
      expect(texto).toMatch(/Total en la terminal\s*\$230\.00/);
      expect(texto).toMatch(/Cambio\s*\$200\.00/);
    });

    it("en efectivo: lo recibido cubre la parte en efectivo más la propina, y el Cambio la descuenta", async () => {
      const venta = cuerpo(
        await cobrarConVarios(caja, efectivo300Tarjeta200, {
          tip: { amount: 30, method: "cash" },
        }).expect(201),
      );
      expect(await papel(caja, venta.id)).toMatch(/Cambio\s*\$170\.00/);

      const antes = await ventasDelNegocio(caja);
      const res = await cobrarConVarios(
        caja,
        [
          { method: "cash", amount: 300, received: 320 },
          { method: "card", amount: 200 },
        ],
        { tip: { amount: 30, method: "cash" } },
      ).expect(422);
      expect((res.body as { message: string }).message).toContain("con la propina");
      expect(await ventasDelNegocio(caja)).toBe(antes);
    });

    it("con un método que no se usó en la venta: 400", async () => {
      const res = await cobrarConVarios(caja, efectivo300Tarjeta200, {
        tip: { amount: 30, method: "transfer" },
      }).expect(400);
      expect((res.body as { message: string }).message).toContain(
        "en efectivo o con un método que se usó en la venta",
      );
    });
  });
});
