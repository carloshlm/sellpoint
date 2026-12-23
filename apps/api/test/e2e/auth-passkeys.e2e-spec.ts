import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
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
import { AuthRepository } from "../../src/modules/auth/repositories/auth.repository";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { extractTokenFromLink } from "./support/extract-token-from-link";
import { SoftwarePasskey } from "./support/software-authenticator";
import { startTestApp } from "./support/start-test-app";

const PASSWORD = "twelve-characters";
const NEW_PASSWORD = "brand-new-password-12";

interface Person {
  tenantId: string;
  userId: string;
  email: string;
}

interface Session {
  accessToken: string;
  cookie: string;
}

interface SecondStep {
  passkeyRequired: true;
  challengeToken: string;
  options: PublicKeyCredentialRequestOptionsJSON;
}

/**
 * F10-PASSKEY, entrega 1: con una passkey registrada, la contraseña sola ya no
 * abre la sesión. Contra Postgres y Redis reales, con un autenticador simulado
 * que firma de verdad (`SoftwarePasskey`).
 */
describe("Passkeys: segundo paso del login y «Mi perfil» (e2e)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let mailer: NoopMailer;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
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

  // ── Ayudantes ────────────────────────────────────────────────────────────

  const http = () => request(app.getHttpServer());

  function refreshCookie(headers: Record<string, unknown>): string | undefined {
    const lines = (headers["set-cookie"] as string[] | undefined) ?? [];
    return lines.find((line) => line.startsWith("sp_refresh="))?.split(";")[0];
  }

  async function registerOwner(): Promise<Person> {
    const email = `owner-${randomUUID()}@example.com`;
    const { body } = await http()
      .post("/auth/register-tenant")
      .send({
        tenantName: `Acme ${randomUUID()}`,
        email,
        password: PASSWORD,
        firstName: "Ana",
        lastName: "Pérez",
        locale: "es",
      })
      .expect(201);
    const link = mailer.sent.find((mail) => mail.to === email)?.vars.link;
    await http()
      .post("/auth/verify-email")
      .send({ token: extractTokenFromLink(link) })
      .expect(200);
    return { ...(body as { tenantId: string; userId: string }), email };
  }

  /** Otra persona del MISMO negocio, con el rol de caja. */
  async function inviteCashier(owner: Session): Promise<Person> {
    const roles = await http().get("/roles").set(bearer(owner)).expect(200);
    const seller = (roles.body as { id: string; systemKey: string | null }[]).find(
      (role) => role.systemKey === "seller",
    );
    if (!seller) throw new Error("El negocio de prueba no tiene el rol de caja");
    const email = `cashier-${randomUUID()}@example.com`;
    const { body } = await http()
      .post("/users")
      .set(bearer(owner))
      .send({ email, firstName: "Luis", lastName: "Gómez", roleIds: [seller.id] })
      .expect(201);
    const link = mailer.sent.find((mail) => mail.to === email)?.vars.link;
    await http()
      .post("/auth/reset-password")
      .send({ token: extractTokenFromLink(link), password: PASSWORD })
      .expect(204);
    const me = await loginWithPassword(email);
    const payload = JSON.parse(
      Buffer.from(me.accessToken.split(".")[1] ?? "", "base64url").toString(),
    ) as { tenantId: string };
    return { tenantId: payload.tenantId, userId: (body as { id: string }).id, email };
  }

  const bearer = (session: { accessToken: string }) => ({
    Authorization: `Bearer ${session.accessToken}`,
  });

  async function loginWithPassword(email: string, password = PASSWORD): Promise<Session> {
    const response = await http().post("/auth/login").send({ email, password }).expect(200);
    const cookie = refreshCookie(response.headers);
    if (!cookie) throw new Error("El login no dejó la cookie de sesión");
    return { accessToken: (response.body as { accessToken: string }).accessToken, cookie };
  }

  async function startSecondStep(email: string, password = PASSWORD): Promise<SecondStep> {
    const response = await http().post("/auth/login").send({ email, password }).expect(200);
    expect(refreshCookie(response.headers)).toBeUndefined();
    expect(response.body).not.toHaveProperty("accessToken");
    return response.body as SecondStep;
  }

  async function finishWithPasskey(step: SecondStep, passkey: SoftwarePasskey): Promise<Session> {
    const response = await http()
      .post("/auth/login/passkey")
      .send({
        challengeToken: step.challengeToken,
        response: passkey.authenticate(step.options),
      })
      .expect(200);
    const cookie = refreshCookie(response.headers);
    if (!cookie) throw new Error("La passkey no abrió la sesión");
    return { accessToken: (response.body as { accessToken: string }).accessToken, cookie };
  }

  async function registerPasskey(
    session: Session,
    name = "Mi celular",
  ): Promise<{ passkey: SoftwarePasskey; id: string; codes?: string[]; session: Session }> {
    const options = await http()
      .post("/auth/passkeys/options")
      .set(bearer(session))
      .send({ currentPassword: PASSWORD })
      .expect(200);
    const { challengeToken, options: creation } = options.body as {
      challengeToken: string;
      options: PublicKeyCredentialCreationOptionsJSON;
    };
    const passkey = new SoftwarePasskey();
    const created = await http()
      .post("/auth/passkeys")
      .set(bearer(session))
      .set("Cookie", session.cookie)
      .send({ challengeToken, name, response: passkey.register(creation) })
      .expect(201);
    const body = created.body as {
      passkey: { id: string };
      recoveryCodes?: string[];
      accessToken: string;
    };
    return {
      passkey,
      id: body.passkey.id,
      codes: body.recoveryCodes,
      session: { accessToken: body.accessToken, cookie: session.cookie },
    };
  }

  /**
   * Registra la primera passkey y, con el alta a medio guardar, lanza otra
   * petición. El alta no termina hasta que Postgres dice que esa petición la
   * está esperando: así el cruce es siempre el mismo, sin depender de tiempos.
   */
  async function registerDuring(session: Session, race: () => Promise<request.Response>) {
    const start = await http()
      .post("/auth/passkeys/options")
      .set(bearer(session))
      .send({ currentPassword: PASSWORD })
      .expect(200);
    const { challengeToken, options } = start.body as {
      challengeToken: string;
      options: PublicKeyCredentialCreationOptionsJSON;
    };
    const repository = app.get(AuthRepository);
    const original = repository.revokeOtherRefreshTokenFamiliesForUser.bind(repository);
    let racing: Promise<request.Response> | undefined;
    const spy = jest
      .spyOn(repository, "revokeOtherRefreshTokenFamiliesForUser")
      .mockImplementationOnce(async (tx, ...rest) => {
        const [own] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        racing = race();
        await waitUntilBlockedBy(own?.pid ?? 0);
        return original(tx, ...rest);
      });
    const passkey = new SoftwarePasskey();
    const created = await http()
      .post("/auth/passkeys")
      .set(bearer(session))
      .set("Cookie", session.cookie)
      .send({ challengeToken, name: "Mi celular", response: passkey.register(options) });
    spy.mockRestore();
    if (!racing) throw new Error("El alta no llegó a cerrar las demás sesiones");
    return { created, raced: await racing, passkey };
  }

  async function waitUntilBlockedBy(pid: number): Promise<void> {
    for (let attempt = 0; attempt < 150; attempt++) {
      const waiting = await prisma.$queryRaw<unknown[]>`
        SELECT 1 FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;
      if (waiting.length > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("La otra petición nunca esperó al alta de la passkey");
  }

  /** Las sesiones vivas de la persona que no pasaron el segundo paso. */
  const liveWithoutSecondStep = (person: Person) =>
    prisma.refreshToken.count({
      where: { userId: person.userId, revokedAt: null, mfaAt: null },
    });

  function claimsOf(session: Session): { mfa?: boolean } {
    return JSON.parse(
      Buffer.from(session.accessToken.split(".")[1] ?? "", "base64url").toString(),
    ) as { mfa?: boolean };
  }

  const auditActions = (person: Person) =>
    prisma.withTenantContext(person.tenantId, async (tx) => {
      const rows = await tx.auditLog.findMany({
        where: { resourceId: person.userId },
        select: { action: true },
      });
      return rows.map((row) => row.action);
    });

  // ── S1: contraseña y luego passkey ───────────────────────────────────────

  it("sin passkey, el login responde igual que siempre y la sesión no lleva la marca", async () => {
    const owner = await registerOwner();
    const response = await http()
      .post("/auth/login")
      .send({ email: owner.email, password: PASSWORD })
      .expect(200);

    expect(Object.keys(response.body as object).sort()).toEqual([
      "accessToken",
      "expiresIn",
      "user",
    ]);
    expect(claimsOf(response.body as Session).mfa).toBeUndefined();
  });

  it("con passkey, la contraseña sola no da ni token ni cookie; la passkey abre la sesión", async () => {
    const owner = await registerOwner();
    const { passkey, codes, session } = await registerPasskey(await loginWithPassword(owner.email));

    expect(codes).toHaveLength(10);
    // La sesión desde la que se registró ya cuenta como verificada.
    expect(claimsOf(session).mfa).toBe(true);
    await http().get("/me").set(bearer(session)).expect(200);

    const step = await startSecondStep(owner.email);
    expect(step.passkeyRequired).toBe(true);
    expect(step.options.allowCredentials?.map((c) => c.id)).toEqual([passkey.credentialId]);
    expect(step.options.userVerification).toBe("required");

    const opened = await finishWithPasskey(step, passkey);
    expect(claimsOf(opened).mfa).toBe(true);
    const me = await http().get("/me").set(bearer(opened)).expect(200);
    expect(me.body).toMatchObject({ id: owner.userId });

    const actions = await auditActions(owner);
    expect(actions).toContain("auth.passkey.added");
    expect(actions.filter((action) => action === "auth.login.success")).toHaveLength(2);
    expect(mailer.sent.filter((m) => m.to === owner.email).map((m) => m.template)).toContain(
      "passkey-added",
    );
  });

  it("la contraseña equivocada responde lo mismo tenga o no passkey", async () => {
    const owner = await registerOwner();
    await registerPasskey(await loginWithPassword(owner.email));

    const response = await http()
      .post("/auth/login")
      .send({ email: owner.email, password: "no-es-esta-password" })
      .expect(401);
    expect(response.body).toMatchObject({ code: "auth.invalid_credentials" });
    expect(response.body).not.toHaveProperty("challengeToken");
  });

  it("la renovación conserva la marca del segundo paso", async () => {
    const owner = await registerOwner();
    const { passkey } = await registerPasskey(await loginWithPassword(owner.email));
    const opened = await finishWithPasskey(await startSecondStep(owner.email), passkey);

    const first = await http().post("/auth/refresh").set("Cookie", opened.cookie).expect(200);
    expect(claimsOf(first.body as Session).mfa).toBe(true);
    const second = await http()
      .post("/auth/refresh")
      .set("Cookie", refreshCookie(first.headers) ?? "")
      .expect(200);
    expect(claimsOf(second.body as Session).mfa).toBe(true);
  });

  it("cambiar la contraseña conserva la marca; restablecerla por correo no se salta la passkey", async () => {
    const owner = await registerOwner();
    const { passkey, session } = await registerPasskey(await loginWithPassword(owner.email));

    const changed = await http()
      .post("/auth/change-password")
      .set(bearer(session))
      .set("Cookie", session.cookie)
      .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
      .expect(200);
    expect(claimsOf(changed.body as Session).mfa).toBe(true);

    await http().post("/auth/forgot-password").send({ email: owner.email }).expect(202);
    const link = mailer.sent
      .filter((m) => m.to === owner.email && m.template === "reset-password")
      .at(-1)?.vars.link;
    await http()
      .post("/auth/reset-password")
      .send({ token: extractTokenFromLink(link), password: PASSWORD })
      .expect(204);

    const step = await startSecondStep(owner.email);
    await finishWithPasskey(step, passkey);
  });

  it("registrar la primera passkey cierra las sesiones que se abrieron solo con la contraseña", async () => {
    const owner = await registerOwner();
    const other = await loginWithPassword(owner.email);
    const { session } = await registerPasskey(await loginWithPassword(owner.email));

    await http().post("/auth/refresh").set("Cookie", other.cookie).expect(401);
    await http().post("/auth/refresh").set("Cookie", session.cookie).expect(200);
  });

  it("entrar con la contraseña mientras se registra la primera passkey no deja una sesión sin ella", async () => {
    const owner = await registerOwner();
    const { created, raced, passkey } = await registerDuring(
      await loginWithPassword(owner.email),
      () =>
        http()
          .post("/auth/login")
          .send({ email: owner.email, password: PASSWORD })
          .then((response) => response),
    );

    expect(created.status).toBe(201);
    expect(raced.status).toBe(200);
    expect(raced.body).toMatchObject({ passkeyRequired: true });
    expect(raced.body).not.toHaveProperty("accessToken");
    expect(refreshCookie(raced.headers)).toBeUndefined();
    expect(await liveWithoutSecondStep(owner)).toBe(0);
    // Lo que se le pidió sirve: con la passkey recién registrada, entra.
    expect(claimsOf(await finishWithPasskey(raced.body as SecondStep, passkey)).mfa).toBe(true);
  });

  it("renovar otra sesión mientras se registra la primera passkey no la mantiene viva", async () => {
    const owner = await registerOwner();
    const other = await loginWithPassword(owner.email);
    const { created, raced } = await registerDuring(await loginWithPassword(owner.email), () =>
      http()
        .post("/auth/refresh")
        .set("Cookie", other.cookie)
        .then((response) => response),
    );

    expect(created.status).toBe(201);
    expect(raced.status).toBe(401);
    expect(await liveWithoutSecondStep(owner)).toBe(0);
  });

  it("tampoco si esa sesión se había renovado hace un momento", async () => {
    const owner = await registerOwner();
    const other = await loginWithPassword(owner.email);
    await http().post("/auth/refresh").set("Cookie", other.cookie).expect(200);
    const { created, raced } = await registerDuring(await loginWithPassword(owner.email), () =>
      http()
        .post("/auth/refresh")
        .set("Cookie", other.cookie)
        .then((response) => response),
    );

    expect(created.status).toBe(201);
    expect(raced.status).toBe(401);
    expect(await liveWithoutSecondStep(owner)).toBe(0);
  });

  it("la sesión que registra la primera passkey conserva la marca aunque se renueve en ese momento", async () => {
    const owner = await registerOwner();
    const session = await loginWithPassword(owner.email);
    const { created, raced } = await registerDuring(session, () =>
      http()
        .post("/auth/refresh")
        .set("Cookie", session.cookie)
        .then((response) => response),
    );

    expect(created.status).toBe(201);
    expect(raced.status).toBe(200);
    expect(claimsOf(raced.body as Session).mfa).toBe(true);
    expect(await liveWithoutSecondStep(owner)).toBe(0);
  });

  it("acertar la contraseña y no terminar el segundo paso queda en la bitácora", async () => {
    const owner = await registerOwner();
    await registerPasskey(await loginWithPassword(owner.email));
    expect(await auditActions(owner)).not.toContain("auth.login.second_step_required");

    await startSecondStep(owner.email);
    expect(await auditActions(owner)).toContain("auth.login.second_step_required");
  });

  // ── S2: varios usuarios en la misma máquina ──────────────────────────────

  it("en la misma máquina, cada quien usa la suya: la passkey del cajero no abre la cuenta de la dueña", async () => {
    const owner = await registerOwner();
    const ownerSetup = await registerPasskey(await loginWithPassword(owner.email), "Celular Ana");
    const cashier = await inviteCashier(ownerSetup.session);
    const cashierSetup = await registerPasskey(
      await loginWithPassword(cashier.email),
      "Celular Luis",
    );

    // Se le ofrece solo la suya…
    const ownerStep = await startSecondStep(owner.email);
    expect(ownerStep.options.allowCredentials?.map((c) => c.id)).toEqual([
      ownerSetup.passkey.credentialId,
    ]);
    // …y aunque alguien firme el reto con la del cajero, no entra.
    const rejected = await http()
      .post("/auth/login/passkey")
      .send({
        challengeToken: ownerStep.challengeToken,
        response: cashierSetup.passkey.authenticate(ownerStep.options),
      })
      .expect(401);
    expect(rejected.body).toMatchObject({ code: "auth.passkey_invalid" });
    expect(refreshCookie(rejected.headers)).toBeUndefined();

    // Los dos entran uno tras otro desde el mismo navegador.
    const ownerOpened = await finishWithPasskey(ownerStep, ownerSetup.passkey);
    const cashierOpened = await finishWithPasskey(
      await startSecondStep(cashier.email),
      cashierSetup.passkey,
    );
    const ownerMe = await http().get("/me").set(bearer(ownerOpened)).expect(200);
    const cashierMe = await http().get("/me").set(bearer(cashierOpened)).expect(200);
    expect((ownerMe.body as { id: string }).id).toBe(owner.userId);
    expect((cashierMe.body as { id: string }).id).toBe(cashier.userId);
  });

  it("la passkey de otro negocio no completa el inicio de sesión", async () => {
    const [ana, bea] = [await registerOwner(), await registerOwner()];
    await registerPasskey(await loginWithPassword(ana.email));
    const foreign = await registerPasskey(await loginWithPassword(bea.email));

    const step = await startSecondStep(ana.email);
    await http()
      .post("/auth/login/passkey")
      .send({
        challengeToken: step.challengeToken,
        response: foreign.passkey.authenticate(step.options),
      })
      .expect(401);
  });

  // ── El reto ──────────────────────────────────────────────────────────────

  it("rechaza otra página, otro reto y una firma sin huella ni PIN", async () => {
    const owner = await registerOwner();
    const { passkey } = await registerPasskey(await loginWithPassword(owner.email));

    for (const overrides of [
      { origin: "https://sellpointy.com.ejemplo.net" },
      { challenge: Buffer.from("otro-reto").toString("base64url") },
      { userVerified: false },
    ]) {
      const step = await startSecondStep(owner.email);
      const response = await http()
        .post("/auth/login/passkey")
        .send({
          challengeToken: step.challengeToken,
          response: passkey.authenticate(step.options, overrides),
        })
        .expect(401);
      expect(response.body).toMatchObject({ code: "auth.passkey_invalid" });
    }
    expect(await auditActions(owner)).toContain("auth.login.second_step_failed");
  });

  it("un reto se usa una vez, vence a los 5 minutos y admite 5 intentos", async () => {
    const owner = await registerOwner();
    const { passkey } = await registerPasskey(await loginWithPassword(owner.email));
    const send = (step: SecondStep, options = {}) =>
      http()
        .post("/auth/login/passkey")
        .send({
          challengeToken: step.challengeToken,
          response: passkey.authenticate(step.options, options),
        });

    const used = await startSecondStep(owner.email);
    await finishWithPasskey(used, passkey);
    const replay = await send(used).expect(400);
    expect(replay.body).toMatchObject({ code: "auth.challenge_expired" });

    const expired = await startSecondStep(owner.email);
    await prisma.authChallenge.updateMany({
      where: { userId: owner.userId, usedAt: null },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await send(expired).expect(400);

    const exhausted = await startSecondStep(owner.email);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await send(exhausted, { userVerified: false }).expect(401);
    }
    await send(exhausted).expect(400);
  });

  it("si suspenden a la persona o desactivan el negocio entre los dos pasos, no entra", async () => {
    const owner = await registerOwner();
    const { passkey } = await registerPasskey(await loginWithPassword(owner.email));
    const step = await startSecondStep(owner.email);
    const send = () =>
      http()
        .post("/auth/login/passkey")
        .send({
          challengeToken: step.challengeToken,
          response: passkey.authenticate(step.options),
        });

    await prisma.withTenantContext(owner.tenantId, (tx) =>
      tx.user.update({ where: { id: owner.userId }, data: { status: "suspended" } }),
    );
    expect((await send().expect(403)).body).toMatchObject({ code: "auth.account_suspended" });

    await prisma.withTenantContext(owner.tenantId, (tx) =>
      tx.user.update({ where: { id: owner.userId }, data: { status: "active" } }),
    );
    await prisma.tenant.update({
      where: { id: owner.tenantId },
      data: { suspendedAt: new Date(), suspendedReason: "Pruebas" },
    });
    expect((await send().expect(403)).body).toMatchObject({ code: "auth.tenant_suspended" });
  });

  // ── S4: respaldo y rescate ───────────────────────────────────────────────

  it("un código de respaldo abre la sesión una sola vez, escrito como sea, y avisa por correo", async () => {
    const owner = await registerOwner();
    const { codes } = await registerPasskey(await loginWithPassword(owner.email));
    const code = codes?.[0] ?? "";
    const send = (step: SecondStep, value: string) =>
      http()
        .post("/auth/login/recovery-code")
        .send({ challengeToken: step.challengeToken, code: value });

    const opened = await send(
      await startSecondStep(owner.email),
      ` ${code.toLowerCase().replaceAll("-", " ")} `,
    ).expect(200);
    expect(claimsOf(opened.body as Session).mfa).toBe(true);
    expect(refreshCookie(opened.headers)).toBeDefined();
    expect(mailer.sent.filter((m) => m.to === owner.email).map((m) => m.template)).toContain(
      "recovery-code-used",
    );

    const step = await startSecondStep(owner.email);
    const reused = await send(step, code).expect(401);
    expect(reused.body).toMatchObject({ code: "auth.recovery_code_invalid" });
    await send(step, "AAAA-BBBB-CCCC").expect(401);

    const list = await http()
      .get("/auth/passkeys")
      .set(bearer(opened.body as Session))
      .expect(200);
    expect(list.body).toMatchObject({ recoveryCodesLeft: 9 });
  });

  it("los códigos nuevos invalidan los anteriores", async () => {
    const owner = await registerOwner();
    const { codes, session } = await registerPasskey(await loginWithPassword(owner.email));
    const renewed = await http()
      .post("/auth/passkeys/recovery-codes")
      .set(bearer(session))
      .send({ currentPassword: PASSWORD })
      .expect(200);
    const fresh = (renewed.body as { recoveryCodes: string[] }).recoveryCodes;
    expect(fresh).toHaveLength(10);

    const step = await startSecondStep(owner.email);
    await http()
      .post("/auth/login/recovery-code")
      .send({ challengeToken: step.challengeToken, code: codes?.[1] })
      .expect(401);
    await http()
      .post("/auth/login/recovery-code")
      .send({ challengeToken: step.challengeToken, code: fresh[0] })
      .expect(200);
  });

  it("la administradora quita las passkeys de su cajero: se cierran sus sesiones y vuelve a entrar con su contraseña", async () => {
    const owner = await loginWithPassword((await registerOwner()).email);
    const cashier = await inviteCashier(owner);
    const setup = await registerPasskey(await loginWithPassword(cashier.email));

    const before = await http().get(`/users/${cashier.userId}/passkeys`).set(bearer(owner));
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({ passkeys: [{ name: "Mi celular" }] });
    expect(JSON.stringify(before.body)).not.toContain(setup.passkey.credentialId);
    const listed = await http().get("/users").set(bearer(owner)).expect(200);
    expect(
      (listed.body as { id: string; passkeyCount: number }[]).find((u) => u.id === cashier.userId)
        ?.passkeyCount,
    ).toBe(1);

    await http().post(`/users/${cashier.userId}/passkeys/reset`).set(bearer(owner)).expect(200);

    await http().post("/auth/refresh").set("Cookie", setup.session.cookie).expect(401);
    const reopened = await loginWithPassword(cashier.email);
    expect(claimsOf(reopened).mfa).toBeUndefined();
    expect(await auditActions(cashier)).toContain("user.passkeys_reset");
    expect(mailer.sent.filter((m) => m.to === cashier.email).map((m) => m.template)).toContain(
      "passkeys-reset",
    );
  });

  it("el cajero no puede ver ni quitar passkeys de otros; nadie quita las suyas por esa puerta ni las del backoffice", async () => {
    const ownerPerson = await registerOwner();
    const owner = await loginWithPassword(ownerPerson.email);
    const cashier = await inviteCashier(owner);
    const cashierSession = await loginWithPassword(cashier.email);

    await http()
      .get(`/users/${ownerPerson.userId}/passkeys`)
      .set(bearer(cashierSession))
      .expect(403);
    await http()
      .post(`/users/${ownerPerson.userId}/passkeys/reset`)
      .set(bearer(cashierSession))
      .expect(403);

    const self = await http()
      .post(`/users/${ownerPerson.userId}/passkeys/reset`)
      .set(bearer(owner))
      .expect(409);
    expect(self.body).toMatchObject({ code: "users.cannot_reset_own_passkeys" });

    await prisma.withTenantContext(cashier.tenantId, (tx) =>
      tx.user.update({ where: { id: cashier.userId }, data: { isPlatformAdmin: true } }),
    );
    const platform = await http()
      .post(`/users/${cashier.userId}/passkeys/reset`)
      .set(bearer(owner))
      .expect(409);
    expect(platform.body).toMatchObject({ code: "users.cannot_reset_platform_passkeys" });
  });

  it("quien administra usuarios no le quita las passkeys a quien tiene más permisos", async () => {
    const ownerPerson = await registerOwner();
    const { session: owner } = await registerPasskey(await loginWithPassword(ownerPerson.email));
    const cashier = await inviteCashier(owner);
    // El cajero recibe un rol a la medida que solo administra usuarios.
    await prisma.withTenantContext(cashier.tenantId, async (tx) => {
      const permission = await tx.permission.findUniqueOrThrow({ where: { code: "users:manage" } });
      const role = await tx.role.create({
        data: {
          tenantId: cashier.tenantId,
          name: "Altas",
          permissions: { create: { permissionId: permission.id } },
        },
      });
      await tx.userRole.create({ data: { userId: cashier.userId, roleId: role.id } });
    });

    const response = await http()
      .post(`/users/${ownerPerson.userId}/passkeys/reset`)
      .set(bearer(await loginWithPassword(cashier.email)))
      .expect(403);
    expect(response.body).toMatchObject({ code: "users.cannot_reset_higher_passkeys" });
  });

  it("no se pueden tocar las passkeys de una persona de otro negocio", async () => {
    const mine = await loginWithPassword((await registerOwner()).email);
    const stranger = await registerOwner();
    await http().get(`/users/${stranger.userId}/passkeys`).set(bearer(mine)).expect(404);
    await http().post(`/users/${stranger.userId}/passkeys/reset`).set(bearer(mine)).expect(404);
  });

  // ── S3: «Mi perfil» ──────────────────────────────────────────────────────

  it("registrar pide la contraseña, y un reto de alta no sirve para entrar ni al revés", async () => {
    const owner = await registerOwner();
    const session = await loginWithPassword(owner.email);
    await http()
      .post("/auth/passkeys/options")
      .set(bearer(session))
      .send({ currentPassword: "no-es-esta-password" })
      .expect(401);
    await http().post("/auth/passkeys/options").send({ currentPassword: PASSWORD }).expect(401);

    const options = await http()
      .post("/auth/passkeys/options")
      .set(bearer(session))
      .send({ currentPassword: PASSWORD })
      .expect(200);
    const { challengeToken } = options.body as { challengeToken: string };
    await http()
      .post("/auth/login/recovery-code")
      .send({ challengeToken, code: "AAAA-BBBB-CCCC" })
      .expect(400);
  });

  it("agregar otra, quitar o pedir códigos exige haber entrado con passkey", async () => {
    const owner = await registerOwner();
    const session = await loginWithPassword(owner.email);
    // La passkey aparece después de abrir esta sesión con la pura contraseña.
    const { id } = await prisma.withTenantContext(owner.tenantId, (tx) =>
      tx.userPasskey.create({
        data: {
          tenantId: owner.tenantId,
          userId: owner.userId,
          credentialId: randomUUID(),
          publicKey: new Uint8Array([1]),
          deviceType: "multiDevice",
          name: "Celular",
        },
      }),
    );

    for (const path of ["options", "recovery-codes", `${id}/remove`]) {
      const response = await http()
        .post(`/auth/passkeys/${path}`)
        .set(bearer(session))
        .set("Cookie", session.cookie)
        .send({ currentPassword: PASSWORD })
        .expect(403);
      expect(response.body).toMatchObject({ code: "auth.passkey_session_required" });
    }
  });

  it("renombra y quita; al quitar la última se borran los códigos y vuelve a bastar la contraseña", async () => {
    const owner = await registerOwner();
    const first = await registerPasskey(await loginWithPassword(owner.email), "Mac");
    const second = await registerPasskey(first.session, "Celular");
    // Los códigos se entregan una sola vez, con la primera.
    expect(second.codes).toBeUndefined();

    await http()
      .patch(`/auth/passkeys/${second.id}`)
      .set(bearer(second.session))
      .send({ name: "Celular nuevo" })
      .expect(200);
    const list = await http().get("/auth/passkeys").set(bearer(second.session)).expect(200);
    expect((list.body as { passkeys: { name: string }[] }).passkeys.map((p) => p.name)).toEqual([
      "Mac",
      "Celular nuevo",
    ]);

    await http()
      .post(`/auth/passkeys/${first.id}/remove`)
      .set(bearer(second.session))
      .set("Cookie", second.session.cookie)
      .send({ currentPassword: "no-es-esta-password" })
      .expect(401);
    const removed = await http()
      .post(`/auth/passkeys/${first.id}/remove`)
      .set(bearer(second.session))
      .set("Cookie", second.session.cookie)
      .send({ currentPassword: PASSWORD })
      .expect(200);
    const afterFirst = { ...(removed.body as Session), cookie: second.session.cookie };
    expect(claimsOf(afterFirst).mfa).toBe(true);
    // La que se quitó ya no se ofrece.
    const step = await startSecondStep(owner.email);
    expect(step.options.allowCredentials?.map((c) => c.id)).toEqual([second.passkey.credentialId]);

    const last = await http()
      .post(`/auth/passkeys/${second.id}/remove`)
      .set(bearer(afterFirst))
      .set("Cookie", afterFirst.cookie)
      .send({ currentPassword: PASSWORD })
      .expect(200);
    expect(claimsOf(last.body as Session).mfa).toBeUndefined();
    const renewed = await http().post("/auth/refresh").set("Cookie", afterFirst.cookie).expect(200);
    expect(claimsOf(renewed.body as Session).mfa).toBeUndefined();
    const empty = await http()
      .get("/auth/passkeys")
      .set(bearer(renewed.body as Session))
      .expect(200);
    expect(empty.body).toEqual({ passkeys: [], recoveryCodesLeft: 0 });

    const plain = await loginWithPassword(owner.email);
    expect(claimsOf(plain).mfa).toBeUndefined();
    expect(await auditActions(owner)).toContain("auth.passkey.removed");
  });

  it("la passkey y los códigos de un negocio no se ven desde otro (RLS)", async () => {
    const [ana, bea] = [await registerOwner(), await registerOwner()];
    await registerPasskey(await loginWithPassword(ana.email));

    const [passkeys, codes] = await prisma.withTenantContext(bea.tenantId, (tx) =>
      Promise.all([tx.userPasskey.count(), tx.userRecoveryCode.count()]),
    );
    expect([passkeys, codes]).toEqual([0, 0]);
    expect(await prisma.userPasskey.count()).toBe(0);
  });
});
