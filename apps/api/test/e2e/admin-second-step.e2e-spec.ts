import type { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/server";
import cookieParser from "cookie-parser";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import {
  BILLING_TEST_PASSWORD,
  bearer,
  registerTenant,
  type TenantFixture,
} from "./support/billing-scenario";
import { SoftwarePasskey } from "./support/software-authenticator";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-PASSKEY-04 — el backoffice no abre con la pura contraseña. Aquí se entra
 * por la puerta de verdad (contraseña, passkey y códigos); los demás specs usan
 * `makePlatformAdmin`, que da la sesión ya hecha.
 */
describe("El backoffice exige el segundo paso (e2e)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: TenantFixture;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    app.use(cookieParser());
    await startTestApp(app);
    prisma = app.get(PrismaService);

    admin = await registerTenant(app, "segundo-paso-admin");
    await prisma.withTenantContext(admin.tenantId, (tx) =>
      tx.user.update({ where: { id: admin.userId }, data: { isPlatformAdmin: true } }),
    );
    app.get(ConfigService).set("BILLING_ADMIN_EMAILS", admin.email);
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  const openBackoffice = (token: string) =>
    http().get("/admin/billing/tenants").set("Authorization", bearer(token));

  const cookieOf = (response: request.Response): string => {
    const lines = (response.headers["set-cookie"] as unknown as string[] | undefined) ?? [];
    const cookie = lines.find((line) => line.startsWith("sp_refresh="))?.split(";")[0];
    if (!cookie) throw new Error("La respuesta no dejó la cookie de sesión");
    return cookie;
  };

  const tokenOf = (response: request.Response) =>
    (response.body as { accessToken: string }).accessToken;

  const enterPassword = () =>
    http()
      .post("/auth/login")
      .send({ email: admin.email, password: BILLING_TEST_PASSWORD })
      .expect(200);

  it("con la pura contraseña no abre y dice qué falta; con la passkey, con un código y al renovar, sí", async () => {
    // Solo la contraseña: ni el backoffice ni «Ver como».
    const login = await enterPassword();
    const blocked = await openBackoffice(tokenOf(login)).expect(403);
    expect(blocked.body).toMatchObject({ code: "billing.passkey_required" });
    await http()
      .post(`/admin/tenants/${admin.tenantId}/users/${admin.userId}/view-as`)
      .set("Authorization", bearer(tokenOf(login)))
      .send({ reason: "Revisar un reporte" })
      .expect(403);
    // Su negocio sigue abierto: ahí registra la passkey.
    await http()
      .get("/me")
      .set("Authorization", bearer(tokenOf(login)))
      .expect(200);

    const start = await http()
      .post("/auth/passkeys/options")
      .set("Authorization", bearer(tokenOf(login)))
      .send({ currentPassword: BILLING_TEST_PASSWORD })
      .expect(200);
    const creation = start.body as {
      challengeToken: string;
      options: PublicKeyCredentialCreationOptionsJSON;
    };
    const passkey = new SoftwarePasskey();
    const created = await http()
      .post("/auth/passkeys")
      .set("Authorization", bearer(tokenOf(login)))
      .set("Cookie", cookieOf(login))
      .send({
        challengeToken: creation.challengeToken,
        name: "Mi Mac",
        response: passkey.register(creation.options),
      })
      .expect(201);
    // Registrarla abre el backoffice sin salir y volver a entrar.
    await openBackoffice(tokenOf(created)).expect(200);

    const first = (await enterPassword()).body as {
      challengeToken: string;
      options: PublicKeyCredentialRequestOptionsJSON;
    };
    const withPasskey = await http()
      .post("/auth/login/passkey")
      .send({
        challengeToken: first.challengeToken,
        response: passkey.authenticate(first.options),
      })
      .expect(200);
    await openBackoffice(tokenOf(withPasskey)).expect(200);

    const renewed = await http()
      .post("/auth/refresh")
      .set("Cookie", cookieOf(withPasskey))
      .expect(200);
    await openBackoffice(tokenOf(renewed)).expect(200);

    const second = (await enterPassword()).body as { challengeToken: string };
    const [code] = (created.body as { recoveryCodes: string[] }).recoveryCodes;
    const withCode = await http()
      .post("/auth/login/recovery-code")
      .send({ challengeToken: second.challengeToken, code })
      .expect(200);
    await openBackoffice(tokenOf(withCode)).expect(200);

    // Quitar la última vuelve a cerrarlo.
    const removed = await http()
      .post(`/auth/passkeys/${(created.body as { passkey: { id: string } }).passkey.id}/remove`)
      .set("Authorization", bearer(tokenOf(withCode)))
      .set("Cookie", cookieOf(withCode))
      .send({ currentPassword: BILLING_TEST_PASSWORD })
      .expect(200);
    await openBackoffice(tokenOf(removed)).expect(403);
  });
});
