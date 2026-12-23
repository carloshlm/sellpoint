import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Env } from "../../config/env.schema";
import { Prisma } from "../../generated/prisma/client";
import type { ClockPort } from "../../infrastructure/clock/clock.port";
import type { HashPort } from "../../infrastructure/crypto/hash.port";
import type { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { AuditService } from "../audit/audit.service";
import { TermsService } from "../legal/terms.service";
import type { MailerPort } from "../mail/mailer.port";
import type { TenantsService } from "../tenants/tenants.service";
import { AuthService } from "./auth.service";
import type { AuthRepository } from "./repositories/auth.repository";
import type { OneTimeTokenService } from "./services/one-time-token.service";
import type { RefreshTokenService } from "./services/refresh-token.service";
import type { TokenService } from "./services/token.service";

type FakeRedis = { set: jest.Mock; del: jest.Mock; eval: jest.Mock };

const NOW = new Date("2026-08-12T12:00:00Z");

const ENV_DEFAULTS: Record<string, unknown> = {
  APP_URL: "https://app.example.com",
  JWT_ACCESS_TTL_MIN: 15,
};

function buildService(overrides?: {
  provisionResult?: { tenantId: string; userId: string };
  provisionError?: unknown;
  tokenRow?: Record<string, unknown> | null;
  resolveTenantByEmailResult?: string | null;
  userRow?: Record<string, unknown> | null;
  verifyResult?: boolean;
  permissions?: string[];
  signResult?: string;
  refreshRow?: Record<string, unknown> | null;
  oldestFamilyCreatedAt?: Date | null;
  isFamilyOverCap?: boolean;
  rotateResult?: "rotated" | "grace" | "reused";
  passwordResetTokenRow?: Record<string, unknown> | null;
  activeRefreshTokens?: Record<string, unknown>[];
  tenantRow?: Record<string, unknown>;
  /** F7-LIFECYCLE-04: el negocio del usuario está desactivado desde… */
  tenantSuspendedAt?: Date | null;
  /**
   * F11-SITE-LEGAL-02: la versión vigente de los términos. `null` (el
   * default, y lo que corre en producción hoy) = todo dormido.
   */
  termsVersion?: string | null;
}) {
  const tenantsService = {
    provision: overrides?.provisionError
      ? jest.fn().mockRejectedValue(overrides.provisionError)
      : jest
          .fn()
          .mockResolvedValue(
            overrides?.provisionResult ?? { tenantId: "tenant-1", userId: "user-1" },
          ),
  } as unknown as TenantsService;

  const hasher = {
    hash: jest.fn().mockResolvedValue("hashed-password"),
    verify: jest.fn().mockResolvedValue(overrides?.verifyResult ?? true),
  } as unknown as HashPort;
  const clock = { now: () => NOW } as unknown as ClockPort;
  const oneTimeTokenService = {
    generate: jest.fn().mockReturnValue({ token: "raw-token", tokenHash: "hash-token" }),
    hash: jest.fn().mockReturnValue("hash-of-raw-cookie"),
  } as unknown as OneTimeTokenService;

  const authRepository = {
    createEmailVerificationToken: jest.fn().mockResolvedValue({ id: "tok-1" }),
    invalidatePendingEmailVerificationTokens: jest.fn().mockResolvedValue(undefined),
    findEmailVerificationTokenByHash: jest.fn().mockResolvedValue(overrides?.tokenRow ?? null),
    markEmailVerificationTokenUsed: jest.fn().mockResolvedValue(undefined),
    activateUser: jest.fn().mockResolvedValue(undefined),
    resolveTenantByEmail: jest
      .fn()
      .mockResolvedValue(
        overrides?.resolveTenantByEmailResult === undefined
          ? "tenant-1"
          : overrides.resolveTenantByEmailResult,
      ),
    findUserByTenantAndEmail: jest.fn().mockResolvedValue(overrides?.userRow ?? null),
    findUserById: jest.fn().mockResolvedValue(overrides?.userRow ?? null),
    resolvePermissionCodes: jest.fn().mockResolvedValue(overrides?.permissions ?? []),
    findRefreshTokenByHash: jest.fn().mockResolvedValue(overrides?.refreshRow ?? null),
    findOldestFamilyCreatedAt: jest
      .fn()
      .mockResolvedValue(
        overrides?.oldestFamilyCreatedAt === undefined ? NOW : overrides.oldestFamilyCreatedAt,
      ),
    createRefreshToken: jest.fn().mockResolvedValue({ id: "rt-new" }),
    holdUserForSession: jest.fn().mockResolvedValue(undefined),
    needsSecondStep: jest.fn().mockResolvedValue(false),
    lockPasskeys: jest.fn().mockResolvedValue({ count: 0, required: false }),
    findSessionMfaAt: jest.fn().mockResolvedValue(null),
    findPasswordResetTokenByHash: jest
      .fn()
      .mockResolvedValue(
        overrides?.passwordResetTokenRow === undefined ? null : overrides.passwordResetTokenRow,
      ),
    createPasswordResetToken: jest.fn().mockResolvedValue({ id: "prt-new" }),
    invalidatePendingPasswordResetTokens: jest.fn().mockResolvedValue(undefined),
    markPasswordResetTokenUsed: jest.fn().mockResolvedValue(undefined),
    updateUserPassword: jest.fn().mockResolvedValue(undefined),
    revokeAllRefreshTokensForUser: jest.fn().mockResolvedValue(undefined),
    revokeOtherRefreshTokenFamiliesForUser: jest.fn().mockResolvedValue(undefined),
    findActiveRefreshTokensForUser: jest
      .fn()
      .mockResolvedValue(overrides?.activeRefreshTokens ?? []),
  } as unknown as AuthRepository;

  const mailer = { send: jest.fn().mockResolvedValue(undefined) } as unknown as MailerPort;
  const auditService = {
    record: jest.fn().mockResolvedValue(undefined),
  } as unknown as AuditService;

  const tenantRow = overrides?.tenantRow ?? {
    id: "tenant-1",
    name: "Acme",
    legalName: null,
    taxId: null,
    phone: null,
    theme: null,
    address: null,
    timezone: "America/Mexico_City",
    currency: "MXN",
    templateChoice: null,
    businessType: null,
    onboarded: false,
    folioLanguage: "es",
    monthlySalesGoal: null,
    discountCodeSetAt: null,
    discountMaxPercent: null,
  };
  const negocioDesactivado = jest
    .fn()
    .mockResolvedValue({ suspendedAt: overrides?.tenantSuspendedAt ?? null });
  const tx = {
    tenant: {
      findUniqueOrThrow: jest.fn().mockResolvedValue(tenantRow),
      findUnique: negocioDesactivado,
    },
  };
  const prisma = {
    withTenantContext: jest.fn((_tenantId: string, fn: (tx: unknown) => unknown) => fn(tx)),
    // `tenants` no tiene RLS: el login lo lee fuera de la transacción.
    tenant: { findUnique: negocioDesactivado },
  } as unknown as PrismaService;

  const tokenService = {
    signAccessToken: jest.fn().mockReturnValue(overrides?.signResult ?? "signed-access-token"),
  } as unknown as TokenService;

  const refreshTokenService = {
    buildExpiry: jest.fn().mockReturnValue(new Date(NOW.getTime() + 7 * 24 * 60 * 60 * 1000)),
    isFamilyOverCap: jest.fn().mockReturnValue(overrides?.isFamilyOverCap ?? false),
    markUsedOrRevokeFamily: jest.fn().mockResolvedValue(overrides?.rotateResult ?? "rotated"),
    // F10-SEC2-15: la gracia se decide con el mismo reloj que el servicio real.
    isWithinReuseGrace: jest.fn(
      (usedAt: Date | null, revokedAt: Date | null) =>
        usedAt !== null && revokedAt === null && NOW.getTime() - usedAt.getTime() <= 30_000,
    ),
    revokeFamily: jest.fn().mockResolvedValue(undefined),
  } as unknown as RefreshTokenService;

  const configService = {
    get: (key: string) => ENV_DEFAULTS[key],
  } as unknown as ConfigService<Env, true>;

  const redis: FakeRedis = {
    set: jest.fn().mockResolvedValue("OK"),
    del: jest.fn().mockResolvedValue(1),
    eval: jest.fn().mockResolvedValue(0),
  };

  const entitlements = {
    resolve: jest.fn().mockResolvedValue({
      planCode: "plus",
      planName: "Plus",
      status: "trialing",
      billingCycle: null,
      writeAccess: true,
      stockControl: true,
      dailySalesLimit: null,
      maxUsers: 20,
      maxWarehouses: 10,
      features: {
        pos: true,
        compositions: true,
        quotes: true,
        movements: true,
        transfers: true,
        lots: true,
        custom_fields: true,
        custom_roles: true,
        purchase_orders: true,
        reports: true,
        reports_export: true,
      },
      trialEndsAt: null,
      dueAt: null,
      graceEndsAt: null,
    }),
  };

  // El TermsService es el de VERDAD (no un doble): su lógica es la que decide
  // si el registro exige la casilla, y probarla contra un mock sería probar el
  // mock. Lo único inyectado es la versión vigente.
  const termsService = new TermsService(
    overrides?.termsVersion ?? null,
    prisma,
    auditService,
    clock,
  );

  // F10-PASSKEY: aquí nadie tiene passkey; el segundo paso lo cubre el e2e
  // `auth-passkeys`, con la firma de verdad.
  const secondStep = {
    start: jest.fn().mockResolvedValue(null),
    cancelPending: jest.fn().mockResolvedValue(undefined),
  };

  // F10-PASSKEY-05: aquí a nadie se le limita a los equipos autorizados; lo
  // cubre el e2e `auth-trusted-devices`, con la cookie y la base de verdad.
  const deviceGate = {
    readPass: jest.fn().mockResolvedValue({ enabled: false, credential: null }),
    screen: jest.fn().mockResolvedValue(null),
    rejectCopy: jest.fn().mockResolvedValue(false),
    admit: jest.fn().mockResolvedValue({ allowed: true, deviceId: null }),
  };

  const service = new AuthService(
    tenantsService,
    hasher,
    clock,
    oneTimeTokenService,
    authRepository,
    mailer,
    auditService,
    prisma,
    tokenService,
    refreshTokenService,
    configService,
    redis as never,
    entitlements as never,
    termsService,
    secondStep as never,
    deviceGate as never,
  );

  return {
    service,
    tenantsService,
    termsService,
    hasher,
    oneTimeTokenService,
    authRepository,
    mailer,
    auditService,
    prisma,
    tokenService,
    refreshTokenService,
    redis,
    tx,
  };
}

async function initService(overrides?: Parameters<typeof buildService>[0]) {
  const built = buildService(overrides);
  await built.service.onModuleInit();
  return built;
}

function activeUser(overrides?: Record<string, unknown>) {
  return {
    id: "user-1",
    tenantId: "tenant-1",
    email: "owner@acme.test",
    passwordHash: "real-hash",
    status: "active",
    emailVerifiedAt: NOW,
    firstName: "Ana",
    locale: "es",
    ...overrides,
  };
}

const registerInput = {
  tenantName: "Acme",
  email: "owner@acme.test",
  password: "twelve-characters",
  firstName: "Ana",
  lastName: "Pérez",
};

describe("AuthService.registerTenant (AUTH-REQ-01)", () => {
  it("hashea la password ANTES de llamar a tenantsService.provision (AD-1: fuera de toda tx)", async () => {
    const { service, hasher, tenantsService } = buildService();

    await service.registerTenant(registerInput, { ip: "127.0.0.1", userAgent: "jest" });

    expect(hasher.hash).toHaveBeenCalledWith("twelve-characters");
    expect(tenantsService.provision).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerPasswordHash: "hashed-password",
        ownerEmail: "owner@acme.test",
      }),
    );
  });

  it("registro exitoso crea el token de verificación (TTL 24h) y dispara el mail best-effort", async () => {
    const { service, authRepository, mailer } = buildService();

    const result = await service.registerTenant(registerInput, {});

    expect(result).toEqual({ tenantId: "tenant-1", userId: "user-1" });
    expect(authRepository.createEmailVerificationToken).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      userId: "user-1",
      tokenHash: "hash-token",
      expiresAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
    });
    expect(mailer.send).toHaveBeenCalledWith({
      to: "owner@acme.test",
      template: "verify-email",
      vars: { firstName: "Ana", link: "https://app.example.com/verify-email#token=raw-token" },
      locale: "es",
    });
  });

  it("email ya existe (P2002 de Prisma) → 409 auth.email_taken", async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
      code: "P2002",
      clientVersion: "test",
    });
    const { service } = buildService({ provisionError: p2002 });

    const error = await service.registerTenant(registerInput, {}).catch((e) => e);

    expect(error).toBeInstanceOf(ConflictException);
    expect(error).toMatchObject({ response: { message: "auth.email_taken" } });
  });

  it("un fallo del mailer NUNCA rompe la respuesta (best-effort, AD-9)", async () => {
    const { service, mailer } = buildService();
    (mailer.send as jest.Mock).mockRejectedValue(new Error("smtp caído"));

    await expect(service.registerTenant(registerInput, {})).resolves.toEqual({
      tenantId: "tenant-1",
      userId: "user-1",
    });
  });
});

