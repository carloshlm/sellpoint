import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { serializeSpreadsheet } from "../../src/common/spreadsheet/spreadsheet";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { EntitlementsService } from "../../src/modules/billing/entitlements.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import {
  bearer,
  makePlatformAdmin,
  registerTenant,
  type TenantFixture,
} from "./support/billing-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-SEC2-18 — los límites del plan (usuarios y sucursales) cuentan igual al
 * crear, al reactivar y al importar, y cuentan DENTRO de la transacción que
 * crea, con un candado por negocio: dos altas a la vez no pasan las dos por el
 * último lugar libre.
 *
 * El negocio nace en el trial de Plus y se baja a Basic (3 usuarios, 1
 * sucursal) fijando el plan en la fila, como en las pruebas de Gastos.
 */
describe("Límites del plan al crear, reactivar e importar (F10-SEC2-18)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  /** Fija el plan contratado y devuelve sus topes. */
  async function bajarA(
    negocio: TenantFixture,
    code: "basic",
  ): Promise<{ maxUsers: number; maxWarehouses: number }> {
    const plan = await prisma.withTenantContext(negocio.tenantId, async (tx) => {
      const elegido = await tx.plan.findUniqueOrThrow({ where: { code } });
      await tx.tenantSubscription.update({
        where: { tenantId: negocio.tenantId },
        data: { planId: elegido.id },
      });
      return elegido;
    });
    await app.get(EntitlementsService).invalidate(negocio.tenantId);
    if (plan.maxUsers === null || plan.maxWarehouses === null) {
      throw new Error(`El plan ${code} no tiene topes: la prueba no aplica`);
    }
    return { maxUsers: plan.maxUsers, maxWarehouses: plan.maxWarehouses };
  }

  async function rolViewer(negocio: TenantFixture): Promise<string> {
    const roles = await request(app.getHttpServer())
      .get("/roles")
      .set("Authorization", bearer(negocio.token))
      .expect(200);
    const viewer = (roles.body as { id: string; systemKey: string | null }[]).find(
      (r) => r.systemKey === "viewer",
    );
    if (!viewer) {
      throw new Error("El negocio no tiene el rol viewer");
    }
    return viewer.id;
  }

  const altaUsuario = (negocio: TenantFixture, roleId: string) =>
    request(app.getHttpServer())
      .post("/users")
      .set("Authorization", bearer(negocio.token))
      .send({
        email: `limite-${randomUUID()}@example.com`,
        firstName: "Lía",
        lastName: "Límite",
        roleIds: [roleId],
      });

  async function usuario(negocio: TenantFixture, roleId: string): Promise<string> {
    const res = await altaUsuario(negocio, roleId).expect(201);
    return (res.body as { id: string }).id;
  }

  const suspender = (negocio: TenantFixture, userId: string) =>
    request(app.getHttpServer())
      .post(`/users/${userId}/suspend`)
      .set("Authorization", bearer(negocio.token))
      .expect(200);

  const reactivar = (negocio: TenantFixture, userId: string) =>
    request(app.getHttpServer())
      .post(`/users/${userId}/reactivate`)
      .set("Authorization", bearer(negocio.token));

  async function statusDe(negocio: TenantFixture, userId: string): Promise<string> {
    const user = await prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.user.findUniqueOrThrow({ where: { id: userId }, select: { status: true } }),
    );
    return user.status;
  }

  async function sucursalesActivas(negocio: TenantFixture): Promise<number> {
    return prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.warehouse.count({ where: { tenantId: negocio.tenantId, isActive: true } }),
    );
  }

  async function importarSucursales(negocio: TenantFixture, rows: string[][]) {
    const file = await serializeSpreadsheet(
      [["codigo", "nombre", "direccion", "telefono", "email"], ...rows],
      "xlsx",
    );
    return request(app.getHttpServer())
      .post("/warehouses/import")
      .set("Authorization", bearer(negocio.token))
      .send({ content: file.body.toString("base64") });
  }

  describe("usuarios", () => {
    it("reactivar a alguien cuando el plan ya está lleno da 402 y lo deja suspendido", async () => {
      const negocio = await registerTenant(app, "lim-react");
      const viewer = await rolViewer(negocio);
      // En Plus: la dueña y tres más; se suspende uno.
      await usuario(negocio, viewer);
      await usuario(negocio, viewer);
      const suspendido = await usuario(negocio, viewer);
      await suspender(negocio, suspendido);
      const { maxUsers } = await bajarA(negocio, "basic");
      expect(maxUsers).toBe(3); // dueña + 2 activos = lleno

      const res = await reactivar(negocio, suspendido).expect(402);

      expect(res.body).toMatchObject({ code: "billing.user_limit_reached" });
      expect(await statusDe(negocio, suspendido)).toBe("suspended");
    });

    it("con lugar libre, reactivar sigue funcionando", async () => {
      const negocio = await registerTenant(app, "lim-react-ok");
      const viewer = await rolViewer(negocio);
      const otro = await usuario(negocio, viewer);
      const suspendido = await usuario(negocio, viewer);
      await suspender(negocio, suspendido);
      await bajarA(negocio, "basic");

      await suspender(negocio, otro);
      await reactivar(negocio, suspendido).expect(200);

      expect(await statusDe(negocio, suspendido)).toBe("active");
    });

    it("el backoffice sí reactiva aunque el plan esté lleno, como antes", async () => {
      const admin = await registerTenant(app, "lim-admin");
      await makePlatformAdmin(app, prisma, admin);
      const negocio = await registerTenant(app, "lim-react-bo");
      const viewer = await rolViewer(negocio);
      await usuario(negocio, viewer);
      await usuario(negocio, viewer);
      const suspendido = await usuario(negocio, viewer);
      await suspender(negocio, suspendido);
      await bajarA(negocio, "basic");

      await request(app.getHttpServer())
        .post(`/admin/tenants/${negocio.tenantId}/users/${suspendido}/reactivate`)
        .set("Authorization", bearer(admin.token))
        .expect(200);

      expect(await statusDe(negocio, suspendido)).toBe("active");
    });

    it("dos altas a la vez por el último lugar: entra una sola", async () => {
      const negocio = await registerTenant(app, "lim-race");
      const viewer = await rolViewer(negocio);
      await usuario(negocio, viewer); // dueña + 1 = 2 de 3
      await bajarA(negocio, "basic");

      const respuestas = await Promise.all([
        altaUsuario(negocio, viewer),
        altaUsuario(negocio, viewer),
      ]);

      expect(respuestas.map((r) => r.status).sort()).toEqual([201, 402]);
      const total = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.user.count({ where: { tenantId: negocio.tenantId, status: { not: "suspended" } } }),
      );
      expect(total).toBe(3);
    });
  });

  describe("sucursales", () => {
    it("reactivar una sucursal cuando el plan ya está lleno da 402 y la deja inactiva", async () => {
      const negocio = await registerTenant(app, "lim-wh");
      const creada = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(negocio.token))
        .send({ name: `Norte ${randomUUID().slice(0, 8)}` })
        .expect(201);
      const id = (creada.body as { id: string }).id;
      await request(app.getHttpServer())
        .patch(`/warehouses/${id}`)
        .set("Authorization", bearer(negocio.token))
        .send({ isActive: false })
        .expect(200);
      const { maxWarehouses } = await bajarA(negocio, "basic");
      expect(await sucursalesActivas(negocio)).toBe(maxWarehouses);

      const res = await request(app.getHttpServer())
        .patch(`/warehouses/${id}`)
        .set("Authorization", bearer(negocio.token))
        .send({ isActive: true })
        .expect(402);

      expect(res.body).toMatchObject({ code: "billing.warehouse_limit_reached" });
      expect(await sucursalesActivas(negocio)).toBe(maxWarehouses);
    });

    it("importar sucursales nuevas por encima del tope da 402 y no crea ninguna", async () => {
      const negocio = await registerTenant(app, "lim-imp");
      const { maxWarehouses } = await bajarA(negocio, "basic");

      const res = await importarSucursales(negocio, [
        ["NORTE-01", "Bodega Norte", "Av. Norte 100", "", ""],
      ]);

      expect(res.status).toBe(402);
      expect(res.body).toMatchObject({ code: "billing.warehouse_limit_reached" });
      expect(await sucursalesActivas(negocio)).toBe(maxWarehouses);
    });

    it("una importación que solo actualiza sigue pasando con el plan lleno", async () => {
      const negocio = await registerTenant(app, "lim-imp-ok");
      await bajarA(negocio, "basic");

      const res = await importarSucursales(negocio, [
        ["ALM-001", "Central renombrado", "Calle 1", "", ""],
      ]);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ created: 0, updated: 1, applied: true });
    });
  });
});
