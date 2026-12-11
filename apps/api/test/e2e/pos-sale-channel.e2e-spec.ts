import path from "node:path";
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
 * El `pg` que usa el adaptador de Prisma: cada sentencia SQL del API pasa por
 * `Client.prototype.query`. Contarla es la única forma de fijar «ni una
 * consulta más» sin tocar el `PrismaService` (que no arranca con eventos de
 * consulta).
 */
const pg = require(
  require.resolve("pg", { paths: [path.dirname(require.resolve("@prisma/adapter-pg"))] }),
) as { Client: { prototype: { query: (...args: unknown[]) => unknown } } };

/**
 * F10-CHANNEL-04 — la venta guarda su canal, de punta a punta.
 *
 * Lo que fija:
 *  - con canal (y número de pedido), la venta lo guarda y lo devuelve;
 *  - sin canal, usa el canal por omisión si existe y, si no, NULL;
 *  - un canal de otro negocio o desactivado → 422 y ninguna venta;
 *  - un número de pedido sin canal → 422;
 *  - la reintentada con la misma `Idempotency-Key` devuelve la venta guardada
 *    con su canal, aunque llegue otro (invariante 6);
 *  - un negocio sin canales vende con EXACTAMENTE las mismas consultas que
 *    antes de que existieran los canales.
 */