/**
 * F11-SITE-LEGAL-02 — la casilla del registro, en sus DOS estados.
 *
 * El estado DORMIDO es el que corre en producción hoy, así que va primero: un
 * alta sin `acceptTerms` tiene que comportarse EXACTAMENTE como antes de que
 * existiera este código.
 */
describe("AuthService.registerTenant y la aceptación de términos (F11-SITE-LEGAL-02)", () => {
  it("dormido: el alta sin casilla pasa y no sella nada en el usuario", async () => {
    const { service, tenantsService } = buildService({ termsVersion: null });

    await expect(service.registerTenant(registerInput, {})).resolves.toEqual({
      tenantId: "tenant-1",
      userId: "user-1",
    });
    expect(tenantsService.provision).toHaveBeenCalledWith(
      expect.objectContaining({ termsAcceptance: null }),
    );
  });

  it("dormido: un `acceptTerms` que llegue igual se IGNORA, no se sella", async () => {
    const { service, tenantsService } = buildService({ termsVersion: null });

    await service.registerTenant({ ...registerInput, acceptTerms: true }, {});

    expect(tenantsService.provision).toHaveBeenCalledWith(
      expect.objectContaining({ termsAcceptance: null }),
    );
  });

  it("encendido: sin `acceptTerms` responde 400 con su clave y NO crea el negocio", async () => {
    const { service, tenantsService, hasher } = buildService({ termsVersion: "2026-10-01" });

    const error = await service.registerTenant(registerInput, {}).catch((e) => e);

    expect(error).toBeInstanceOf(BadRequestException);
    expect(error).toMatchObject({ response: { message: "auth.terms_not_accepted" } });
    expect(tenantsService.provision).not.toHaveBeenCalled();
    // El portero va ANTES del hash: rechazar un alta no debe costar los
    // ~100ms de argon2 que un robot podría gastar en serie.
    expect(hasher.hash).not.toHaveBeenCalled();
  });

  it("encendido: con UNA sola de las dos casillas responde 400 y NO crea el negocio", async () => {
    const { service, tenantsService } = buildService({ termsVersion: "2026-10-01" });

    for (const parcial of [{ acceptTerms: true }, { acceptPrivacy: true }]) {
      const error = await service
        .registerTenant({ ...registerInput, ...parcial }, {})
        .catch((e) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error).toMatchObject({ response: { message: "auth.terms_not_accepted" } });
    }
    expect(tenantsService.provision).not.toHaveBeenCalled();
  });

  it("encendido: `acceptTerms: false` tampoco alcanza — se exige el true literal", async () => {
    const { service } = buildService({ termsVersion: "2026-10-01" });

    await expect(
      service.registerTenant({ ...registerInput, acceptTerms: false }, {}),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("encendido: con la casilla marcada, el owner nace con versión y fecha selladas", async () => {
    const { service, tenantsService } = buildService({ termsVersion: "2026-10-01" });

    await service.registerTenant({ ...registerInput, acceptTerms: true, acceptPrivacy: true }, {});

    expect(tenantsService.provision).toHaveBeenCalledWith(
      expect.objectContaining({
        termsAcceptance: { termsVersion: "2026-10-01", termsAcceptedAt: NOW },
      }),
    );
  });
});

describe("AuthService.verifyEmail (AUTH-REQ-02)", () => {
  it("token válido → activa el usuario, marca el token usado y audita, dentro de withTenantContext", async () => {
    const tokenRow = {
      id: "tok-1",
      tenantId: "tenant-1",
      userId: "user-1",
      usedAt: null,
      expiresAt: new Date(NOW.getTime() + 1000),
    };
    const { service, authRepository, auditService, prisma, tx } = buildService({ tokenRow });

    await service.verifyEmail("raw-token", { ip: "127.0.0.1", userAgent: "jest" });

    expect(prisma.withTenantContext).toHaveBeenCalledWith("tenant-1", expect.any(Function));
    expect(authRepository.activateUser).toHaveBeenCalledWith(tx, "user-1", NOW);
    expect(authRepository.markEmailVerificationTokenUsed).toHaveBeenCalledWith(tx, "tok-1", NOW);
    expect(auditService.record).toHaveBeenCalledWith(tx, {
      tenantId: "tenant-1",
      userId: "user-1",
      action: "auth.email.verified",
      resourceType: "user",
      resourceId: "user-1",
      ip: "127.0.0.1",
      userAgent: "jest",
    });
  });

  it("token inexistente → 400 auth.token_invalid", async () => {
    const { service } = buildService({ tokenRow: null });

    await expect(service.verifyEmail("token-cualquiera", {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.verifyEmail("token-cualquiera", {})).rejects.toMatchObject({
      response: { message: "auth.token_invalid" },
    });
  });

  it("token ya usado → 400 auth.token_invalid (misma clave que inexistente/expirado)", async () => {
    const tokenRow = {
      id: "tok-1",
      tenantId: "tenant-1",
      userId: "user-1",
      usedAt: new Date(NOW.getTime() - 1000),
      expiresAt: new Date(NOW.getTime() + 1000),
    };
    const { service } = buildService({ tokenRow });

    await expect(service.verifyEmail("raw-token", {})).rejects.toMatchObject({
      response: { message: "auth.token_invalid" },
    });
  });

  it("token expirado → 400 auth.token_invalid", async () => {
    const tokenRow = {
      id: "tok-1",
      tenantId: "tenant-1",
      userId: "user-1",
      usedAt: null,
      expiresAt: new Date(NOW.getTime() - 1000),
    };
    const { service } = buildService({ tokenRow });

    await expect(service.verifyEmail("raw-token", {})).rejects.toMatchObject({
      response: { message: "auth.token_invalid" },
    });
  });
});

describe("AuthService.login (AUTH-REQ-03/04 — a prueba de enumeración)", () => {
  const loginInput = { email: "owner@acme.test", password: "twelve-characters" };

  it("email inexistente → verifica contra el hash dummy (timing constante) y 401 auth.invalid_credentials", async () => {
    const { service, hasher, authRepository } = await initService({
      resolveTenantByEmailResult: null,
    });

    await expect(service.login(loginInput, {})).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(service.login(loginInput, {})).rejects.toMatchObject({
      response: { message: "auth.invalid_credentials" },
    });
    // El dummy hash se precomputa una vez en onModuleInit; cada intento
    // fallido con email inexistente vuelve a verificar contra ÉL.
    expect(hasher.verify).toHaveBeenCalledWith("hashed-password", "twelve-characters");
    expect(authRepository.findUserByTenantAndEmail).not.toHaveBeenCalled();
  });

  it("password incorrecto → MISMA clave 401 auth.invalid_credentials que email inexistente, audita login_failed", async () => {
    const { service, hasher, auditService, tx } = await initService({
      userRow: activeUser(),
      verifyResult: false,
    });
    (hasher.verify as jest.Mock).mockResolvedValueOnce(false);

    await expect(service.login(loginInput, { ip: "1.2.3.4" })).rejects.toMatchObject({
      response: { message: "auth.invalid_credentials" },
    });
    expect(auditService.record).toHaveBeenCalledWith(tx, {
      tenantId: "tenant-1",
      userId: "user-1",
      action: "auth.login.failed",
      resourceType: "user",
      resourceId: "user-1",
      ip: "1.2.3.4",
      userAgent: undefined,
    });
  });

  it("usuario invitado sin password (passwordHash null) → 401 auth.invalid_credentials, verifica contra dummy", async () => {
    const { service, hasher } = await initService({
      userRow: activeUser({ passwordHash: null }),
    });

    await expect(service.login(loginInput, {})).rejects.toMatchObject({
      response: { message: "auth.invalid_credentials" },
    });
    expect(hasher.verify).toHaveBeenCalledWith("hashed-password", "twelve-characters");
  });

  it("usuario suspendido con password correcto → 403 auth.account_suspended", async () => {
    const { service } = await initService({
      userRow: activeUser({ status: "suspended" }),
    });

    await expect(service.login(loginInput, {})).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.login(loginInput, {})).rejects.toMatchObject({
      response: { message: "auth.account_suspended" },
    });
  });

  it("negocio DESACTIVADO con password correcto → 403 auth.tenant_suspended, sin sesión (F7-LIFECYCLE-04)", async () => {
    const { service, authRepository } = await initService({
      userRow: activeUser(),
      tenantSuspendedAt: new Date("2026-08-01T00:00:00.000Z"),
    });

    await expect(service.login(loginInput, {})).rejects.toMatchObject({
      status: 403,
      response: { message: "auth.tenant_suspended" },
    });
    expect(authRepository.createRefreshToken).not.toHaveBeenCalled();
  });

  it("email no verificado con password correcto → 403 auth.email_not_verified", async () => {
    const { service } = await initService({
      userRow: activeUser({ emailVerifiedAt: null }),
    });

    await expect(service.login(loginInput, {})).rejects.toMatchObject({
      response: { message: "auth.email_not_verified" },
    });
  });

  // W2 del verify de f1-auth, cobrado en producción (2026-08-14): el throttle
  // contaba también los logins EXITOSOS, así que 5 entradas legítimas en 15
  // min dejaban al usuario —y a su oficina detrás del mismo NAT— sin poder
  // loguearse. Acertar la password prueba que no eres un atacante adivinando.
  //
  // F10-SEC2-11: pero acertar tampoco borra los fallos de los demás. Se borra
  // la cuenta de SU correo en esa IP (sus propios errores) y a la IP y al tope
  // del correo se les devuelve solo el intento que salió bien.
  it("un login EXITOSO borra la cuenta de su correo en esa IP y devuelve su intento a la IP y al tope del correo", async () => {
    const { service, redis } = await initService({
      userRow: activeUser(),
      permissions: [],
    });
    const email = loginInput.email.toLowerCase();

    await service.login(loginInput, { ip: "1.2.3.4", userAgent: "jest" });

    expect(redis.del).toHaveBeenCalledWith(`throttle:auth-email-ip:1.2.3.4/${email}`);
    expect(redis.eval).toHaveBeenCalledWith(
      expect.any(String),
      2,
      "throttle:auth-ip:1.2.3.4",
      `throttle:auth-email:${email}`,
    );
    // La cuenta de la IP ya no se borra: los fallos de antes siguen contando.
    for (const llamada of redis.del.mock.calls) {
      expect(llamada).not.toContain("throttle:auth-ip:1.2.3.4");
    }
  });

  it("un login FALLIDO no libera nada: los intentos malos siguen acumulando", async () => {
    const { service, redis } = await initService({
      userRow: activeUser(),
      verifyResult: false,
    });

    await expect(service.login(loginInput, { ip: "1.2.3.4" })).rejects.toBeDefined();

    expect(redis.del).not.toHaveBeenCalled();
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it.each([
    ["borrar la cuenta del par", "del"],
    ["devolver el intento", "eval"],
  ] as const)("si Redis cae al %s, el login NO se rompe (fail-open)", async (_caso, metodo) => {
    const { service, redis } = await initService({
      userRow: activeUser(),
      permissions: [],
    });
    redis[metodo].mockRejectedValueOnce(new Error("redis caído"));

    await expect(
      service.login(loginInput, { ip: "1.2.3.4", userAgent: "jest" }),
    ).resolves.toMatchObject({ accessToken: expect.any(String) });
  });

  it("login exitoso: crea refresh token con familyId nuevo, audita login_success, firma access con claims completos", async () => {
    const { service, authRepository, auditService, tokenService, tx } = await initService({
      userRow: activeUser(),
      permissions: ["sales:create"],
      signResult: "access-token-abc",
    });

    const result = await service.login(loginInput, { ip: "1.2.3.4", userAgent: "jest" });

    expect(authRepository.createRefreshToken).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        tenantId: "tenant-1",
        userId: "user-1",
        tokenHash: "hash-token",
        familyId: expect.any(String),
      }),
    );
    expect(auditService.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: "auth.login.success", userId: "user-1" }),
    );
    expect(tokenService.signAccessToken).toHaveBeenCalledWith({
      sub: "user-1",
      tenantId: "tenant-1",
      permissions: ["sales:create"],
      locale: "es",
    });
    expect(result).toEqual({
      accessToken: "access-token-abc",
      expiresIn: 15 * 60,
      refreshToken: "raw-token",
      refreshExpiresAt: expect.any(Date),
      user: {
        id: "user-1",
        email: "owner@acme.test",
        firstName: "Ana",
        locale: "es",
        permissions: ["sales:create"],
        // F1-WEB-ONBOARD-01 (A1 del design): MISMO shape que `MeProfile.tenant`
        // (users.service.ts) — ver el contrato en tenants-me.e2e-spec.ts.
        tenant: {
          id: "tenant-1",
          name: "Acme",
          legalName: null,
          taxId: null,
          phone: null,
          theme: null,
          address: null,
          timezone: "America/Mexico_City",
          currency: "MXN",
          templateChoice: null,
          businessType: null,
          onboarded: false,
          folioLanguage: "es",
          monthlySalesGoal: null,
          discountCodeSetAt: null,
          discountMaxPercent: null,
        },
        // F7-WEB-01 (A1): MISMO shape que el otro emisor — ver
        // subscription.types.spec.ts para la matemática de daysLeft.
        subscription: expect.objectContaining({
          planCode: "plus",
          status: "trialing",
          daysLeft: null,
          writeAccess: true,
        }),
        // F11-SITE-LEGAL-03: dormido es SIEMPRE false — el front no pinta
        // ningún diálogo mientras no haya una versión vigente.
        mustAcceptTerms: false,
      },
    });
  });
});

/**
 * F11-SITE-LEGAL-03 — el aviso que viaja en la sesión. Es un booleano y no la
 * versión: el front no tiene que saber comparar nada, solo si abre el diálogo.
 */
describe("AuthService.login y mustAcceptTerms (F11-SITE-LEGAL-03)", () => {
  async function loginCon(termsVersion: string | null, userTermsVersion: string | null) {
    const { service } = await initService({
      termsVersion,
      userRow: activeUser({ termsVersion: userTermsVersion }),
    });
    const result = await service.login(
      { email: "owner@acme.test", password: "twelve-characters" },
      {},
    );
    if (!("user" in result)) throw new Error("Esta cuenta no tiene segundo paso");
    return result;
  }

  it("dormido: nunca pide aceptar, ni a quien nunca aceptó", async () => {
    expect((await loginCon(null, null)).user.mustAcceptTerms).toBe(false);
  });

  it("encendido: quien nunca aceptó tiene que aceptar", async () => {
    expect((await loginCon("2026-10-01", null)).user.mustAcceptTerms).toBe(true);
  });

  it("encendido: quien aceptó una versión VIEJA vuelve a aceptar", async () => {
    expect((await loginCon("2026-10-01", "2026-09-01")).user.mustAcceptTerms).toBe(true);
  });

  it("encendido: quien ya aceptó la vigente entra sin diálogo", async () => {
    expect((await loginCon("2026-10-01", "2026-10-01")).user.mustAcceptTerms).toBe(false);
  });
});

describe("AuthService.refresh (AUTH-REQ-05/06/11)", () => {
  it("sin cookie → 401 auth.missing_refresh_token", async () => {
    const { service } = buildService();

    await expect(service.refresh(undefined, {})).rejects.toMatchObject({
      response: { message: "auth.missing_refresh_token" },
    });
  });

  it("token inexistente → 401 auth.invalid_refresh_token", async () => {
    const { service } = buildService({ refreshRow: null });

    await expect(service.refresh("raw-cookie", {})).rejects.toMatchObject({
      response: { message: "auth.invalid_refresh_token" },
    });
  });

  /**
   * F10-SEC2-15 — un token usado hace 1 s es una respuesta perdida: sigue a la
   * rotación, que lo reconoce como gracia y emite otro de la misma familia.
   */
  it("usedAt dentro de la gracia → no revoca: emite otro token de la misma familia", async () => {
    const refreshRow = {
      id: "rt-1",
      tenantId: "tenant-1",
      userId: "user-1",
      familyId: "family-1",
      usedAt: new Date(NOW.getTime() - 1000),
      revokedAt: null,
      expiresAt: new Date(NOW.getTime() + 1000),
    };
    const { service, refreshTokenService, auditService } = buildService({
      refreshRow,
      userRow: activeUser(),
      rotateResult: "grace",
    });

    const result = await service.refresh("raw-cookie", { ip: "1.2.3.4" });

    expect(result.accessToken).toBe("signed-access-token");
    expect(refreshTokenService.revokeFamily).not.toHaveBeenCalled();
    expect(auditService.record).not.toHaveBeenCalled();
  });

  it("REUSE (usedAt ya seteado) → revoca TODA la familia, audita reuse_detected, 401 auth.token_reused", async () => {
    const refreshRow = {
      id: "rt-1",
      tenantId: "tenant-1",
      userId: "user-1",
      familyId: "family-1",
      // Pasada la ventana de gracia de 30 s (F10-SEC2-15).
      usedAt: new Date(NOW.getTime() - 60_000),
      revokedAt: null,
      expiresAt: new Date(NOW.getTime() + 1000),
    };
    const { service, refreshTokenService, auditService, tx } = buildService({ refreshRow });

    await expect(service.refresh("raw-cookie", { ip: "1.2.3.4" })).rejects.toMatchObject({
      response: { message: "auth.token_reused" },
    });
    expect(refreshTokenService.revokeFamily).toHaveBeenCalledWith(tx, "family-1");
    expect(auditService.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "auth.refresh.reuse_detected",
        resourceType: "refresh_token_family",
        resourceId: "family-1",
      }),
    );
  });

  it("token expirado → 401 auth.invalid_refresh_token", async () => {
    const refreshRow = {
      id: "rt-1",
      tenantId: "tenant-1",
      userId: "user-1",
      familyId: "family-1",
      usedAt: null,
      revokedAt: null,
      expiresAt: new Date(NOW.getTime() - 1000),
    };
    const { service } = buildService({ refreshRow });

    await expect(service.refresh("raw-cookie", {})).rejects.toMatchObject({
      response: { message: "auth.invalid_refresh_token" },
    });
  });

  it("familia sobre el cap (REFRESH_FAMILY_MAX_DAYS) → 401 auth.invalid_refresh_token", async () => {
    const refreshRow = {
      id: "rt-1",
      tenantId: "tenant-1",
      userId: "user-1",
      familyId: "family-1",
      usedAt: null,
      revokedAt: null,
      expiresAt: new Date(NOW.getTime() + 1000),
    };
    const { service } = buildService({
      refreshRow,
      oldestFamilyCreatedAt: new Date(NOW.getTime() - 31 * 24 * 60 * 60 * 1000),
      isFamilyOverCap: true,
    });

    await expect(service.refresh("raw-cookie", {})).rejects.toMatchObject({
      response: { message: "auth.invalid_refresh_token" },
    });
  });

  it("usuario suspendido mid-session → 403 auth.account_suspended, SIN emitir tokens nuevos", async () => {
    const refreshRow = {
      id: "rt-1",
      tenantId: "tenant-1",
      userId: "user-1",
      familyId: "family-1",
      usedAt: null,
      revokedAt: null,
      expiresAt: new Date(NOW.getTime() + 1000),
    };
    const { service, authRepository, refreshTokenService, tx } = buildService({
      refreshRow,
      userRow: activeUser({ status: "suspended" }),
    });

    await expect(service.refresh("raw-cookie", {})).rejects.toMatchObject({
      response: { message: "auth.account_suspended" },
    });
    expect(authRepository.createRefreshToken).not.toHaveBeenCalled();
    // W7 (verify #271): sin esto el refresh token de un usuario suspendido
    // queda vivo (usedAt=null, revokedAt=null) — si se levanta la
    // suspensión, una sesión robada previa revive.
    expect(refreshTokenService.revokeFamily).toHaveBeenCalledWith(tx, "family-1");
  });

  it("negocio DESACTIVADO mid-session → 403 auth.tenant_suspended, revoca la familia y no emite tokens (F7-LIFECYCLE-04)", async () => {
    const refreshRow = {
      id: "rt-1",
      tenantId: "tenant-1",
      userId: "user-1",
      familyId: "family-1",
      usedAt: null,
      revokedAt: null,
      expiresAt: new Date(NOW.getTime() + 1000),
    };
    const { service, authRepository, refreshTokenService, tx } = buildService({
      refreshRow,
      userRow: activeUser(),
      tenantSuspendedAt: new Date("2026-08-01T00:00:00.000Z"),
    });

    await expect(service.refresh("raw-cookie", {})).rejects.toMatchObject({
      status: 403,
      response: { message: "auth.tenant_suspended" },
    });
    expect(authRepository.createRefreshToken).not.toHaveBeenCalled();
    expect(refreshTokenService.revokeFamily).toHaveBeenCalledWith(tx, "family-1");
  });

  it("affectedRows=0 en el UPDATE condicional (reuse concurrente) → 401 auth.token_reused, audita", async () => {
    const refreshRow = {
      id: "rt-1",
      tenantId: "tenant-1",
      userId: "user-1",
      familyId: "family-1",
      usedAt: null,
      revokedAt: null,
      expiresAt: new Date(NOW.getTime() + 1000),
    };
    const { service, auditService, tx } = buildService({
      refreshRow,
      userRow: activeUser(),
      rotateResult: "reused",
    });

    await expect(service.refresh("raw-cookie", {})).rejects.toMatchObject({
      response: { message: "auth.token_reused" },
    });
    expect(auditService.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: "auth.refresh.reuse_detected" }),
    );
  });

  it("camino feliz: rota DENTRO de la misma familyId, re-resuelve permisos frescos, firma access nuevo", async () => {
    const refreshRow = {
      id: "rt-1",
      tenantId: "tenant-1",
      userId: "user-1",
      familyId: "family-1",
      usedAt: null,
      revokedAt: null,
      expiresAt: new Date(NOW.getTime() + 1000),
    };
    const { service, authRepository, tokenService, refreshTokenService, tx } = buildService({
      refreshRow,
      userRow: activeUser(),
      permissions: ["sales:read"],
      signResult: "new-access-token",
    });

    const result = await service.refresh("raw-cookie", {});

    expect(refreshTokenService.markUsedOrRevokeFamily).toHaveBeenCalledWith(tx, "rt-1", "family-1");
    expect(authRepository.createRefreshToken).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ familyId: "family-1", userId: "user-1" }),
    );
    expect(tokenService.signAccessToken).toHaveBeenCalledWith({
      sub: "user-1",
      tenantId: "tenant-1",
      permissions: ["sales:read"],
      locale: "es",
    });
    expect(result).toEqual({
      accessToken: "new-access-token",
      expiresIn: 15 * 60,
      refreshToken: "raw-token",
      refreshExpiresAt: expect.any(Date),
    });
  });
});

