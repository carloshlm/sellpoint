import { randomBytes, randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { REDIS_CLIENT } from "../../src/infrastructure/redis/redis.module";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import {
  almacenInicial,
  BILLING_TEST_PASSWORD,
  bearer,
  cargarStock,
  crearProducto,
  makePlatformAdmin,
  registerTenant,
  type TenantFixture,
} from "./support/billing-scenario";
import { startTestApp } from "./support/start-test-app";

const DIA_MS = 24 * 60 * 60 * 1000;
const SIMULTANEAS = 20;

/**
 * F10-SEC2-11 — los límites de intentos aguantan peticiones simultáneas
 * (2026-12-19).
 *
 * Un límite que primero lee cuántos intentos van y después suma deja pasar a
 * todas las peticiones que llegan juntas: todas leen el mismo número. Aquí se
 * mandan veinte a la vez contra cada candado y se cuenta cuántas llegaron a
 * revisar la credencial. Como mucho, el límite; el resto, bloqueadas.
 *
 * El límite de peticiones está apagado en las pruebas (test/setup-env.js); el
 * bloque del inicio de sesión lo prende solo mientras corre.
 */
describe("límites de intentos con peticiones simultáneas (F10-SEC2-11)", () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    // Como en main.ts: sin esto, Express ignora X-Forwarded-For y todas las
    // IP de prueba serían la misma.
    app.set("trust proxy", 1);
    await startTestApp(app);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  /** Cuántas respuestas hubo de cada estado. */
  function contar(respuestas: { status: number }[]): Record<number, number> {
    const conteo: Record<number, number> = {};
    for (const { status } of respuestas) {
      conteo[status] = (conteo[status] ?? 0) + 1;
    }
    return conteo;
  }

  describe("el código de autorización", () => {
    let fx: TenantFixture;
    let producto: string;

    beforeAll(async () => {
      fx = await registerTenant(app, "sec2-codigo");
      const almacen = await almacenInicial(prisma, fx.tenantId);
      producto = (await crearProducto(app, fx.token, 100)).id;
      await cargarStock(app, fx.token, almacen, producto, 50);
      await http().post("/pos/session").set("Authorization", bearer(fx.token)).send({}).expect(201);
      await http()
        .patch("/tenants/me")
        .set("Authorization", bearer(fx.token))
        .send({ discountCode: "4321", discountMaxPercent: 10 })
        .expect(200);
    });

    const vender = (code: string) =>
      http()
        .post("/pos/sales")
        .set("Authorization", bearer(fx.token))
        .send({
          paymentMethod: "cash",
          lines: [{ productId: producto, quantity: 1 }],
          discount: { amount: 5, code },
        });

    it("veinte códigos equivocados a la vez: solo cinco llegan a «código incorrecto» y el resto queda bloqueado", async () => {
      const respuestas = await Promise.all(
        Array.from({ length: SIMULTANEAS }, (_, i) => vender(String(1000 + i))),
      );

      expect(contar(respuestas)).toEqual({ 403: 5, 429: SIMULTANEAS - 5 });
      for (const r of respuestas) {
        expect((r.body as { code: string }).code).toBe(
          r.status === 403 ? "pos.discount_code_invalid" : "pos.discount_code_locked",
        );
      }

      // Bloqueado, ni el código bueno pasa: la cuenta llegó al tope y vence sola.
      const bueno = await vender("4321");
      expect(bueno.status).toBe(429);
      const llave = `pos:discount-attempts:${fx.tenantId}:${fx.userId}`;
      const redis = app.get(REDIS_CLIENT);
      expect(Number(await redis.get(llave))).toBe(5);
      const vence = await redis.ttl(llave);
      expect(vence).toBeGreaterThan(0);
      expect(vence).toBeLessThanOrEqual(15 * 60);

      // Sin ventas abiertas por los rechazos.
      const ventas = await prisma.withTenantContext(fx.tenantId, (tx) => tx.sale.count());
      expect(ventas).toBe(0);
    });

    it("el código correcto sigue cobrando con descuento y borra la cuenta de intentos", async () => {
      const llave = `pos:discount-attempts:${fx.tenantId}:${fx.userId}`;
      const redis = app.get(REDIS_CLIENT);
      // El candado de la prueba anterior se quita a mano: vencería en 15 min.
      await redis.set(llave, "2", "EX", 15 * 60);

      const venta = await vender("4321");

      expect(venta.status).toBe(201);
      expect((venta.body as { discount: string }).discount).toBe("5");
      expect(await redis.exists(llave)).toBe(0);
    });
  });

  describe("la contraseña que confirma borrar un negocio", () => {
    let admin: TenantFixture;
    let negocio: TenantFixture;
    let nombre: string;

    beforeAll(async () => {
      admin = await registerTenant(app, "sec2-admin");
      await makePlatformAdmin(app, prisma, admin);
      negocio = await registerTenant(app, "sec2-borrable");
      nombre = (await prisma.tenant.findUniqueOrThrow({ where: { id: negocio.tenantId } })).name;
      await prisma.tenant.update({
        where: { id: negocio.tenantId },
        data: { suspendedAt: new Date(Date.now() - 31 * DIA_MS), suspendedReason: "Pruebas" },
      });
    });

    it("veinte contraseñas equivocadas a la vez: solo cinco se revisan, el resto queda bloqueado y el negocio sigue", async () => {
      const respuestas = await Promise.all(
        Array.from({ length: SIMULTANEAS }, (_, i) =>
          http()
            .delete(`/admin/tenants/${negocio.tenantId}`)
            .set("Authorization", bearer(admin.token))
            .send({ password: `no-es-esta-${i}`, confirmName: nombre }),
        ),
      );

      expect(contar(respuestas)).toEqual({ 401: 5, 429: SIMULTANEAS - 5 });
      for (const r of respuestas) {
        expect((r.body as { code: string }).code).toBe(
          r.status === 401 ? "admin.password_mismatch" : "admin.too_many_attempts",
        );
      }
      expect(await prisma.tenant.findUnique({ where: { id: negocio.tenantId } })).not.toBeNull();

      const llave = `throttle:admin-purge:${admin.userId}`;
      const redis = app.get(REDIS_CLIENT);
      expect(Number(await redis.get(llave))).toBe(5);
      expect(await redis.ttl(llave)).toBeGreaterThan(0);
      await redis.del(llave);
    });

    it("con la contraseña correcta el negocio se borra y la cuenta de intentos queda en cero", async () => {
      const respuesta = await http()
        .delete(`/admin/tenants/${negocio.tenantId}`)
        .set("Authorization", bearer(admin.token))
        .send({ password: BILLING_TEST_PASSWORD, confirmName: nombre });

      expect(respuesta.status).toBe(200);
      expect(respuesta.body).toEqual({ purged: true, name: nombre });
      expect(await app.get(REDIS_CLIENT).exists(`throttle:admin-purge:${admin.userId}`)).toBe(0);
    });
  });

  describe("el inicio de sesión", () => {
    const config = () => app.get(ConfigService);
    let limiteIp: number;
    let limiteCorreo: number;

    beforeAll(() => {
      limiteIp = config().get<number>("THROTTLE_AUTH_IP_LIMIT") as number;
      limiteCorreo = config().get<number>("THROTTLE_AUTH_EMAIL_LIMIT") as number;
      config().set("THROTTLE_ENABLED", true);
    });

    afterEach(() => {
      config().set("THROTTLE_AUTH_IP_LIMIT", limiteIp);
      config().set("THROTTLE_AUTH_EMAIL_LIMIT", limiteCorreo);
    });

    afterAll(() => {
      config().set("THROTTLE_ENABLED", false);
    });

    /** IP al azar: los contadores viven hasta una hora en el Redis compartido. */
    const ipAlAzar = () => {
      const b = randomBytes(3);
      return `10.${b[0]}.${b[1]}.${b[2]}`;
    };
    const correo = () => `sec2-${randomUUID()}@example.com`;
    const entrar = (email: string, ip: string) =>
      http()
        .post("/auth/login")
        .set("X-Forwarded-For", ip)
        .send({ email, password: "password-incorrecta" });

    it("veinte intentos a la vez desde una IP: solo cinco se revisan y el resto recibe «demasiados intentos»", async () => {
      const ip = ipAlAzar();

      const respuestas = await Promise.all(
        Array.from({ length: SIMULTANEAS }, () => entrar(correo(), ip)),
      );

      expect(contar(respuestas)).toEqual({ 401: 5, 429: SIMULTANEAS - 5 });
      for (const r of respuestas.filter((x) => x.status === 429)) {
        expect(r.body).toMatchObject({ code: "auth.too_many_attempts" });
      }
    });

    it("veinte intentos a la vez con un correo desde una IP: solo diez se revisan (límite por correo e IP)", async () => {
      // El límite por IP se sube para que el que actúe sea el del par.
      config().set("THROTTLE_AUTH_IP_LIMIT", 1000);
      const ip = ipAlAzar();
      const email = correo();

      const respuestas = await Promise.all(
        Array.from({ length: SIMULTANEAS }, () => entrar(email, ip)),
      );

      expect(contar(respuestas)).toEqual({ 401: 10, 429: SIMULTANEAS - 10 });
    });

    it("veinte intentos a la vez con un correo desde veinte IP: el tope por correo también aguanta", async () => {
      // Con 1 por correo e IP, el tope por correo queda en 10 (diez veces ese
      // límite): así se ve con veinte peticiones en lugar de cien.
      config().set("THROTTLE_AUTH_EMAIL_LIMIT", 1);
      const email = correo();

      const respuestas = await Promise.all(
        Array.from({ length: SIMULTANEAS }, () => entrar(email, ipAlAzar())),
      );

      expect(contar(respuestas)).toEqual({ 401: 10, 429: SIMULTANEAS - 10 });
    });
  });
});
