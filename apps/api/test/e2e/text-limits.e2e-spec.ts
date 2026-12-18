import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import cookieParser from "cookie-parser";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { extractTokenFromLink } from "./support/extract-token-from-link";
import { startTestApp } from "./support/start-test-app";

const PASSWORD = "twelve-characters";

/**
 * F10-SEC2-02: todo texto que escribe una persona tiene un largo máximo.
 * Un texto más largo responde 400 y NO se guarda nada.
 */
describe("topes de largo en los textos (F10-SEC2-02, e2e)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let mailer: NoopMailer;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();

    app = moduleFixture.createNestApplication();
    app.use(cookieParser());
    await startTestApp(app);
    prisma = app.get(PrismaService);
    mailer = app.get<NoopMailer>(MAILER);
  });

  afterAll(async () => {
    await app.close();
  });

  function payload(overrides: Record<string, unknown> = {}) {
    return {
      tenantName: `Acme ${randomUUID()}`,
      email: `owner-${randomUUID()}@example.com`,
      password: PASSWORD,
      firstName: "Ana",
      lastName: "Pérez",
      ...overrides,
    };
  }

  /** Un alta que prosperó manda el correo de verificación; una rechazada, no. */
  function verificationMailsTo(email: string): number {
    return mailer.sent.filter((m) => m.to === email).length;
  }

  async function registerActive() {
    const body = payload();
    const registered = await request(app.getHttpServer())
      .post("/auth/register-tenant")
      .send(body)
      .expect(201);
    const ids = registered.body as { tenantId: string; userId: string };
    const sent = mailer.sent.find((m) => m.to === body.email);
    const token = extractTokenFromLink(sent?.vars.link);
    await request(app.getHttpServer()).post("/auth/verify-email").send({ token }).expect(200);
    const login = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ email: body.email, password: PASSWORD })
      .expect(200);
    return {
      ...ids,
      email: body.email,
      accessToken: (login.body as { accessToken: string }).accessToken,
    };
  }

  describe("POST /auth/register-tenant", () => {
    it.each([
      ["firstName", 101, 100],
      ["lastName", 101, 100],
      ["secondLastName", 101, 100],
      ["tenantName", 255, 254],
    ])("%s: %i caracteres → 400 y no se crea nada; %i → 201", async (field, tooLong, ok) => {
      const rejected = payload({ [field]: "a".repeat(tooLong) });
      const response = await request(app.getHttpServer())
        .post("/auth/register-tenant")
        .send(rejected)
        .expect(400);
      expect(JSON.stringify(response.body)).toContain("validation.max_length");
      expect(verificationMailsTo(rejected.email)).toBe(0);

      const accepted = payload({ [field]: "a".repeat(ok) });
      await request(app.getHttpServer()).post("/auth/register-tenant").send(accepted).expect(201);
      expect(verificationMailsTo(accepted.email)).toBe(1);
    });

    it("correo de 255 caracteres → 400 y no se crea nada", async () => {
      const email = `${"a".repeat(255 - "@example.com".length)}@example.com`;
      expect(email).toHaveLength(255);

      await request(app.getHttpServer())
        .post("/auth/register-tenant")
        .send(payload({ email }))
        .expect(400);
      expect(verificationMailsTo(email)).toBe(0);
    });

    it("contraseña de más de 256 caracteres → 400", async () => {
      await request(app.getHttpServer())
        .post("/auth/register-tenant")
        .send(payload({ password: "p".repeat(257) }))
        .expect(400);
    });
  });

  describe("rutas existentes que comparten los esquemas", () => {
    it("login normal sigue entrando; correo o contraseña absurdos responden 400/401, no 500", async () => {
      const user = await registerActive();

      await request(app.getHttpServer())
        .post("/auth/login")
        .send({ email: user.email, password: PASSWORD })
        .expect(200);

      await request(app.getHttpServer())
        .post("/auth/login")
        .send({ email: `${"a".repeat(300)}@example.com`, password: PASSWORD })
        .expect(400);
      await request(app.getHttpServer())
        .post("/auth/login")
        .send({ email: user.email, password: "x".repeat(2000) })
        .expect(400);
    });

    it("forgot-password con un correo normal sigue respondiendo 202 y con uno enorme, 400", async () => {
      await request(app.getHttpServer())
        .post("/auth/forgot-password")
        .send({ email: `nadie-${randomUUID()}@example.com` })
        .expect(202);
      await request(app.getHttpServer())
        .post("/auth/forgot-password")
        .send({ email: `${"a".repeat(10_000)}@example.com` })
        .expect(400);
    });

    it("PATCH /me: nombre de 101 → 400 y no cambia; de 100 → 200", async () => {
      const user = await registerActive();

      await request(app.getHttpServer())
        .patch("/me")
        .set("Authorization", `Bearer ${user.accessToken}`)
        .send({ firstName: "b".repeat(101) })
        .expect(400);
      const stored = await prisma.withTenantContext(user.tenantId, (tx) =>
        tx.user.findUniqueOrThrow({ where: { id: user.userId }, select: { firstName: true } }),
      );
      expect(stored.firstName).toBe("Ana");

      await request(app.getHttpServer())
        .patch("/me")
        .set("Authorization", `Bearer ${user.accessToken}`)
        .send({ firstName: "b".repeat(100) })
        .expect(200);
    });

    it("PATCH /tenants/me: nombre de 255 → 400 y no cambia; de 254 → 200", async () => {
      const user = await registerActive();
      const readName = () =>
        prisma.withTenantContext(user.tenantId, (tx) =>
          tx.tenant.findUniqueOrThrow({ where: { id: user.tenantId }, select: { name: true } }),
        );
      const before = await readName();

      await request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", `Bearer ${user.accessToken}`)
        .send({ name: "n".repeat(255) })
        .expect(400);
      expect((await readName()).name).toBe(before.name);

      await request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", `Bearer ${user.accessToken}`)
        .send({ name: "n".repeat(254) })
        .expect(200);
    });

    it("PATCH /tenants/me: el onboarding guarda una razón social de 254 copiada al nombre", async () => {
      const user = await registerActive();
      const legalName = "r".repeat(254);

      await request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", `Bearer ${user.accessToken}`)
        .send({ legalName, name: legalName })
        .expect(200);

      const saved = await prisma.withTenantContext(user.tenantId, (tx) =>
        tx.tenant.findUniqueOrThrow({
          where: { id: user.tenantId },
          select: { name: true, legalName: true },
        }),
      );
      expect(saved).toEqual({ name: legalName, legalName });
    });
  });
});