describe("AuthService.logout (AUTH-REQ-07)", () => {
  it("sin cookie → resuelve sin tocar el repositorio", async () => {
    const { service, authRepository } = buildService();

    await expect(service.logout(undefined, {})).resolves.toBeUndefined();
    expect(authRepository.findRefreshTokenByHash).not.toHaveBeenCalled();
  });

  it("token inexistente → resuelve en silencio (mismo resultado observable: 204)", async () => {
    const { service, refreshTokenService } = buildService({ refreshRow: null });

    await expect(service.logout("raw-cookie", {})).resolves.toBeUndefined();
    expect(refreshTokenService.revokeFamily).not.toHaveBeenCalled();
  });

  it("token válido → revoca la FAMILIA entera (no solo el token) y audita auth.logout", async () => {
    const refreshRow = { id: "rt-1", tenantId: "tenant-1", userId: "user-1", familyId: "family-1" };
    const { service, refreshTokenService, auditService, tx } = buildService({ refreshRow });

    await service.logout("raw-cookie", { ip: "1.2.3.4", userAgent: "jest" });

    expect(refreshTokenService.revokeFamily).toHaveBeenCalledWith(tx, "family-1");
    expect(auditService.record).toHaveBeenCalledWith(tx, {
      tenantId: "tenant-1",
      userId: "user-1",
      action: "auth.logout",
      resourceType: "user",
      resourceId: "user-1",
      ip: "1.2.3.4",
      userAgent: "jest",
    });
  });
});

