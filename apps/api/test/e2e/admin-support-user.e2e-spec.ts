import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import cookieParser from "cookie-parser";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import type { SignInPage } from "../../src/modules/auth/sign-ins/sign-ins.service";
import type { TrustedDeviceList } from "../../src/modules/auth/trusted-devices/trusted-devices.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import {
  bearer,
  makePlatformAdmin,
  registerTenant,
  setTenantMarket,
  type TenantFixture,
} from "./support/billing-scenario";
import { Browser, PASSWORD, type Person } from "./support/browser";
import { activarModulo } from "./support/medical-clinic-scenario";
import * as people from "./support/people";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-SIGNINS-02 (Carlos, 2026-12-24): el usuario con el que SellPointy entra a
 * dar soporte no sale en los «Inicios de sesión» que ve el negocio. El backoffice
 * sí lo ve todo, y es el único que decide quién es de soporte.
 */
describe("El usuario de soporte y los inicios de sesión (e2e)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let mailer: NoopMailer;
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
    mailer = app.get<NoopMailer>(MAILER);
    admin = await registerTenant(app, "soporte-admin");
    await makePlatformAdmin(app, prisma, admin);
  });

  afterAll(async () => {
    await app.close();
  });

  /** Un negocio con su dueña, un cajero y el usuario de soporte. */
  async function scenario() {
    const ownerPerson = await people.registerOwner(app, mailer);
    const owner = new Browser(app);
    await owner.signIn(ownerPerson);
    const cashier = await people.invite(app, mailer, owner, ownerPerson);
    const support = await people.invite(app, mailer, owner, ownerPerson, { roleKey: "admin" });
    return { ownerPerson, owner, cashier, support };
  }

  const attempt = ({ email }: Person, password = PASSWORD) =>
    new Browser(app).send("post", "/auth/login", { email, password });

  const asAdmin = (method: "get" | "post", path: string) =>
    request(app.getHttpServer())
      [method](`/admin/tenants/${path}`)
      .set("Authorization", bearer(admin.token));

  const setSupport = ({ tenantId, userId }: Person, action: "mark" | "unmark") =>
    asAdmin("post", `${tenantId}/users/${userId}/support/${action}`);

  async function seenByOwner(owner: Browser, query = ""): Promise<SignInPage> {
    const response = await owner.send("get", `/auth/sign-ins${query}`);
    expect(response.status).toBe(200);
    return response.body as SignInPage;
  }

  async function seenByAdmin(tenantId: string, query = ""): Promise<SignInPage> {
    const { body } = await asAdmin("get", `${tenantId}/sign-ins${query}`).expect(200);
    return body as SignInPage;
  }

  const attemptsOf = ({ rows }: SignInPage, { userId }: Person) =>
    rows.filter(({ user }) => user?.id === userId).map(({ result }) => result);

  it("marcado, el negocio no ve sus accesos ni sus intentos, ni los de antes; el backoffice sí", async () => {
    const { ownerPerson, owner, cashier, support } = await scenario();
    await attempt(cashier);
    await attempt(support);
    await attempt(support, "contraseña-equivocada");
    const before = await seenByOwner(owner);
    expect(attemptsOf(before, support)).toEqual(["wrong_password", "entered"]);

    const marked = await setSupport(support, "mark").expect(200);
    expect(marked.body).toEqual({ id: support.userId, isSupport: true });
    await attempt(support);

    const after = await seenByOwner(owner);
    expect(attemptsOf(after, support)).toEqual([]);
    expect(attemptsOf(after, cashier)).toEqual(["entered"]);
    // El total tampoco delata que falta algo que no se puede ver.
    expect(after.total).toBe(before.total - 2);
    expect(await seenByOwner(owner, `?userId=${support.userId}`)).toMatchObject({
      total: 0,
      rows: [],
    });

    const all = await seenByAdmin(ownerPerson.tenantId);
    expect(attemptsOf(all, support)).toEqual(["entered", "wrong_password", "entered"]);
    expect(attemptsOf(all, cashier)).toEqual(["entered"]);
    expect(all.rows.find(({ user }) => user?.id === support.userId)?.user?.isSupport).toBe(true);
    expect(all.rows.find(({ user }) => user?.id === cashier.userId)?.user?.isSupport).toBe(false);
    const refused = await seenByAdmin(
      ownerPerson.tenantId,
      `?userId=${support.userId}&result=refused`,
    );
    expect(refused).toMatchObject({ total: 1, rows: [{ result: "wrong_password" }] });
  });

  it("esconde también su intento a medias, y nada de lo que no es suyo", async () => {
    const { ownerPerson, owner, cashier } = await scenario();
    const { tenantId } = ownerPerson;
    const support = await people.invite(app, mailer, owner, ownerPerson, {
      roleKey: "admin",
      passkeyRequired: true,
    });
    await attempt(support);
    await attempt(cashier);
    // Un registro sin usuario no es de soporte: se tiene que seguir viendo.
    const orphan = await prisma.withTenantContext(tenantId, (tx) =>
      tx.auditLog.create({
        data: { tenantId, action: "auth.login.failed", resourceType: "user" },
      }),
    );
    expect(attemptsOf(await seenByOwner(owner), support)).toEqual(["passkey_setup_pending"]);

    await setSupport(support, "mark").expect(200);
    const after = await seenByOwner(owner);
    expect(attemptsOf(after, support)).toEqual([]);
    expect(attemptsOf(after, cashier)).toEqual(["entered"]);
    expect(after.rows.find(({ id }) => id === orphan.id)).toMatchObject({ user: null });
    expect(attemptsOf(await seenByAdmin(tenantId), support)).toEqual(["passkey_setup_pending"]);
  });

  it("al quitarle la marca, el negocio vuelve a ver todo", async () => {
    const { owner, support } = await scenario();
    await setSupport(support, "mark").expect(200);
    await attempt(support);
    expect(attemptsOf(await seenByOwner(owner), support)).toEqual([]);

    const unmarked = await setSupport(support, "unmark").expect(200);
    expect(unmarked.body).toEqual({ id: support.userId, isSupport: false });
    expect(attemptsOf(await seenByOwner(owner), support)).toEqual(["entered"]);
  });

  it("el negocio lo sigue viendo en Usuarios y lo puede suspender", async () => {
    const { owner, cashier, support } = await scenario();
    await setSupport(support, "mark").expect(200);
    const { body } = await owner.send("get", "/users");
    const marks = Object.fromEntries(
      (body as { id: string; isSupport: boolean }[]).map(({ id, isSupport }) => [id, isSupport]),
    );
    expect(marks).toMatchObject({ [support.userId]: true, [cashier.userId]: false });

    expect((await owner.send("post", `/users/${support.userId}/suspend`)).status).toBe(200);
    expect((await attempt(support)).status).toBe(403);
  });

  it("el negocio no lo puede editar ni cambiarle sus sucursales; soporte sí se edita a sí mismo", async () => {
    const { ownerPerson, owner, cashier, support } = await scenario();
    const supportBrowser = new Browser(app);
    await supportBrowser.signIn(support);
    const warehouse = await prisma.withTenantContext(ownerPerson.tenantId, (tx) =>
      tx.warehouse.findFirstOrThrow({ select: { id: true } }),
    );
    const scopeOf = ({ userId }: Person) => `/users/${userId}/warehouse-scope`;
    const scope = { warehouseIds: [warehouse.id] };
    const before = (await owner.send("get", `/users/${support.userId}`)).body;
    await setSupport(support, "mark").expect(200);

    const sellerRole = await people.roleId(owner, "seller");
    for (const change of [
      { firstName: "Otro" },
      { roleIds: [sellerRole] },
      { passkeyRequired: true },
      { maxPasskeys: 1 },
    ]) {
      const { status, body } = await owner.send("patch", `/users/${support.userId}`, change);
      expect({ change, status, code: (body as { code: string }).code }).toEqual({
        change,
        status: 403,
        code: "users.cannot_edit_support",
      });
    }
    const scoped = await owner.send("put", scopeOf(support), scope);
    expect(scoped.status).toBe(403);
    expect(scoped.body).toMatchObject({ code: "users.cannot_edit_support" });
    expect((await owner.send("get", scopeOf(support))).body).toEqual([]);
    expect((await owner.send("get", `/users/${support.userId}`)).body).toEqual({
      ...(before as object),
      isSupport: true,
    });
    // Sigue dentro: nada de lo anterior le cerró la sesión.
    expect((await supportBrowser.send("get", "/me")).status).toBe(200);

    const own = await supportBrowser.send("patch", `/users/${support.userId}`, {
      firstName: "Soporte",
    });
    expect(own.status).toBe(200);
    expect((await supportBrowser.send("put", scopeOf(support), scope)).status).toBe(200);
    // Con los demás, el negocio edita como siempre.
    expect(
      (await owner.send("patch", `/users/${cashier.userId}`, { firstName: "Beto" })).status,
    ).toBe(200);
    expect((await owner.send("put", scopeOf(cashier), scope)).status).toBe(200);

    await setSupport(support, "unmark").expect(200);
    expect(
      (await owner.send("patch", `/users/${support.userId}`, { firstName: "Otro" })).status,
    ).toBe(200);
  });

  it("suspendido, el negocio lo puede reactivar", async () => {
    const { owner, support } = await scenario();
    await setSupport(support, "mark").expect(200);
    expect((await owner.send("post", `/users/${support.userId}/suspend`)).status).toBe(200);
    expect((await owner.send("post", `/users/${support.userId}/reactivate`)).status).toBe(200);
    expect((await attempt(support)).status).toBe(200);
  });

  it("el negocio no ve dónde tiene abierta su sesión, pero se la puede cerrar; él sí ve las suyas", async () => {
    const { owner, support } = await scenario();
    const tab = new Browser(app);
    const other = new Browser(app);
    await tab.signIn(support);
    await other.signIn(support);
    const path = `/users/${support.userId}/sessions`;
    const seen = (await owner.send("get", path)).body as { familyId: string }[];
    expect(seen).toHaveLength(2);

    await setSupport(support, "mark").expect(200);
    const hidden = await owner.send("get", path);
    expect(hidden.status).toBe(403);
    expect(hidden.body).toMatchObject({ code: "users.support_sessions_hidden" });
    expect(JSON.stringify(hidden.body)).not.toContain("127.0.0.1");
    expect((await tab.send("get", "/auth/sessions")).body).toHaveLength(2);

    // Con una ventana abierta desde antes de marcarlo: cierra esa y no enseña la otra.
    const one = await owner.send("delete", `${path}/${seen[0]?.familyId}`);
    expect([one.status, one.body]).toEqual([200, []]);
    const open = async () =>
      (await Promise.all([tab, other].map((each) => each.send("get", "/me")))).map(
        ({ status }) => status,
      );
    expect((await open()).sort()).toEqual([200, 401]);

    const all = await owner.send("delete", path);
    expect([all.status, all.body]).toEqual([200, []]);
    expect(await open()).toEqual([401, 401]);

    await setSupport(support, "unmark").expect(200);
    await tab.signIn(support);
    expect((await owner.send("get", path)).body).toHaveLength(1);
  });

  it("en Equipos autorizados, el último uso es el de su propia gente", async () => {
    const { ownerPerson, owner, cashier, support } = await scenario();
    const till = new Browser(app);
    const lastUse = async (name = "Caja 1") => {
      const { devices } = (await owner.send("get", "/auth/devices")).body as TrustedDeviceList;
      const { lastUsedAt, lastUsedBy } = devices.find((device) => device.name === name) ?? {};
      return { lastUsedAt, lastUsedBy };
    };
    await till.signIn(ownerPerson);
    expect((await till.send("post", "/auth/devices", { name: "Caja 1" })).status).toBe(201);
    await till.signOut();
    await till.signIn(cashier);
    await till.signOut();
    const byCashier = await lastUse();
    expect(byCashier.lastUsedBy).toBe("Luis Gómez");

    await till.signIn(support);
    const bySupport = await lastUse();
    expect(Date.parse(bySupport.lastUsedAt ?? "")).toBeGreaterThan(
      Date.parse(byCashier.lastUsedAt ?? ""),
    );

    await setSupport(support, "mark").expect(200);
    const hidden = await lastUse();
    expect(hidden.lastUsedBy).toBe("Luis Gómez");
    // La hora sale de la sesión del cajero, que se guarda un instante antes o después.
    expect(
      Math.abs(Date.parse(hidden.lastUsedAt ?? "") - Date.parse(byCashier.lastUsedAt ?? "")),
    ).toBeLessThan(2_000);
    expect(Date.parse(hidden.lastUsedAt ?? "")).toBeLessThan(
      Date.parse(bySupport.lastUsedAt ?? ""),
    );

    // Uno que solo ha usado soporte: no hay nada de su gente que enseñar.
    const own = new Browser(app);
    await own.signIn(support);
    expect((await own.send("post", "/auth/devices", { name: "Soporte" })).status).toBe(201);
    expect(await lastUse("Soporte")).toEqual({ lastUsedAt: null, lastUsedBy: null });

    await setSupport(support, "unmark").expect(200);
    expect(await lastUse()).toEqual(bySupport);
  });

  it("el negocio no ve sus passkeys, pero se las puede quitar; él sí ve las suyas", async () => {
    const { owner, support } = await scenario();
    const { tenantId, userId } = support;
    const tab = new Browser(app);
    await tab.signIn(support);
    await prisma.withTenantContext(tenantId, (tx) =>
      tx.userPasskey.create({
        data: {
          tenantId,
          userId,
          credentialId: randomUUID(),
          publicKey: Buffer.from("llave"),
          name: "iPhone de soporte",
          deviceType: "multiDevice",
          backedUp: true,
          lastUsedAt: new Date(),
        },
      }),
    );
    const path = `/users/${userId}/passkeys`;
    expect((await owner.send("get", path)).body).toMatchObject({
      passkeys: [{ name: "iPhone de soporte" }],
    });

    await setSupport(support, "mark").expect(200);
    const hidden = await owner.send("get", path);
    expect(hidden.status).toBe(403);
    expect(hidden.body).toMatchObject({ code: "users.support_passkeys_hidden" });
    expect(JSON.stringify(hidden.body)).not.toContain("iPhone");
    expect((await tab.send("get", "/auth/passkeys")).body).toMatchObject({
      passkeys: [{ name: "iPhone de soporte" }],
    });

    const removed = await owner.send("post", `${path}/reset`);
    expect([removed.status, removed.body]).toEqual([
      200,
      expect.objectContaining({ passkeys: [] }),
    ]);
  });

  describe("los expedientes del Consultorio (términos A9)", () => {
    /** El mismo negocio, con Recepción y Consultorio encendidos. */
    async function clinic() {
      const base = await scenario();
      const { tenantId } = base.ownerPerson;
      await setTenantMarket(prisma, tenantId, "MX");
      await activarModulo(app, admin, tenantId, "reception");
      await activarModulo(app, admin, tenantId, "medical_clinic");
      const supportBrowser = new Browser(app);
      await supportBrowser.signIn(base.support);
      return { ...base, supportBrowser };
    }

    const modulesOf = ({ body }: { body: unknown }) =>
      (body as { subscription: { modules: string[] } }).subscription.modules;

    const CLINIC_READS = [
      "/medical-clinic/records",
      `/medical-clinic/records/${randomUUID()}`,
      `/medical-clinic/records/${randomUUID()}/orders`,
      `/medical-clinic/patients/${randomUUID()}`,
      "/medical-clinic/patients/search?q=ana",
      "/medical-clinic/dashboard/top",
      "/medical-clinic/icd10?q=gripe",
      "/medical-clinic/settings",
      "/medical-clinic/lab-studies",
      "/medical-clinic/diagnostic-studies",
    ];

    it("marcado, no abre nada del Consultorio, ni con la sesión que ya tenía", async () => {
      const { owner, support, supportBrowser } = await clinic();
      expect((await supportBrowser.send("get", "/medical-clinic/records")).status).toBe(200);

      await setSupport(support, "mark").expect(200);

      for (const path of CLINIC_READS) {
        const { status, body } = await supportBrowser.send("get", path);
        expect({ path, status, code: (body as { code: string }).code }).toEqual({
          path,
          status: 403,
          code: "auth.support_module_blocked",
        });
      }
      const written = await supportBrowser.send("post", "/medical-clinic/records", {
        customerId: randomUUID(),
      });
      expect(written.status).toBe(403);
      expect(written.body).toMatchObject({ code: "auth.support_module_blocked" });

      // A la gente del negocio no le cambia nada.
      expect((await owner.send("get", "/medical-clinic/records")).status).toBe(200);
    });

    it("tampoco se le ofrece: ni al entrar ni en su perfil; lo demás sigue igual", async () => {
      const { owner, support, supportBrowser } = await clinic();
      const before = await supportBrowser.send("get", "/me");
      expect(modulesOf(before)).toContain("medical_clinic");

      await setSupport(support, "mark").expect(200);

      const rest = modulesOf(before).filter((key) => key !== "medical_clinic");
      expect(rest).toContain("reception");
      const after = await supportBrowser.send("get", "/me");
      expect(modulesOf(after)).toEqual(rest);
      const { body } = await new Browser(app).signIn(support);
      expect(modulesOf({ body: (body as { user: unknown }).user })).toEqual(rest);
      // Conserva sus permisos: con ellos se decide a quién puede invitar o editar.
      expect((after.body as { permissions: string[] }).permissions).toEqual(
        (before.body as { permissions: string[] }).permissions,
      );
      expect((await supportBrowser.send("get", "/reception/customers")).status).toBe(200);

      expect(modulesOf(await owner.send("get", "/me"))).toContain("medical_clinic");
    });

    it("al quitarle la marca, vuelve a abrirlo", async () => {
      const { support, supportBrowser } = await clinic();
      await setSupport(support, "mark").expect(200);
      expect((await supportBrowser.send("get", "/medical-clinic/records")).status).toBe(403);

      await setSupport(support, "unmark").expect(200);
      expect((await supportBrowser.send("get", "/medical-clinic/records")).status).toBe(200);
      expect(modulesOf(await supportBrowser.send("get", "/me"))).toContain("medical_clinic");
    });
  });

  it("nadie del negocio puede marcar a alguien ni ver la lista del backoffice", async () => {
    const { ownerPerson, owner, cashier } = await scenario();
    await attempt(cashier);
    const path = `/admin/tenants/${ownerPerson.tenantId}`;
    expect((await owner.send("post", `${path}/users/${cashier.userId}/support/mark`)).status).toBe(
      403,
    );
    expect((await owner.send("get", `${path}/sign-ins`)).status).toBe(403);

    // Tampoco colándolo al editar al usuario.
    await owner.send("patch", `/users/${cashier.userId}`, { firstName: "Beto", isSupport: true });
    const { body } = await owner.send("get", `/users/${cashier.userId}`);
    expect(body).toMatchObject({ firstName: "Beto", isSupport: false });
    expect(attemptsOf(await seenByOwner(owner), cashier)).toEqual(["entered"]);
  });

  it("queda en la bitácora del operador, una vez por cambio", async () => {
    const { ownerPerson, support } = await scenario();
    await setSupport(support, "mark").expect(200);
    await setSupport(support, "mark").expect(200);
    await setSupport(support, "unmark").expect(200);

    const logged = await prisma.withTenantContext(admin.tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { resourceId: ownerPerson.tenantId, action: { startsWith: "admin.support_user" } },
        orderBy: { createdAt: "asc" },
      }),
    );
    expect(logged).toMatchObject([
      { action: "admin.support_user_marked", userId: admin.userId },
      { action: "admin.support_user_unmarked", userId: admin.userId },
    ]);
    expect(logged[0]?.after).toEqual({ userId: support.userId, isSupport: true });
  });

  it("un usuario de otro negocio, o un negocio que no existe, responde 404", async () => {
    const { ownerPerson, support } = await scenario();
    const { support: stranger } = await scenario();
    await setSupport({ ...stranger, tenantId: ownerPerson.tenantId }, "mark").expect(404);
    await setSupport({ ...support, tenantId: randomUUID() }, "mark").expect(404);
    const missing = await asAdmin("get", `${randomUUID()}/sign-ins`).expect(404);
    expect(missing.body).toMatchObject({ code: "billing.tenant_not_found" });
    await asAdmin("get", `${ownerPerson.tenantId}/sign-ins?page=0`).expect(400);
  });
});
