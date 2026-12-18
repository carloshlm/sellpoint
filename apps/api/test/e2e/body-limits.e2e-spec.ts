import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import sharp from "sharp";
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
 * F10-SEC2-01 — topes de tamaño por ruta. El JSON general es chico; solo las
 * rutas de archivo (`…/import` y el logo) aceptan hasta 7 MB, y solo con una
 * sesión válida verificada ANTES de leer el cuerpo.
 */
describe("Topes de tamaño del body (F10-SEC2-01)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let negocio: TenantFixture;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);
    negocio = await registerTenant(app, "body-limits");
    await setTenantMarket(prisma, negocio.tenantId, "MX");
  });

  afterAll(async () => {
    await app.close();
  });

  const total = async (): Promise<number> => {
    const list = await request(app.getHttpServer())
      .get("/products")
      .set("Authorization", bearer(negocio.token))
      .expect(200);
    return (list.body as { total: number }).total;
  };

  describe("JSON general (512 KB)", () => {
    it("un cuerpo de ~600 KB a una ruta normal responde 413 y no guarda nada", async () => {
      const antes = await total();

      const res = await request(app.getHttpServer())
        .post("/products")
        .set("Authorization", bearer(negocio.token))
        .send({
          sku: `BIG-${randomUUID().slice(0, 8)}`,
          name: "x".repeat(600 * 1024),
          baseUnit: "unit",
          price: 1,
        });

      expect(res.status).toBe(413);
      // Mensaje claro (no el texto crudo del parser) y con su clave estable.
      expect(res.body).toMatchObject({ statusCode: 413, code: "errors.payload_too_large" });
      expect((res.body as { message: string }).message).not.toMatch(/entity too large/i);
      expect(await total()).toBe(antes);
    });

    it("las demás cajas siguen cobrando: una venta normal responde 201", async () => {
      const producto = await crearProducto(app, negocio.token);
      const almacen = await almacenInicial(prisma, negocio.tenantId);
      await cargarStock(app, negocio.token, almacen, producto.id, 10);
      await request(app.getHttpServer())
        .post("/pos/session")
        .set("Authorization", bearer(negocio.token))
        .send({})
        .expect(201);

      await request(app.getHttpServer())
        .post("/pos/sales")
        .set("Authorization", bearer(negocio.token))
        .send({ paymentMethod: "cash", lines: [{ productId: producto.id, quantity: 1 }] })
        .expect(201);
    });

    it("un JSON malformado sin sesión a una ruta normal sigue respondiendo 400 (comportamiento previo)", async () => {
      await request(app.getHttpServer())
        .post("/auth/login")
        .set("Content-Type", "application/json")
        .send("{esto no es json")
        .expect(400);
    });
  });

  describe("rutas de archivo (7 MB, con sesión)", () => {
    it("POST …/import sin token responde 401 SIN leer el cuerpo (un JSON roto no llega a dar 400)", async () => {
      const res = await request(app.getHttpServer())
        .post("/products/import")
        .set("Content-Type", "application/json")
        .send("{esto no es json");

      expect(res.status).toBe(401);
    });

    it("POST …/import con un token inválido responde 401", async () => {
      await request(app.getHttpServer())
        .post("/products/import")
        .set("Authorization", "Bearer no.es.un-token")
        .set("Content-Type", "application/json")
        .send("{esto no es json")
        .expect(401);
    });

    it("PUT del logo sin token responde 401 sin leer el cuerpo", async () => {
      await request(app.getHttpServer())
        .put("/tenants/me/ticket-settings/logo")
        .set("Content-Type", "application/json")
        .send("{esto no es json")
        .expect(401);
    });

    it("con token, un cuerpo de ~6 MB llega a /products/import (lo rechaza el service, no el parser)", async () => {
      const content = `sku,nombre\n${"X".repeat(6 * 1024 * 1024)},Grande`;

      const res = await request(app.getHttpServer())
        .post("/products/import")
        .set("Authorization", bearer(negocio.token))
        .send({ content, dryRun: true });

      expect(res.status).toBe(413);
      expect((res.body as { code: string }).code).toBe("products.import_too_large");
    });

    it("con token, un cuerpo de más de 7 MB lo corta el parser con 413", async () => {
      const res = await request(app.getHttpServer())
        .post("/products/import")
        .set("Authorization", bearer(negocio.token))
        .send({ content: "X".repeat(7.5 * 1024 * 1024), dryRun: true });

      expect(res.status).toBe(413);
      expect((res.body as { code: string }).code).toBe("errors.payload_too_large");
    });

    it("el logo con token sigue funcionando", async () => {
      const png = await sharp({
        create: { width: 200, height: 100, channels: 3, background: { r: 20, g: 90, b: 160 } },
      })
        .png()
        .toBuffer();

      await request(app.getHttpServer())
        .put("/tenants/me/ticket-settings/logo")
        .set("Authorization", bearer(negocio.token))
        .send({ content: png.toString("base64") })
        .expect(200);
    });
  });

  it("el beacon POST /public/site-events (text/plain) sigue funcionando", async () => {
    await request(app.getHttpServer())
      .post("/public/site-events")
      .set(
        "X-Forwarded-For",
        `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.7`,
      )
      .set("Content-Type", "text/plain;charset=UTF-8")
      .send(
        JSON.stringify({ event: "cta_click", market: "mx", locale: "es", section: "e2e-limits" }),
      )
      .expect(202);
  });
});
