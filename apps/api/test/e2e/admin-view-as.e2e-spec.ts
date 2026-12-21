import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import {
  BILLING_TEST_PASSWORD,
  bearer,
  crearProducto,
  makePlatformAdmin,
  registerTenant,
  type TenantFixture,
} from "./support/billing-scenario";
import { consultorio, usuarioConRol } from "./support/medical-clinic-scenario";
import { startTestApp } from "./support/start-test-app";

const MOTIVO = "Reporta que no ve sus productos";

interface Me {
  id: string;
  email: string;
  permissions: string[];
  isPlatformAdmin: boolean;
  mustAcceptTerms: boolean;
  subscription: { modules: string[] };
  viewAs?: { expiresAt: string };
}

/**
 * «Ver como este usuario» (Carlos, 2026-12-20): el operador del backoffice abre
 * la aplicación como la ve una persona de un negocio. Sin su contraseña, en
 * solo lectura, 30 minutos, sin rastro para el cliente y con rastro interno.
 */
describe("Ver como un usuario desde el backoffice (2026-12-20)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let mailer: NoopMailer;
  let admin: TenantFixture;
  let negocio: TenantFixture;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);
    mailer = app.get<NoopMailer>(MAILER);

    admin = await registerTenant(app, "vista-admin");
    await makePlatformAdmin(app, prisma, admin);
    negocio = await registerTenant(app, "vista-negocio");
  });

  afterAll(async () => {
    await app.close();
  });

  const pedir = (tenantId: string, userId: string, token = admin.token, reason = MOTIVO) =>
    request(app.getHttpServer())
      .post(`/admin/tenants/${tenantId}/users/${userId}/view-as`)
      .set("Authorization", bearer(token))
      .send({ reason });

  const verComo = async (tenantId: string, userId: string) =>
    (await pedir(tenantId, userId).expect(200)).body as { accessToken: string; expiresAt: string };

  const get = (token: string, path: string) =>
    request(app.getHttpServer()).get(path).set("Authorization", bearer(token));

  const enNegocio = <T>(
    tenantId: string,
    fn: Parameters<PrismaService["withTenantContext"]>[1],
  ): Promise<T> => prisma.withTenantContext(tenantId, fn) as Promise<T>;

  const quienEs = async (token: string) => (await get(token, "/me").expect(200)).body as Me;

  describe("lo que ve", () => {
    it("entra con la identidad y los permisos de esa persona, por 30 minutos", async () => {
      const cajero = await usuarioConRol(app, negocio, "seller", "vista-cajero");
      const real = await quienEs(cajero);

      const antes = Date.now();
      const vista = await verComo(negocio.tenantId, real.id);
      const visto = await quienEs(vista.accessToken);

      expect(visto).toMatchObject({ id: real.id, email: real.email, isPlatformAdmin: false });
      expect([...visto.permissions].sort()).toEqual([...real.permissions].sort());
      expect(visto.viewAs).toEqual({ expiresAt: vista.expiresAt });
      expect(real).not.toHaveProperty("viewAs");

      const minutos = (new Date(vista.expiresAt).getTime() - antes) / 60_000;
      expect(minutos).toBeGreaterThan(29.9);
      expect(minutos).toBeLessThan(30.2);
    });

    it("lee los datos del negocio, y solo lo que el rol de esa persona permite", async () => {
      const { sku } = await crearProducto(app, negocio.token);
      const dueno = await verComo(negocio.tenantId, negocio.userId);
      const productos = await get(dueno.accessToken, "/products").expect(200);
      expect(JSON.stringify(productos.body)).toContain(sku);

      const cajero = await quienEs(await usuarioConRol(app, negocio, "seller", "vista-limite"));
      const vista = await verComo(negocio.tenantId, cajero.id);
      await get(vista.accessToken, "/users").expect(403);
    });
  });

  describe("solo lectura", () => {
    it("rechaza cualquier intento de cambiar algo, también donde el plan vencido sí deja", async () => {
      const { accessToken } = await verComo(negocio.tenantId, negocio.userId);
      const { id: productId } = await crearProducto(app, negocio.token);
      const contar = () =>
        enNegocio<unknown[]>(negocio.tenantId, (tx) =>
          Promise.all([
            tx.product.count(),
            tx.cashboxSession.count(),
            tx.sale.count(),
            tx.user.findUniqueOrThrow({ where: { id: negocio.userId } }),
            tx.product.findUniqueOrThrow({ where: { id: productId } }),
          ]),
        );
      const antes = await contar();
      const correos = mailer.sent.length;

      const intentos: ["post" | "patch" | "put" | "delete", string, object][] = [
        ["post", "/products", { sku: "X-1", name: "Nuevo", baseUnit: "unit", price: 1 }],
        ["patch", `/products/${productId}`, { name: "Otro nombre" }],
        ["delete", `/products/${productId}`, {}],
        // @AllowedInFreeTier: caja, ventas y el propio perfil.
        ["post", "/pos/session", { openingCash: 100 }],
        ["post", "/pos/sales", {}],
        ["patch", "/me", { firstName: "Cambiado" }],
        // @Public: cerrar o renovar la sesión, pedir un correo de contraseña.
        ["post", "/auth/logout", {}],
        ["post", "/auth/refresh", {}],
        ["post", "/auth/forgot-password", { email: negocio.email }],
      ];
      for (const [metodo, ruta, cuerpo] of intentos) {
        const res = await request(app.getHttpServer())
          [metodo](ruta)
          .set("Authorization", bearer(accessToken))
          .send(cuerpo);
        expect({ ruta, status: res.status, code: (res.body as { code?: string }).code }).toEqual({
          ruta,
          status: 403,
          code: "auth.view_as_read_only",
        });
      }

      expect(await contar()).toEqual(antes);
      expect(mailer.sent.length).toBe(correos);
    });

    it("no abre el backoffice ni sirve para pedir otra vista", async () => {
      const { accessToken } = await verComo(negocio.tenantId, negocio.userId);

      await get(accessToken, "/admin/billing/tenants").expect(403);
      await get(accessToken, `/admin/tenants/${negocio.tenantId}/users`).expect(403);
      await pedir(negocio.tenantId, negocio.userId, accessToken).expect(403);
    });
  });

  describe("el rastro", () => {
    it("el cliente no ve una sesión nueva, no pierde la suya ni recibe correos", async () => {
      const sesiones = () =>
        enNegocio<unknown[]>(negocio.tenantId, () =>
          prisma.refreshToken.findMany({
            where: { userId: negocio.userId },
            orderBy: { createdAt: "asc" },
          }),
        );
      const bitacoraDelCliente = () =>
        enNegocio<number>(negocio.tenantId, (tx) => tx.auditLog.count());
      const [antes, bitacoraAntes, correos] = [
        await sesiones(),
        await bitacoraDelCliente(),
        mailer.sent.length,
      ];

      const res = await pedir(negocio.tenantId, negocio.userId).expect(200);
      expect(res.headers["set-cookie"]).toBeUndefined();
      await quienEs((res.body as { accessToken: string }).accessToken);

      expect(await sesiones()).toEqual(antes);
      expect(await bitacoraDelCliente()).toBe(bitacoraAntes);
      expect(mailer.sent.length).toBe(correos);
      await get(negocio.token, "/me").expect(200);
    });

    it("queda en la bitácora del operador: a quién vio, por qué y hasta cuándo", async () => {
      const otro = await registerTenant(app, "vista-bitacora");
      const { expiresAt } = await verComo(otro.tenantId, otro.userId);

      const fila = await enNegocio<{ userId: string; after: unknown; before: unknown }>(
        admin.tenantId,
        (tx) =>
          tx.auditLog.findFirstOrThrow({
            where: { action: "admin.view_as_started", resourceId: otro.tenantId },
          }),
      );
      expect(fila).toMatchObject({
        userId: admin.userId,
        resourceType: "tenant",
        after: { userId: otro.userId, email: otro.email, reason: MOTIVO, expiresAt },
      });
      // El token no se guarda en ningún lado.
      expect(JSON.stringify(fila)).not.toContain("eyJ");
    });
  });

  it("los expedientes del Consultorio quedan fuera, y el módulo no aparece", async () => {
    const clinica = await consultorio(app, prisma, "vista-clinica", admin);
    const real = await get(
      (await reingresar(clinica.email)).accessToken,
      "/medical-clinic/records",
    ).expect(200);
    expect(real.status).toBe(200);

    const { accessToken } = await verComo(clinica.tenantId, clinica.userId);
    const visto = await quienEs(accessToken);
    expect(visto.subscription.modules).toContain("reception");
    expect(visto.subscription.modules).not.toContain("medical_clinic");
    expect(visto.permissions.filter((p) => p.startsWith("medical_clinic:"))).toEqual([]);
    expect(visto.permissions).toContain("reception:read");

    for (const ruta of ["/medical-clinic/records", "/medical-clinic/dashboard/top"]) {
      const res = await get(accessToken, ruta).expect(403);
      expect(res.body).toMatchObject({ code: "auth.view_as_module_blocked" });
    }
  });

  describe("a quién no se puede ver", () => {
    it("solo un administrador de plataforma puede, y con motivo", async () => {
      await pedir(negocio.tenantId, negocio.userId, negocio.token).expect(403);
      const corto = await pedir(negocio.tenantId, negocio.userId, admin.token, "  ab ").expect(400);
      expect(corto.body).toMatchObject({ code: "admin.invalid_body" });
      await request(app.getHttpServer())
        .post(`/admin/tenants/${negocio.tenantId}/users/${negocio.userId}/view-as`)
        .send({ reason: MOTIVO })
        .expect(401);
    });

    it("una persona que no existe o que es de otro negocio → 404", async () => {
      await pedir(negocio.tenantId, randomUUID()).expect(404);
      await pedir(admin.tenantId, negocio.userId).expect(404);
      await pedir(randomUUID(), negocio.userId).expect(404);
    });

    it("un administrador de plataforma → 409", async () => {
      const res = await pedir(admin.tenantId, admin.userId).expect(409);
      expect(res.body).toMatchObject({ code: "admin.view_as_platform_admin" });
    });

    it("una persona invitada o suspendida → 409", async () => {
      const cajero = await quienEs(await usuarioConRol(app, negocio, "seller", "vista-susp"));
      for (const status of ["invited", "suspended"] as const) {
        await enNegocio(negocio.tenantId, (tx) =>
          tx.user.update({ where: { id: cajero.id }, data: { status } }),
        );
        const res = await pedir(negocio.tenantId, cajero.id).expect(409);
        expect(res.body).toMatchObject({ code: "admin.view_as_user_not_active" });
      }
    });

    it("un negocio desactivado → 409", async () => {
      const otro = await registerTenant(app, "vista-desactivado");
      await request(app.getHttpServer())
        .post(`/admin/tenants/${otro.tenantId}/suspend`)
        .set("Authorization", bearer(admin.token))
        .send({ reason: "Prueba de la vista" })
        .expect(200);

      const res = await pedir(otro.tenantId, otro.userId).expect(409);
      expect(res.body).toMatchObject({ code: "admin.view_as_tenant_suspended" });
    });
  });

  describe("se corta con el operador", () => {
    it("si deja de ser administrador de plataforma, la vista termina en la siguiente petición", async () => {
      const { accessToken } = await verComo(negocio.tenantId, negocio.userId);
      const marcar = (isPlatformAdmin: boolean) =>
        enNegocio(admin.tenantId, (tx) =>
          tx.user.update({ where: { id: admin.userId }, data: { isPlatformAdmin } }),
        );

      await marcar(false);
      const res = await get(accessToken, "/me").expect(401);
      expect(res.body).toMatchObject({ code: "auth.view_as_ended" });
      await marcar(true);
      await get(accessToken, "/me").expect(200);

      const config = app.get(ConfigService);
      config.set("BILLING_ADMIN_EMAILS", "otra@example.com");
      await get(accessToken, "/me").expect(401);
      config.set("BILLING_ADMIN_EMAILS", admin.email);
    });

    it("si cambia su contraseña, la vista también se cierra", async () => {
      const { accessToken } = await verComo(negocio.tenantId, negocio.userId);
      await otroSegundo();
      await request(app.getHttpServer())
        .post("/auth/change-password")
        .set("Authorization", bearer(admin.token))
        .send({ currentPassword: BILLING_TEST_PASSWORD, newPassword: `${BILLING_TEST_PASSWORD}-2` })
        .expect(200);

      const res = await get(accessToken, "/me").expect(401);
      expect(res.body).toMatchObject({ code: "auth.token_stale" });
      await get(negocio.token, "/me").expect(200);
    });
  });

  const reingresar = async (email: string) =>
    (
      await request(app.getHttpServer())
        .post("/auth/login")
        .send({ email, password: BILLING_TEST_PASSWORD })
        .expect(200)
    ).body as { accessToken: string };

  /** Los cortes de sesión se miden en segundos enteros: hay que cruzar uno. */
  const otroSegundo = () => new Promise((resolve) => setTimeout(resolve, 1_100));
});
