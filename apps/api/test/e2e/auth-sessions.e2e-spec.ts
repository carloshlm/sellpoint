import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import cookieParser from "cookie-parser";
import type { Response } from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { AuthRepository } from "../../src/modules/auth/repositories/auth.repository";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { Browser, PASSWORD, type Person, SAFARI_IPHONE } from "./support/browser";
import * as people from "./support/people";
import { startTestApp } from "./support/start-test-app";

interface Session {
  familyId: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  browser: string | null;
  os: string | null;
  deviceName: string | null;
  ip: string | null;
  current: boolean;
}

/**
 * F10-SESS — ver dónde está abierta una cuenta y cerrarla desde lejos: cada quien
 * las suyas, y quien administra usuarios las de su gente. Contra Postgres y Redis
 * reales.
 */
describe("Sesiones abiertas (e2e)", () => {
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

  const browser = (userAgent?: string) => new Browser(app, userAgent);

  const signedIn = async (person: Person, userAgent?: string) => {
    const tab = browser(userAgent);
    await tab.signIn(person);
    return tab;
  };

  async function scenario() {
    const ownerPerson = await people.registerOwner(app, mailer);
    const owner = await signedIn(ownerPerson);
    const cashier = await people.invite(app, mailer, owner, ownerPerson);
    return { ownerPerson, owner, cashier };
  }

  async function sessionsOf(tab: Browser): Promise<Session[]> {
    const response = await tab.send("get", "/auth/sessions");
    expect(response.status).toBe(200);
    return response.body as Session[];
  }

  const mine = async (tab: Browser): Promise<Session> => {
    const session = (await sessionsOf(tab)).find(({ current }) => current);
    if (!session) throw new Error("La sesión actual no salió en la lista");
    return session;
  };

  const status = async (tab: Browser, method: "get" | "post", path: string) =>
    (await tab.send(method, path)).status;

  /** Cerrada de verdad: ni el acceso vigente ni la renovación sirven. */
  async function expectClosed(tab: Browser) {
    expect(await status(tab, "get", "/me")).toBe(401);
    expect(await status(tab, "post", "/auth/refresh")).toBe(401);
  }

  async function expectOpen(tab: Browser) {
    expect(await status(tab, "get", "/me")).toBe(200);
    expect(await status(tab, "post", "/auth/refresh")).toBe(200);
    expect(await status(tab, "get", "/me")).toBe(200);
  }

  const audits = (person: Person, action: string) =>
    prisma.withTenantContext(person.tenantId, (tx) => tx.auditLog.count({ where: { action } }));

  const liveSessions = (person: Person) =>
    prisma.refreshToken.count({ where: { userId: person.userId, revokedAt: null, usedAt: null } });

  async function waitUntilBlockedBy(pid: number): Promise<void> {
    for (let attempt = 0; attempt < 150; attempt++) {
      const waiting = await prisma.$queryRaw<unknown[]>`
        SELECT 1 FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;
      if (waiting.length > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("La otra petición nunca esperó");
  }

  /** Corre `during` cuando quien cierra ya tomó a la persona y antes de que cierre nada. */
  async function raceWhileClosing(during: () => Promise<Response>, close: () => Promise<Response>) {
    const repository = app.get(AuthRepository);
    const original = repository.blockNewSessions.bind(repository);
    let racing: Promise<Response> | undefined;
    const spy = jest
      .spyOn(repository, "blockNewSessions")
      .mockImplementationOnce(async (tx, userId) => {
        await original(tx, userId);
        const [own] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        racing = during();
        await waitUntilBlockedBy(own?.pid ?? 0);
      });
    const closed = await close();
    spy.mockRestore();
    if (!racing) throw new Error("Cerrar no tomó a la persona");
    return { closed, raced: await racing };
  }

  // ── Reconocerlas ─────────────────────────────────────────────────────────

  it("cada sesión dice navegador, sistema, dirección, cuándo empezó y su último uso; renovar solo mueve lo último", async () => {
    const { cashier } = await scenario();
    const till = await signedIn(cashier);
    const phone = await signedIn(cashier, SAFARI_IPHONE);
    const before = await mine(phone);
    expect(before).toMatchObject({ browser: "Safari", os: "iPhone", deviceName: null });
    expect(before.ip).toBeTruthy();
    expect(before.lastUsedAt).toBe(before.createdAt);

    expect(await status(phone, "post", "/auth/refresh")).toBe(200);
    const sessions = await sessionsOf(till);
    expect(sessions).toHaveLength(2);
    expect(sessions.map(({ os, current }) => ({ os, current }))).toEqual(
      expect.arrayContaining([
        { os: "Windows", current: true },
        { os: "iPhone", current: false },
      ]),
    );
    const after = sessions.find(({ os }) => os === "iPhone");
    expect(after?.createdAt).toBe(before.createdAt);
    expect(Date.parse(after?.lastUsedAt ?? "")).toBeGreaterThan(Date.parse(before.lastUsedAt));
  });

  it("una sesión de antes de guardar el navegador sale sin él, y se conoce al renovarla", async () => {
    const { cashier } = await scenario();
    const till = await signedIn(cashier);
    await prisma.refreshToken.updateMany({
      where: { userId: cashier.userId },
      data: { userAgent: null, ip: null },
    });
    expect(await mine(till)).toMatchObject({ browser: null, os: null, ip: null });
    expect(await status(till, "post", "/auth/refresh")).toBe(200);
    expect(await mine(till)).toMatchObject({ browser: "Chrome", os: "Windows" });
  });

  it("si se abrió en un equipo autorizado, dice su nombre", async () => {
    const { ownerPerson } = await scenario();
    const till = await signedIn(ownerPerson);
    await till.send("post", "/auth/devices", { name: "Caja 1" });
    expect(await mine(till)).toMatchObject({ deviceName: "Caja 1" });
  });

  // ── Cerrar las propias ───────────────────────────────────────────────────

  it("cerrar una la corta en el acto, y solo a ella", async () => {
    const { cashier } = await scenario();
    const till = await signedIn(cashier);
    const phone = await signedIn(cashier, SAFARI_IPHONE);
    const { familyId } = await mine(phone);

    const closed = await till.send("delete", `/auth/sessions/${familyId}`);
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject([{ os: "Windows", current: true }]);
    await expectClosed(phone);
    await expectOpen(till);
    expect(await audits(cashier, "auth.session.closed")).toBe(1);
    // Cerrada no es bloqueada: puede volver a entrar.
    expect((await phone.signIn(cashier)).body).toHaveProperty("accessToken");
  });

  it("también corta el acceso que dio una renovación o un cambio de contraseña", async () => {
    const { cashier } = await scenario();
    const phone = await signedIn(cashier, SAFARI_IPHONE);
    expect(await status(phone, "post", "/auth/refresh")).toBe(200);
    const changed = await phone.send("post", "/auth/change-password", {
      currentPassword: PASSWORD,
      newPassword: `${PASSWORD}-nueva`,
    });
    expect(changed.status).toBe(200);
    const { familyId } = await mine(phone);
    const till = browser();
    const entered = await till.send("post", "/auth/login", {
      email: cashier.email,
      password: `${PASSWORD}-nueva`,
    });
    expect(entered.status).toBe(200);
    expect((await till.send("delete", `/auth/sessions/${familyId}`)).status).toBe(200);
    await expectClosed(phone);
  });

  it("la actual no se cierra por aquí, y la de otra persona, una ya cerrada o una inventada no existen", async () => {
    const { owner, cashier } = await scenario();
    const till = await signedIn(cashier);
    const phone = await signedIn(cashier, SAFARI_IPHONE);
    const { familyId: own } = await mine(till);
    const { familyId: other } = await mine(phone);
    const { familyId: ownersFamily } = await mine(owner);

    const current = await till.send("delete", `/auth/sessions/${own}`);
    expect(current.status).toBe(409);
    expect(current.body).toMatchObject({ code: "auth.session_is_current" });
    expect((await till.send("delete", `/auth/sessions/${other}`)).status).toBe(200);
    for (const id of [other, ownersFamily, randomUUID()]) {
      const missing = await till.send("delete", `/auth/sessions/${id}`);
      expect(missing.status).toBe(404);
      expect(missing.body).toMatchObject({ code: "auth.session_not_found" });
    }
    expect((await till.send("delete", "/auth/sessions/nada")).status).toBe(400);
    await expectOpen(till);
    await expectOpen(owner);
  });

  it("cerrar las demás deja solo la actual", async () => {
    const { owner, cashier } = await scenario();
    const till = await signedIn(cashier);
    const others = [await signedIn(cashier, SAFARI_IPHONE), await signedIn(cashier)];

    const closed = await till.send("post", "/auth/sessions/close-others");
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject([{ current: true }]);
    for (const tab of others) await expectClosed(tab);
    await expectOpen(till);
    await expectOpen(owner);
    expect(await audits(cashier, "auth.session.others_closed")).toBe(1);
  });

  it("cerrarla mientras se renueva no la deja viva", async () => {
    const { cashier } = await scenario();
    const till = await signedIn(cashier);
    const phone = await signedIn(cashier, SAFARI_IPHONE);
    const { familyId } = await mine(phone);

    const { closed, raced } = await raceWhileClosing(
      () => phone.send("post", "/auth/refresh"),
      () => till.send("delete", `/auth/sessions/${familyId}`),
    );
    expect(closed.status).toBe(200);
    expect(raced.status).toBe(401);
    await expectClosed(phone);
    expect(await liveSessions(cashier)).toBe(1);
  });

  // ── Las de su gente ──────────────────────────────────────────────────────

  it("quien administra usuarios ve las sesiones de alguien y cierra una o todas", async () => {
    const { owner, cashier } = await scenario();
    const tabs = [
      await signedIn(cashier),
      await signedIn(cashier, SAFARI_IPHONE),
      await signedIn(cashier, SAFARI_IPHONE),
    ] as const;
    const path = `/users/${cashier.userId}/sessions`;
    const seen = await owner.send("get", path);
    expect(seen.status).toBe(200);
    expect(seen.body).toHaveLength(3);
    expect(JSON.stringify(seen.body)).not.toContain("tokenHash");

    const { familyId } = await mine(tabs[0]);
    const one = await owner.send("delete", `${path}/${familyId}`);
    expect(one.status).toBe(200);
    expect(one.body).toHaveLength(2);
    await expectClosed(tabs[0]);
    await expectOpen(tabs[1]);
    expect((await owner.send("delete", `${path}/${familyId}`)).status).toBe(404);

    const all = await owner.send("delete", path);
    expect(all.status).toBe(200);
    expect(all.body).toEqual([]);
    await expectClosed(tabs[1]);
    await expectClosed(tabs[2]);
    await expectOpen(owner);
    expect(await audits(cashier, "user.session_closed")).toBe(1);
    expect(await audits(cashier, "user.sessions_closed")).toBe(1);
  });

  it("un cajero no ve ni cierra las de otros, nadie las de otro negocio, y las propias se cierran en Mi perfil", async () => {
    const { ownerPerson, owner, cashier } = await scenario();
    const till = await signedIn(cashier);
    const ownersPath = `/users/${ownerPerson.userId}/sessions`;
    expect((await till.send("get", ownersPath)).status).toBe(403);
    expect((await till.send("delete", ownersPath)).status).toBe(403);

    const stranger = await signedIn(await people.registerOwner(app, mailer));
    const cashiersPath = `/users/${cashier.userId}/sessions`;
    expect((await stranger.send("get", cashiersPath)).status).toBe(404);
    expect((await stranger.send("delete", cashiersPath)).status).toBe(404);
    // La familia de alguien más no se cierra a nombre de otra persona.
    const { familyId } = await mine(owner);
    expect((await owner.send("delete", `${cashiersPath}/${familyId}`)).status).toBe(404);

    const own = await owner.send("delete", ownersPath);
    expect(own.status).toBe(409);
    expect(own.body).toMatchObject({ code: "users.cannot_close_own_sessions" });
    await expectOpen(owner);
    await expectOpen(till);
  });

  it("suspender cierra sus sesiones, y al reactivarlo ninguna revive", async () => {
    const { owner, cashier } = await scenario();
    const till = await signedIn(cashier);
    // La época se mide en segundos: el token tiene que ser de uno anterior.
    expect((await owner.send("post", `/users/${cashier.userId}/suspend`)).status).toBe(200);
    expect(await liveSessions(cashier)).toBe(0);
    expect(await status(till, "get", "/me")).toBe(401);

    expect((await owner.send("post", `/users/${cashier.userId}/reactivate`)).status).toBe(200);
    expect(await status(till, "post", "/auth/refresh")).toBe(401);
    expect((await till.signIn(cashier)).body).toHaveProperty("accessToken");
  });

  it("entrar o renovar mientras lo suspenden no deja una sesión abierta", async () => {
    const { owner, cashier } = await scenario();
    const suspend = () => owner.send("post", `/users/${cashier.userId}/suspend`);
    const till = await signedIn(cashier);
    const renewing = await raceWhileClosing(() => till.send("post", "/auth/refresh"), suspend);
    expect(renewing.closed.status).toBe(200);
    expect(renewing.raced.status).toBe(403);
    expect(await liveSessions(cashier)).toBe(0);

    expect((await owner.send("post", `/users/${cashier.userId}/reactivate`)).status).toBe(200);
    const entering = await raceWhileClosing(
      () => till.send("post", "/auth/login", { email: cashier.email, password: PASSWORD }),
      suspend,
    );
    expect(entering.closed.status).toBe(200);
    expect(entering.raced.status).toBe(403);
    expect(await liveSessions(cashier)).toBe(0);
  });
});
