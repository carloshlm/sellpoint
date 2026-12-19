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
  type TenantFixture,
} from "./support/billing-scenario";
import { usuarioConRol } from "./support/medical-clinic-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-SEC2-04 — una sola regla para todo descuento en caja (2026-12-19).
 *
 * «El código y el tope del negocio valen para cualquier forma de bajar un
 * precio.» Antes había dos puertas que el Cajero podía usar con una petición
 * propia, sin el código del dueño:
 *
 *  1. El descuento por RENGLÓN del cuerpo de la venta. El código y el tope
 *     solo revisaban el del ticket; el del renglón se restaba directo. La
 *     pantalla nunca lo mandó, así que ahora el esquema lo rechaza.
 *  2. La CANTIDAD: un servicio de $200 vendido como 0.01 cobraba $2 sin dejar
 *     rastro en el inventario. Ahora la cantidad lleva hasta cuatro decimales
 *     y un máximo, y un servicio va en enteros, como ya lo hacía la pantalla
 *     (Carlos, 2026-08-24). Un concepto cotizado se cobra en enteros o en la
 *     cantidad exacta de la cotización.
 *
 * Todo corre como el Cajero de fábrica: es quien tendría el incentivo.
 */
describe("ningún camino baja el total sin el código y el tope (F10-SEC2-04)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let cajero: string;
  let productoId: string;
  let servicioId: string;
  let almacen: string;
  const http = () => request(app.getHttpServer());

  const vender = (body: Record<string, unknown>) =>
    http().post("/pos/sales").set("Authorization", bearer(cajero)).send(body);
  const cotizar = (body: Record<string, unknown>) =>
    http()
      .post("/pos/quotes")
      .set("Authorization", bearer(cajero))
      .send({ warehouseId: almacen, ...body });
  const ventas = () => prisma.withTenantContext(fx.tenantId, (tx) => tx.sale.count());
  const cotizaciones = () => prisma.withTenantContext(fx.tenantId, (tx) => tx.quote.count());

  /** Una cotización del Cajero con un concepto de $300: devuelve sus ids. */
  async function cotizacionConConcepto(cantidad: number) {
    const creada = await cotizar({
      lines: [{ concept: { description: "Instalación", unitPrice: 300 }, quantity: cantidad }],
    }).expect(201);
    const body = creada.body as { id: string; lines: { id: string }[] };
    return { quoteId: body.id, conceptLineId: body.lines[0]?.id as string };
  }

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await startTestApp(app);
    prisma = app.get(PrismaService);

    fx = await registerTenant(app, "sec2-04");
    almacen = await almacenInicial(prisma, fx.tenantId);
    productoId = (await crearProducto(app, fx.token, 500)).id;
    await cargarStock(app, fx.token, almacen, productoId, 50);
    const servicio = await http()
      .post("/services")
      .set("Authorization", bearer(fx.token))
      .send({
        code: `SRV-${randomUUID().slice(0, 8)}`,
        name: "Corte",
        price: 200,
        warehouseIds: [almacen],
      })
      .expect(201);
    servicioId = (servicio.body as { id: string }).id;

    cajero = await usuarioConRol(app, fx, "seller", "sec2-04-cajero");
    await http()
      .post("/pos/session")
      .set("Authorization", bearer(cajero))
      .send({ warehouseId: almacen, openingCash: 500 })
      .expect(201);
  });

  afterAll(async () => {
    await app.close();
  });

  it("un descuento por renglón no pasa del esquema: 400 y ninguna venta", async () => {
    const antes = await ventas();

    // El escenario del hallazgo: cobra $500 y registra $1.
    const res = await vender({
      paymentMethod: "cash",
      lines: [{ productId: productoId, quantity: 1, discount: 499 }],
    });

    expect(res.status).toBe(400);
    expect(await ventas()).toBe(antes);
  });

  it("la cantidad lleva hasta cuatro decimales y un máximo: 400 en la venta y en la cotización", async () => {
    const ventasAntes = await ventas();
    const cotizacionesAntes = await cotizaciones();

    for (const quantity of [0.00001, 10_000_000_000]) {
      const venta = await vender({
        paymentMethod: "cash",
        lines: [{ productId: productoId, quantity }],
      });
      expect(venta.status).toBe(400);
      expect((venta.body as { code: string }).code).toBe("pos.invalid_quantity");

      const cotizacion = await cotizar({ lines: [{ productId: productoId, quantity }] });
      expect(cotizacion.status).toBe(400);
      expect((cotizacion.body as { code: string }).code).toBe("pos.invalid_quantity");
    }

    expect(await ventas()).toBe(ventasAntes);
    expect(await cotizaciones()).toBe(cotizacionesAntes);
  });

  it("un servicio se vende en enteros: 0.01 de un servicio de $200 es 422 y ninguna venta", async () => {
    const antes = await ventas();

    const fraccion = await vender({
      paymentMethod: "cash",
      lines: [{ serviceId: servicioId, quantity: 0.01 }],
    });

    expect(fraccion.status).toBe(422);
    expect((fraccion.body as { code: string }).code).toBe("pos.integer_only_service");
    expect(await ventas()).toBe(antes);

    // En enteros se sigue vendiendo como siempre.
    const enteros = await vender({
      paymentMethod: "cash",
      lines: [{ serviceId: servicioId, quantity: 2 }],
    }).expect(201);
    expect((enteros.body as { total: string }).total).toBe("400");
  });

  it("un servicio se cotiza en enteros: 422 y ninguna cotización", async () => {
    const antes = await cotizaciones();

    const res = await cotizar({ lines: [{ serviceId: servicioId, quantity: 0.5 }] });

    expect(res.status).toBe(422);
    expect((res.body as { code: string }).code).toBe("pos.integer_only_service");
    expect(await cotizaciones()).toBe(antes);
  });

  it("un servicio con decimales se cobra solo si así viene cotizado, y en esa cantidad exacta", async () => {
    // Una cuenta del restaurante pedida con decimales antes del 2026-12-19
    // (desde entonces pide servicios en enteros) llega a la caja así, y la
    // caja cobra esa cotización: aquí se simula ajustando la línea en la base.
    const creada = await cotizar({ lines: [{ serviceId: servicioId, quantity: 1 }] }).expect(201);
    const quote = creada.body as { id: string; lines: { id: string }[] };
    const quoteLineId = quote.lines[0]?.id as string;
    await prisma.withTenantContext(fx.tenantId, (tx) =>
      tx.quoteLine.update({ where: { id: quoteLineId }, data: { quantity: "0.5" } }),
    );
    const linea = (quantity: number) => ({ serviceId: servicioId, quoteLineId, quantity });

    const otra = await vender({ paymentMethod: "cash", quoteId: quote.id, lines: [linea(0.25)] });
    expect(otra.status).toBe(422);
    expect((otra.body as { code: string }).code).toBe("pos.integer_only_service");

    const exacta = await vender({
      paymentMethod: "cash",
      quoteId: quote.id,
      lines: [linea(0.5)],
    }).expect(201);
    expect((exacta.body as { total: string }).total).toBe("100");
  });

  it("un concepto se cobra en enteros o en la cantidad cotizada exacta, nunca en 0.01", async () => {
    const uno = await cotizacionConConcepto(1);
    const antes = await ventas();

    const centesima = await vender({
      paymentMethod: "cash",
      quoteId: uno.quoteId,
      lines: [{ quoteLineId: uno.conceptLineId, quantity: 0.01 }],
    });

    expect(centesima.status).toBe(422);
    expect((centesima.body as { code: string }).code).toBe("pos.concept_quantity_fraction");
    expect(await ventas()).toBe(antes);

    // Lo cotizado con decimales se cobra tal cual; una fracción distinta, no.
    const unoYMedio = await cotizacionConConcepto(1.5);
    const mitad = await vender({
      paymentMethod: "cash",
      quoteId: unoYMedio.quoteId,
      lines: [{ quoteLineId: unoYMedio.conceptLineId, quantity: 0.5 }],
    });
    expect(mitad.status).toBe(422);
    expect((mitad.body as { code: string }).code).toBe("pos.concept_quantity_fraction");

    const exacta = await vender({
      paymentMethod: "cash",
      quoteId: unoYMedio.quoteId,
      lines: [{ quoteLineId: unoYMedio.conceptLineId, quantity: 1.5 }],
    }).expect(201);
    expect((exacta.body as { total: string }).total).toBe("450");

    // Menos piezas enteras de lo cotizado se sigue permitiendo.
    const tres = await cotizacionConConcepto(3);
    const parcial = await vender({
      paymentMethod: "cash",
      quoteId: tres.quoteId,
      lines: [{ quoteLineId: tres.conceptLineId, quantity: 1 }],
    }).expect(201);
    expect((parcial.body as { total: string }).total).toBe("300");
  });

  it("el descuento del ticket es la única puerta: el Cajero lo da con el código y dentro del tope", async () => {
    await http()
      .patch("/tenants/me")
      .set("Authorization", bearer(fx.token))
      .send({ discountCode: "1234", discountMaxPercent: 10 })
      .expect(200);
    const antes = await ventas();

    const deMas = await vender({
      paymentMethod: "cash",
      lines: [{ productId: productoId, quantity: 1 }],
      discount: { amount: 50.01, code: "1234" },
    });
    expect(deMas.status).toBe(422);
    expect((deMas.body as { code: string }).code).toBe("pos.discount_exceeds_limit");
    expect(await ventas()).toBe(antes);

    const dentro = await vender({
      paymentMethod: "cash",
      lines: [{ productId: productoId, quantity: 1 }],
      discount: { amount: 50, code: "1234" },
    }).expect(201);
    expect((dentro.body as { total: string }).total).toBe("450");
  });
});
