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

/** Acertó la contraseña, pero su administrador le exige una passkey y no tiene. */
interface PasskeySetup {
  passkeySetupRequired: true;
  challengeToken: string;
  options: PublicKeyCredentialCreationOptionsJSON;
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

  /** Un rol a la medida que solo administra usuarios, además del de caja. */
  const grantUserManagement = (person: Person) =>
    prisma.withTenantContext(person.tenantId, async (tx) => {
      const permission = await tx.permission.findUniqueOrThrow({ where: { code: "users:manage" } });
      const role = await tx.role.create({
        data: {
          tenantId: person.tenantId,
          name: "Altas",
          permissions: { create: { permissionId: permission.id } },
        },
      });
      await tx.userRole.create({ data: { userId: person.userId, roleId: role.id } });
    });

  const setRequired = (actor: Session, person: Person, passkeyRequired: boolean) =>
    http().patch(`/users/${person.userId}`).set(bearer(actor)).send({ passkeyRequired });

  async function startSetup(email: string): Promise<PasskeySetup> {
    const response = await http()
      .post("/auth/login")
      .send({ email, password: PASSWORD })
      .expect(200);
    expect(refreshCookie(response.headers)).toBeUndefined();
    expect(Object.keys(response.body as object).sort()).toEqual([
      "challengeToken",
      "options",
      "passkeySetupRequired",
    ]);
    return response.body as PasskeySetup;
  }

  const finishSetup = (setup: PasskeySetup, passkey: SoftwarePasskey) =>
    http()
      .post("/auth/login/new-passkey")
      .send({
        challengeToken: setup.challengeToken,
        name: "Caja 1",
        response: passkey.register(setup.options),
      });

