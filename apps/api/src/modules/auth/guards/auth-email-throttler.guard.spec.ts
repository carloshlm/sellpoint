import { ExecutionContext, HttpException, HttpStatus } from "@nestjs/common";
import { AuthEmailThrottlerGuard } from "./auth-email-throttler.guard";

const DEFAULT_ENV = {
  THROTTLE_ENABLED: true,
  THROTTLE_AUTH_IP_LIMIT: 5,
  THROTTLE_AUTH_IP_TTL_SEC: 900,
  THROTTLE_AUTH_EMAIL_LIMIT: 10,
  THROTTLE_AUTH_EMAIL_TTL_SEC: 3600,
};

function buildContext(opts: {
  handlerName: string;
  ip?: string;
  body?: Record<string, unknown>;
}): ExecutionContext {
  const request = { ip: opts.ip ?? "1.2.3.4", body: opts.body ?? {} };
  return {
    getHandler: () => ({ name: opts.handlerName }),
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function buildGuard(overrides?: {
  env?: Partial<typeof DEFAULT_ENV>;
  increment?: (key: string) => Promise<{ isBlocked: boolean }>;
}) {
  const env = { ...DEFAULT_ENV, ...overrides?.env };
  const configService = {
    get: jest.fn((key: keyof typeof DEFAULT_ENV) => env[key]),
  };
  const increment = overrides?.increment ?? (() => Promise.resolve({ isBlocked: false }));
  const storage = {
    increment: jest.fn((key: string) => increment(key)),
  };
  const guard = new AuthEmailThrottlerGuard(storage as never, configService as never);
  return { guard, storage, configService };
}

describe("AuthEmailThrottlerGuard", () => {
  it("THROTTLE_ENABLED=false → permite siempre sin tocar la storage", async () => {
    const { guard, storage } = buildGuard({ env: { THROTTLE_ENABLED: false } });
    const context = buildContext({ handlerName: "login", body: { email: "a@b.com" } });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(storage.increment).not.toHaveBeenCalled();
  });

  it("IP bloqueada (auth-ip) → 429 auth.too_many_attempts, key = throttle:auth-ip:{ip}", async () => {
    const { guard, storage } = buildGuard({
      increment: (key) => Promise.resolve({ isBlocked: key.startsWith("throttle:auth-ip:") }),
    });
    const context = buildContext({ handlerName: "verifyEmail", ip: "9.9.9.9" });

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
      response: { message: "auth.too_many_attempts" },
    });
    expect(storage.increment).toHaveBeenCalledWith(
      "throttle:auth-ip:9.9.9.9",
      900_000,
      5,
      900_000,
      "auth-ip",
    );
  });

  it("auth-ip aplica en CUALQUIER handler de /auth/* (no solo login/forgotPassword)", async () => {
    const { guard, storage } = buildGuard();
    const context = buildContext({ handlerName: "resetPassword" });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(storage.increment).toHaveBeenCalledWith(
      expect.stringContaining("throttle:auth-ip:"),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      "auth-ip",
    );
  });

  it("handler NO es login/forgotPassword/resendVerification → NUNCA chequea auth-email, aunque el body traiga email", async () => {
    const { guard, storage } = buildGuard();
    const context = buildContext({
      handlerName: "registerTenant",
      body: { email: "nuevo@acme.com" },
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(storage.increment).toHaveBeenCalledTimes(1); // solo auth-ip
    expect(storage.increment).not.toHaveBeenCalledWith(
      expect.stringContaining("throttle:auth-email:"),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  it("handler=login SIN email en el body → no aplica auth-email (delega al de IP)", async () => {
    const { guard, storage } = buildGuard();
    const context = buildContext({ handlerName: "login", body: {} });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(storage.increment).toHaveBeenCalledTimes(1);
  });

  it("handler=login con email bloqueado (auth-email) → 429 auth.too_many_attempts, MISMA clave que IP", async () => {
    const { guard } = buildGuard({
      increment: (key) => Promise.resolve({ isBlocked: key.startsWith("throttle:auth-email:") }),
    });
    const context = buildContext({
      handlerName: "login",
      body: { email: "victima@acme.com" },
    });

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
      response: { message: "auth.too_many_attempts" },
    });
  });

  // F10-SEC2-11: el límite de 10 por hora se cuenta por correo E IP, para que
  // quien prueba desde otro lado no deje fuera al dueño; arriba de eso, un
  // tope por correo diez veces más alto frena a quien reparte intentos entre
  // muchas IP.
  it("handler=login cuenta por correo e IP (10/h) y por correo con el tope de 100/h", async () => {
    const { guard, storage } = buildGuard();
    const context = buildContext({
      handlerName: "login",
      ip: "1.2.3.4",
      body: { email: "alguien@acme.com" },
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(storage.increment).toHaveBeenCalledTimes(3);
    expect(storage.increment).toHaveBeenNthCalledWith(
      2,
      "throttle:auth-email-ip:1.2.3.4/alguien@acme.com",
      3_600_000,
      10,
      3_600_000,
      "auth-email-ip",
    );
    expect(storage.increment).toHaveBeenNthCalledWith(
      3,
      "throttle:auth-email:alguien@acme.com",
      3_600_000,
      100,
      3_600_000,
      "auth-email",
    );
  });

  it("el tope por correo sigue al límite configurado: diez veces THROTTLE_AUTH_EMAIL_LIMIT", async () => {
    const { guard, storage } = buildGuard({ env: { THROTTLE_AUTH_EMAIL_LIMIT: 3 } });
    const context = buildContext({ handlerName: "login", body: { email: "a@b.com" } });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(storage.increment).toHaveBeenCalledWith(
      "throttle:auth-email:a@b.com",
      3_600_000,
      30,
      3_600_000,
      "auth-email",
    );
  });

  it("handler=login con el par correo-IP bloqueado → 429 y no gasta el tope por correo", async () => {
    const { guard, storage } = buildGuard({
      increment: (key) => Promise.resolve({ isBlocked: key.startsWith("throttle:auth-email-ip:") }),
    });
    const context = buildContext({ handlerName: "login", body: { email: "a@b.com" } });

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
      response: { message: "auth.too_many_attempts" },
    });
    expect(storage.increment).not.toHaveBeenCalledWith(
      "throttle:auth-email:a@b.com",
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  it("handler=forgotPassword usa su propio presupuesto por correo (10/h), aparte del de entrar", async () => {
    const { guard, storage } = buildGuard();
    const context = buildContext({
      handlerName: "forgotPassword",
      body: { email: "alguien@acme.com" },
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(storage.increment).toHaveBeenCalledTimes(2);
    expect(storage.increment).toHaveBeenCalledWith(
      "throttle:auth-mail:alguien@acme.com",
      3_600_000,
      10,
      3_600_000,
      "auth-mail",
    );
  });

  // F10-MANFIX-11: pedir otro correo de verificación manda un correo a un
  // tercero, igual que forgot-password — y comparte su presupuesto por email.
  it("handler=resendVerification usa la MISMA clave que forgot-password", async () => {
    const { guard, storage } = buildGuard();
    const context = buildContext({
      handlerName: "resendVerification",
      body: { email: "alguien@acme.com" },
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(storage.increment).toHaveBeenCalledTimes(2);
    expect(storage.increment).toHaveBeenCalledWith(
      "throttle:auth-mail:alguien@acme.com",
      3_600_000,
      10,
      3_600_000,
      "auth-mail",
    );
  });

  it("normaliza el email (trim + lowercase) antes de trackear", async () => {
    const { guard, storage } = buildGuard();
    const context = buildContext({
      handlerName: "login",
      body: { email: "  Alguien@ACME.com  " },
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(storage.increment).toHaveBeenCalledWith(
      "throttle:auth-email:alguien@acme.com",
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      "auth-email",
    );
    expect(storage.increment).toHaveBeenCalledWith(
      "throttle:auth-email-ip:1.2.3.4/alguien@acme.com",
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      "auth-email-ip",
    );
  });

  it("email no-string en el body (payload inválido) → no revienta, no aplica auth-email", async () => {
    const { guard, storage } = buildGuard();
    const context = buildContext({ handlerName: "login", body: { email: 123 } });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(storage.increment).toHaveBeenCalledTimes(1);
  });

  it("Redis caído en el chequeo de IP → fail-open, permite la request (no revienta el login)", async () => {
    const { guard } = buildGuard({
      increment: () => Promise.reject(new Error("ECONNREFUSED")),
    });
    const context = buildContext({ handlerName: "login", body: { email: "a@b.com" } });

    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it("Redis caído en el chequeo de email → fail-open, permite la request", async () => {
    const { guard } = buildGuard({
      increment: (key) =>
        key.startsWith("throttle:auth-email")
          ? Promise.reject(new Error("ECONNREFUSED"))
          : Promise.resolve({ isBlocked: false }),
    });
    const context = buildContext({ handlerName: "login", body: { email: "a@b.com" } });

    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it("Redis caído en el chequeo de correos (forgot-password) → fail-open, permite la request", async () => {
    const { guard } = buildGuard({
      increment: (key) =>
        key.startsWith("throttle:auth-mail:")
          ? Promise.reject(new Error("ECONNREFUSED"))
          : Promise.resolve({ isBlocked: false }),
    });
    const context = buildContext({ handlerName: "forgotPassword", body: { email: "a@b.com" } });

    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  // F1-WEB-AUTH-10: `GET /auth/sessions` es una LECTURA autenticada que la
  // página de perfil dispara en cada visita. Con 5/900s por IP, tres visitas
  // dejarían al usuario (y a toda su oficina detrás del mismo NAT) sin poder
  // ni siquiera loguearse. El throttle de IP existe para el adivinado de
  // credenciales SIN autenticar; esta ruta ya exige un JWT válido.
  it("listSessions queda EXENTO del throttle de IP (lectura autenticada, no superficie de adivinado)", async () => {
    const { guard, storage } = buildGuard({
      increment: () => Promise.resolve({ isBlocked: true }),
    });
    const context = buildContext({ handlerName: "listSessions" });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(storage.increment).not.toHaveBeenCalled();
  });

  // REGRESIÓN de un self-DoS real en producción (2026-08-14): el bootstrap de
  // sesión del front llama `/auth/refresh` en CADA carga de página, así que 5
  // navegaciones en 15 min dejaban a la IP sin poder loguearse NI verificar su
  // email. No es superficie de adivinado (cookie httpOnly con token aleatorio
  // de 256 bits + revocación de familia ante reuso); el volumen lo cubre el
  // throttler global de 100/60s.
  it("refresh queda EXENTO del throttle de IP: el bootstrap lo dispara en cada carga de página", async () => {
    const { guard, storage } = buildGuard({
      increment: () => Promise.resolve({ isBlocked: true }),
    });
    const context = buildContext({ handlerName: "refresh" });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(storage.increment).not.toHaveBeenCalled();
  });

  it("logout queda EXENTO del throttle de IP: salir no gasta intentos ni se puede negar", async () => {
    const { guard, storage } = buildGuard({
      increment: () => Promise.resolve({ isBlocked: true }),
    });
    const context = buildContext({ handlerName: "logout" });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(storage.increment).not.toHaveBeenCalled();
  });

  it("changePassword SÍ consume el throttle de IP: verificar la password actual es adivinado de credenciales", async () => {
    const { guard, storage } = buildGuard({
      increment: () => Promise.resolve({ isBlocked: true }),
    });
    const context = buildContext({ handlerName: "changePassword" });

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
      response: { message: "auth.too_many_attempts" },
    });
    expect(storage.increment).toHaveBeenCalledWith(
      expect.stringContaining("throttle:auth-ip:"),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      "auth-ip",
    );
  });

  it("un error de throttle NO es instancia de HttpException genérica sin status — siempre HttpException 429", async () => {
    const { guard } = buildGuard({ increment: () => Promise.resolve({ isBlocked: true }) });
    const context = buildContext({ handlerName: "login" });

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(HttpException);
  });
});