describe("AuthService.forgotPassword (AUTH-REQ-08 — a prueba de enumeración)", () => {
  it("email inexistente → resuelve en silencio, SIN tocar el repo de tokens ni el mailer (202 idéntico afuera)", async () => {
    const { service, authRepository, mailer } = buildService({
      resolveTenantByEmailResult: null,
    });

    await expect(service.forgotPassword("nadie@acme.test", {})).resolves.toBeUndefined();
    expect(authRepository.invalidatePendingPasswordResetTokens).not.toHaveBeenCalled();
    expect(authRepository.createPasswordResetToken).not.toHaveBeenCalled();
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it("email existente → invalida tokens previos, crea uno nuevo (TTL 30min) y dispara el mail best-effort", async () => {
    const { service, authRepository, mailer, tx } = buildService({
      userRow: activeUser(),
    });

    await service.forgotPassword("owner@acme.test", { ip: "1.2.3.4", userAgent: "jest" });

    expect(authRepository.invalidatePendingPasswordResetTokens).toHaveBeenCalledWith("user-1", NOW);
    expect(authRepository.createPasswordResetToken).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      userId: "user-1",
      tokenHash: "hash-token",
      expiresAt: new Date(NOW.getTime() + 30 * 60 * 1000),
    });
    expect(mailer.send).toHaveBeenCalledWith({
      to: "owner@acme.test",
      template: "reset-password",
      vars: { firstName: "Ana", link: "https://app.example.com/reset-password#token=raw-token" },
      locale: "es",
    });
    void tx;
  });

  it("un fallo del mailer NUNCA rompe la respuesta (best-effort, AD-9)", async () => {
    const { service, mailer } = buildService({ userRow: activeUser() });
    (mailer.send as jest.Mock).mockRejectedValue(new Error("smtp caído"));

    await expect(service.forgotPassword("owner@acme.test", {})).resolves.toBeUndefined();
  });
});

