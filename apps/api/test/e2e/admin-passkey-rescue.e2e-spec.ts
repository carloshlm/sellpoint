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
  BILLING_TEST_PASSWORD,
  bearer,
  makePlatformAdmin,
  registerTenant,
  type TenantFixture,
} from "./support/billing-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-PASSKEY — el último administrador de un negocio perdió su passkey y sus
 * códigos: solo el backoffice puede quitársela, y tiene que decir por qué.
 */
describe("Rescate de passkeys desde el backoffice (F10-PASSKEY)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let mailer: NoopMailer;
  let admin: TenantFixture;
  let business: TenantFixture;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);
    mailer = app.get<NoopMailer>(MAILER);

    admin = await registerTenant(app, "rescate-admin");
    await makePlatformAdmin(app, prisma, admin);
    business = await registerTenant(app, "rescate-negocio");
  });

  afterAll(async () => {
    await app.close();
  });

  const givePasskey = ({ tenantId, userId }: TenantFixture) =>
    prisma.withTenantContext(tenantId, async (tx) => {
      await tx.userPasskey.create({
        data: {
          tenantId,
          userId,
          credentialId: randomUUID(),
          publicKey: new Uint8Array([1]),
          deviceType: "multiDevice",
          name: "Celular perdido",
        },
      });
      await tx.userRecoveryCode.create({ data: { tenantId, userId, codeHash: randomUUID() } });
    });

  const reset = (token: string, target: TenantFixture, body: object) =>
    request(app.getHttpServer())
      .post(`/admin/tenants/${target.tenantId}/users/${target.userId}/passkeys/reset`)
      .set("Authorization", bearer(token))
      .send(body);

  const login = ({ email }: TenantFixture) =>
    request(app.getHttpServer())
      .post("/auth/login")
      .send({ email, password: BILLING_TEST_PASSWORD })
      .expect(200);

  it("exige motivo y ser operador; quita todo, avisa y queda en las dos bitácoras", async () => {
    await givePasskey(business);
    expect((await login(business)).body).toMatchObject({ passkeyRequired: true });

    await reset(business.token, business, { reason: "Soy la dueña" }).expect(403);
    await reset(admin.token, business, {}).expect(400);
    expect((await login(business)).body).toMatchObject({ passkeyRequired: true });

    await reset(admin.token, business, { reason: "Perdió su celular; llamó por teléfono" }).expect(
      200,
    );

    expect((await login(business)).body).toHaveProperty("accessToken");
    const left = await prisma.withTenantContext(business.tenantId, (tx) =>
      Promise.all([tx.userPasskey.count(), tx.userRecoveryCode.count()]),
    );
    expect(left).toEqual([0, 0]);
    expect(mailer.sent.filter((m) => m.to === business.email).map((m) => m.template)).toContain(
      "passkeys-reset",
    );

    const inBusiness = await prisma.withTenantContext(business.tenantId, (tx) =>
      tx.auditLog.findFirst({ where: { action: "user.passkeys_reset" } }),
    );
    expect(inBusiness).toMatchObject({ userId: admin.userId, resourceId: business.userId });
    // El motivo es de la bitácora del operador: el negocio no lo ve.
    expect(JSON.stringify(inBusiness)).not.toContain("llamó por teléfono");
    const ofOperator = await prisma.withTenantContext(admin.tenantId, (tx) =>
      tx.auditLog.findFirst({ where: { action: "admin.passkeys_reset" } }),
    );
    expect(ofOperator).toMatchObject({
      resourceId: business.tenantId,
      after: { userId: business.userId, reason: "Perdió su celular; llamó por teléfono" },
    });
  });

  it("sin passkeys no hay nada que quitar, y la del backoffice no se toca por aquí", async () => {
    const other = await registerTenant(app, "rescate-otro");
    const none = await reset(admin.token, other, { reason: "Por si acaso" }).expect(409);
    expect(none.body).toMatchObject({ code: "users.no_passkeys" });

    await givePasskey(other);
    await prisma.withTenantContext(other.tenantId, (tx) =>
      tx.user.update({ where: { id: other.userId }, data: { isPlatformAdmin: true } }),
    );
    const platform = await reset(admin.token, other, { reason: "Por si acaso" }).expect(409);
    expect(platform.body).toMatchObject({ code: "users.cannot_reset_platform_passkeys" });
  });
});