  /** Una dueña y su cajero, a quien ya le exige la passkey. */
  async function requiredCashier() {
    const ownerPerson = await registerOwner();
    const owner = await loginWithPassword(ownerPerson.email);
    const cashier = await inviteCashier(owner);
    await setRequired(owner, cashier, true).expect(200);
    return { ownerPerson, owner, cashier };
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

  it("si se le exige una, el correo dice que tendrá que registrar otra, y no que ya entra solo con su contraseña", async () => {
    const owner = await loginWithPassword((await registerOwner()).email);
    const cashier = await inviteCashier(owner);
    await registerPasskey(await loginWithPassword(cashier.email));
    await setRequired(owner, cashier, true).expect(200);

    await http().post(`/users/${cashier.userId}/passkeys/reset`).set(bearer(owner)).expect(200);

    const templates = mailer.sent.filter((m) => m.to === cashier.email).map((m) => m.template);
    expect(templates).toContain("passkeys-reset-required");
    expect(templates).not.toContain("passkeys-reset");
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
    await grantUserManagement(cashier);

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

  // ── S5: el administrador la exige ────────────────────────────────────────

  it("a quien se la exigen y no tiene, la contraseña no le abre: primero la registra y recibe sus códigos", async () => {
    const { owner, cashier } = await requiredCashier();

    const setup = await startSetup(cashier.email);
    expect(setup.options.authenticatorSelection?.userVerification).toBe("required");
    const passkey = new SoftwarePasskey();
    const opened = await finishSetup(setup, passkey).expect(200);
    const body = opened.body as Session & { recoveryCodes: string[]; user: { id: string } };
    expect(body.recoveryCodes).toHaveLength(10);
    expect(body.user.id).toBe(cashier.userId);
    expect(claimsOf(body).mfa).toBe(true);
    expect(refreshCookie(opened.headers)).toBeDefined();
    await http().get("/me").set(bearer(body)).expect(200);
    const renewed = await http()
      .post("/auth/refresh")
      .set("Cookie", refreshCookie(opened.headers) ?? "")
      .expect(200);
    expect(claimsOf(renewed.body as Session).mfa).toBe(true);

    // Desde entonces, contraseña y passkey, como cualquiera que tenga una.
    await finishWithPasskey(await startSecondStep(cashier.email), passkey);
    const step = await startSecondStep(cashier.email);
    await http()
      .post("/auth/login/recovery-code")
      .send({ challengeToken: step.challengeToken, code: body.recoveryCodes[0] })
      .expect(200);

    const listed = await http().get("/users").set(bearer(owner)).expect(200);
    expect(
      (listed.body as { id: string }[]).find((user) => user.id === cashier.userId),
    ).toMatchObject({ passkeyRequired: true, passkeyCount: 1 });
    expect(await auditActions(cashier)).toEqual(
      expect.arrayContaining(["auth.login.passkey_setup_required", "auth.passkey.added"]),
    );
    expect(mailer.sent.filter((m) => m.to === cashier.email).map((m) => m.template)).toContain(
      "passkey-added",
    );
  });

  it("exigirla cierra en el acto las sesiones de quien no tiene; a quien ya tiene no lo saca", async () => {
    const owner = await loginWithPassword((await registerOwner()).email);
    const without = await inviteCashier(owner);
    const withOne = await inviteCashier(owner);
    const open = await loginWithPassword(without.email);
    const { session: protectedSession } = await registerPasskey(
      await loginWithPassword(withOne.email),
    );

    const changed = await setRequired(owner, without, true).expect(200);
    expect(changed.body).toMatchObject({ passkeyRequired: true, passkeyCount: 0 });
    await setRequired(owner, withOne, true).expect(200);

    await http().post("/auth/refresh").set("Cookie", open.cookie).expect(401);
    expect(await liveWithoutSecondStep(without)).toBe(0);
    await http().get("/me").set(bearer(protectedSession)).expect(200);
    await http().post("/auth/refresh").set("Cookie", protectedSession.cookie).expect(200);
  });

  it("un token de antes de exigírsela no se renueva cambiando la contraseña", async () => {
    const owner = await loginWithPassword((await registerOwner()).email);
    const cashier = await inviteCashier(owner);
    const session = await loginWithPassword(cashier.email);
    // Por la base, sin cortar la época: el token que se emitió en ese mismo segundo.
    await prisma.withTenantContext(cashier.tenantId, (tx) =>
      tx.user.update({ where: { id: cashier.userId }, data: { passkeyRequired: true } }),
    );

    const refused = await http()
      .post("/auth/change-password")
      .set(bearer(session))
      .set("Cookie", session.cookie)
      .send({ currentPassword: PASSWORD, newPassword: "otra-contraseña-larga" })
      .expect(401);
    expect(refused.body).toMatchObject({ code: "auth.token_stale" });
    expect(refused.body).not.toHaveProperty("accessToken");
    // Y la contraseña sigue siendo la suya: con ella llega al alta de su passkey.
    await startSetup(cashier.email);
  });

  it("entrar con la contraseña mientras se la exigen no deja una sesión sin passkey", async () => {
    const owner = await loginWithPassword((await registerOwner()).email);
    const cashier = await inviteCashier(owner);
    const repository = app.get(AuthRepository);
    const original = repository.revokeAllRefreshTokensForUser.bind(repository);
    let racing: Promise<request.Response> | undefined;
    const spy = jest
      .spyOn(repository, "revokeAllRefreshTokensForUser")
      .mockImplementationOnce(async (tx, ...rest) => {
        const [own] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        racing = http()
          .post("/auth/login")
          .send({ email: cashier.email, password: PASSWORD })
          .then((response) => response);
        await waitUntilBlockedBy(own?.pid ?? 0);
        return original(tx, ...rest);
      });
    await setRequired(owner, cashier, true).expect(200);
    spy.mockRestore();

    const raced = await racing;
    expect(raced?.body).toMatchObject({ passkeySetupRequired: true });
    expect(await liveWithoutSecondStep(cashier)).toBe(0);
  });

  it("el reto para registrarla solo sirve para eso, una vez, y deja de servir si ya registró otra", async () => {
    const { cashier } = await requiredCashier();
    const [first, second] = [await startSetup(cashier.email), await startSetup(cashier.email)];
    const passkey = new SoftwarePasskey();

    // Ni para entrar sin firmar un inicio de sesión, ni con otra página.
    const asLogin = await http()
      .post("/auth/login/recovery-code")
      .send({ challengeToken: first.challengeToken, code: "AAAA-BBBB-CCCC" })
      .expect(400);
    expect(asLogin.body).toMatchObject({ code: "auth.challenge_expired" });
    const phishing = await http()
      .post("/auth/login/new-passkey")
      .send({
        challengeToken: first.challengeToken,
        name: "Caja 1",
        response: passkey.register(first.options, { origin: "https://sellpointy.example" }),
      })
      .expect(401);
    expect(phishing.body).toMatchObject({ code: "auth.passkey_not_registered" });

    await finishSetup(first, passkey).expect(200);
    for (const used of [first, second]) {
      const again = await finishSetup(used, new SoftwarePasskey()).expect(400);
      expect(again.body).toMatchObject({ code: "auth.challenge_expired" });
    }
    // El de entrar tampoco sirve para registrar otra.
    const step = await startSecondStep(cashier.email);
    await http()
      .post("/auth/login/new-passkey")
      .send({
        challengeToken: step.challengeToken,
        name: "Otra",
        response: new SoftwarePasskey().register(first.options),
      })
      .expect(400);
    const passkeys = await prisma.withTenantContext(cashier.tenantId, (tx) =>
      tx.userPasskey.count({ where: { userId: cashier.userId } }),
    );
    expect(passkeys).toBe(1);
  });

  it("no puede quitar su última passkey mientras se la exijan; si su administrador se la quita, registra otra al entrar", async () => {
    const { owner, cashier } = await requiredCashier();
    const passkey = new SoftwarePasskey();
    const opened = await finishSetup(await startSetup(cashier.email), passkey).expect(200);
    const session = {
      ...(opened.body as Session),
      cookie: refreshCookie(opened.headers) ?? "",
    };
    const mine = await http().get("/auth/passkeys").set(bearer(session)).expect(200);
    const list = mine.body as { required: boolean; passkeys: { id: string }[] };
    expect(list.required).toBe(true);

    const remove = (id: string | undefined, from: Session) =>
      http()
        .post(`/auth/passkeys/${id}/remove`)
        .set(bearer(from))
        .set("Cookie", from.cookie)
        .send({ currentPassword: PASSWORD });
    const last = await remove(list.passkeys[0]?.id, session).expect(409);
    expect(last.body).toMatchObject({ code: "auth.passkey_required_by_admin" });
    const other = await registerPasskey(session, "Mi celular");
    await remove(list.passkeys[0]?.id, other.session).expect(200);

    await http().post(`/users/${cashier.userId}/passkeys/reset`).set(bearer(owner)).expect(200);
    await startSetup(cashier.email);
  });

  it("dejar de exigirla devuelve la entrada con la pura contraseña a quien no llegó a registrarla", async () => {
    const { owner, cashier } = await requiredCashier();
    await startSetup(cashier.email);
    await setRequired(owner, cashier, false).expect(200);
    await loginWithPassword(cashier.email);
  });

  it("se puede exigir desde la invitación: la registra la primera vez que entra", async () => {
    const owner = await loginWithPassword((await registerOwner()).email);
    const roles = await http().get("/roles").set(bearer(owner)).expect(200);
    const roleId = (roles.body as { id: string; systemKey: string }[]).find(
      (role) => role.systemKey === "seller",
    )?.id;
    const email = `cashier-${randomUUID()}@example.com`;
    const created = await http()
      .post("/users")
      .set(bearer(owner))
      .send({
        email,
        firstName: "Luis",
        lastName: "Gómez",
        roleIds: [roleId],
        passkeyRequired: true,
      })
      .expect(201);
    expect(created.body).toMatchObject({ passkeyRequired: true, passkeyCount: 0 });
    const link = mailer.sent.find((mail) => mail.to === email)?.vars.link;
    await http()
      .post("/auth/reset-password")
      .send({ token: extractTokenFromLink(link), password: PASSWORD })
      .expect(204);
    await finishSetup(await startSetup(email), new SoftwarePasskey()).expect(200);
  });

  it("nadie se la exige a sí mismo sin tener una, ni se la cambia a quien tiene más permisos", async () => {
    const ownerPerson = await registerOwner();
    const owner = await loginWithPassword(ownerPerson.email);
    const alone = await setRequired(owner, ownerPerson, true).expect(409);
    expect(alone.body).toMatchObject({ code: "users.register_own_passkey_first" });
    await http().get("/me").set(bearer(owner)).expect(200);

    const { session } = await registerPasskey(owner);
    await setRequired(session, ownerPerson, true).expect(200);

    const cashier = await inviteCashier(session);
    await grantUserManagement(cashier);
    const helper = await loginWithPassword(cashier.email);
    for (const passkeyRequired of [false, true]) {
      const response = await setRequired(helper, ownerPerson, passkeyRequired);
      // Mandar lo que ya tiene no cambia nada; cambiarlo, no puede.
      expect(response.status).toBe(passkeyRequired ? 200 : 403);
    }
    const denied = await setRequired(helper, ownerPerson, false).expect(403);
    expect(denied.body).toMatchObject({ code: "users.cannot_change_higher_passkey_rule" });
  });

  // ── Cuántas puede tener cada quien (Carlos, 2026-12-24) ──────────────────

  const setMax = (actor: Session, person: Person, maxPasskeys: unknown) =>
    http().patch(`/users/${person.userId}`).set(bearer(actor)).send({ maxPasskeys });

  const startAdding = (session: Session) =>
    http().post("/auth/passkeys/options").set(bearer(session)).send({ currentPassword: PASSWORD });

  it("sin elegir nada, cada quien puede tener hasta 5; la sexta no entra", async () => {
    const person = await registerOwner();
    let { session } = await registerPasskey(await loginWithPassword(person.email), "Equipo 1");
    for (const number of [2, 3, 4, 5]) {
      ({ session } = await registerPasskey(session, `Equipo ${number}`));
    }

    const listed = await http().get("/auth/passkeys").set(bearer(session)).expect(200);
    expect(listed.body).toMatchObject({ max: 5 });
    expect((listed.body as { passkeys: unknown[] }).passkeys).toHaveLength(5);
    const full = await startAdding(session).expect(409);
    expect(full.body).toMatchObject({
      code: "auth.passkey_limit",
      message: "Puedes tener hasta 5 passkeys. Quita una que ya no uses para agregar otra",
    });
  });

  it("el administrador elige de 1 a 5 por usuario, al darlo de alta o después", async () => {
    const owner = await loginWithPassword((await registerOwner()).email);
    const cashier = await inviteCashier(owner);
    const users = await http().get("/users").set(bearer(owner)).expect(200);
    expect(
      (users.body as { id: string }[]).find((user) => user.id === cashier.userId),
    ).toMatchObject({ maxPasskeys: 5 });

    for (const wrong of [0, 6, 2.5, "3"]) {
      await setMax(owner, cashier, wrong).expect(400);
    }
    const changed = await setMax(owner, cashier, 2).expect(200);
    expect(changed.body).toMatchObject({ maxPasskeys: 2 });
    expect(await auditActions(cashier)).toContain("user.updated");

    const roleId = (changed.body as { roles: { id: string }[] }).roles[0]?.id;
    const created = await http()
      .post("/users")
      .set(bearer(owner))
      .send({
        email: `nuevo-${randomUUID()}@example.com`,
        firstName: "Eva",
        lastName: "Ríos",
        roleIds: [roleId],
        maxPasskeys: 1,
      })
      .expect(201);
    expect(created.body).toMatchObject({ maxPasskeys: 1 });
  });

  it("bajar el número no borra ninguna ni cierra su sesión, pero no deja agregar otra hasta quitar las que sobran", async () => {
    const owner = await loginWithPassword((await registerOwner()).email);
    const cashier = await inviteCashier(owner);
    let { session } = await registerPasskey(await loginWithPassword(cashier.email), "Caja");
    const second = await registerPasskey(session, "Celular");
    ({ session } = await registerPasskey(second.session, "Tableta"));

    await setMax(owner, cashier, 2).expect(200);
    const listed = await http().get("/auth/passkeys").set(bearer(session)).expect(200);
    expect(listed.body).toMatchObject({ max: 2 });
    expect((listed.body as { passkeys: unknown[] }).passkeys).toHaveLength(3);
    const full = await startAdding(session).expect(409);
    expect(full.body).toMatchObject({
      message: "Puedes tener hasta 2 passkeys. Quita una que ya no uses para agregar otra",
    });

    const removal = async (id: string, from: Session) => {
      const { body } = await http()
        .post(`/auth/passkeys/${id}/remove`)
        .set(bearer(from))
        .set("Cookie", from.cookie)
        .send({ currentPassword: PASSWORD })
        .expect(200);
      return { ...from, accessToken: (body as { accessToken: string }).accessToken };
    };
    const [first] = (listed.body as { passkeys: { id: string }[] }).passkeys;
    session = await removal(first?.id ?? "", session);
    await startAdding(session).expect(409);
    session = await removal(second.id, session);
    await registerPasskey(session, "Celular nuevo");
  });

  it("si le bajan el número mientras registra otra, esa ya no se guarda", async () => {
    const owner = await loginWithPassword((await registerOwner()).email);
    const cashier = await inviteCashier(owner);
    const { session } = await registerPasskey(await loginWithPassword(cashier.email));
    const start = await startAdding(session).expect(200);
    const { challengeToken, options } = start.body as {
      challengeToken: string;
      options: PublicKeyCredentialCreationOptionsJSON;
    };
    await setMax(owner, cashier, 1).expect(200);

    const refused = await http()
      .post("/auth/passkeys")
      .set(bearer(session))
      .set("Cookie", session.cookie)
      .send({ challengeToken, name: "Otra", response: new SoftwarePasskey().register(options) })
      .expect(409);
    expect(refused.body).toMatchObject({
      code: "auth.passkey_limit_one",
      message: "Solo puedes tener una passkey. Para cambiarla, quítala y agrega la nueva",
    });
    const listed = await http().get("/auth/passkeys").set(bearer(session)).expect(200);
    expect((listed.body as { passkeys: unknown[] }).passkeys).toHaveLength(1);
  });

  it("con una sola y exigida, cambiar de equipo pasa por su administrador", async () => {
    const owner = await loginWithPassword((await registerOwner()).email);
    const cashier = await inviteCashier(owner);
    const { session } = await registerPasskey(await loginWithPassword(cashier.email));
    await http()
      .patch(`/users/${cashier.userId}`)
      .set(bearer(owner))
      .send({ maxPasskeys: 1, passkeyRequired: true })
      .expect(200);

    const refused = await startAdding(session).expect(409);
    expect(refused.body).toMatchObject({
      code: "auth.passkey_limit_one_required",
      message:
        "Solo puedes tener una passkey. Para cambiar de equipo, pide a tu administrador que la quite: al volver a entrar registras la nueva",
    });

    await http().post(`/users/${cashier.userId}/passkeys/reset`).set(bearer(owner)).expect(200);
    await finishSetup(await startSetup(cashier.email), new SoftwarePasskey()).expect(200);
  });

  it("nadie le cambia el número a quien tiene más permisos", async () => {
    const ownerPerson = await registerOwner();
    const owner = await loginWithPassword(ownerPerson.email);
    const cashier = await inviteCashier(owner);
    await grantUserManagement(cashier);
    const helper = await loginWithPassword(cashier.email);

    await setMax(helper, ownerPerson, 5).expect(200);
    const denied = await setMax(helper, ownerPerson, 1).expect(403);
    expect(denied.body).toMatchObject({ code: "users.cannot_change_higher_passkey_rule" });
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
    expect(empty.body).toEqual({ passkeys: [], recoveryCodesLeft: 0, required: false, max: 5 });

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
