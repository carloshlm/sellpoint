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
  registerTenant,
  type TenantFixture,
} from "./support/billing-scenario";
import { usuarioConRol } from "./support/medical-clinic-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-SEC2 (2026-12-19, Carlos) — ningún renglón con precio se cobra en $0, y
 * una venta o una cotización lleva hasta 500 renglones.
 *
 * Cada renglón redondea a centavos: 0.0001 kg de un queso de $40/kg da $0.004
 * y se cobraba $0.00, mientras el inventario sí descontaba la salida. Con
 * cientos de renglones así en una petición propia, el Cajero se llevaba un kilo
 * en una venta de $0.00. La pantalla nunca arma algo así.
 *
 * Todo corre como el Cajero de fábrica: es quien tendría el incentivo.
 */
describe("ningún renglón con precio se cobra en $0 y una venta lleva hasta 500 renglones (F10-SEC2)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let cajero: string;
  let quesoId: string;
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
  const renglones = (n: number, quantity: number) =>
    Array.from({ length: n }, () => ({ productId: quesoId, quantity }));

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await startTestApp(app);
    prisma = app.get(PrismaService);

    fx = await registerTenant(app, "sec2-cero");
    almacen = await almacenInicial(prisma, fx.tenantId);
    const queso = await http()
      .post("/products")
      .set("Authorization", bearer(fx.token))
      .send({ sku: "QUESO-KG", name: "Queso Oaxaca", baseUnit: "kg", price: 40 })
      .expect(201);
    quesoId = (queso.body as { id: string }).id;
    await cargarStock(app, fx.token, almacen, quesoId, 1000);

    cajero = await usuarioConRol(app, fx, "seller", "sec2-cero-cajero");
    await http()
      .post("/pos/session")
      .set("Authorization", bearer(cajero))
      .send({ warehouseId: almacen, openingCash: 500 })
      .expect(201);
  });

  afterAll(async () => {
    await app.close();
  });

  it("0.0001 kg de un queso de $40 es 422 en la venta y en la cotización, y no se guarda nada", async () => {
    const ventasAntes = await ventas();
    const cotizacionesAntes = await cotizaciones();

    const venta = await vender({ paymentMethod: "cash", lines: renglones(1, 0.0001) });
    expect(venta.status).toBe(422);
    expect((venta.body as { code: string }).code).toBe("pos.line_amount_rounds_to_zero");
    expect((venta.body as { message: string }).message).toContain("Queso Oaxaca");

    const cotizacion = await cotizar({ lines: renglones(1, 0.0001) });
    expect(cotizacion.status).toBe(422);
    expect((cotizacion.body as { code: string }).code).toBe("pos.line_amount_rounds_to_zero");

    expect(await ventas()).toBe(ventasAntes);
    expect(await cotizaciones()).toBe(cotizacionesAntes);
  });

  it("un importe chico pero de verdad se sigue cobrando: 0.0125 kg de $40 son $0.50", async () => {
    const venta = await vender({ paymentMethod: "cash", lines: renglones(1, 0.0125) }).expect(201);

    expect((venta.body as { total: string }).total).toBe("0.5");
  });

  it("lo que ya viene cotizado con esa cantidad exacta se cobra tal cual", async () => {
    // Una cotización anterior a la regla: aquí se simula ajustando su línea.
    const creada = await cotizar({ lines: renglones(1, 1) }).expect(201);
    const quote = creada.body as { id: string; lines: { id: string }[] };
    const quoteLineId = quote.lines[0]?.id as string;
    await prisma.withTenantContext(fx.tenantId, (tx) =>
      tx.quoteLine.update({ where: { id: quoteLineId }, data: { quantity: "0.0001" } }),
    );

    const venta = await vender({
      paymentMethod: "cash",
      quoteId: quote.id,
      lines: [{ productId: quesoId, quoteLineId, quantity: 0.0001 }],
    }).expect(201);
    expect((venta.body as { total: string }).total).toBe("0");
  });

  it("501 renglones son 400 en la venta y en la cotización; 500 sí pasan", async () => {
    const ventasAntes = await ventas();
    const cotizacionesAntes = await cotizaciones();

    const venta = await vender({ paymentMethod: "cash", lines: renglones(501, 1) });
    expect(venta.status).toBe(400);
    const cotizacion = await cotizar({ lines: renglones(501, 1) });
    expect(cotizacion.status).toBe(400);
    expect(await ventas()).toBe(ventasAntes);
    expect(await cotizaciones()).toBe(cotizacionesAntes);

    await cotizar({ lines: renglones(500, 1) }).expect(201);
    const inicio = Date.now();
    const grande = await vender({ paymentMethod: "cash", lines: renglones(500, 1) }).expect(201);
    console.log(`venta de 500 renglones: ${Date.now() - inicio} ms`);
    expect((grande.body as { total: string }).total).toBe("20000");
  });
});
