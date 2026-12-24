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
import { DeviceGateService } from "../../src/modules/auth/trusted-devices/device-gate.service";
import { EntitlementsService } from "../../src/modules/billing/entitlements.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { extractTokenFromLink } from "./support/extract-token-from-link";
import { SoftwarePasskey } from "./support/software-authenticator";
import { startTestApp } from "./support/start-test-app";

const PASSWORD = "twelve-characters";
const CHROME_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const SAFARI_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

interface Person {
  tenantId: string;
  userId: string;
  email: string;
}

interface DeviceRow {
  id: string;
  name: string;
  browser: string | null;
  os: string | null;
  authorizedBy: string | null;
  lastUsedBy: string | null;
  current: boolean;
  /** `null`: todos. */
  users: { id: string; name: string }[] | null;
}

interface DeviceList {
  devices: DeviceRow[];
  requests: {
    id: string;
    code: string;
    browser: string | null;
    requestedById: string | null;
    requestedBy: string | null;
  }[];
}

type Method = "get" | "post" | "patch" | "delete";

/** Un navegador: guarda sus cookies y su sesión, como lo haría Chrome en una caja. */
class Browser {
  readonly cookies = new Map<string, string>();
  accessToken: string | undefined;

  constructor(
    private readonly app: INestApplication<App>,
    private readonly userAgent = CHROME_WINDOWS,
  ) {}

