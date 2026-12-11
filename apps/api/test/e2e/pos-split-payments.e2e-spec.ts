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
import { startTestApp } from "./support/start-test-app";

/**
 * F10-SPLITPAY — cómo se pagó cada venta, de punta a punta.
 *
 * Toda venta guarda sus pagos en `sale_payments`: un cobro de un solo método
 * deja un pago por el total, con lo recibido si fue en efectivo.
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
  async function cajaAbierta(prefijo: string): Promise<Caja> {
    const fx = await registerTenant(app, prefijo);
    await setTenantMarket(prisma, fx.tenantId, "MX");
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
});
