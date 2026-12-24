import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import cookieParser from "cookie-parser";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import type { SignInPage, SignInRow } from "../../src/modules/auth/sign-ins/sign-ins.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { Browser, CHROME_WINDOWS, PASSWORD, type Person, SAFARI_IPHONE } from "./support/browser";
import * as people from "./support/people";
import { SoftwarePasskey } from "./support/software-authenticator";
import { startTestApp } from "./support/start-test-app";

/** Direcciones públicas de un proveedor de México y uno de Canadá. */
const MEXICO = "189.203.0.1";
const CANADA = "142.112.0.1";

/**
 * F10-SIGNINS — «Inicios de sesión»: quién entró o intentó entrar, cuándo y desde
 * dónde. Sale de la auditoría que ya se guardaba, así que trae también lo de antes.
 */
describe("Inicios de sesión (e2e)", () => {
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

  async function scenario(extra: object = {}) {
    const ownerPerson = await people.registerOwner(app, mailer);
    const owner = new Browser(app);
    await owner.signIn(ownerPerson);
    const cashier = await people.invite(app, mailer, owner, ownerPerson, extra);
    return { ownerPerson, owner, cashier };
  }

  async function read(tab: Browser, query = ""): Promise<SignInPage> {
    const response = await tab.send("get", `/auth/sign-ins${query}`);
    expect(response.status).toBe(200);
    return response.body as SignInPage;
  }

  const of = (page: SignInPage, person: Person): SignInRow[] =>
    page.rows.filter(({ user }) => user?.id === person.userId);

  const attempt = (person: Person, password: string, userAgent?: string) =>
    new Browser(app, userAgent).send("post", "/auth/login", { email: person.email, password });

  /** Un renglón de la auditoría en el momento y desde el lugar que se quiera. */
  const record = (
    person: Person,
    action: string,
    at: string,
    more: { ip?: string; userAgent?: string; after?: object } = {},
  ) =>
    prisma.withTenantContext(person.tenantId, (tx) =>
      tx.auditLog.create({
        data: {
          tenantId: person.tenantId,
          userId: person.userId,
          action: `auth.login.${action}`,
          resourceType: "user",
          resourceId: person.userId,
          createdAt: new Date(at),
          ip: MEXICO,
          userAgent: CHROME_WINDOWS,
          ...more,
        },
      }),
    );

  const results = (rows: SignInRow[]) => rows.map(({ result }) => result);

  // ── Qué se ve ────────────────────────────────────────────────────────────

  it("quien entra y quien falla la contraseña quedan con su navegador, del más nuevo al más viejo", async () => {
    const { owner, cashier } = await scenario();
    expect((await attempt(cashier, "contraseña-equivocada", SAFARI_IPHONE)).status).toBe(401);
    expect((await attempt(cashier, PASSWORD)).status).toBe(200);

    const [entered, failed, ...rest] = of(await read(owner), cashier);
    expect(rest).toEqual([]);
    expect(entered).toMatchObject({
      result: "entered",
      browser: "Chrome",
      os: "Windows",
      deviceName: null,
      ip: "127.0.0.1",
      // La red de la tienda no tiene país.
      country: null,
    });
    expect(entered?.user?.name).toMatch(/\S/);
    expect(failed).toMatchObject({ result: "wrong_password", browser: "Safari", os: "iPhone" });
    expect(JSON.stringify([entered, failed])).not.toContain("equivocada");
  });

  it("si entró desde un equipo autorizado, dice cuál, aunque después lo quiten", async () => {
    const { ownerPerson, owner } = await scenario();
    const added = await owner.send("post", "/auth/devices", { name: "Caja 1" });
    expect(added.status).toBe(201);
    await owner.signIn(ownerPerson);
    const { devices } = added.body as { devices: { id: string }[] };
    expect((await owner.send("delete", `/auth/devices/${devices[0]?.id}`)).status).toBe(200);

    expect(of(await read(owner), ownerPerson)[0]).toMatchObject({ deviceName: "Caja 1" });
  });

  it("a quien se le niega el equipo o está suspendido le sale el motivo", async () => {
    const { owner, cashier } = await scenario({ trustedDeviceRequired: true });
    await attempt(cashier, PASSWORD);
    expect(results(of(await read(owner), cashier))).toEqual(["device_not_authorized"]);

    await owner.send("post", `/users/${cashier.userId}/suspend`);
    expect((await attempt(cashier, PASSWORD)).status).toBe(403);
    // Con la contraseña equivocada no se dice que está suspendido, ni aquí.
    await attempt(cashier, "contraseña-equivocada");
    expect(results(of(await read(owner), cashier))).toEqual([
      "wrong_password",
      "suspended",
      "device_not_authorized",
    ]);
  });

  it("dice el país de la dirección y con qué confirmó su identidad", async () => {
    const { owner, cashier } = await scenario();
    await record(cashier, "success", "2026-03-02T18:00:00Z", { after: { secondStep: "passkey" } });
    await record(cashier, "success", "2026-03-01T18:00:00Z", { ip: `::ffff:${CANADA}` });

    expect(of(await read(owner), cashier)).toMatchObject([
      { country: "MX", ip: MEXICO, secondStep: "passkey" },
      { country: "CA", ip: CANADA, secondStep: null },
    ]);
  });

  it("un paso de passkey completado es un renglón; sin completar, avisa que alguien sabe la contraseña", async () => {
    const { owner, cashier } = await scenario();
    // Entró con su passkey: los dos registros son el mismo intento.
    await record(cashier, "second_step_required", "2026-03-01T18:00:00Z");
    await record(cashier, "success", "2026-03-01T18:00:20Z", { after: { secondStep: "passkey" } });
    // La que no se completó; que después entrara desde OTRO lugar no la esconde.
    await record(cashier, "second_step_required", "2026-03-02T18:00:00Z", { ip: CANADA });
    await record(cashier, "success", "2026-03-02T18:01:00Z");
    // Ni lo que pasó cuando el reto ya había vencido.
    await record(cashier, "passkey_setup_required", "2026-03-03T18:00:00Z");
    await record(cashier, "second_step_failed", "2026-03-03T18:30:00Z");

    const page = await read(owner, `?userId=${cashier.userId}`);
    expect(results(page.rows)).toEqual([
      "passkey_failed",
      "passkey_setup_pending",
      "entered",
      "passkey_pending",
      "entered",
    ]);
    expect(page.total).toBe(5);
  });

  /**
   * Quien sabe la contraseña de otro podía borrar su huella: bastaba con fallarla
   * después, o con que la persona entrara enseguida desde ese mismo equipo. Lo
   * encontró la verificación del 2026-12-24.
   */
  it("acertar la contraseña sin completar la passkey no se borra con nada que pase después", async () => {
    const { owner, cashier } = await scenario({ passkeyRequired: true });
    const till = new Browser(app);

    // Alguien acierta la contraseña en la caja, no tiene la passkey y la falla.
    await till.signIn(cashier);
    await attempt(cashier, "contraseña-equivocada");
    expect(results(of(await read(owner), cashier))).toEqual([
      "wrong_password",
      "passkey_setup_pending",
    ]);

    // Y enseguida la persona de verdad entra desde ESA caja: es otro intento.
    const setup = (await till.signIn(cashier)).body as {
      challengeToken: string;
      options: Parameters<SoftwarePasskey["register"]>[0];
    };
    const answer = (response: object) =>
      till.send("post", "/auth/login/new-passkey", {
        challengeToken: setup.challengeToken,
        name: "Celular",
        response,
      });
    const passkey = new SoftwarePasskey();
    // Falla una vez y luego completa: el paso a medias de ESTE intento ya sobra.
    expect((await answer(passkey.register(setup.options, { userVerified: false }))).status).toBe(
      401,
    );
    expect((await answer(passkey.register(setup.options))).status).toBe(200);

    const rows = of(await read(owner), cashier);
    expect(results(rows)).toEqual([
      "entered",
      "passkey_failed",
      "wrong_password",
      "passkey_setup_pending",
    ]);
    expect(rows[0]).toMatchObject({ secondStep: "new_passkey" });
  });

  it("los registros de antes de ligar los dos pasos se emparejan por equipo y hora", async () => {
    const { owner, cashier } = await scenario();
    await record(cashier, "second_step_required", "2026-03-01T18:00:00Z");
    await record(cashier, "failed", "2026-03-01T18:00:30Z");
    // Entró sin passkey: no pudo ser el mismo intento.
    await record(cashier, "success", "2026-03-01T18:01:00Z");

    expect(results(of(await read(owner), cashier))).toEqual([
      "entered",
      "wrong_password",
      "passkey_pending",
    ]);
  });

  // ── Filtros ──────────────────────────────────────────────────────────────

  it("filtra por día del negocio, por persona y por resultado, y pagina", async () => {
    const { ownerPerson, owner, cashier } = await scenario();
    // Ciudad de México va seis horas atrás: estas dos caen el 10 y el 11 de marzo.
    await record(cashier, "success", "2026-03-11T05:59:00Z");
    await record(cashier, "failed", "2026-03-11T06:01:00Z");
    await record(ownerPerson, "success", "2026-03-11T15:00:00Z");

    const day = await read(owner, "?from=2026-03-11&to=2026-03-11");
    expect(day.rows.map(({ at }) => at)).toEqual([
      "2026-03-11T15:00:00.000Z",
      "2026-03-11T06:01:00.000Z",
    ]);

    const march = `?from=2026-03-01&to=2026-03-31&userId=${cashier.userId}`;
    expect(results((await read(owner, march)).rows)).toEqual(["wrong_password", "entered"]);
    expect(results((await read(owner, `${march}&result=refused`)).rows)).toEqual([
      "wrong_password",
    ]);
    expect(results((await read(owner, `${march}&result=entered`)).rows)).toEqual(["entered"]);

    const second = await read(owner, `${march}&pageSize=1&page=2`);
    expect(second).toMatchObject({ total: 2, page: 2, pageSize: 1 });
    expect(results(second.rows)).toEqual(["entered"]);
  });

  it("solo salen intentos de entrar: ni renovaciones, ni salidas, ni otros registros", async () => {
    const { owner, cashier } = await scenario();
    const till = new Browser(app);
    await till.signIn(cashier);
    await till.send("post", "/auth/refresh");
    await till.signOut();
    expect(results(of(await read(owner), cashier))).toEqual(["entered"]);
  });

  it("un filtro mal escrito responde 400", async () => {
    const { owner } = await scenario();
    for (const query of ["?from=ayer", "?userId=x", "?result=otro", "?pageSize=1000", "?page=0"]) {
      expect((await owner.send("get", `/auth/sign-ins${query}`)).status).toBe(400);
    }
  });

  // ── Quién lo ve ──────────────────────────────────────────────────────────

  it("solo quien administra usuarios, solo de su negocio y desde Plus", async () => {
    const { ownerPerson, owner, cashier } = await scenario();
    const till = new Browser(app);
    await till.signIn(cashier);
    expect((await till.send("get", "/auth/sign-ins")).status).toBe(403);

    const other = await scenario();
    const seen = await read(other.owner);
    expect(of(seen, ownerPerson)).toEqual([]);
    expect(await read(other.owner, `?userId=${cashier.userId}`)).toMatchObject({ total: 0 });
    expect(await read(other.owner, `?userId=${randomUUID()}`)).toMatchObject({ total: 0 });

    await people.setPlan(app, ownerPerson, "pro");
    expect((await owner.send("get", "/auth/sign-ins")).status).toBe(402);
  });
});