  async send(method: Method, path: string, body?: object): Promise<request.Response> {
    const call = request(this.app.getHttpServer())[method](path).set("User-Agent", this.userAgent);
    if (this.accessToken) call.set("Authorization", `Bearer ${this.accessToken}`);
    if (this.cookies.size > 0) {
      call.set("Cookie", [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    }
    const response = await (body ? call.send(body) : call);
    for (const line of (response.headers["set-cookie"] as unknown as string[] | undefined) ?? []) {
      const [pair = ""] = line.split(";");
      const [name = "", value = ""] = pair.split("=");
      if (value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const { accessToken } = response.body as { accessToken?: string };
    if (accessToken) this.accessToken = accessToken;
    return response;
  }

  /** La contraseña y nada más: lo que siga lo decide quien llama. */
  async signIn(person: Person): Promise<request.Response> {
    this.accessToken = undefined;
    const response = await this.send("post", "/auth/login", {
      email: person.email,
      password: PASSWORD,
    });
    expect(response.status).toBe(200);
    return response;
  }

  async signOut(): Promise<void> {
    expect((await this.send("post", "/auth/logout")).status).toBe(204);
    this.accessToken = undefined;
  }

  deviceCookie(person: Person): string | undefined {
    return this.cookies.get(`sp_device_${person.tenantId}`);
  }

  setDeviceCookie(person: Person, value: string): void {
    this.cookies.set(`sp_device_${person.tenantId}`, value);
  }
}

/**
 * F10-PASSKEY-05 — «Solo desde equipos autorizados»: la persona entra solo desde
 * los navegadores que su administrador aprobó, y la autorización es del equipo,
 * no de quien lo usa. Contra Postgres y Redis reales.
 */
describe("Equipos autorizados (e2e)", () => {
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

  const linkFor = (email: string) =>
    extractTokenFromLink(mailer.sent.find((mail) => mail.to === email)?.vars.link);

  async function registerOwner(): Promise<Person> {
    const email = `owner-${randomUUID()}@example.com`;
    const { body } = await request(app.getHttpServer())
      .post("/auth/register-tenant")
      .send({ email, password: PASSWORD, firstName: "Ana", lastName: "Pérez", locale: "es" })
      .expect(201);
    await request(app.getHttpServer())
      .post("/auth/verify-email")
      .send({ token: linkFor(email) })
      .expect(200);
    return { ...(body as { tenantId: string; userId: string }), email };
  }

  async function roleId(owner: Browser, systemKey: string): Promise<string> {
    const { body } = await owner.send("get", "/roles");
    const role = (body as { id: string; systemKey: string | null }[]).find(
      (candidate) => candidate.systemKey === systemKey,
    );
    if (!role) throw new Error(`Falta el rol ${systemKey}`);
    return role.id;
  }

  async function invite(
    owner: Browser,
    ownerPerson: Person,
    extra: { trustedDeviceRequired?: boolean; roleKey?: string } = {},
  ): Promise<Person> {
    const { roleKey = "seller", ...rule } = extra;
    const email = `cashier-${randomUUID()}@example.com`;
    const created = await owner.send("post", "/users", {
      email,
      firstName: "Luis",
      lastName: "Gómez",
      roleIds: [await roleId(owner, roleKey)],
      ...rule,
    });
    expect(created.status).toBe(201);
    await request(app.getHttpServer())
      .post("/auth/reset-password")
      .send({ token: linkFor(email), password: PASSWORD })
      .expect(204);
    return {
      tenantId: ownerPerson.tenantId,
      userId: (created.body as { id: string }).id,
      email,
    };
  }

  const setRule = (owner: Browser, person: Person, trustedDeviceRequired: boolean) =>
    owner.send("patch", `/users/${person.userId}`, { trustedDeviceRequired });

  async function devicesOf(owner: Browser): Promise<DeviceList> {
    const response = await owner.send("get", "/auth/devices");
    expect(response.status).toBe(200);
    return response.body as DeviceList;
  }

  /** Dueña con sesión en su propia computadora y un cajero limitado a equipos autorizados. */
  async function scenario() {
    const ownerPerson = await registerOwner();
    const owner = browser();
    await owner.signIn(ownerPerson);
    const cashier = await invite(owner, ownerPerson, { trustedDeviceRequired: true });
    return { ownerPerson, owner, cashier };
  }

  /** Una caja ya autorizada: el cajero la pidió y la dueña la aprobó. */
  async function approvedTill(owner: Browser, cashier: Person, name = "Caja 1") {
    const till = browser();
    const { body } = await till.signIn(cashier);
    const { requests } = await devicesOf(owner);
    const pending = requests.find(
      (candidate) => candidate.code === (body as { code: string }).code,
    );
    if (!pending) throw new Error("La solicitud no le llegó a la dueña");
    const approved = await owner.send("post", `/auth/devices/${pending.id}/approve`, { name });
    expect(approved.status).toBe(200);
    return { till, deviceId: pending.id };
  }

  const updateDevice = (person: Person, id: string, data: Record<string, unknown>) =>
    prisma.withTenantContext(person.tenantId, (tx) =>
      tx.trustedDevice.update({ where: { id }, data }),
    );

  /** Pasa el margen de 30 segundos en que un secreto recién cambiado no se vuelve a cambiar. */
  const settle = (person: Person, id: string) =>
    updateDevice(person, id, { rotatedAt: new Date(Date.now() - 60_000) });

  const liveSessions = (person: Person) =>
    prisma.refreshToken.count({ where: { userId: person.userId, revokedAt: null, usedAt: null } });

  const audits = (person: Person, action: string) =>
    prisma.withTenantContext(person.tenantId, (tx) => tx.auditLog.count({ where: { action } }));

  async function setPlan(person: Person, code: string, status = "trialing") {
    await prisma.withTenantContext(person.tenantId, async (tx) => {
      const plan = await tx.plan.findUniqueOrThrow({ where: { code } });
      await tx.tenantSubscription.update({
        where: { tenantId: person.tenantId },
        data: { planId: plan.id, status, canceledAt: status === "canceled" ? new Date() : null },
      });
    });
    await app.get(EntitlementsService).invalidate(person.tenantId);
  }

  async function waitUntilBlockedBy(pid: number): Promise<void> {
    for (let attempt = 0; attempt < 150; attempt++) {
      const waiting = await prisma.$queryRaw<unknown[]>`
        SELECT 1 FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;
      if (waiting.length > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("La otra petición nunca esperó");
  }

  const isIn = (response: request.Response) => "accessToken" in (response.body as object);

  // ── Entrar ───────────────────────────────────────────────────────────────

  it("a quien no se lo limitan, entrar responde igual que siempre y sin cookie de equipo", async () => {
    const ownerPerson = await registerOwner();
    const owner = browser();
    const response = await owner.signIn(ownerPerson);
    expect(Object.keys(response.body as object).sort()).toEqual([
      "accessToken",
      "expiresIn",
      "user",
    ]);
    expect([...owner.cookies.keys()]).toEqual(["sp_refresh"]);
    expect(await devicesOf(owner)).toEqual({ devices: [], requests: [] });
  });

  it("desde un equipo sin autorizar no entra: recibe un código, y entra cuando la dueña lo aprueba", async () => {
    const { ownerPerson, owner, cashier } = await scenario();
    const till = browser();

    const refused = await till.signIn(cashier);
    expect(refused.body).toEqual({
      deviceApprovalRequired: true,
      code: expect.stringMatching(/^\d{4}$/),
    });
    expect(till.cookies.has("sp_refresh")).toBe(false);
    expect(await liveSessions(cashier)).toBe(0);
    // Volver a intentar no abre otra solicitud: el código es el mismo.
    expect((await till.signIn(cashier)).body).toEqual(refused.body);

    const { devices, requests } = await devicesOf(owner);
    expect(devices).toEqual([]);
    expect(requests).toEqual([
      expect.objectContaining({
        code: (refused.body as { code: string }).code,
        browser: "Chrome",
        os: "Windows",
        requestedBy: "Luis Gómez",
      }),
    ]);

    const approved = await owner.send("post", `/auth/devices/${requests[0]?.id}/approve`, {
      name: "Caja 1",
    });
    expect(approved.status).toBe(200);
    expect(isIn(await till.signIn(cashier))).toBe(true);
    expect((await till.send("post", "/auth/refresh")).status).toBe(200);

    const after = await devicesOf(owner);
    expect(after.requests).toEqual([]);
    expect(after.devices).toEqual([
      expect.objectContaining({
        name: "Caja 1",
        authorizedBy: "Ana Pérez",
        lastUsedBy: "Luis Gómez",
        current: false,
      }),
    ]);
    expect(await audits(ownerPerson, "auth.login.device_not_authorized")).toBe(2);
    expect(await audits(ownerPerson, "device.authorized")).toBe(1);
  });

  it("en la misma máquina: la dueña la autoriza desde su sesión, sale, y entran sus cajeros; salir no la desautoriza", async () => {
    const { ownerPerson, owner, cashier } = await scenario();
    const other = await invite(owner, ownerPerson, { trustedDeviceRequired: true });
    const till = browser();

    await till.signIn(ownerPerson);
    const authorized = await till.send("post", "/auth/devices", { name: "Caja 1" });
    expect(authorized.status).toBe(201);
    expect(authorized.body).toMatchObject({ devices: [{ name: "Caja 1", current: true }] });
    // Ya está: no se autoriza dos veces.
    expect((await till.send("post", "/auth/devices", { name: "Otra" })).status).toBe(409);
    await till.signOut();

    for (const person of [cashier, other, ownerPerson, cashier]) {
      expect(isIn(await till.signIn(person))).toBe(true);
      expect((await till.send("post", "/auth/refresh")).status).toBe(200);
      await till.signOut();
    }
    // Otro navegador del mismo cajero sigue sin permiso.
    expect((await browser(SAFARI_IPHONE).signIn(cashier)).body).toMatchObject({
      deviceApprovalRequired: true,
    });
  });

  it("limitar a alguien cierra en el acto sus sesiones en equipos sin autorizar y conserva la del autorizado", async () => {
    const ownerPerson = await registerOwner();
    const owner = browser();
    await owner.signIn(ownerPerson);
    const cashier = await invite(owner, ownerPerson);
    const till = browser();
    await till.signIn(ownerPerson);
    await till.send("post", "/auth/devices", { name: "Caja 1" });
    await till.signOut();
    await till.signIn(cashier);
    const phone = browser(SAFARI_IPHONE);
    await phone.signIn(cashier);

    const updated = await setRule(owner, cashier, true);
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ trustedDeviceRequired: true });

    expect((await phone.send("post", "/auth/refresh")).status).toBe(401);
    expect((await till.send("post", "/auth/refresh")).status).toBe(200);
    // Al quitársela, vuelve a entrar desde donde sea.
    await setRule(owner, cashier, false);
    expect(isIn(await phone.signIn(cashier))).toBe(true);
  });

  it("una sesión que se lleva a otro equipo no se renueva ahí", async () => {
    const { owner, cashier } = await scenario();
    const { till } = await approvedTill(owner, cashier);
    await till.signIn(cashier);
    const elsewhere = browser();
    elsewhere.cookies.set("sp_refresh", till.cookies.get("sp_refresh") ?? "");

    const refused = await elsewhere.send("post", "/auth/refresh");
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: "auth.device_not_authorized" });
    expect(elsewhere.cookies.has("sp_refresh")).toBe(false);
    expect(await liveSessions(cashier)).toBe(0);
    expect(await audits(cashier, "auth.refresh.device_not_authorized")).toBe(1);
  });

  it("un token de antes de limitarlo no se renueva cambiando la contraseña", async () => {
    const ownerPerson = await registerOwner();
    const owner = browser();
    await owner.signIn(ownerPerson);
    const cashier = await invite(owner, ownerPerson);
    const phone = browser(SAFARI_IPHONE);
    await phone.signIn(cashier);
    // Por la base, sin cortar la época: el token que se emitió en ese mismo segundo.
    await prisma.withTenantContext(cashier.tenantId, (tx) =>
      tx.user.update({ where: { id: cashier.userId }, data: { trustedDeviceRequired: true } }),
    );
    const refused = await phone.send("post", "/auth/change-password", {
      currentPassword: PASSWORD,
      newPassword: "otra-contraseña-larga",
    });
    expect(refused.status).toBe(401);
    expect(refused.body).toMatchObject({ code: "auth.token_stale" });
  });

  // ── Quitar ───────────────────────────────────────────────────────────────

  it("quitar un equipo corta en el acto lo que estaba abierto ahí, y hay que pedirlo otra vez", async () => {
    const { owner, cashier } = await scenario();
    const { till, deviceId } = await approvedTill(owner, cashier);
    await till.signIn(cashier);
    // La época se mide en segundos: el token tiene que ser de uno anterior.
    await new Promise((resolve) => setTimeout(resolve, 1100));

    const removed = await owner.send("delete", `/auth/devices/${deviceId}`);
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ devices: [], requests: [] });

    expect((await till.send("get", "/me")).status).toBe(401);
    expect((await till.send("post", "/auth/refresh")).status).toBe(401);
    expect((await till.signIn(cashier)).body).toMatchObject({ deviceApprovalRequired: true });
    expect((await owner.send("delete", `/auth/devices/${deviceId}`)).status).toBe(404);
    expect(await audits(cashier, "device.removed")).toBe(1);
  });

  it("quien quita el equipo en el que está sigue adentro; las demás sesiones de ahí se cierran", async () => {
    const { ownerPerson, cashier } = await scenario();
    const till = browser();
    await till.signIn(ownerPerson);
    const { body } = await till.send("post", "/auth/devices", { name: "Caja 1" });
    const deviceId = (body as DeviceList).devices[0]?.id;
    const ownerCookie = till.cookies.get("sp_refresh") ?? "";
    // El cajero entró ahí sin que la dueña cerrara sesión.
    await till.signIn(cashier);
    till.cookies.set("sp_refresh", ownerCookie);
    expect((await till.send("post", "/auth/refresh")).status).toBe(200);

    expect((await till.send("delete", `/auth/devices/${deviceId}`)).status).toBe(200);
    expect(await liveSessions(cashier)).toBe(0);
    expect((await till.send("post", "/auth/refresh")).status).toBe(200);
  });

  it("entrar mientras quitan el equipo no deja una sesión abierta", async () => {
    const { owner, cashier } = await scenario();
    const { till, deviceId } = await approvedTill(owner, cashier);
    const gate = app.get(DeviceGateService);
    const original = gate.closeSessions.bind(gate);
    let racing: Promise<request.Response> | undefined;
    const spy = jest.spyOn(gate, "closeSessions").mockImplementationOnce(async (tx, ...rest) => {
      const [own] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      racing = till.signIn(cashier);
      await waitUntilBlockedBy(own?.pid ?? 0);
      return original(tx, ...rest);
    });
    expect((await owner.send("delete", `/auth/devices/${deviceId}`)).status).toBe(200);
    spy.mockRestore();

    expect((await racing)?.body).toMatchObject({ deviceApprovalRequired: true });
    expect(await liveSessions(cashier)).toBe(0);
  });

  it("entrar mientras lo limitan tampoco", async () => {
    const ownerPerson = await registerOwner();
    const owner = browser();
    await owner.signIn(ownerPerson);
    const cashier = await invite(owner, ownerPerson);
    const phone = browser(SAFARI_IPHONE);
    const repository = app.get(AuthRepository);
    const original = repository.lockPasskeys.bind(repository);
    let racing: Promise<request.Response> | undefined;
    const spy = jest
      .spyOn(repository, "lockPasskeys")
      .mockImplementationOnce(async (tx, userId) => {
        const locked = await original(tx, userId);
        const [own] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        racing = phone.signIn(cashier);
        await waitUntilBlockedBy(own?.pid ?? 0);
        return locked;
      });
    expect((await setRule(owner, cashier, true)).status).toBe(200);
    spy.mockRestore();

    expect((await racing)?.body).toMatchObject({ deviceApprovalRequired: true });
    expect(await liveSessions(cashier)).toBe(0);
  });

  // ── Solo estas personas ──────────────────────────────────────────────────

  const limit = (owner: Browser, deviceId: string, people: Person[] | null) =>
    owner.send("patch", `/auth/devices/${deviceId}`, {
      userIds: people?.map(({ userId }) => userId) ?? null,
    });

  it("un equipo aprobado para una persona no deja entrar a otra, aunque sepa su contraseña", async () => {
    const { ownerPerson, owner, cashier } = await scenario();
    const other = await invite(owner, ownerPerson, { trustedDeviceRequired: true });
    const phone = browser(SAFARI_IPHONE);
    const { code } = (await phone.signIn(cashier)).body as { code: string };
    const pending = (await devicesOf(owner)).requests.find((item) => item.code === code);
    expect(pending).toMatchObject({ requestedById: cashier.userId });
    const approved = await owner.send("post", `/auth/devices/${pending?.id}/approve`, {
      name: "Celular de Luis",
      userIds: [cashier.userId],
    });
    expect(approved.status).toBe(200);
    expect((approved.body as DeviceList).devices).toMatchObject([
      { name: "Celular de Luis", users: [{ id: cashier.userId, name: "Luis Gómez" }] },
    ]);
    expect(isIn(await phone.signIn(cashier))).toBe(true);
    await phone.signOut();
    const cookie = phone.deviceCookie(cashier);

    const refused = await phone.send("post", "/auth/login", {
      email: other.email,
      password: PASSWORD,
    });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: "auth.device_not_for_user" });
    expect(await liveSessions(other)).toBe(0);
    expect(await audits(other, "auth.login.device_not_for_user")).toBe(1);
    // No pide permiso para un equipo que ya está decidido, ni le quita la credencial.
    expect((await devicesOf(owner)).requests).toEqual([]);
    expect(phone.deviceCookie(cashier)).toBe(cookie);
    expect(isIn(await phone.signIn(cashier))).toBe(true);
  });

  it("la lista vale también para quien no está limitado a equipos autorizados, pero no para quien administra usuarios", async () => {
    const { ownerPerson, owner, cashier } = await scenario();
    const free = await invite(owner, ownerPerson);
    const { till, deviceId } = await approvedTill(owner, cashier);
    expect((await limit(owner, deviceId, [cashier])).status).toBe(200);

    const refused = await till.send("post", "/auth/login", {
      email: free.email,
      password: PASSWORD,
    });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: "auth.device_not_for_user" });
    // En otro navegador entra igual: para impedirlo hay que limitarlo a él.
    expect(isIn(await browser().signIn(free))).toBe(true);
    expect(isIn(await till.signIn(ownerPerson))).toBe(true);
  });

  it("limitar un equipo cierra en el acto las sesiones de los demás en él, y solo ahí", async () => {
    const { ownerPerson, owner, cashier } = await scenario();
    const other = await invite(owner, ownerPerson);
    const { till, deviceId } = await approvedTill(owner, cashier);
    const otherTab = browser();
    otherTab.setDeviceCookie(cashier, till.deviceCookie(cashier) ?? "");
    await otherTab.signIn(other);
    const elsewhere = browser(SAFARI_IPHONE);
    await elsewhere.signIn(other);
    till.setDeviceCookie(cashier, otherTab.deviceCookie(cashier) ?? "");
    await till.signIn(cashier);
    // La época se mide en segundos: el token tiene que ser de uno anterior.
    await new Promise((resolve) => setTimeout(resolve, 1100));

    const limited = await limit(owner, deviceId, [cashier]);
    expect(limited.status).toBe(200);
    expect((limited.body as DeviceList).devices[0]?.users).toEqual([
      { id: cashier.userId, name: "Luis Gómez" },
    ]);
    expect((await otherTab.send("get", "/me")).status).toBe(401);
    expect((await otherTab.send("post", "/auth/refresh")).status).toBe(401);
    expect((await elsewhere.send("post", "/auth/refresh")).status).toBe(200);
    expect((await till.send("get", "/me")).status).toBe(200);
    expect(await audits(cashier, "device.users_changed")).toBe(1);

    // Y de vuelta: para todos otra vez.
    const opened = await limit(owner, deviceId, null);
    expect((opened.body as DeviceList).devices[0]?.users).toBeNull();
    expect(isIn(await till.signIn(other))).toBe(true);
  });

  it("una sesión que ya estaba en ese navegador antes de autorizarlo tampoco se renueva", async () => {
    const { ownerPerson, owner, cashier } = await scenario();
    const free = await invite(owner, ownerPerson);
    const tab = browser();
    await tab.signIn(free);
    const refreshToken = tab.cookies.get("sp_refresh") ?? "";
    const { till, deviceId } = await approvedTill(owner, cashier);
    await limit(owner, deviceId, [cashier]);

    till.cookies.set("sp_refresh", refreshToken);
    const refused = await till.send("post", "/auth/refresh");
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: "auth.device_not_for_user" });
    expect(await liveSessions(free)).toBe(0);
    expect(await audits(free, "auth.refresh.device_not_for_user")).toBe(1);
  });

  it("entrar mientras limitan el equipo no deja una sesión abierta", async () => {
    const { ownerPerson, owner, cashier } = await scenario();
    const free = await invite(owner, ownerPerson);
    const { till, deviceId } = await approvedTill(owner, cashier);
    const gate = app.get(DeviceGateService);
    const original = gate.closeSessions.bind(gate);
    let racing: Promise<request.Response> | undefined;
    const spy = jest.spyOn(gate, "closeSessions").mockImplementationOnce(async (tx, ...rest) => {
      const [own] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      racing = till.send("post", "/auth/login", { email: free.email, password: PASSWORD });
      await waitUntilBlockedBy(own?.pid ?? 0);
      return original(tx, ...rest);
    });
    expect((await limit(owner, deviceId, [cashier])).status).toBe(200);
    spy.mockRestore();

    expect((await racing)?.status).toBe(403);
    expect(await liveSessions(free)).toBe(0);
  });

  it("autorizar el propio equipo solo para algunos no deja fuera a quien lo autoriza", async () => {
    const { ownerPerson, owner, cashier } = await scenario();
    const other = await invite(owner, ownerPerson);
    const till = browser();
    await till.signIn(ownerPerson);
    const authorized = await till.send("post", "/auth/devices", {
      name: "Caja 1",
      userIds: [cashier.userId],
    });
    expect(authorized.status).toBe(201);
    expect((await till.send("post", "/auth/refresh")).status).toBe(200);
    await till.signOut();
    expect(isIn(await till.signIn(cashier))).toBe(true);
    await till.signOut();
    expect(
      (await till.send("post", "/auth/login", { email: other.email, password: PASSWORD })).status,
    ).toBe(403);
  });

  it("la lista lleva al menos una persona, del mismo negocio, y cambiar el nombre no la toca", async () => {
    const { owner, cashier } = await scenario();
    const { deviceId } = await approvedTill(owner, cashier);
    const stranger = await registerOwner();
    expect((await limit(owner, deviceId, [])).status).toBe(400);
    expect((await limit(owner, deviceId, [stranger])).status).toBe(404);
    expect((await owner.send("patch", `/auth/devices/${deviceId}`, {})).status).toBe(400);
    expect((await devicesOf(owner)).devices[0]?.users).toBeNull();

    // Repetida cuenta una vez, y las dos cosas viajan juntas.
    const both = await owner.send("patch", `/auth/devices/${deviceId}`, {
      name: "Mostrador",
      userIds: [cashier.userId, cashier.userId],
    });
    expect((both.body as DeviceList).devices).toMatchObject([
      { name: "Mostrador", users: [{ id: cashier.userId }] },
    ]);
    const renamed = await owner.send("patch", `/auth/devices/${deviceId}`, { name: "Caja 2" });
    expect((renamed.body as DeviceList).devices).toMatchObject([
      { name: "Caja 2", users: [{ id: cashier.userId }] },
    ]);
    expect(await audits(cashier, "device.users_changed")).toBe(1);
    expect(await audits(cashier, "device.renamed")).toBe(2);
  });

  // ── Copias ───────────────────────────────────────────────────────────────

  it("una credencial ya reemplazada delata una copia: se quita el equipo, se cierran sus sesiones y se avisa", async () => {
    const { ownerPerson, owner, cashier } = await scenario();
    const { till, deviceId } = await approvedTill(owner, cashier);
    await settle(cashier, deviceId);
    const copied = till.deviceCookie(cashier) ?? "";
    // La caja entra (la credencial cambia) y la nueva se usa al renovar.
    await till.signIn(cashier);
    expect(till.deviceCookie(cashier)).not.toBe(copied);
    await settle(cashier, deviceId);
    expect((await till.send("post", "/auth/refresh")).status).toBe(200);

    const thief = browser(SAFARI_IPHONE);
    thief.setDeviceCookie(cashier, copied);
    expect((await thief.signIn(cashier)).body).toMatchObject({ deviceApprovalRequired: true });

    expect((await devicesOf(owner)).devices).toEqual([]);
    expect((await till.send("post", "/auth/refresh")).status).toBe(401);
    expect(await audits(cashier, "device.copy_detected")).toBe(1);
    const notices = mailer.sent.filter(
      (mail) => mail.template === "device-copied" && mail.vars.deviceName === "Caja 1",
    );
    expect(notices.map((mail) => mail.to)).toEqual([ownerPerson.email]);
  });

  it("también al renovar: el que se quedó con la credencial vieja la presenta y se cierra todo", async () => {
    const { owner, cashier } = await scenario();
    const { till, deviceId } = await approvedTill(owner, cashier);
    await till.signIn(cashier);
    const copied = till.deviceCookie(cashier) ?? "";
    // El ladrón entra con la copia: la credencial cambia, y él usa la nueva.
    await settle(cashier, deviceId);
    const thief = browser(SAFARI_IPHONE);
    thief.setDeviceCookie(cashier, copied);
    expect(isIn(await thief.signIn(cashier))).toBe(true);
    await settle(cashier, deviceId);
    expect((await thief.send("post", "/auth/refresh")).status).toBe(200);

    // La caja de verdad presenta la suya, que ya no vale.
    const refused = await till.send("post", "/auth/refresh");
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: "auth.device_not_authorized" });
    expect((await thief.send("post", "/auth/refresh")).status).toBe(401);
    expect((await devicesOf(owner)).devices).toEqual([]);
    expect(await liveSessions(cashier)).toBe(0);
  });

  it("la sesión que presenta una copia se cierra aunque se haya abierto sin el equipo", async () => {
    const { owner, ownerPerson, cashier } = await scenario();
    const { till, deviceId } = await approvedTill(owner, cashier);
    const old = till.deviceCookie(cashier) ?? "";
    for (let entry = 0; entry < 2; entry += 1) {
      await settle(cashier, deviceId);
      await till.signIn(cashier);
    }
    const elsewhere = browser(SAFARI_IPHONE);
    expect(isIn(await elsewhere.signIn(ownerPerson))).toBe(true);
    elsewhere.setDeviceCookie(cashier, old);

    expect((await elsewhere.send("post", "/auth/refresh")).status).toBe(403);
    expect(await liveSessions(ownerPerson)).toBe(1);
    // La dueña, desde el equipo donde ya estaba, sigue adentro.
    expect((await owner.send("post", "/auth/refresh")).status).toBe(200);
  });

  it("una respuesta perdida no deja fuera a la caja: la credencial anterior vale hasta que se usa la nueva", async () => {
    const { owner, cashier } = await scenario();
    const { till, deviceId } = await approvedTill(owner, cashier);
    await settle(cashier, deviceId);
    const before = till.deviceCookie(cashier) ?? "";
    await till.signIn(cashier);
    expect(till.deviceCookie(cashier)).not.toBe(before);

    // Nunca le llegó la respuesta: el navegador sigue con la anterior.
    for (let attempt = 0; attempt < 3; attempt++) {
      till.setDeviceCookie(cashier, before);
      expect(isIn(await till.signIn(cashier))).toBe(true);
      await settle(cashier, deviceId);
    }
    expect((await devicesOf(owner)).devices).toHaveLength(1);
  });

  it("dos pestañas que entran a la vez con la misma credencial no se invalidan", async () => {
    const { owner, cashier } = await scenario();
    const { till, deviceId } = await approvedTill(owner, cashier);
    await settle(cashier, deviceId);
    const second = browser();
    second.setDeviceCookie(cashier, till.deviceCookie(cashier) ?? "");
    const [one, two] = await Promise.all([till.signIn(cashier), second.signIn(cashier)]);
    expect(isIn(one) && isIn(two)).toBe(true);

    // Solo una recibió la credencial nueva, y es la que se queda el navegador.
    const issued = [one, two].flatMap((response) =>
      ((response.headers["set-cookie"] as unknown as string[]) ?? []).filter((line) =>
        line.startsWith("sp_device_"),
      ),
    );
    expect(issued).toHaveLength(1);
    const value = issued[0]?.split(";")[0]?.split("=")[1] ?? "";
    till.setDeviceCookie(cashier, value);
    await settle(cashier, deviceId);
    expect(isIn(await till.signIn(cashier))).toBe(true);
  });

  // ── Con passkey ──────────────────────────────────────────────────────────

  async function withPasskey(owner: Browser, cashier: Person) {
    const { till, deviceId } = await approvedTill(owner, cashier);
    await till.signIn(cashier);
    const start = await till.send("post", "/auth/passkeys/options", { currentPassword: PASSWORD });
    const { challengeToken, options } = start.body as {
      challengeToken: string;
      options: PublicKeyCredentialCreationOptionsJSON;
    };
    const passkey = new SoftwarePasskey();
    const created = await till.send("post", "/auth/passkeys", {
      challengeToken,
      name: "Mi celular",
      response: passkey.register(options),
    });
    expect(created.status).toBe(201);
    const { recoveryCodes } = created.body as { recoveryCodes: string[] };
    return { till, deviceId, passkey, recoveryCodes };
  }

  it("el equipo se revisa antes que la passkey, y después de aprobarlo se pide la passkey", async () => {
    const { owner, cashier } = await scenario();
    const { till, passkey } = await withPasskey(owner, cashier);

    // En un equipo sin permiso no se le pide la passkey.
    const elsewhere = await browser(SAFARI_IPHONE).signIn(cashier);
    expect(Object.keys(elsewhere.body as object).sort()).toEqual([
      "code",
      "deviceApprovalRequired",
    ]);

    const step = (await till.signIn(cashier)).body as {
      passkeyRequired: true;
      challengeToken: string;
      options: PublicKeyCredentialRequestOptionsJSON;
    };
    expect(step.passkeyRequired).toBe(true);
    const entered = await till.send("post", "/auth/login/passkey", {
      challengeToken: step.challengeToken,
      response: passkey.authenticate(step.options),
    });
    expect(entered.status).toBe(200);
    expect((await till.send("post", "/auth/refresh")).status).toBe(200);
  });

  it("si quitan el equipo entre los dos pasos no entra, y el código de respaldo no se gasta", async () => {
    const { owner, cashier } = await scenario();
    const { till, deviceId, recoveryCodes } = await withPasskey(owner, cashier);
    const { challengeToken } = (await till.signIn(cashier)).body as { challengeToken: string };
    await owner.send("delete", `/auth/devices/${deviceId}`);

    const refused = await till.send("post", "/auth/login/recovery-code", {
      challengeToken,
      code: recoveryCodes[0],
    });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: "auth.device_not_authorized" });
    const unused = await prisma.withTenantContext(cashier.tenantId, (tx) =>
      tx.userRecoveryCode.count({ where: { userId: cashier.userId, usedAt: null } }),
    );
    expect(unused).toBe(10);
  });

  it("agregar o quitar una passkey no alarga el acceso desde un equipo sin autorizar", async () => {
    const { owner, cashier } = await scenario();
    const { till, passkey } = await withPasskey(owner, cashier);
    const step = (await till.signIn(cashier)).body as {
      challengeToken: string;
      options: PublicKeyCredentialRequestOptionsJSON;
    };
    await till.send("post", "/auth/login/passkey", {
      challengeToken: step.challengeToken,
      response: passkey.authenticate(step.options),
    });

    // Se lleva el acceso vigente a otra computadora: vale lo que le quede, y nada más.
    const elsewhere = browser(SAFARI_IPHONE);
    elsewhere.accessToken = till.accessToken;
    const stored = () =>
      prisma.withTenantContext(cashier.tenantId, (tx) =>
        tx.userPasskey.findMany({ where: { userId: cashier.userId } }),
      );
    const [first] = await stored();
    const removed = await elsewhere.send("post", `/auth/passkeys/${first?.id}/remove`, {
      currentPassword: PASSWORD,
    });
    expect(removed.status).toBe(401);
    expect(removed.body).toMatchObject({ code: "auth.token_stale" });

    const start = (
      await elsewhere.send("post", "/auth/passkeys/options", { currentPassword: PASSWORD })
    ).body as { challengeToken: string; options: PublicKeyCredentialCreationOptionsJSON };
    const added = await elsewhere.send("post", "/auth/passkeys", {
      challengeToken: start.challengeToken,
      name: "De otra persona",
      response: new SoftwarePasskey().register(start.options),
    });
    expect(added.status).toBe(401);
    expect(added.body).toMatchObject({ code: "auth.token_stale" });
    expect((await stored()).map(({ id }) => id)).toEqual([first?.id]);

    // En la caja autorizada, sí.
    const fromTill = await till.send("post", `/auth/passkeys/${first?.id}/remove`, {
      currentPassword: PASSWORD,
    });
    expect(fromTill.status).toBe(200);
  });

  // ── Quién decide ─────────────────────────────────────────────────────────

  it("no se limita a quien administra usuarios, y al ascender a alguien se le quita el límite", async () => {
    const { ownerPerson, owner, cashier } = await scenario();
    const refused = await setRule(owner, ownerPerson, true);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "users.device_rule_not_for_admins" });

    const admin = await roleId(owner, "admin");
    const both = await owner.send("patch", `/users/${cashier.userId}`, {
      roleIds: [admin],
      trustedDeviceRequired: true,
    });
    expect(both.status).toBe(409);

    const promoted = await owner.send("patch", `/users/${cashier.userId}`, { roleIds: [admin] });
    expect(promoted.body).toMatchObject({ trustedDeviceRequired: false });
    expect(isIn(await browser().signIn(cashier))).toBe(true);
  });

  it("si el permiso le llega por su rol, el límite deja de aplicarle: siempre hay quien apruebe", async () => {
    const { cashier } = await scenario();
    await prisma.withTenantContext(cashier.tenantId, async (tx) => {
      const permission = await tx.permission.findUniqueOrThrow({ where: { code: "users:manage" } });
      const { roleId: role } = await tx.userRole.findFirstOrThrow({
        where: { userId: cashier.userId },
      });
      await tx.rolePermission.create({ data: { roleId: role, permissionId: permission.id } });
    });
    expect(isIn(await browser().signIn(cashier))).toBe(true);
  });

  it("el cajero no ve ni autoriza equipos, y los de otro negocio no existen para nadie más", async () => {
    const { owner, cashier } = await scenario();
    const { till, deviceId } = await approvedTill(owner, cashier);
    await till.signIn(cashier);
    expect((await till.send("get", "/auth/devices")).status).toBe(403);
    expect((await till.send("post", "/auth/devices", { name: "Mía" })).status).toBe(403);
    expect((await till.send("delete", `/auth/devices/${deviceId}`)).status).toBe(403);

    const stranger = browser();
    await stranger.signIn(await registerOwner());
    expect(await devicesOf(stranger)).toEqual({ devices: [], requests: [] });
    expect((await stranger.send("delete", `/auth/devices/${deviceId}`)).status).toBe(404);
    expect(
      (await stranger.send("patch", `/auth/devices/${deviceId}`, { name: "Robada" })).status,
    ).toBe(404);
    expect((await devicesOf(owner)).devices).toHaveLength(1);
  });

  it("un navegador que usan dos negocios guarda la autorización de cada uno", async () => {
    const first = await scenario();
    const second = await scenario();
    const till = browser();
    for (const { ownerPerson } of [first, second]) {
      await till.signIn(ownerPerson);
      expect((await till.send("post", "/auth/devices", { name: "Caja" })).status).toBe(201);
      await till.signOut();
    }
    for (const { cashier } of [first, second]) {
      expect(isIn(await till.signIn(cashier))).toBe(true);
      await till.signOut();
    }
    // La credencial de un negocio no sirve en el otro.
    const forged = browser();
    forged.setDeviceCookie(second.cashier, till.deviceCookie(first.cashier) ?? "");
    expect((await forged.signIn(second.cashier)).body).toMatchObject({
      deviceApprovalRequired: true,
    });
  });

  it("renombra un equipo, rechaza una solicitud, y una vencida no se aprueba", async () => {
    const { owner, cashier } = await scenario();
    const { deviceId } = await approvedTill(owner, cashier);
    const renamed = await owner.send("patch", `/auth/devices/${deviceId}`, { name: "Mostrador" });
    expect(renamed.body).toMatchObject({ devices: [{ name: "Mostrador" }] });

    const phone = browser(SAFARI_IPHONE);
    const first = (await phone.signIn(cashier)).body as { code: string };
    const [request1] = (await devicesOf(owner)).requests;
    expect((await owner.send("delete", `/auth/devices/${request1?.id}`)).status).toBe(200);
    expect(await audits(cashier, "device.request_rejected")).toBe(1);

    const again = (await phone.signIn(cashier)).body as { code: string };
    expect(again.code).toMatch(/^\d{4}$/);
    const [request2] = (await devicesOf(owner)).requests;
    expect(request2?.id).not.toBe(request1?.id);
    await updateDevice(cashier, request2?.id ?? "", { expiresAt: new Date(Date.now() - 1000) });
    expect((await devicesOf(owner)).requests).toEqual([]);
    const late = await owner.send("post", `/auth/devices/${request2?.id}/approve`, { name: "X" });
    expect(late.status).toBe(404);
    expect((await phone.signIn(cashier)).body).toMatchObject({ deviceApprovalRequired: true });
    expect(first.code).toMatch(/^\d{4}$/);
  });

  it("una persona no llena la lista: se conservan sus cinco solicitudes más recientes", async () => {
    const { owner, cashier } = await scenario();
    const codes: string[] = [];
    for (let attempt = 0; attempt < 7; attempt++) {
      codes.push(((await browser().signIn(cashier)).body as { code: string }).code);
    }
    const { requests } = await devicesOf(owner);
    expect(requests.map((pending) => pending.code).sort()).toEqual(codes.slice(2).sort());
    expect(new Set(codes.slice(2)).size).toBe(5);
  });

  it("tampoco si lo intenta desde muchos equipos a la vez", async () => {
    const { owner, cashier } = await scenario();
    await Promise.all(Array.from({ length: 12 }, () => browser().signIn(cashier)));
    expect((await devicesOf(owner)).requests).toHaveLength(5);
  });

  it("dos cajas con la solicitud vencida que entran a la vez reciben su código nuevo", async () => {
    const { ownerPerson, owner, cashier } = await scenario();
    const other = await invite(owner, ownerPerson, { trustedDeviceRequired: true });
    const tills: [Browser, Person][] = [
      [browser(), cashier],
      [browser(), other],
    ];
    for (let round = 0; round < 6; round++) {
      for (const [till, person] of tills) await till.signIn(person);
      await prisma.withTenantContext(ownerPerson.tenantId, (tx) =>
        tx.trustedDevice.updateMany({
          where: { status: "pending" },
          data: { expiresAt: new Date(Date.now() - 1000) },
        }),
      );
      // `signIn` exige 200: un candado cruzado respondería 409.
      const answers = await Promise.all(tills.map(([till, person]) => till.signIn(person)));
      for (const { body } of answers) {
        expect(body).toMatchObject({ deviceApprovalRequired: true });
      }
    }
  });

  it("un equipo que se está aprobando no se pierde porque esa persona abra otra solicitud", async () => {
    const { ownerPerson, owner, cashier } = await scenario();
    for (let attempt = 0; attempt < 5; attempt++) await browser().signIn(cashier);
    // La más vieja, que es la que cedería su lugar.
    const oldest = (await devicesOf(owner)).requests[0];
    if (!oldest) throw new Error("Falta la solicitud");

    let sixth: Promise<request.Response> | undefined;
    await prisma.withTenantContext(ownerPerson.tenantId, async (tx) => {
      await tx.trustedDevice.update({
        where: { id: oldest.id },
        data: {
          status: "active",
          name: "Caja 1",
          code: null,
          expiresAt: null,
          authorizedAt: new Date(),
          authorizedById: ownerPerson.userId,
        },
      });
      sixth = browser().signIn(cashier);
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    await sixth;
    expect((await devicesOf(owner)).devices).toEqual([
      expect.objectContaining({ id: oldest.id, name: "Caja 1" }),
    ]);
  });

  // ── Plan ─────────────────────────────────────────────────────────────────

  it("es de Pro en adelante: sin el módulo no se limita a nadie, y al volver los equipos siguen ahí", async () => {
    const { ownerPerson, owner, cashier } = await scenario();
    const { till } = await approvedTill(owner, cashier);
    await till.signIn(cashier);

    await setPlan(ownerPerson, "basic");
    expect((await owner.send("get", "/auth/devices")).status).toBe(402);
    const other = await invite(owner, ownerPerson);
    const refused = await setRule(owner, other, true);
    expect(refused.status).toBe(402);
    expect(refused.body).toMatchObject({ code: "billing.module_not_enabled" });
    expect((await till.send("post", "/auth/refresh")).status).toBe(200);
    const phone = browser(SAFARI_IPHONE);
    expect(isIn(await phone.signIn(cashier))).toBe(true);

    await setPlan(ownerPerson, "pro");
    expect((await devicesOf(owner)).devices).toHaveLength(1);
    expect((await phone.send("post", "/auth/refresh")).status).toBe(403);
    expect(isIn(await till.signIn(cashier))).toBe(true);
  });

  it("con el plan vencido nadie se queda fuera, porque tampoco habría quien apruebe", async () => {
    const { ownerPerson, cashier } = await scenario();
    await setPlan(ownerPerson, "pro", "canceled");
    expect(isIn(await browser().signIn(cashier))).toBe(true);
  });

  it("los equipos de un negocio no se ven desde otro (RLS)", async () => {
    const { owner, cashier } = await scenario();
    const { deviceId } = await approvedTill(owner, cashier);
    await limit(owner, deviceId, [cashier]);
    const other = await registerOwner();
    const where = { tenantId: cashier.tenantId };
    const count = (tenantId: string) =>
      prisma.withTenantContext(tenantId, (tx) =>
        Promise.all([tx.trustedDevice.count({ where }), tx.trustedDeviceUser.count({ where })]),
      );
    expect(await count(cashier.tenantId)).toEqual([1, 1]);
    expect(await count(other.tenantId)).toEqual([0, 0]);
    expect(await prisma.trustedDevice.count({ where })).toBe(0);
    expect(await prisma.trustedDeviceUser.count({ where })).toBe(0);
  });
});
