import { randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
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
  BILLING_TEST_PASSWORD,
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

  describe("la puerta de archivos revisa la sesión revocada (F10-SEC2-28)", () => {
    it("tras cambiar la contraseña, el token viejo no sube nada: un POST …/import de más de 512 KB responde 401 sin leer el cuerpo", async () => {
      const otro = await registerTenant(app, "body-limits-revocada");
      // La época va en segundos, igual que el `iat`: un segundo después, el
      // cambio de contraseña deja al token viejo ANTES de la época.
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      const cambio = await request(app.getHttpServer())
        .post("/auth/change-password")
        .set("Authorization", bearer(otro.token))
        .send({ currentPassword: BILLING_TEST_PASSWORD, newPassword: "otra-contrasena-larga" })
        .expect(200);

      // Un JSON roto de ~600 KB: si la puerta lo dejara pasar, el parser lo
      // leería y respondería 400 antes de que el guard de la ruta lo viera.
      const res = await request(app.getHttpServer())
        .post("/products/import")
        .set("Authorization", bearer(otro.token))
        .set("Content-Type", "application/json")
        .send(`{${"x".repeat(600 * 1024)}`);

      expect(res.status).toBe(401);
      expect((res.body as { code: string }).code).toBe("auth.token_stale");

      // La sesión nueva, la del cambio de contraseña, sí sube.
      const nuevo = (cambio.body as { accessToken: string }).accessToken;
      await request(app.getHttpServer())
        .post("/products/import")
        .set("Authorization", bearer(nuevo))
        .send({ content: "sku,nombre\nREV-1,Revocada", dryRun: true })
        .expect(200);
    });
  });

  describe("formularios y codificaciones: 413 o 415, nunca 500 (F10-SEC2-28)", () => {
    it("un formulario urlencoded de más de 100 KB responde 413 con el mensaje de cuerpo grande", async () => {
      const res = await request(app.getHttpServer())
        .post("/products")
        .type("form")
        .send(`name=${"x".repeat(150 * 1024)}`);

      expect(res.status).toBe(413);
      expect(res.body).toMatchObject({ statusCode: 413, code: "errors.payload_too_large" });
    });

    it("un formulario con más de 1,000 campos responde 413", async () => {
      const campos = Array.from({ length: 1_001 }, (_, i) => `c${i}=1`).join("&");
      const res = await request(app.getHttpServer()).post("/products").type("form").send(campos);

      expect(res.status).toBe(413);
      expect((res.body as { code: string }).code).toBe("errors.payload_too_large");
    });

    it("un Content-Encoding desconocido responde 415 con su mensaje", async () => {
      const res = await request(app.getHttpServer())
        .post("/products")
        .set("Content-Type", "application/json")
        .set("Content-Encoding", "xyz")
        .send(JSON.stringify({ sku: "X" }));

      expect(res.status).toBe(415);
      expect(res.body).toMatchObject({
        statusCode: 415,
        code: "errors.unsupported_content_encoding",
      });
      expect((res.body as { message: string }).message).not.toMatch(/content encoding/i);
    });

    it("un charset no soportado responde 415 con su mensaje", async () => {
      const res = await request(app.getHttpServer())
        .post("/products")
        .set("Content-Type", "application/json; charset=latin1")
        .send(JSON.stringify({ sku: "X" }));

      expect(res.status).toBe(415);
      expect((res.body as { code: string }).code).toBe("errors.unsupported_charset");
    });

    it("un formulario anidado de más responde 400 con su mensaje, no 500", async () => {
      const anidado = `${"a".concat("[b]".repeat(40))}=1`;
      const res = await request(app.getHttpServer()).post("/products").type("form").send(anidado);

      expect(res.status).toBe(400);
      expect((res.body as { code: string }).code).toBe("errors.invalid_request_body");
    });

    it("un cuerpo comprimido roto responde 400 con su mensaje, no 500", async () => {
      const res = await request(app.getHttpServer())
        .post("/products")
        .set("Content-Type", "application/json")
        .set("Content-Encoding", "gzip")
        .serialize((cuerpo) => cuerpo)
        .send(Buffer.from("esto no es gzip"));

      expect(res.status).toBe(400);
      expect((res.body as { code: string }).code).toBe("errors.invalid_request_body");
    });

    it("lo de antes sigue igual: un JSON normal, y uno comprimido con gzip, se leen y guardan", async () => {
      const producto = (sufijo: string) => ({
        sku: `ENC-${sufijo}-${randomUUID().slice(0, 6)}`,
        name: "Producto de prueba",
        baseUnit: "unit",
        price: 10,
      });

      await request(app.getHttpServer())
        .post("/products")
        .set("Authorization", bearer(negocio.token))
        .send(producto("JSON"))
        .expect(201);

      await request(app.getHttpServer())
        .post("/products")
        .set("Authorization", bearer(negocio.token))
        .set("Content-Type", "application/json")
        .set("Content-Encoding", "gzip")
        // Sin esto, supertest convierte el Buffer en JSON y el gzip llega roto.
        .serialize((cuerpo) => cuerpo)
        .send(gzipSync(JSON.stringify(producto("GZIP"))))
        .expect(201);
    });

    it("lo de antes sigue igual: un formulario urlencoded chico se sigue leyendo", async () => {
      // Si el formulario no se leyera, el login respondería 400 por cuerpo vacío.
      await request(app.getHttpServer())
        .post("/auth/login")
        .type("form")
        .send(`email=${encodeURIComponent(negocio.email)}&password=${BILLING_TEST_PASSWORD}`)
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
