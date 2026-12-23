import { randomBytes, randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test, type TestingModule } from "@nestjs/testing";
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/server";
import cookieParser from "cookie-parser";
import request from "supertest";
import { AppModule } from "../../src/app.module";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { BILLING_TEST_PASSWORD, registerTenant } from "./support/billing-scenario";
import { SoftwarePasskey } from "./support/software-authenticator";
import { startTestApp } from "./support/start-test-app";

const PASSWORD = "twelve-characters";

/**
 * e2e de U6-02 (f1-auth): AUTH-REQ-12 — throttling de `/auth/*` con Redis
 * real (contadores CON TTL, contrato AUTH-REQ-17).
 *
 * Aislamiento (design §8: "THROTTLE_ENABLED=false salvo en la suite de
 * throttling"): `THROTTLE_ENABLED` se lee UNA sola vez, de forma síncrona,
 * en el momento en que `AppModule` importa `ConfigModule.forRoot(...)`
 * (`test/setup-env.js` ya lo dejó en "false" para el resto de la suite) —
 * mutar `process.env` DESPUÉS de ese import no tiene efecto porque el
 * config queda validado y congelado en el `ConfigService`. Por eso acá se
 * prende con `ConfigService#set()` (API pública de @nestjs/config para
 * overrides en runtime, escribe en `internalConfig`, que `get()` consulta
 * ANTES que el env validado) después de `app.init()`. Cada test usa IPs
 * sintéticas ÚNICAS (`X-Forwarded-For` + `trust proxy`) y/o emails únicos
 * (`randomUUID()`) para no compartir contadores entre tests — así no hace
 * falta FLUSHDB del Redis compartido del harness. IMPORTANTE: las IPs se
 * generan con `randomBytes` (no un contador secuencial desde 0) porque los
 * contadores en Redis tienen TTL de hasta 1h (auth-email) — un contador
 * secuencial reproduciría LAS MISMAS keys (`throttle:auth-ip:10.0.0.1`, …)
 * en cada corrida del test runner dentro de esa ventana, y la corrida N+1
 * heredaría los hits de la corrida N (falsos positivos de 429 desde el
 * primer intento). Con bytes aleatorios, cada corrida usa direcciones
 * distintas y no hay colisión posible con runs anteriores.
 */