/**
 * F10-MANFIX-11 — pedir otro correo de verificación. El MISMO molde que
 * forgot-password: resuelve en silencio en todos los casos (el controller
 * responde el mismo 202 afuera) y el trabajo real solo ocurre con una cuenta
 * que se registró sola y todavía no verifica su correo.
 */
describe("AuthService.resendVerification (F10-MANFIX-11 — a prueba de enumeración)", () => {
  /** La dueña recién registrada: tiene contraseña, nace `invited` y sin verificar. */
  function unverifiedOwner(overrides?: Record<string, unknown>) {
    return activeUser({ status: "invited", emailVerifiedAt: null, ...overrides });
  }

  function expectNothingSent(built: ReturnType<typeof buildService>) {
    expect(built.authRepository.invalidatePendingEmailVerificationTokens).not.toHaveBeenCalled();
    expect(built.authRepository.createEmailVerificationToken).not.toHaveBeenCalled();
    expect(built.mailer.send).not.toHaveBeenCalled();
  }

  it("email inexistente → resuelve en silencio, SIN tocar los tokens ni el mailer", async () => {
    const built = buildService({ resolveTenantByEmailResult: null });

    await expect(built.service.resendVerification("nadie@acme.test", {})).resolves.toBeUndefined();
    expectNothingSent(built);
  });

  it("cuenta ya verificada → resuelve en silencio y no manda nada", async () => {
    const built = buildService({ userRow: activeUser() });

    await expect(built.service.resendVerification("owner@acme.test", {})).resolves.toBeUndefined();
    expectNothingSent(built);
  });

  it("invitado sin contraseña → no manda nada: verificarlo lo dejaría activo y SIN contraseña (su camino es la invitación)", async () => {
    const built = buildService({ userRow: unverifiedOwner({ passwordHash: null }) });

    await expect(built.service.resendVerification("owner@acme.test", {})).resolves.toBeUndefined();
    expectNothingSent(built);
  });

  it("usuario suspendido → no manda nada: verificar lo reactivaría, y la suspensión es administrativa", async () => {
    const built = buildService({ userRow: unverifiedOwner({ status: "suspended" }) });

    await expect(built.service.resendVerification("owner@acme.test", {})).resolves.toBeUndefined();
    expectNothingSent(built);
  });

  it("cuenta sin verificar → invalida los enlaces previos, crea uno nuevo (TTL 24h) y manda el mismo correo del registro", async () => {
    const { service, authRepository, mailer } = buildService({
      userRow: unverifiedOwner({ locale: "en" }),
    });

    await service.resendVerification("owner@acme.test", { ip: "1.2.3.4", userAgent: "jest" });

    expect(authRepository.invalidatePendingEmailVerificationTokens).toHaveBeenCalledWith(
      "user-1",
      NOW,
    );
    expect(authRepository.createEmailVerificationToken).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      userId: "user-1",
      tokenHash: "hash-token",
      expiresAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
    });
    // Invalidar DESPUÉS de crear mataría también el enlace recién emitido.
    const invalidateOrder = (authRepository.invalidatePendingEmailVerificationTokens as jest.Mock)
      .mock.invocationCallOrder[0] as number;
    const createOrder = (authRepository.createEmailVerificationToken as jest.Mock).mock
      .invocationCallOrder[0] as number;
    expect(invalidateOrder).toBeLessThan(createOrder);
    // El idioma es el de la cuenta: quien pide el reenvío no elige en qué idioma le llega.
    expect(mailer.send).toHaveBeenCalledWith({
      to: "owner@acme.test",
      template: "verify-email",
      vars: { firstName: "Ana", link: "https://app.example.com/verify-email#token=raw-token" },
      locale: "en",
    });
  });

  it("un fallo del mailer NUNCA rompe la respuesta (best-effort, AD-9)", async () => {
    const { service, mailer } = buildService({ userRow: unverifiedOwner() });
    (mailer.send as jest.Mock).mockRejectedValue(new Error("smtp caído"));

    await expect(service.resendVerification("owner@acme.test", {})).resolves.toBeUndefined();
  });
});

