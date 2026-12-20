import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import {
  bearer,
  crearProducto,
  makePlatformAdmin,
  registerTenant,
  setTenantMarket,
  type TenantFixture,
} from "./support/billing-scenario";
import { startTestApp } from "./support/start-test-app";

const DIA_MS = 24 * 60 * 60 * 1000;

/**
 * Cuenta interna (Carlos, 2026-12-20): el negocio donde vive el usuario del
 * backoffice no debe vencer ni recibir correos de cobro, ni contar como
 * cliente. La marca la pone y la quita solo un administrador de plataforma,
 * con motivo, y queda en la bitácora. La suscripción guardada no se toca: la
 * base no admite una suscripción activa sin vencimiento, así que la marca vive
 * en `tenants` y la consultan el plan efectivo, el barrido diario y el MRR.
 */
describe("Cuenta interna desde el backoffice (2026-12-20)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: TenantFixture;
  let mailer: NoopMailer;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);
    mailer = app.get<NoopMailer>(MAILER);

    admin = await registerTenant(app, "interna-admin");
    await makePlatformAdmin(app, prisma, admin);
  });

  afterAll(async () => {
    await app.close();
  });

  const marcar = (tenantId: string, reason: string, token = admin.token) =>
    request(app.getHttpServer())
      .post(`/admin/tenants/${tenantId}/internal/mark`)
      .set("Authorization", bearer(token))
      .send({ reason });

  const quitar = (tenantId: string, reason: string) =>
    request(app.getHttpServer())
      .post(`/admin/tenants/${tenantId}/internal/unmark`)
      .set("Authorization", bearer(admin.token))
      .send({ reason });

  const correrBarrido = () =>
    request(app.getHttpServer())
      .post("/admin/billing/jobs/run-daily")
      .set("Authorization", bearer(admin.token))
      .send({});

  const listado = async () =>
    (
      await request(app.getHttpServer())
        .get("/admin/billing/tenants")
        .set("Authorization", bearer(admin.token))
        .expect(200)
    ).body as {
      tenants: { tenantId: string; isInternal: boolean }[];
      mrrByCurrency: Record<string, string>;
    };

  const moverPrueba = (tenantId: string, trialEndsAt: Date) =>
    prisma.withTenantContext(tenantId, (tx) =>
      tx.tenantSubscription.update({ where: { tenantId }, data: { trialEndsAt } }),
    );

  const suscripcion = (tenantId: string) =>
    prisma.withTenantContext(tenantId, (tx) =>
      tx.tenantSubscription.findUniqueOrThrow({ where: { tenantId } }),
    );

  const bitacora = (action: string, resourceId: string) =>
    prisma.withTenantContext(admin.tenantId, (tx) =>
      tx.auditLog.findFirst({ where: { action, resourceId }, orderBy: { createdAt: "desc" } }),
    );

  const correosA = (email: string, template: string) =>
    mailer.sent.filter((m) => m.to === email && m.template === template).length;

  it("un administrador de negocio que no es de plataforma recibe 403", async () => {
    const negocio = await registerTenant(app, "interna-ajeno");

    await marcar(negocio.tenantId, "Quiero no pagar nunca", negocio.token).expect(403);

    const fila = await prisma.tenant.findUniqueOrThrow({ where: { id: negocio.tenantId } });
    expect(fila.isInternal).toBe(false);
  });

  it("sin motivo, o con uno de menos de 5 letras, responde 400 y no marca nada", async () => {
    const negocio = await registerTenant(app, "interna-motivo");

    const corto = await marcar(negocio.tenantId, "  ab ").expect(400);
    expect(corto.body).toMatchObject({ code: "admin.invalid_body" });
    await request(app.getHttpServer())
      .post(`/admin/tenants/${negocio.tenantId}/internal/mark`)
      .set("Authorization", bearer(admin.token))
      .send({})
      .expect(400);

    const fila = await prisma.tenant.findUniqueOrThrow({ where: { id: negocio.tenantId } });
    expect(fila.isInternal).toBe(false);
  });

  it("un negocio que no existe responde 404", async () => {
    await marcar("00000000-0000-4000-8000-000000000000", "Negocio de pruebas").expect(404);
  });

  it("marca su PROPIO negocio: queda en la ficha, en el listado y en la bitácora", async () => {
    const marcado = await marcar(admin.tenantId, "Negocio del backoffice").expect(200);
    expect(marcado.body).toMatchObject({
      isInternal: true,
      reason: "Negocio del backoffice",
      markedBy: { id: admin.userId },
    });
    expect(typeof (marcado.body as { markedAt: string }).markedAt).toBe("string");

    const ficha = await request(app.getHttpServer())
      .get(`/admin/tenants/${admin.tenantId}/overview`)
      .set("Authorization", bearer(admin.token))
      .expect(200);
    expect((ficha.body as { internal: unknown }).internal).toMatchObject({
      isInternal: true,
      reason: "Negocio del backoffice",
      markedBy: { id: admin.userId },
    });

    const { tenants } = await listado();
    expect(tenants.find((t) => t.tenantId === admin.tenantId)?.isInternal).toBe(true);

    const registro = await bitacora("tenant.marked_internal", admin.tenantId);
    expect(registro?.userId).toBe(admin.userId);
    expect(registro?.after).toMatchObject({ isInternal: true, reason: "Negocio del backoffice" });

    // Dos veces no: la segunda es un conflicto y no deja otra entrada.
    const repetida = await marcar(admin.tenantId, "Otra vez").expect(409);
    expect(repetida.body).toMatchObject({ code: "admin.tenant_already_internal" });

    await quitar(admin.tenantId, "Fin de la prueba").expect(200);
  });

  it("dos clics a la vez: uno marca, el otro recibe 409, y la bitácora tiene una sola entrada", async () => {
    const negocio = await registerTenant(app, "interna-carrera");

    const respuestas = await Promise.all([
      marcar(negocio.tenantId, "Primer clic"),
      marcar(negocio.tenantId, "Segundo clic"),
    ]);

    expect(respuestas.map((r) => r.status).sort()).toEqual([200, 409]);
    const entradas = await prisma.withTenantContext(admin.tenantId, (tx) =>
      tx.auditLog.count({
        where: { action: "tenant.marked_internal", resourceId: negocio.tenantId },
      }),
    );
    expect(entradas).toBe(1);
  });

  it("un negocio sin la marca sale en el listado y en la ficha como cliente", async () => {
    const negocio = await registerTenant(app, "interna-cliente");

    const { tenants } = await listado();
    expect(tenants.find((t) => t.tenantId === negocio.tenantId)?.isInternal).toBe(false);

    const ficha = await request(app.getHttpServer())
      .get(`/admin/tenants/${negocio.tenantId}/overview`)
      .set("Authorization", bearer(admin.token))
      .expect(200);
    expect((ficha.body as { internal: unknown }).internal).toEqual({
      isInternal: false,
      reason: null,
      markedAt: null,
      markedBy: null,
    });
  });

  it("con la prueba vencida, el barrido no la degrada ni le avisa, y sigue escribiendo", async () => {
    const negocio = await registerTenant(app, "interna-vencida");
    await setTenantMarket(prisma, negocio.tenantId, "MX");
    await marcar(negocio.tenantId, "Negocio de demostración").expect(200);
    await moverPrueba(negocio.tenantId, new Date(Date.now() - DIA_MS));

    await correrBarrido().expect(201);

    expect((await suscripcion(negocio.tenantId)).status).toBe("trialing");
    expect(correosA(negocio.email, "trial-ended")).toBe(0);
    const avisos = await prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.billingNotification.count({ where: { tenantId: negocio.tenantId } }),
    );
    expect(avisos).toBe(0);

    // El plan efectivo: vivo, sin vencimiento y con escritura.
    const me = await request(app.getHttpServer())
      .get("/me")
      .set("Authorization", bearer(negocio.token))
      .expect(200);
    expect((me.body as { subscription: Record<string, unknown> }).subscription).toMatchObject({
      status: "active",
      writeAccess: true,
      daysLeft: null,
      overdue: false,
    });
    await crearProducto(app, negocio.token, 20);

    // «Mi plan» del propio negocio lo sabe, para no mostrar un vencimiento.
    const miPlan = await request(app.getHttpServer())
      .get("/billing/me")
      .set("Authorization", bearer(negocio.token))
      .expect(200);
    expect((miPlan.body as { internal: boolean }).internal).toBe(true);
  });

  it("tampoco le llega el recordatorio de que su prueba está por terminar", async () => {
    const negocio = await registerTenant(app, "interna-recordatorio");
    await marcar(negocio.tenantId, "Negocio de demostración").expect(200);
    await moverPrueba(negocio.tenantId, new Date(Date.now() + 2 * DIA_MS));

    await correrBarrido().expect(201);

    expect(correosA(negocio.email, "trial-ending")).toBe(0);
  });

  it("sus pagos no cuentan en el MRR", async () => {
    const negocio = await registerTenant(app, "interna-mrr");
    await setTenantMarket(prisma, negocio.tenantId, "MX");
    const antes = Number((await listado()).mrrByCurrency.MXN ?? "0");

    await request(app.getHttpServer())
      .post(`/admin/billing/tenants/${negocio.tenantId}/payments`)
      .set("Authorization", bearer(admin.token))
      .send({
        billingCycle: "monthly",
        method: "transfer",
        paidAt: new Date().toISOString(),
        amountReceived: "499.00",
      })
      .expect(201);
    const conPago = Number((await listado()).mrrByCurrency.MXN ?? "0");
    expect(conPago).toBeCloseTo(antes + 499, 2);

    await marcar(negocio.tenantId, "Pago de prueba").expect(200);

    const marcada = Number((await listado()).mrrByCurrency.MXN ?? "0");
    expect(marcada).toBeCloseTo(antes, 2);
  });

  it("al quitar la marca, el siguiente barrido la trata como a cualquier negocio", async () => {
    const negocio = await registerTenant(app, "interna-quitar");
    await setTenantMarket(prisma, negocio.tenantId, "MX");
    await marcar(negocio.tenantId, "Negocio de demostración").expect(200);
    await moverPrueba(negocio.tenantId, new Date(Date.now() - DIA_MS));

    const quitada = await quitar(negocio.tenantId, "Ya no es nuestro").expect(200);
    expect(quitada.body).toEqual({
      isInternal: false,
      reason: null,
      markedAt: null,
      markedBy: null,
    });
    const registro = await bitacora("tenant.unmarked_internal", negocio.tenantId);
    expect(registro?.before).toMatchObject({ isInternal: true, reason: "Negocio de demostración" });
    expect(registro?.after).toMatchObject({ isInternal: false, reason: "Ya no es nuestro" });

    await correrBarrido().expect(201);
    expect((await suscripcion(negocio.tenantId)).status).toBe("free");
    expect(correosA(negocio.email, "trial-ended")).toBe(1);

    const otraVez = await quitar(negocio.tenantId, "Otra vez").expect(409);
    expect(otraVez.body).toMatchObject({ code: "admin.tenant_not_internal" });
  });
});
