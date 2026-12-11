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
  crearProducto,
  registerTenant,
  setTenantMarket,
  type TenantFixture,
} from "./support/billing-scenario";
import { textoDelPdf } from "./support/pdf-text";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-TIPS-REG — la propina se registra APARTE de la venta, de punta a punta.
 *
 * Lo que fija: se guarda con su método; no mueve total, efectivo esperado,
 * impuestos ni utilidad; sale en el ticket y en el cierre de turno; las
 * reglas rechazan antes del folio; anular una venta saca su propina.
 */
describe("La propina de la venta (F10-TIPS-REG)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());

  interface Caja {
    fx: TenantFixture;
    productoId: string;
  }

  interface VentaRespuesta {
    id: string;
    folio: string;
    total: string;
    tipAmount: string | null;
    tipMethod: string | null;
  }

  /** Un negocio mexicano con un producto de $100, existencia y turno abierto. */
  async function cajaAbierta(prefijo: string, propinas: boolean): Promise<Caja> {
    const fx = await registerTenant(app, prefijo);
    await setTenantMarket(prisma, fx.tenantId, "MX");
    await prisma.tenant.update({
      where: { id: fx.tenantId },
      data: { showsTipCalculator: propinas },
    });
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

  const papel = async (caja: Caja, id: string): Promise<string> => {
    const res = await http()
      .get(`/pos/sales/${id}/ticket`)
      .query({ width: "80mm" })
      .set("Authorization", bearer(caja.fx.token))
      .expect(200);
    return textoDelPdf(res.body as Buffer);
  };

  const cuerpo = (res: { body: unknown }) => res.body as VentaRespuesta;

  const totales = (caja: Caja) =>
    http().get("/pos/session/totals").set("Authorization", bearer(caja.fx.token)).expect(200);

  const ventasDelNegocio = (caja: Caja) =>
    prisma.withTenantContext(caja.fx.tenantId, (tx) => tx.sale.count());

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

  describe("el cobro y el ticket", () => {
    let caja: Caja;

    beforeAll(async () => {
      caja = await cajaAbierta("tips-cobro", true);
    });

    it("efectivo con propina en efectivo: se guarda, el total no cambia y el ticket da el Cambio real", async () => {
      const sin = cuerpo(await vender(caja, { cashReceived: 200 }).expect(201));
      expect(sin.tipAmount).toBeNull();
      expect(sin.tipMethod).toBeNull();

      const res = await vender(caja, {
        cashReceived: 200,
        tip: { amount: 15, method: "cash" },
      }).expect(201);
      const venta = cuerpo(res);

      expect(venta.tipAmount).toBe("15");
      expect(venta.tipMethod).toBe("cash");
      expect(venta.total).toBe(sin.total);

      const texto = await papel(caja, venta.id);
      expect(texto).toMatch(/Recibido\s*\$200\.00/);
      expect(texto).toMatch(/Propina 15 %\s*\$15\.00/);
      // 200 − 100 − 15
      expect(texto).toMatch(/Cambio\s*\$85\.00/);
      // El mismo papel al reimprimir desde lo guardado.
      expect(await papel(caja, venta.id)).toBe(texto);
    });

    it("el ticket SIN propina sigue sin ninguna de las líneas nuevas", async () => {
      const sin = cuerpo(await vender(caja, { cashReceived: 200 }).expect(201));
      const texto = await papel(caja, sin.id);

      expect(texto).toMatch(/Cambio\s*\$100\.00/);
      expect(texto).not.toContain("Propina");
      expect(texto).not.toContain("en efectivo");
      expect(texto).not.toContain("Total en la terminal");
    });

    it("una propina tecleada a mano imprime su porcentaje con un decimal", async () => {
      const venta = cuerpo(
        await vender(caja, { tip: { amount: 12.5, method: "cash" } }).expect(201),
      );
      expect(await papel(caja, venta.id)).toMatch(/Propina 12\.5 %\s*\$12\.50/);
    });

    it("tarjeta con propina en tarjeta: «Total en la terminal» con la propina", async () => {
      const venta = cuerpo(
        await vender(caja, {
          paymentMethod: "card",
          tip: { amount: 15, method: "card" },
        }).expect(201),
      );
      expect(venta.tipMethod).toBe("card");

      const texto = await papel(caja, venta.id);
      expect(texto).toMatch(/Propina 15 %\s*\$15\.00/);
      expect(texto).toMatch(/Total en la terminal\s*\$115\.00/);
      expect(texto).not.toContain("(en efectivo)");
    });

    it("tarjeta con propina en efectivo: «(en efectivo)» y sin total de terminal", async () => {
      const venta = cuerpo(
        await vender(caja, {
          paymentMethod: "card",
          tip: { amount: 20, method: "cash" },
        }).expect(201),
      );
      expect(venta.tipMethod).toBe("cash");

      const texto = await papel(caja, venta.id);
      expect(texto).toMatch(/Propina 20 %\s*\$20\.00/);
      expect(texto).toContain("(en efectivo)");
      expect(texto).not.toContain("Total en la terminal");
    });

    it("transferencia con propina en transferencia: «Total transferido»", async () => {
      const venta = cuerpo(
        await vender(caja, {
          paymentMethod: "transfer",
          tip: { amount: 10, method: "transfer" },
        }).expect(201),
      );
      const texto = await papel(caja, venta.id);
      expect(texto).toMatch(/Propina 10 %\s*\$10\.00/);
      expect(texto).toMatch(/Total transferido\s*\$110\.00/);
    });

    it("la lista y el detalle devuelven la propina", async () => {
      const venta = cuerpo(
        await vender(caja, { paymentMethod: "card", tip: { amount: 7, method: "card" } }).expect(
          201,
        ),
      );
      const detalle = await http()
        .get(`/pos/sales/${venta.id}`)
        .set("Authorization", bearer(caja.fx.token))
        .expect(200);
      expect(detalle.body).toMatchObject({ tipAmount: "7", tipMethod: "card" });

      const lista = await http()
        .get("/pos/sales")
        .set("Authorization", bearer(caja.fx.token))
        .expect(200);
      const filas = ((lista.body as { rows?: VentaRespuesta[] }).rows ??
        (lista.body as VentaRespuesta[])) as VentaRespuesta[];
      expect(filas.find((f) => f.id === venta.id)).toMatchObject({
        tipAmount: "7",
        tipMethod: "card",
      });
    });

    it("el reintento con la misma clave devuelve la venta con su propina", async () => {
      const clave = randomUUID();
      const primera = cuerpo(
        await vender(caja, { tip: { amount: 5, method: "cash" } }, clave).expect(201),
      );
      const segunda = cuerpo(await vender(caja, {}, clave).expect(201));

      expect(segunda.id).toBe(primera.id);
      expect(segunda.tipAmount).toBe("5");
      expect(segunda.tipMethod).toBe("cash");
    });
  });

  describe("las reglas rechazan sin gastar folio ni crear venta", () => {
    let caja: Caja;

    beforeAll(async () => {
      caja = await cajaAbierta("tips-reglas", true);
    });

    /** Rechaza, y comprueba que no hay venta nueva ni folio gastado. */
    async function rechaza(extra: Record<string, unknown>, estado: number, texto: string) {
      const antes = await ventasDelNegocio(caja);
      const res = await vender(caja, extra).expect(estado);
      expect((res.body as { message: string }).message).toContain(texto);
      expect(await ventasDelNegocio(caja)).toBe(antes);
    }

    it("tip_invalid: importe en cero, con tres decimales o sin ser número", async () => {
      const texto = "mayor que cero";
      await rechaza({ tip: { amount: 0, method: "cash" } }, 400, texto);
      await rechaza({ tip: { amount: -5, method: "cash" } }, 400, texto);
      await rechaza({ tip: { amount: 1.234, method: "cash" } }, 400, texto);
      await rechaza({ tip: { amount: "10", method: "cash" } }, 400, texto);
    });

    it("tip_method_invalid: con otro método que el de la venta y que efectivo", async () => {
      await rechaza(
        { paymentMethod: "card", tip: { amount: 10, method: "transfer" } },
        400,
        "en efectivo o con un método que se usó en la venta",
      );
      await rechaza(
        { paymentMethod: "cash", tip: { amount: 10, method: "card" } },
        400,
        "en efectivo o con un método que se usó en la venta",
      );
    });

    it("tip_exceeds_total: una propina mayor que la cuenta", async () => {
      await rechaza({ tip: { amount: 100.01, method: "cash" } }, 422, "no puede ser mayor");
    });

    // La frontera de la regla de arriba: «mayor que la cuenta» rechaza, igual
    // a la cuenta entra (el verificador cazó que `>=` pasaba sin esta prueba).
    it("una propina IGUAL a la cuenta sí se registra", async () => {
      const venta = cuerpo(
        await vender(caja, { cashReceived: 200, tip: { amount: 100, method: "cash" } }).expect(201),
      );
      expect(venta.tipAmount).toBe("100");
      expect(venta.tipMethod).toBe("cash");
    });

    it("cash_received_below_tip: lo recibido cubre la cuenta pero no la propina", async () => {
      await rechaza(
        { cashReceived: 110, tip: { amount: 15, method: "cash" } },
        422,
        "no cubre la cuenta con la propina",
      );
    });

    it("tips_disabled: un negocio con la calculadora apagada no registra propinas", async () => {
      await prisma.tenant.update({
        where: { id: caja.fx.tenantId },
        data: { showsTipCalculator: false },
      });
      try {
        await rechaza({ tip: { amount: 10, method: "cash" } }, 422, "no registra propinas");
        // Y sin propina el cobro sigue como siempre.
        await vender(caja).expect(201);
      } finally {
        await prisma.tenant.update({
          where: { id: caja.fx.tenantId },
          data: { showsTipCalculator: true },
        });
      }
    });

    it("lo rechazado no gasta folio: la siguiente venta toma el consecutivo", async () => {
      const antes = await ventasDelNegocio(caja);
      const venta = cuerpo(await vender(caja, { tip: { amount: 10, method: "cash" } }).expect(201));
      expect(venta.folio).toBe(`VTA-${String(antes + 1).padStart(6, "0")}`);
    });

    it("el CHECK de la base es el cinturón: una propina sin método no entra", async () => {
      const venta = cuerpo(await vender(caja).expect(201));
      const forzar = (set: string) =>
        prisma.withTenantContext(caja.fx.tenantId, (tx) =>
          tx.$executeRawUnsafe(`UPDATE sales SET ${set} WHERE id = '${venta.id}'`),
        );
      // Importe sin método, método distinto del de la venta y efectivo que no cubre la propina.
      await expect(forzar("tip_amount = 5")).rejects.toThrow();
      await expect(forzar("tip_amount = 5, tip_method = 'card'")).rejects.toThrow();
      await expect(
        forzar("cash_received = 100, tip_amount = 5, tip_method = 'cash'"),
      ).rejects.toThrow();
    });
  });

  /**
   * La propina no es venta. Dos negocios IDÉNTICOS hacen las mismas ventas; en
   * uno de ellas llevan propina. Turno, impuestos y utilidad dicen lo mismo.
   */
  describe("lo que la propina NO cambia", () => {
    let con: Caja;
    let sin: Caja;

    interface Plan {
      paymentMethod: "cash" | "card" | "transfer";
      tip?: { amount: number; method: "cash" | "card" | "transfer" };
    }
    const PLAN: Plan[] = [
      { paymentMethod: "cash", tip: { amount: 15, method: "cash" } },
      { paymentMethod: "cash", tip: { amount: 10, method: "cash" } },
      { paymentMethod: "card", tip: { amount: 20, method: "card" } },
      { paymentMethod: "card", tip: { amount: 5, method: "cash" } },
      { paymentMethod: "transfer" },
    ];

    beforeAll(async () => {
      con = await cajaAbierta("tips-con", true);
      sin = await cajaAbierta("tips-sin", true);
      for (const paso of PLAN) {
        await vender(con, {
          paymentMethod: paso.paymentMethod,
          ...(paso.tip && { tip: paso.tip }),
        }).expect(201);
        await vender(sin, { paymentMethod: paso.paymentMethod }).expect(201);
      }
    });

    it("GET /pos/session/totals: tips por método y totals y expectedCash idénticos a los de las mismas ventas sin propina", async () => {
      const a = (await totales(con)).body as Record<string, unknown>;
      const b = (await totales(sin)).body as Record<string, unknown>;

      expect(a.tips).toEqual([
        { method: "cash", amount: "30", count: 3 },
        { method: "card", amount: "20", count: 1 },
      ]);
      expect(b.tips).toEqual([]);
      expect(a.totals).toEqual(b.totals);
      expect(a.expectedCash).toBe(b.expectedCash);
      // El efectivo esperado son las dos ventas en efectivo: $200, sin propinas.
      expect(a.expectedCash).toBe("200");
    });

    it("sin turno abierto, tips es una lista vacía", async () => {
      const fx = await registerTenant(app, "tips-sin-turno");
      const res = await http()
        .get("/pos/session/totals")
        .set("Authorization", bearer(fx.token))
        .expect(200);
      expect((res.body as { tips: unknown[] }).tips).toEqual([]);
    });

    it("el reporte de impuestos y la utilidad del panel no cambian con la propina", async () => {
      const get = async (caja: Caja, ruta: string) =>
        (await http().get(ruta).set("Authorization", bearer(caja.fx.token)).expect(200))
          .body as Record<string, unknown>;

      expect(await get(con, "/reports/taxes")).toEqual(await get(sin, "/reports/taxes"));

      const kpisCon = await get(con, "/reports/dashboard/kpis");
      const kpisSin = await get(sin, "/reports/dashboard/kpis");
      expect(kpisCon.today).toEqual(kpisSin.today);
      expect(kpisCon.month).toEqual(kpisSin.month);
      expect(kpisCon.profit).toEqual(kpisSin.profit);
    });

    it("el cierre de turno devuelve las propinas y el PDF del turno las lista aparte", async () => {
      const abierta = (await totales(con)).body as { expectedCash: string };
      const cierre = await http()
        .post("/pos/session/close")
        .set("Authorization", bearer(con.fx.token))
        .send({ declaredCash: Number(abierta.expectedCash) })
        .expect(200);
      const cerrado = cierre.body as {
        tips: unknown[];
        expectedCash: string;
        session: { id: string; calculatedCash: string };
      };
      expect(cerrado.tips).toEqual([
        { method: "cash", amount: "30", count: 3 },
        { method: "card", amount: "20", count: 1 },
      ]);
      // Lo guardado al cerrar es el esperado SIN propinas.
      expect(cerrado.session.calculatedCash).toBe("200");

      const pdf = await http()
        .get(`/reports/shifts/${cerrado.session.id}/pdf`)
        .set("Authorization", bearer(con.fx.token))
        .expect(200);
      const texto = textoDelPdf(pdf.body as Buffer);
      expect(texto).toContain("Propinas del turno");
      expect(texto).toContain("No cuentan en el efectivo esperado: se reparten aparte.");
      expect(texto).toMatch(/Efectivo \(3\)\s*30\.00/);

      const pdfSin = await http()
        .get(`/reports/shifts/${(await sesionDe(sin)).id}/pdf`)
        .set("Authorization", bearer(sin.fx.token))
        .expect(200);
      expect(textoDelPdf(pdfSin.body as Buffer)).not.toContain("Propinas del turno");
    });
  });

  describe("anular una venta con propina", () => {
    it("la saca de tips y deja el esperado como si no hubiera existido", async () => {
      const caja = await cajaAbierta("tips-anula", true);
      const efectivo = cuerpo(
        await vender(caja, { tip: { amount: 15, method: "cash" } }).expect(201),
      );
      await vender(caja, { paymentMethod: "card", tip: { amount: 20, method: "card" } }).expect(
        201,
      );
      expect(((await totales(caja)).body as { tips: unknown[] }).tips).toHaveLength(2);

      await http()
        .post(`/pos/sales/${efectivo.id}/cancel`)
        .set("Authorization", bearer(caja.fx.token))
        .send({ reason: "cobro duplicado" })
        .expect(200);

      const despues = (await totales(caja)).body as { tips: unknown[]; expectedCash: string };
      expect(despues.tips).toEqual([{ method: "card", amount: "20", count: 1 }]);
      expect(despues.expectedCash).toBe("0");
    });
  });

  /** El turno de un negocio, para pedir su PDF. */
  async function sesionDe(caja: Caja): Promise<{ id: string }> {
    return prisma.withTenantContext(caja.fx.tenantId, (tx) =>
      tx.cashboxSession.findFirstOrThrow({ select: { id: true } }),
    );
  }
});