describe("AuthService.resetPassword (AUTH-REQ-09/10/13)", () => {
  const validTokenRow = {
    id: "prt-1",
    tenantId: "tenant-1",
    userId: "user-1",
    usedAt: null,
    expiresAt: new Date(NOW.getTime() + 1000),
  };

  it("token inexistente → 400 auth.token_invalid", async () => {
    const { service } = buildService({ passwordResetTokenRow: null });

    await expect(
      service.resetPassword("token-cualquiera", "twelve-characters", {}),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.resetPassword("token-cualquiera", "twelve-characters", {}),
    ).rejects.toMatchObject({ response: { message: "auth.token_invalid" } });
  });

  it("token ya usado → 400 auth.token_invalid (misma clave que inexistente/expirado)", async () => {
    const { service } = buildService({
      passwordResetTokenRow: { ...validTokenRow, usedAt: new Date(NOW.getTime() - 1000) },
    });

    await expect(service.resetPassword("raw-token", "twelve-characters", {})).rejects.toMatchObject(
      { response: { message: "auth.token_invalid" } },
    );
  });

  it("token expirado → 400 auth.token_invalid", async () => {
    const { service } = buildService({
      passwordResetTokenRow: { ...validTokenRow, expiresAt: new Date(NOW.getTime() - 1000) },
    });

    await expect(service.resetPassword("raw-token", "twelve-characters", {})).rejects.toMatchObject(
      { response: { message: "auth.token_invalid" } },
    );
  });

  it("token válido: hashea AFUERA de la tx, actualiza password, marca token usado, revoca TODOS los refresh, audita, bumpea perm-epoch", async () => {
    const { service, hasher, authRepository, auditService, refreshTokenService, redis, tx } =
      buildService({ passwordResetTokenRow: validTokenRow, userRow: activeUser() });

    await service.resetPassword("raw-token", "twelve-characters", {
      ip: "1.2.3.4",
      userAgent: "jest",
    });

    expect(hasher.hash).toHaveBeenCalledWith("twelve-characters");
    expect(authRepository.updateUserPassword).toHaveBeenCalledWith(
      tx,
      "user-1",
      "hashed-password",
      null,
      false,
    );
    expect(authRepository.markPasswordResetTokenUsed).toHaveBeenCalledWith(tx, "prt-1", NOW);
    // AUTH-REQ-09: TODAS las familias, no solo una — a diferencia de logout.
    expect(authRepository.revokeAllRefreshTokensForUser).toHaveBeenCalledWith(tx, "user-1", NOW);
    expect(refreshTokenService.revokeFamily).not.toHaveBeenCalled();
    expect(auditService.record).toHaveBeenCalledWith(tx, {
      tenantId: "tenant-1",
      userId: "user-1",
      action: "auth.password.reset",
      resourceType: "user",
      resourceId: "user-1",
      ip: "1.2.3.4",
      userAgent: "jest",
    });
    // AD-8: SET sin TTL, valor en segundos (misma unidad que `iat`).
    expect(redis.set).toHaveBeenCalledWith(
      "perm-epoch:user-1",
      String(Math.floor(NOW.getTime() / 1000)),
    );
  });

  it("si emailVerifiedAt era NULL, el reset lo setea (usar el link prueba el control del email)", async () => {
    const { service, authRepository, tx } = buildService({
      passwordResetTokenRow: validTokenRow,
      userRow: activeUser({ emailVerifiedAt: null }),
    });

    await service.resetPassword("raw-token", "twelve-characters", {});

    expect(authRepository.updateUserPassword).toHaveBeenCalledWith(
      tx,
      "user-1",
      "hashed-password",
      NOW,
      false,
    );
  });

  it("usuario invited que verifica vía reset → status pasa a active (misma semántica que verify-email; sin esto loguea pero el primer refresh lo expulsa)", async () => {
    const { service, authRepository, tx } = buildService({
      passwordResetTokenRow: validTokenRow,
      userRow: activeUser({ status: "invited", emailVerifiedAt: null }),
    });

    await service.resetPassword("raw-token", "twelve-characters", {});

    expect(authRepository.updateUserPassword).toHaveBeenCalledWith(
      tx,
      "user-1",
      "hashed-password",
      NOW,
      true,
    );
  });

  it("usuario suspended NUNCA se promueve a active vía reset (la suspensión es decisión administrativa, no de verificación)", async () => {
    const { service, authRepository, tx } = buildService({
      passwordResetTokenRow: validTokenRow,
      userRow: activeUser({ status: "suspended", emailVerifiedAt: null }),
    });

    await service.resetPassword("raw-token", "twelve-characters", {});

    expect(authRepository.updateUserPassword).toHaveBeenCalledWith(
      tx,
      "user-1",
      "hashed-password",
      NOW,
      false,
    );
  });

  it("un fallo de Redis al bumpear el epoch NO rompe el reset (fail-open, igual que JwtAuthGuard)", async () => {
    const { service, redis } = buildService({
      passwordResetTokenRow: validTokenRow,
      userRow: activeUser(),
    });
    redis.set.mockRejectedValue(new Error("redis caído"));

    await expect(
      service.resetPassword("raw-token", "twelve-characters", {}),
    ).resolves.toBeUndefined();
  });
});