describe("Throttling de /auth/* (e2e)", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>();
    // Replica main.ts (AD-7): sin esto, Express ignora X-Forwarded-For y
    // request.ip siempre resuelve al socket local — todas las IPs
    // "distintas" de este archivo colapsarían en una sola.
    app.set("trust proxy", 1);
    app.use(cookieParser());
    await startTestApp(app);

    app.get(ConfigService).set("THROTTLE_ENABLED", true);
  });

  afterAll(async () => {
    await app.close();
  });

  function nextFakeIp(): string {
    const octets = randomBytes(3);
    return `10.${octets[0]}.${octets[1]}.${octets[2]}`;
  }

  function uniqueEmail(): string {
    return `owner-${randomUUID()}@example.com`;
  }

  function loginAttempt(email: string, ip: string, password = "password-incorrecta") {
    return request(app.getHttpServer())
      .post("/auth/login")
      .set("X-Forwarded-For", ip)
      .send({ email, password });
  }

  it("auth-ip: el 6º intento desde la MISMA IP → 429 auth.too_many_attempts (los 5 previos no se bloquean)", async () => {
    const ip = nextFakeIp();

    for (let i = 0; i < 5; i += 1) {
      // Email distinto en cada intento: aísla esta prueba de la dimensión
      // auth-email, solo debe contar el límite de IP.
      const res = await loginAttempt(uniqueEmail(), ip);
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ code: "auth.invalid_credentials" });
    }

    const blocked = await loginAttempt(uniqueEmail(), ip);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ code: "auth.too_many_attempts" });
  });

  it("auth-ip: dos IPs independientes tienen contadores propios — una bloqueada no afecta a la otra", async () => {
    const ipA = nextFakeIp();
    const ipB = nextFakeIp();

    for (let i = 0; i < 5; i += 1) {
      await loginAttempt(uniqueEmail(), ipA).then((r) => expect(r.status).toBe(401));
    }
    await loginAttempt(uniqueEmail(), ipA).then((r) => expect(r.status).toBe(429));

    // ipB nunca tocada: sigue respondiendo 401 normal, NO 429.
    const fromB = await loginAttempt(uniqueEmail(), ipB);
    expect(fromB.status).toBe(401);
  });

  // ── F10-SEC2-11: LÍMITES QUE FRENAN A QUIEN PRUEBA SIN DEJAR FUERA AL DUEÑO ──
  //
  // Antes, los 10 intentos por hora se contaban SOLO por correo: quien supiera
  // el correo del dueño lo dejaba fuera con diez intentos desde dos o tres IP,
  // y además entrar, pedir una contraseña nueva y reenviar la verificación
  // gastaban el mismo presupuesto. Ahora el límite de 10 por hora es por correo
  // E IP, hay un tope por correo diez veces más alto, y pedir correos (nueva
  // contraseña y verificación) tiene su propio presupuesto.

  // Un dueño real (registrado y verificado) sin gastar ningún contador.
  async function ownerWithoutThrottle() {
    const config = app.get(ConfigService);
    config.set("THROTTLE_ENABLED", false);
    try {
      return await registerTenant(app, "throttle-owner");
    } finally {
      config.set("THROTTLE_ENABLED", true);
    }
  }

  // Cambia un límite solo durante `fn` (el ConfigService es de toda la app).
  async function withLimit(key: string, value: number, fn: () => Promise<void>) {
    const config = app.get(ConfigService);
    const before = config.get<number>(key) as number;
    config.set(key, value);
    try {
      await fn();
    } finally {
      config.set(key, before);
    }
  }

  it("aunque alguien falle 10 veces con tu correo desde otras IP, tú entras desde la tuya con tu contraseña", async () => {
    const owner = await ownerWithoutThrottle();

    for (let i = 0; i < 10; i += 1) {
      const res = await loginAttempt(owner.email, nextFakeIp());
      expect(res.status).toBe(401);
    }

    const ownLogin = await loginAttempt(owner.email, nextFakeIp(), BILLING_TEST_PASSWORD);
    expect(ownLogin.status).toBe(200);
    expect(ownLogin.body).toMatchObject({ accessToken: expect.any(String) });
  });

  it("límite por correo e IP: el 11º intento con el mismo correo desde la misma IP → 429", async () => {
    // El límite por IP (5 cada 15 min) actuaría antes: se sube para ver el del par.
    await withLimit("THROTTLE_AUTH_IP_LIMIT", 1000, async () => {
      const email = uniqueEmail();
      const ip = nextFakeIp();

      for (let i = 0; i < 10; i += 1) {
        const res = await loginAttempt(email, ip);
        expect(res.status).toBe(401);
      }

      const blocked = await loginAttempt(email, ip);
      expect(blocked.status).toBe(429);
      expect(blocked.body).toMatchObject({ code: "auth.too_many_attempts" });

      // El mismo correo desde otra IP sigue revisándose.
      const otherIp = await loginAttempt(email, nextFakeIp());
      expect(otherIp.status).toBe(401);
    });
  });

  it("tope por correo: tras diez veces el límite por correo e IP, desde IPs distintas, el siguiente → 429 venga de donde venga", async () => {
    // Con 2 por correo e IP el tope queda en 20: el mismo cálculo con menos peticiones.
    await withLimit("THROTTLE_AUTH_EMAIL_LIMIT", 2, async () => {
      const email = uniqueEmail();

      for (let i = 0; i < 20; i += 1) {
        const res = await loginAttempt(email, nextFakeIp());
        expect(res.status).toBe(401);
      }

      const blocked = await loginAttempt(email, nextFakeIp());
      expect(blocked.status).toBe(429);
      expect(blocked.body).toMatchObject({ code: "auth.too_many_attempts" });
    });
  });

  it("los intentos fallidos al entrar no gastan el presupuesto de pedir una contraseña nueva", async () => {
    const email = uniqueEmail();

    for (let i = 0; i < 10; i += 1) {
      await loginAttempt(email, nextFakeIp()).then((r) => expect(r.status).toBe(401));
    }

    await request(app.getHttpServer())
      .post("/auth/forgot-password")
      .set("X-Forwarded-For", nextFakeIp())
      .send({ email })
      .expect(202);
  });

  it("pedir correos hasta el límite no impide entrar con la contraseña correcta", async () => {
    const owner = await ownerWithoutThrottle();

    for (let i = 0; i < 10; i += 1) {
      const ruta = i % 2 === 0 ? "/auth/forgot-password" : "/auth/resend-verification";
      await request(app.getHttpServer())
        .post(ruta)
        .set("X-Forwarded-For", nextFakeIp())
        .send({ email: owner.email })
        .expect(202);
    }

    const ownLogin = await loginAttempt(owner.email, nextFakeIp(), BILLING_TEST_PASSWORD);
    expect(ownLogin.status).toBe(200);
  });

  it("un login correcto solo descuenta su propio intento: los fallos previos de la IP siguen contando", async () => {
    const owner = await ownerWithoutThrottle();
    const ip = nextFakeIp();

    for (let i = 0; i < 4; i += 1) {
      await loginAttempt(uniqueEmail(), ip).then((r) => expect(r.status).toBe(401));
    }
    await loginAttempt(owner.email, ip, BILLING_TEST_PASSWORD).then((r) =>
      expect(r.status).toBe(200),
    );

    // Van 4 fallos: cabe uno más y el siguiente ya es 429.
    await loginAttempt(uniqueEmail(), ip).then((r) => expect(r.status).toBe(401));
    const blocked = await loginAttempt(uniqueEmail(), ip);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ code: "auth.too_many_attempts" });
  });

  it("entrar bien seis veces seguidas desde la misma IP no bloquea a nadie (los aciertos no gastan)", async () => {
    const owner = await ownerWithoutThrottle();
    const ip = nextFakeIp();

    for (let i = 0; i < 6; i += 1) {
      const res = await loginAttempt(owner.email, ip, BILLING_TEST_PASSWORD);
      expect(res.status).toBe(200);
    }
    // Y la IP conserva su presupuesto completo para equivocarse.
    for (let i = 0; i < 5; i += 1) {
      await loginAttempt(uniqueEmail(), ip).then((r) => expect(r.status).toBe(401));
    }
    await loginAttempt(uniqueEmail(), ip).then((r) => expect(r.status).toBe(429));
  });

  // Le pasó a Carlos en producción (2026-12-22) al probar su passkey: cerrar
  // sesión gastaba un intento que nadie devolvía. En una caja compartida, donde
  // salen y entran varias personas, dejaba fuera al siguiente.
  const sessionCookie = (response: request.Response): string => {
    const lines = (response.headers["set-cookie"] as unknown as string[] | undefined) ?? [];
    const cookie = lines.find((line) => line.startsWith("sp_refresh="))?.split(";")[0];
    if (!cookie) throw new Error("El login no dejó la cookie de sesión");
    return cookie;
  };
  const logoutFrom = (ip: string, cookie: string) =>
    request(app.getHttpServer())
      .post("/auth/logout")
      .set("X-Forwarded-For", ip)
      .set("Cookie", cookie);

  it("entrar y salir ocho veces en la misma máquina no deja fuera al siguiente", async () => {
    const owner = await ownerWithoutThrottle();
    const ip = nextFakeIp();

    for (let i = 0; i < 8; i += 1) {
      const login = await loginAttempt(owner.email, ip, BILLING_TEST_PASSWORD);
      expect(login.status).toBe(200);
      expect((await logoutFrom(ip, sessionCookie(login))).status).toBe(204);
    }
  });

  it("cambiar la contraseña bien no gasta intentos; equivocarse con la actual sí", async () => {
    const owner = await ownerWithoutThrottle();
    const ip = nextFakeIp();
    let token = owner.token;
    const change = (currentPassword: string, newPassword: string) =>
      request(app.getHttpServer())
        .post("/auth/change-password")
        .set("Authorization", `Bearer ${token}`)
        .set("X-Forwarded-For", ip)
        .send({ currentPassword, newPassword });

    let current = BILLING_TEST_PASSWORD;
    for (let i = 0; i < 6; i += 1) {
      const next = `otra-contraseña-larga-${i}`;
      const res = await change(current, next);
      expect(res.status).toBe(200);
      token = (res.body as { accessToken: string }).accessToken;
      current = next;
    }
    for (let i = 0; i < 5; i += 1) {
      expect((await change("no-es-esta-contraseña", "una-nueva-muy-larga")).status).toBe(401);
    }
    expect((await change("no-es-esta-contraseña", "una-nueva-muy-larga")).status).toBe(429);
  });

  it("con los intentos agotados también se puede cerrar sesión, y queda cerrada", async () => {
    const owner = await ownerWithoutThrottle();
    const ip = nextFakeIp();
    const login = await loginAttempt(owner.email, ip, BILLING_TEST_PASSWORD);
    const cookie = sessionCookie(login);
    for (let i = 0; i < 6; i += 1) {
      await loginAttempt(uniqueEmail(), ip);
    }

    expect((await logoutFrom(ip, cookie)).status).toBe(204);
    // El código importa: sin leer la cookie también daría 401, pero otro.
    const refresh = await request(app.getHttpServer())
      .post("/auth/refresh")
      .set("X-Forwarded-For", ip)
      .set("Cookie", cookie);
    expect(refresh.status).toBe(401);
    expect(refresh.body).toMatchObject({ code: "auth.token_reused" });
    // Salir no perdona los fallos: la IP sigue frenada para entrar.
    expect((await loginAttempt(uniqueEmail(), ip)).status).toBe(429);
  });

  it("forgot-password tiene su límite por correo (mismo email, IPs distintas): el 11º → 429", async () => {
    const email = uniqueEmail();

    for (let i = 0; i < 10; i += 1) {
      await request(app.getHttpServer())
        .post("/auth/forgot-password")
        .set("X-Forwarded-For", nextFakeIp())
        .send({ email })
        .expect(202);
    }

    const blocked = await request(app.getHttpServer())
      .post("/auth/forgot-password")
      .set("X-Forwarded-For", nextFakeIp())
      .send({ email });

    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ code: "auth.too_many_attempts" });
  });

  // F10-MANFIX-11: pedir otro correo de verificación tiene el MISMO límite que
  // «olvidé mi contraseña» — no uno parecido: el mismo contador por email (desde
  // F10-SEC2-11, aparte del de entrar). Por eso se alternan las dos rutas y el
  // 11º intento, sume lo que sume cada una, es el bloqueado. Esta prueba pasa
  // por el controller de verdad: si alguien renombra el método, el guard (que
  // lo reconoce por nombre) deja de contar y esto se pone en rojo.
  it("resend-verification cuenta contra el MISMO límite por correo que forgot-password: juntos, el 11º → 429", async () => {
    const email = uniqueEmail();

    for (let i = 0; i < 10; i += 1) {
      const ruta = i % 2 === 0 ? "/auth/forgot-password" : "/auth/resend-verification";
      await request(app.getHttpServer())
        .post(ruta)
        .set("X-Forwarded-For", nextFakeIp())
        .send({ email })
        .expect(202);
    }

    const blocked = await request(app.getHttpServer())
      .post("/auth/resend-verification")
      .set("X-Forwarded-For", nextFakeIp())
      .send({ email });

    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ code: "auth.too_many_attempts" });
  });

  it("resend-verification también consume el presupuesto por IP de /auth/*: el 6º desde la misma IP → 429", async () => {
    const ip = nextFakeIp();

    for (let i = 0; i < 5; i += 1) {
      // Email distinto en cada intento: solo debe contar el límite de IP.
      await request(app.getHttpServer())
        .post("/auth/resend-verification")
        .set("X-Forwarded-For", ip)
        .send({ email: uniqueEmail() })
        .expect(202);
    }

    const blocked = await request(app.getHttpServer())
      .post("/auth/resend-verification")
      .set("X-Forwarded-For", ip)
      .send({ email: uniqueEmail() });

    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ code: "auth.too_many_attempts" });
  });

  it("register-tenant NO aplica auth-email (scope explícito login+forgot-password+resend-verification) — se bloquea por IP en el 6º intento, nunca antes por email", async () => {
    const ip = nextFakeIp();
    let blockedAtIndex = -1;

    for (let i = 0; i < 6; i += 1) {
      const res = await request(app.getHttpServer())
        .post("/auth/register-tenant")
        .set("X-Forwarded-For", ip)
        .send({
          tenantName: `Acme ${randomUUID()}`,
          email: uniqueEmail(),
          password: PASSWORD,
          firstName: "Ana",
          lastName: "Pérez",
          locale: "es",
        });

      if (res.status === 429) {
        blockedAtIndex = i;
        break;
      }
      expect(res.status).toBe(201);
    }

    // 5 registros pasan (índices 0-4), el 6to (índice 5) es el primero
    // bloqueado — confirma que el límite que actuó fue auth-ip (5), no
    // auth-email (10, y ni siquiera aplica acá).
    expect(blockedAtIndex).toBe(5);
  });
  // ── EL PORTERO GLOBAL TIENE SU PROPIA VOZ Y UN LÍMITE HUMANO ─────────
  //
  // Carlos, con su sesión iniciada, recargó la página quince veces en quince
  // segundos y el sistema le contestó «Demasiados intentos» — el mensaje del
  // presupuesto de CREDENCIALES, que suena a castigo y no dice qué hacer. Dos
  // problemas, dos arreglos (2026-08-31):
  //
  // 1. El límite global era 100/min por IP y cada carga de página dispara
  //    4-6 peticiones (medido en el navegador): ~17 recargas agotaban la IP
  //    entera — que una oficina detrás de un NAT comparte. A 300/min caben
  //    ~50 cargas por minuto: holgado para humanos, ridículo para un bot.
  // 2. Su 429 ahora dice «vas muy rápido», no «demasiados intentos»: cada
  //    portero con su voz (el de credenciales conserva la suya — eso ya lo
  //    fijan los tests de arriba).
  //
  // Se martilla `POST /auth/refresh` porque está EXENTO del presupuesto de
  // credenciales (self-DoS real del 2026-08-14): el primer 429 que aparezca
  // solo puede venir del portero global.
  // (En este archivo los comentarios van con `//`: el título del describe
  // contiene `/*` y un docblock posterior armaría el falso emparejamiento
  // en el quita-comentarios de e2e-harness.spec.)
  describe("el throttler global (volumen)", () => {
    it("deja pasar 300 por minuto y el 301º recibe «vas muy rápido», no «demasiados intentos»", async () => {
      const ip = nextFakeIp();

      let blocked: { status: number; body: Record<string, unknown> } | null = null;
      for (let i = 0; i < 301; i += 1) {
        const res = await request(app.getHttpServer())
          .post("/auth/refresh")
          .set("X-Forwarded-For", ip)
          .send();
        if (res.status === 429) {
          blocked = { status: res.status, body: res.body as Record<string, unknown> };
          // El índice delata qué límite actuó: 100 = el default viejo.
          expect(i).toBe(300);
          break;
        }
        expect(res.status).toBe(401);
      }

      expect(blocked).not.toBeNull();
      expect(blocked?.body).toMatchObject({
        code: "common.too_many_requests",
        message: "Vas muy rápido. Espera unos segundos y vuelve a intentarlo",
      });
    });
  });

  // ── F10-PASSKEY: EL SEGUNDO PASO TAMBIÉN CUENTA ──────────────────────────

  it("entrar con passkey no gasta intentos; fallar el segundo paso sí", async () => {
    const owner = await ownerWithoutThrottle();
    const http = () => request(app.getHttpServer());
    const ip = nextFakeIp();
    const auth = { Authorization: `Bearer ${owner.token}` };

    const creation = await http()
      .post("/auth/passkeys/options")
      .set(auth)
      .set("X-Forwarded-For", ip)
      .send({ currentPassword: BILLING_TEST_PASSWORD })
      .expect(200);
    const { challengeToken, options } = creation.body as {
      challengeToken: string;
      options: PublicKeyCredentialCreationOptionsJSON;
    };
    const passkey = new SoftwarePasskey();
    await http()
      .post("/auth/passkeys")
      .set(auth)
      .send({ challengeToken, name: "Celular", response: passkey.register(options) })
      .expect(201);

    const secondStep = async (overrides = {}) => {
      const first = await loginAttempt(owner.email, ip, BILLING_TEST_PASSWORD);
      if (first.status !== 200) return first.status;
      const step = first.body as {
        challengeToken: string;
        options: PublicKeyCredentialRequestOptionsJSON;
      };
      const response = await http()
        .post("/auth/login/passkey")
        .set("X-Forwarded-For", ip)
        .send({
          challengeToken: step.challengeToken,
          response: passkey.authenticate(step.options, overrides),
        });
      return response.status;
    };

    // Más entradas buenas que el límite de 5: ninguna se bloquea.
    for (let i = 0; i < 7; i += 1) {
      expect(await secondStep()).toBe(200);
    }
    // Cinco segundos pasos fallidos agotan la IP, aunque la contraseña sea la buena.
    for (let i = 0; i < 4; i += 1) {
      expect(await secondStep({ userVerified: false })).toBe(401);
    }
    const statuses = [await secondStep({ userVerified: false }), await secondStep()];
    expect(statuses).toContain(429);
  });
});