describe("la venta guarda su canal (F10-CHANNEL-04)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());

  interface Caja {
    fx: TenantFixture;
    productoId: string;
  }

  /** Un negocio con un producto de $20 en existencia y su turno abierto. */
  async function cajaAbierta(prefijo: string): Promise<Caja> {
    const fx = await registerTenant(app, prefijo);
    const almacen = await almacenInicial(prisma, fx.tenantId);
    const productoId = (await crearProducto(app, fx.token, 20)).id;
    await cargarStock(app, fx.token, almacen, productoId, 500);
    await http().post("/pos/session").set("Authorization", bearer(fx.token)).send({}).expect(201);
    return { fx, productoId };
  }

  const vender = (caja: Caja, extra: Record<string, unknown> = {}, idempotencyKey?: string) => {
    const req = http().post("/pos/sales").set("Authorization", bearer(caja.fx.token));
    if (idempotencyKey !== undefined) req.set("Idempotency-Key", idempotencyKey);
    return req.send({
      paymentMethod: "cash",
      lines: [{ productId: caja.productoId, quantity: 1 }],
      ...extra,
    });
  };

  /** Las sentencias SQL que corre `fn`. */
  async function contarConsultas(fn: () => Promise<unknown>): Promise<number> {
    const espia = jest.spyOn(pg.Client.prototype, "query");
    try {
      await fn();
      return espia.mock.calls.length;
    } finally {
      espia.mockRestore();
    }
  }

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

  /**
   * El presupuesto de consultas de una venta de UNA línea en un negocio sin
   * canales, medido sobre el código ANTERIOR a los canales (commit 2a0bbb5e,
   * 2026-11-28). El canal por omisión y la validación del canal viajan en la
   * consulta que ya bloquea la fila del turno, así que el número no cambia.
   * Si cambias el camino de la venta a propósito, cambia este número con su
   * porqué; si cambió sin querer, la venta se volvió más cara para todos.
   *
   * F10-SPLITPAY (2026-12-11): 37 → 39. Toda venta escribe su pago en
   * `sale_payments` (un INSERT) y lo devuelve al cliente (una lectura).
   */
  const CONSULTAS_DE_UNA_VENTA = 39;

  it("un negocio sin canales no hace ni una consulta más al vender", async () => {
    const caja = await cajaAbierta("channel-count");
    // La primera calienta lo que se cachea (el plan en Redis).
    await vender(caja).expect(201);

    const consultas = await contarConsultas(() => vender(caja).expect(201));

    expect(consultas).toBe(CONSULTAS_DE_UNA_VENTA);
  });

  /**
   * F9-RESTO-39 — la venta de una cotización de UNA línea, sin la marca «se
   * cobra tal cual», medida sobre el código ANTERIOR a la regla (commit
   * 54df72b2, 2026-11-28). La marca viaja en la sentencia que ya toma el
   * turno, así que sin ella el número no cambia; con ella, la venta lee los
   * renglones de la cotización para compararlos: UNA sentencia más.
   *
   * B6-FIX-1: la venta tal cual trae el rastro de cada renglón
   * (`quoteLineId`), y el rastro ya costaba su lectura de los renglones al
   * resolver los precios (F4-CONCEPT-10), con o sin la marca. Por eso la
   * comparación justa es contra la misma venta con rastro y sin la marca.
   *
   * F10-SPLITPAY (2026-12-11): 39 → 41, por el pago de la venta (un INSERT y
   * una lectura), igual que `CONSULTAS_DE_UNA_VENTA`.
   */
  const CONSULTAS_DE_UNA_VENTA_DE_COTIZACION = 41;
  const CONSULTAS_DE_UNA_VENTA_DE_COTIZACION_CON_RASTRO = CONSULTAS_DE_UNA_VENTA_DE_COTIZACION + 1;

  it("la marca «se cobra tal cual» no cuesta nada sin ella y una lectura con ella (F9-RESTO-39)", async () => {
    const caja = await cajaAbierta("quote-count");
    await vender(caja).expect(201);
    const cotizar = async () =>
      (
        await http()
          .post("/pos/quotes")
          .set("Authorization", bearer(caja.fx.token))
          .send({ lines: [{ productId: caja.productoId, quantity: 1 }] })
          .expect(201)
      ).body as { id: string; lines: { id: string }[] };
    const conRastro = (cotizacion: { id: string; lines: { id: string }[] }) => ({
      quoteId: cotizacion.id,
      lines: [{ productId: caja.productoId, quoteLineId: cotizacion.lines[0]?.id, quantity: 1 }],
    });
    const sinMarcaNiRastro = await cotizar();
    const sinMarca = await cotizar();
    const conMarca = await cotizar();
    await prisma.withTenantContext(caja.fx.tenantId, (tx) =>
      tx.quote.update({ where: { id: conMarca.id }, data: { chargeAsIs: true } }),
    );

    const sinNada = await contarConsultas(() =>
      vender(caja, { quoteId: sinMarcaNiRastro.id }).expect(201),
    );
    const sin = await contarConsultas(() => vender(caja, conRastro(sinMarca)).expect(201));
    const con = await contarConsultas(() => vender(caja, conRastro(conMarca)).expect(201));

    expect(sinNada).toBe(CONSULTAS_DE_UNA_VENTA_DE_COTIZACION);
    expect(sin).toBe(CONSULTAS_DE_UNA_VENTA_DE_COTIZACION_CON_RASTRO);
    expect(con).toBe(sin + 1);
  });

  describe("el canal de la venta", () => {
    let caja: Caja;
    let uber: string;
    let inactivo: string;

    beforeAll(async () => {
      caja = await cajaAbierta("channel-sale");
      uber = await crearCanal(caja, { name: "Uber Eats", kind: "delivery_app" });
      inactivo = await crearCanal(caja, { name: "Rappi", kind: "delivery_app", isActive: false });
    });

    it("con canal y número de pedido, la venta los guarda y los devuelve", async () => {
      const res = await vender(caja, { channelId: uber, channelRef: " 4F2A " }).expect(201);

      const body = res.body as VentaConCanal;
      expect(body.channel).toEqual({ id: uber, name: "Uber Eats", kind: "delivery_app" });
      expect(body.channelRef).toBe("4F2A");
      expect(await canalGuardado(caja, body.id)).toEqual({ channelId: uber, channelRef: "4F2A" });
    });

    it("sin canal y sin canal por omisión, la venta queda sin canal", async () => {
      const res = await vender(caja).expect(201);

      const body = res.body as VentaConCanal;
      expect({ channel: body.channel, channelRef: body.channelRef }).toEqual({
        channel: null,
        channelRef: null,
      });
      expect(await canalGuardado(caja, body.id)).toEqual({ channelId: null, channelRef: null });
    });

    it("un canal desactivado o de otro negocio → 422 pos.channel_not_available y ninguna venta", async () => {
      const otra = await cajaAbierta("channel-other");
      const ajeno = await crearCanal(otra, { name: "Mostrador", kind: "counter" });
      const antes = await ventasDe(caja);

      for (const channelId of [inactivo, ajeno]) {
        const res = await vender(caja, { channelId }).expect(422);
        expect((res.body as { code: string }).code).toBe("pos.channel_not_available");
      }
      expect(await ventasDe(caja)).toBe(antes);
    });

    it("un número de pedido sin canal → 422 pos.channel_ref_requires_channel y ninguna venta", async () => {
      const antes = await ventasDe(caja);

      const res = await vender(caja, { channelRef: "4F2A" }).expect(422);

      expect((res.body as { code: string }).code).toBe("pos.channel_ref_requires_channel");
      expect(await ventasDe(caja)).toBe(antes);
    });

    it("la reintentada con la misma Idempotency-Key devuelve el canal original aunque llegue otro", async () => {
      const llevar = await crearCanal(caja, { name: "Para llevar", kind: "takeout" });
      const clave = `channel-${Date.now()}`;
      const primera = (await vender(caja, { channelId: uber }, clave).expect(201))
        .body as VentaConCanal;

      const reintento = (
        await vender(caja, { channelId: llevar, channelRef: "X" }, clave).expect(201)
      ).body as VentaConCanal;

      expect(reintento.id).toBe(primera.id);
      expect(reintento.channel).toEqual({ id: uber, name: "Uber Eats", kind: "delivery_app" });
      expect(reintento.channelRef).toBeNull();
      expect(await canalGuardado(caja, primera.id)).toEqual({ channelId: uber, channelRef: null });
    });

    it("con un canal por omisión, la venta sin canal lo toma; la reintentada de una venta previa NO", async () => {
      const clave = `channel-default-${Date.now()}`;
      const previa = (await vender(caja, {}, clave).expect(201)).body as VentaConCanal;
      expect(previa.channel).toBeNull();

      const mostrador = await crearCanal(caja, {
        name: "Mostrador",
        kind: "counter",
        isDefault: true,
      });

      const nueva = (await vender(caja).expect(201)).body as VentaConCanal;
      expect(nueva.channel).toEqual({ id: mostrador, name: "Mostrador", kind: "counter" });
      expect(await canalGuardado(caja, nueva.id)).toEqual({
        channelId: mostrador,
        channelRef: null,
      });

      const reintento = (await vender(caja, {}, clave).expect(201)).body as VentaConCanal;
      expect(reintento.id).toBe(previa.id);
      expect(reintento.channel).toBeNull();
      expect(await canalGuardado(caja, previa.id)).toEqual({ channelId: null, channelRef: null });
    });
  });

  /**
   * F10-CHANNEL-05 — la cotización lleva su canal y la venta lo hereda: así
   * un módulo le dice a la caja «esta cuenta es de mesa» sin que la caja lo
   * importe. El orden: el canal que manda la caja, el de la cotización, el
   * por omisión del negocio.
   */
  describe("la cotización lleva su canal (F10-CHANNEL-05)", () => {
    let caja: Caja;
    let mesa: string;
    let mostrador: string;

    beforeAll(async () => {
      caja = await cajaAbierta("channel-quote");
      mesa = await crearCanal(caja, { name: "En mesa", kind: "dine_in" });
      mostrador = await crearCanal(caja, { name: "Mostrador", kind: "counter", isDefault: true });
    });

    const cotizar = (extra: Record<string, unknown> = {}) =>
      http()
        .post("/pos/quotes")
        .set("Authorization", bearer(caja.fx.token))
        .send({ lines: [{ productId: caja.productoId, quantity: 2 }], ...extra });

    const cotizacionesDe = () =>
      prisma.withTenantContext(caja.fx.tenantId, (tx) => tx.quote.count());

    it("la cotización guarda y devuelve su canal; sin canal, queda en null", async () => {
      const con = (await cotizar({ channelId: mesa }).expect(201)).body as CotizacionConCanal;
      expect(con.channelId).toBe(mesa);
      expect(con.channel).toEqual({ id: mesa, name: "En mesa", kind: "dine_in" });

      const sin = (await cotizar().expect(201)).body as CotizacionConCanal;
      expect({ channelId: sin.channelId, channel: sin.channel }).toEqual({
        channelId: null,
        channel: null,
      });
    });

    it("un canal desactivado o de otro negocio → 422 pos.channel_not_available y ninguna cotización", async () => {
      const otra = await cajaAbierta("channel-quote-other");
      const ajeno = await crearCanal(otra, { name: "Mesa", kind: "dine_in" });
      const apagado = await crearCanal(caja, { name: "Terraza", kind: "dine_in", isActive: false });
      const antes = await cotizacionesDe();

      for (const channelId of [ajeno, apagado]) {
        const res = await cotizar({ channelId }).expect(422);
        expect((res.body as { code: string }).code).toBe("pos.channel_not_available");
      }
      expect(await cotizacionesDe()).toBe(antes);
    });

    it("la caja carga la cotización por su folio y recibe su canal", async () => {
      const cot = (await cotizar({ channelId: mesa }).expect(201)).body as CotizacionConCanal;

      const res = await http()
        .get(`/pos/quotes/folio/${cot.folio}/for-sale`)
        .set("Authorization", bearer(caja.fx.token))
        .expect(200);

      expect((res.body as { channel: unknown }).channel).toEqual({
        id: mesa,
        name: "En mesa",
        kind: "dine_in",
      });
    });

    it("la venta de una cotización con canal lo hereda, por encima del canal por omisión", async () => {
      const cot = (await cotizar({ channelId: mesa }).expect(201)).body as CotizacionConCanal;

      const venta = (await vender(caja, { quoteId: cot.id }).expect(201)).body as VentaConCanal;

      expect(venta.channel).toEqual({ id: mesa, name: "En mesa", kind: "dine_in" });
      expect(await canalGuardado(caja, venta.id)).toEqual({ channelId: mesa, channelRef: null });
    });

    it("si la caja manda otro canal, gana el de la caja", async () => {
      const cot = (await cotizar({ channelId: mesa }).expect(201)).body as CotizacionConCanal;

      const venta = (await vender(caja, { quoteId: cot.id, channelId: mostrador }).expect(201))
        .body as VentaConCanal;

      expect(venta.channel).toEqual({ id: mostrador, name: "Mostrador", kind: "counter" });
      expect(await canalGuardado(caja, venta.id)).toEqual({
        channelId: mostrador,
        channelRef: null,
      });
    });
  });

  /**
   * F10-CHANNEL-11 — de punta a punta: el canal que se cobró es el que dice el
   * ticket (también al reimprimir) y el que suma el reporte; y un negocio que
   * nunca dio de alta un canal recibe la venta de siempre.
   */
  describe("de punta a punta (F10-CHANNEL-11)", () => {
    const ticket = async (caja: Caja, saleId: string) =>
      textoDelPdf(
        (
          await http()
            .get(`/pos/sales/${saleId}/ticket`)
            .set("Authorization", bearer(caja.fx.token))
            .buffer(true)
            .parse((r, cb) => {
              const chunks: Buffer[] = [];
              r.on("data", (c: Buffer) => chunks.push(c));
              r.on("end", () => cb(null, Buffer.concat(chunks)));
            })
            .expect(200)
        ).body as Buffer,
      );

    it("una venta con canal y número de pedido sale así en su ticket y en el reporte", async () => {
      const caja = await cajaAbierta("channel-e2e");
      const uber = await crearCanal(caja, {
        name: "Uber Eats",
        kind: "delivery_app",
        defaultPaymentMethod: "transfer",
      });
      await vender(caja).expect(201); // una de mostrador, sin canal

      const venta = (
        await vender(caja, {
          paymentMethod: "transfer",
          channelId: uber,
          channelRef: "4F2A",
        }).expect(201)
      ).body as VentaConCanal & { folio: string };

      // Bajo el folio, el canal y su número; reimprimir dice lo mismo.
      const papel = await ticket(caja, venta.id);
      expect(papel).toContain(`${venta.folio}Uber Eats · 4F2A`);
      expect(await ticket(caja, venta.id)).toBe(papel);

      const reporte = await http()
        .get("/reports/sales")
        .set("Authorization", bearer(caja.fx.token))
        .expect(200);
      const cuerpo = reporte.body as {
        rows: { id: string; channel: unknown; channelRef: string | null }[];
        channelTotals: { channel: { id: string } | null; total: string }[];
      };
      expect(cuerpo.rows.find((r) => r.id === venta.id)).toMatchObject({
        channel: { id: uber, name: "Uber Eats", kind: "delivery_app" },
        channelRef: "4F2A",
      });
      expect(cuerpo.channelTotals).toEqual([
        { channel: { id: uber, name: "Uber Eats", kind: "delivery_app" }, total: "20.00" },
        { channel: null, total: "20.00" },
      ]);

      const filtrado = await http()
        .get(`/reports/sales?channelId=${uber}`)
        .set("Authorization", bearer(caja.fx.token))
        .expect(200);
      expect((filtrado.body as { rows: { id: string }[] }).rows.map((r) => r.id)).toEqual([
        venta.id,
      ]);
    });

    /**
     * Las llaves de la venta ANTES de los canales (2026-11-28), en su orden.
     * Lo nuevo (`channelId`, `channelRef`, `channel`) llega en null y nada de
     * lo de antes cambia de lugar ni de valor.
     */
    const LLAVES_DE_HOY = [
      "id",
      "tenantId",
      "folio",
      "barcode",
      "warehouseId",
      "cashboxSessionId",
      "quoteId",
      "clinicalDocumentId",
      "status",
      "idempotencyKey",
      "paymentMethod",
      "cashReceived",
      "tipAmount",
      "tipMethod",
      "subtotal",
      "discount",
      "discountReason",
      "total",
      "taxMode",
      "taxTotal",
      "createdBy",
      "createdAt",
      "canceledBy",
      "canceledAt",
      "cancelReason",
      "annotations",
      "items",
      "taxes",
      // F10-SPLITPAY: cómo se pagó, uno por método.
      "payments",
    ];

    it("un negocio sin canales recibe la venta de siempre: lo nuevo en null y el ticket sin renglón de canal", async () => {
      const caja = await cajaAbierta("channel-none");

      const res = await vender(caja).expect(201);
      const body = res.body as Record<string, unknown> & { id: string; folio: string };

      const nuevas = ["channelId", "channelRef", "channel"];
      expect(Object.keys(body).filter((k) => !nuevas.includes(k))).toEqual(LLAVES_DE_HOY);
      expect({
        channelId: body.channelId,
        channelRef: body.channelRef,
        channel: body.channel,
      }).toEqual({ channelId: null, channelRef: null, channel: null });
      // Después del folio viene la fecha, como siempre: no hay renglón de canal.
      expect(await ticket(caja, body.id)).toMatch(new RegExp(`${body.folio}\\d`));
    });
  });

  interface CotizacionConCanal {
    id: string;
    folio: string;
    channelId: string | null;
    channel: { id: string; name: string; kind: string } | null;
  }

  interface VentaConCanal {
    id: string;
    channel: { id: string; name: string; kind: string } | null;
    channelRef: string | null;
  }

  async function crearCanal(caja: Caja, cuerpo: Record<string, unknown>): Promise<string> {
    const res = await http()
      .post("/pos/sale-channels")
      .set("Authorization", bearer(caja.fx.token))
      .send(cuerpo)
      .expect(201);
    return (res.body as { id: string }).id;
  }

  const canalGuardado = (caja: Caja, saleId: string) =>
    prisma.withTenantContext(caja.fx.tenantId, (tx) =>
      tx.sale.findUniqueOrThrow({
        where: { id: saleId },
        select: { channelId: true, channelRef: true },
      }),
    );

  const ventasDe = (caja: Caja) =>
    prisma.withTenantContext(caja.fx.tenantId, (tx) => tx.sale.count());
});