/**
 * F1-WEB-AUTH-10 / W1 del backlog de f1-auth. La secuencia es la parte
 * peligrosa: verificar → validar → hashear afuera → tx → bump epoch →
 * FIRMAR. Cada test de acá defiende un eslabón.
 */
describe("AuthService.changePassword (W1 f1-auth — AUTH-REQ-10/13)", () => {
  const authUser = {
    userId: "user-1",
    tenantId: "tenant-1",
    permissions: ["products:read"],
    locale: "es" as const,
  };

  it("password actual incorrecta → 401 auth.invalid_credentials (misma clave que login) y NO toca el password", async () => {
    const { service, authRepository, hasher } = await initService({
      userRow: activeUser(),
      verifyResult: false,
    });

    await expect(
      service.changePassword(
        authUser,
        { currentPassword: "la-que-no-es", newPassword: "brand-new-password-12" },
        "raw-cookie",
        {},
      ),
    ).rejects.toMatchObject({ response: { message: "auth.invalid_credentials" } });

    expect(authRepository.updateUserPassword).not.toHaveBeenCalled();
    // (el único `hash` que sí ocurrió es el del dummy anti-timing de onModuleInit)
    expect(hasher.hash).not.toHaveBeenCalledWith("brand-new-password-12");
  });

  it("password actual incorrecta: audita el intento fallido (auth.password.change_failed)", async () => {
    const { service, auditService, tx } = await initService({
      userRow: activeUser(),
      verifyResult: false,
    });

    await expect(
      service.changePassword(
        authUser,
        { currentPassword: "la-que-no-es", newPassword: "brand-new-password-12" },
        "raw-cookie",
        { ip: "1.2.3.4", userAgent: "jest" },
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(auditService.record).toHaveBeenCalledWith(tx, {
      tenantId: "tenant-1",
      userId: "user-1",
      action: "auth.password.change_failed",
      resourceType: "user",
      resourceId: "user-1",
      ip: "1.2.3.4",
      userAgent: "jest",
    });
  });

  it("password nueva de 11 caracteres → 400 auth.weak_password (misma política NIST que registro y reset)", async () => {
    const { service, authRepository, hasher } = await initService({ userRow: activeUser() });

    await expect(
      service.changePassword(
        authUser,
        { currentPassword: "twelve-characters", newPassword: "once-chars." },
        "raw-cookie",
        {},
      ),
    ).rejects.toMatchObject({ response: { message: "auth.weak_password" } });

    expect(authRepository.updateUserPassword).not.toHaveBeenCalled();
    // El hash de la nueva password nunca se calcula si no pasó la política.
    expect(hasher.hash).not.toHaveBeenCalledWith("once-chars.");
  });

  it("la validación de la password nueva corre DESPUÉS de verificar la actual: password actual mala + nueva débil → 401, no 400", async () => {
    const { service } = await initService({ userRow: activeUser(), verifyResult: false });

    await expect(
      service.changePassword(
        authUser,
        { currentPassword: "la-que-no-es", newPassword: "corta" },
        "raw-cookie",
        {},
      ),
    ).rejects.toMatchObject({ response: { message: "auth.invalid_credentials" } });
  });

  it("camino feliz: hashea AFUERA de la tx, actualiza el password, revoca las OTRAS familias (no la propia) y audita", async () => {
    const { service, hasher, authRepository, auditService, prisma, tx } = await initService({
      userRow: activeUser(),
      refreshRow: { id: "rt-1", userId: "user-1", tenantId: "tenant-1", familyId: "fam-actual" },
    });

    await service.changePassword(
      authUser,
      { currentPassword: "twelve-characters", newPassword: "brand-new-password-12" },
      "raw-cookie",
      { ip: "1.2.3.4", userAgent: "jest" },
    );

    expect(hasher.hash).toHaveBeenCalledWith("brand-new-password-12");
    // AD-1: el hash se calculó antes de abrir CUALQUIER tx de escritura.
    // Se afirma que AMBOS se llamaron antes de comparar el orden: si alguno no
    // se llamó, `invocationCallOrder[0]` es `undefined` y la comparación pasaría
    // por vacío en vez de probar la precedencia.
    const hashOrder = (hasher.hash as jest.Mock).mock.invocationCallOrder[0];
    const updateOrder = (authRepository.updateUserPassword as jest.Mock).mock
      .invocationCallOrder[0];
    expect(hashOrder).toBeDefined();
    expect(updateOrder).toBeDefined();
    expect(hashOrder as number).toBeLessThan(updateOrder as number);
    expect(authRepository.updateUserPassword).toHaveBeenCalledWith(
      tx,
      "user-1",
      "hashed-password",
      null,
      false,
    );
    // El tablero dice "cierra OTRAS sesiones": la del usuario sobrevive.
    expect(authRepository.revokeOtherRefreshTokenFamiliesForUser).toHaveBeenCalledWith(
      tx,
      "user-1",
      "fam-actual",
      NOW,
    );
    expect(authRepository.revokeAllRefreshTokensForUser).not.toHaveBeenCalled();
    expect(auditService.record).toHaveBeenCalledWith(tx, {
      tenantId: "tenant-1",
      userId: "user-1",
      action: "auth.password.changed",
      resourceType: "user",
      resourceId: "user-1",
      ip: "1.2.3.4",
      userAgent: "jest",
    });
    expect(prisma.withTenantContext).toHaveBeenCalledWith("tenant-1", expect.any(Function));
  });

  it("INVARIANTE CRÍTICA: el epoch se bumpea ANTES de firmar el token nuevo (si no, el usuario se auto-expulsa)", async () => {
    const { service, redis, tokenService } = await initService({
      userRow: activeUser(),
      refreshRow: { id: "rt-1", userId: "user-1", tenantId: "tenant-1", familyId: "fam-actual" },
    });

    await service.changePassword(
      authUser,
      { currentPassword: "twelve-characters", newPassword: "brand-new-password-12" },
      "raw-cookie",
      {},
    );

    const bumpOrder = redis.set.mock.invocationCallOrder[0];
    const signOrder = (tokenService.signAccessToken as jest.Mock).mock.invocationCallOrder[0];
    expect(bumpOrder).toBeDefined();
    expect(signOrder).toBeDefined();
    // `JwtAuthGuard` compara `iat < maxEpoch`: firmar antes del bump haría
    // que el token devuelto naciera muerto.
    expect(bumpOrder).toBeLessThan(signOrder as number);
    expect(redis.set).toHaveBeenCalledWith(
      "perm-epoch:user-1",
      String(Math.floor(NOW.getTime() / 1000)),
    );
  });

  it("devuelve un access token NUEVO con permisos FRESCOS de DB y el TTL configurado", async () => {
    const { service, tokenService } = await initService({
      userRow: activeUser(),
      permissions: ["products:read", "sales:create"],
      refreshRow: { id: "rt-1", userId: "user-1", tenantId: "tenant-1", familyId: "fam-actual" },
    });

    const result = await service.changePassword(
      authUser,
      { currentPassword: "twelve-characters", newPassword: "brand-new-password-12" },
      "raw-cookie",
      {},
    );

    expect(result).toEqual({ accessToken: "signed-access-token", expiresIn: 900 });
    expect(tokenService.signAccessToken).toHaveBeenCalledWith({
      sub: "user-1",
      tenantId: "tenant-1",
      permissions: ["products:read", "sales:create"],
      locale: "es",
    });
  });

  it("sin cookie de refresh (o cookie muerta) revoca TODAS las familias: no hay sesión propia que preservar", async () => {
    const { service, authRepository, tx } = await initService({
      userRow: activeUser(),
      refreshRow: null,
    });

    await service.changePassword(
      authUser,
      { currentPassword: "twelve-characters", newPassword: "brand-new-password-12" },
      undefined,
      {},
    );

    expect(authRepository.revokeOtherRefreshTokenFamiliesForUser).toHaveBeenCalledWith(
      tx,
      "user-1",
      null,
      NOW,
    );
  });

  it("una cookie de refresh de OTRO usuario no preserva nada (no se puede salvar una familia ajena)", async () => {
    const { service, authRepository, tx } = await initService({
      userRow: activeUser(),
      refreshRow: { id: "rt-9", userId: "otro-user", tenantId: "tenant-1", familyId: "fam-ajena" },
    });

    await service.changePassword(
      authUser,
      { currentPassword: "twelve-characters", newPassword: "brand-new-password-12" },
      "cookie-ajena",
      {},
    );

    expect(authRepository.revokeOtherRefreshTokenFamiliesForUser).toHaveBeenCalledWith(
      tx,
      "user-1",
      null,
      NOW,
    );
  });

  it("un fallo de Redis al bumpear el epoch NO rompe el cambio de password (fail-open, igual que el reset)", async () => {
    const { service, redis } = await initService({
      userRow: activeUser(),
      refreshRow: { id: "rt-1", userId: "user-1", tenantId: "tenant-1", familyId: "fam-actual" },
    });
    redis.set.mockRejectedValue(new Error("redis caído"));

    await expect(
      service.changePassword(
        authUser,
        { currentPassword: "twelve-characters", newPassword: "brand-new-password-12" },
        "raw-cookie",
        {},
      ),
    ).resolves.toEqual({ accessToken: "signed-access-token", expiresIn: 900 });
  });
});

describe("AuthService.listSessions (F1-WEB-AUTH-10 — GET /auth/sessions)", () => {
  const authUser = {
    userId: "user-1",
    tenantId: "tenant-1",
    permissions: [],
    locale: "es" as const,
  };

  it("colapsa las filas vivas en una entrada por familia y marca la de la cookie como current", async () => {
    const { service, authRepository } = await initService({
      refreshRow: { id: "rt-1", userId: "user-1", tenantId: "tenant-1", familyId: "fam-b" },
      activeRefreshTokens: [
        {
          familyId: "fam-a",
          createdAt: new Date("2026-08-10T10:00:00Z"),
          expiresAt: new Date("2026-08-17T10:00:00Z"),
        },
        {
          familyId: "fam-b",
          createdAt: new Date("2026-08-12T10:00:00Z"),
          expiresAt: new Date("2026-08-19T10:00:00Z"),
        },
        {
          familyId: "fam-b",
          createdAt: new Date("2026-08-13T10:00:00Z"),
          expiresAt: new Date("2026-08-20T10:00:00Z"),
        },
      ],
    });

    const sessions = await service.listSessions(authUser, "raw-cookie");

    expect(sessions).toEqual([
      {
        familyId: "fam-b",
        createdAt: new Date("2026-08-12T10:00:00Z"),
        expiresAt: new Date("2026-08-20T10:00:00Z"),
        current: true,
      },
      {
        familyId: "fam-a",
        createdAt: new Date("2026-08-10T10:00:00Z"),
        expiresAt: new Date("2026-08-17T10:00:00Z"),
        current: false,
      },
    ]);
    // La query filtra por usuario Y tenant, y descarta lo expirado con el reloj.
    expect(authRepository.findActiveRefreshTokensForUser).toHaveBeenCalledWith(
      "tenant-1",
      "user-1",
      NOW,
    );
  });

  it("sin cookie: devuelve las sesiones igual, ninguna marcada como current", async () => {
    const { service } = await initService({
      activeRefreshTokens: [
        {
          familyId: "fam-a",
          createdAt: new Date("2026-08-10T10:00:00Z"),
          expiresAt: new Date("2026-08-17T10:00:00Z"),
        },
      ],
    });

    const sessions = await service.listSessions(authUser, undefined);

    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.current).toBe(false);
  });
});
