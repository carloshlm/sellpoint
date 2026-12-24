import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  type OnModuleInit,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import type { Redis } from "ioredis";
import type { Env } from "../../config/env.schema";
import { type AuthChallenge, Prisma, type User } from "../../generated/prisma/client";
import { CLOCK, type ClockPort } from "../../infrastructure/clock/clock.port";
import { HASHER, type HashPort } from "../../infrastructure/crypto/hash.port";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { REDIS_CLIENT } from "../../infrastructure/redis/redis.module";
import { AuditService } from "../audit/audit.service";
import { EntitlementsService } from "../billing/entitlements.service";
import {
  type SubscriptionBlock,
  toSubscriptionBlock,
  withoutSupportBlockedModules,
} from "../billing/subscription.types";
import { TermsService } from "../legal/terms.service";
import { MAILER, type MailerPort } from "../mail/mailer.port";
import { TENANT_SELECT, type TenantBlock, toTenantBlock } from "../tenants/tenant.types";
import { TenantsService } from "../tenants/tenants.service";
import { refundAttempt } from "./attempt-counter";
import {
  authEmailIpThrottleKey,
  authEmailThrottleKey,
  authIpThrottleKey,
  normalizeThrottleEmail,
} from "./auth-throttle.keys";
import { passwordSchema } from "./dto/register-tenant.dto";
import {
  type PasskeySetupRequired,
  type SecondStepRequired,
  SecondStepService,
  type VerifiedSecondStep,
} from "./passkeys/second-step.service";
import { AuthRepository } from "./repositories/auth.repository";
import { OneTimeTokenService } from "./services/one-time-token.service";
import { resolveOwnFamilyId } from "./services/own-family";
import { RefreshTokenService } from "./services/refresh-token.service";
import { TokenService } from "./services/token.service";
import { sessionOrigin } from "./sessions/session-list";
import type { DeviceCookie } from "./trusted-devices/device-credential";
import {
  type DeviceAdmission,
  type DeviceApprovalRequired,
  DeviceGateService,
  type DeviceRefusal,
  deviceRefused,
  type SessionMeta,
} from "./trusted-devices/device-gate.service";
import type { AuthUser } from "./types/auth-user";

const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
// AUTH-REQ-08: TTL fijo de 30 min (spec) — no es configurable por env, igual
// que EMAIL_VERIFICATION_TTL_MS arriba.
const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;
// AUTH-REQ-03: password nunca usado para autenticar de verdad — solo existe
// para que argon2.verify() consuma el MISMO tiempo de CPU cuando el email
// no existe (anti-timing). No es un secreto: si se filtra, no habilita nada.
const DUMMY_PASSWORD_FOR_TIMING = "dummy-password-constant-time-verify";

export interface RegisterTenantInput {
  tenantName?: string;
  currency?: string;
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  secondLastName?: string;
  locale?: "es" | "en";
  /**
   * F11-SITE-LEGAL-02: la casilla del formulario. Solo se EXIGE cuando hay
   * una versión vigente de los términos; mientras siga dormida, lo que llegue
   * acá se ignora por completo.
   */
  acceptTerms?: boolean;
  acceptPrivacy?: boolean;
}

export interface RequestMeta {
  ip?: string;
  userAgent?: string;
}

/**
 * f1-auth design §4 (register-tenant + verify-email). CERO SQL directo acá
 * — todo pasa por AuthRepository/TenantsService. Molde de referencia del
 * módulo auth (IMPLEMENTACION.md:636).
 */
@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  private readonly appUrl: string;
  private readonly accessTtlSeconds: number;
  // AUTH-REQ-03: precomputado UNA vez al bootear (OnModuleInit, equivalente
  // async del "constructor" del design) — nunca recalculado por request, así
  // el timing es constante desde el primer login.
  private dummyHash!: string;

  constructor(
    private readonly tenantsService: TenantsService,
    @Inject(HASHER) private readonly hasher: HashPort,
    @Inject(CLOCK) private readonly clock: ClockPort,
    private readonly oneTimeTokenService: OneTimeTokenService,
    private readonly authRepository: AuthRepository,
    @Inject(MAILER) private readonly mailer: MailerPort,
    private readonly auditService: AuditService,
    private readonly prisma: PrismaService,
    private readonly tokenService: TokenService,
    private readonly refreshTokenService: RefreshTokenService,
    configService: ConfigService<Env, true>,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly entitlements: EntitlementsService,
    private readonly terms: TermsService,
    private readonly secondStep: SecondStepService,
    private readonly deviceGate: DeviceGateService,
  ) {
    this.appUrl = configService.get("APP_URL", { infer: true });
    this.accessTtlSeconds = configService.get("JWT_ACCESS_TTL_MIN", { infer: true }) * 60;
  }

  async onModuleInit(): Promise<void> {
    this.dummyHash = await this.hasher.hash(DUMMY_PASSWORD_FOR_TIMING);
  }

  async registerTenant(
    input: RegisterTenantInput,
    meta: RequestMeta,
  ): Promise<{ tenantId: string; userId: string }> {
    // F11-SITE-LEGAL-02: el portero va ANTES del hash. Rechazar un alta sin
    // la casilla no debe costar los ~100ms de argon2 (AD-1) que un robot
    // podría gastarnos en serie. Dormido, esto no hace absolutamente nada.
    this.terms.requireAcceptance(input.acceptTerms, input.acceptPrivacy);
    const termsAcceptance = this.terms.acceptanceForRegistration();

    // AD-1: argon2 (~80-150ms) SIEMPRE fuera de cualquier $transaction —
    // retenerlo adentro agota el pool de conexiones bajo concurrencia.
    const passwordHash = await this.hasher.hash(input.password);

    let result: { tenantId: string; userId: string };
    try {
      result = await this.tenantsService.provision({
        tenantName: input.tenantName,
        currency: input.currency,
        ownerEmail: input.email,
        ownerPasswordHash: passwordHash,
        firstName: input.firstName,
        lastName: input.lastName,
        secondLastName: input.secondLastName,
        locale: input.locale,
        termsAcceptance,
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        // R4 del design: enumeración de emails aceptada conscientemente en
        // signup — decirle "listo" a alguien con cuenta ya existente
        // destruye el onboarding B2B. Mitigado por throttle auth-ip (U6).
        throw new ConflictException({ message: "auth.email_taken" });
      }
      throw error;
    }

    // Tras el commit de provision() (design §4) — tokens no tienen RLS, el
    // cliente base alcanza.
    await this.issueEmailVerification({
      tenantId: result.tenantId,
      userId: result.userId,
      email: input.email,
      firstName: input.firstName,
      locale: input.locale ?? "es",
      now: this.clock.now(),
    });

    return result;
  }

  /**
   * F10-MANFIX-11: pedir otro correo de verificación. El MISMO molde que
   * `forgotPassword` (AUTH-REQ-08): SIEMPRE resuelve sin error, y el
   * controller responde el mismo 202 exista o no el email y esté o no
   * verificado. El trabajo real solo ocurre con una cuenta que:
   *
   * - no ha verificado su correo: a una verificada no se le manda nada;
   * - tiene contraseña: un invitado sin ella entra por su invitación, y
   *   verificarlo lo dejaría `active` y SIN contraseña (el callejón que ya
   *   documenta `UserInvitationService`);
   * - no está suspendida: `verifyEmail` activa la cuenta, y la suspensión es
   *   una decisión administrativa que un enlace no debe deshacer.
   *
   * En la práctica es la dueña que se registró y no abrió su correo a tiempo:
   * el enlace dura 24 h y registrarse de nuevo con el mismo correo responde
   * `auth.email_taken`.
   */
  // `meta` se recibe por simetría pero NO se usa, igual que en forgotPassword:
  // lo que se audita es la verificación completada (`auth.email.verified`), y
  // auditar el pedido arriesgaría enumeración.
  async resendVerification(email: string, _meta: RequestMeta): Promise<void> {
    const tenantId = await this.authRepository.resolveTenantByEmail(email);

    if (!tenantId) {
      return;
    }

    // AD-1: lectura CORTA dentro de withTenantContext (users tiene RLS);
    // cierra antes de tocar email_verification_tokens (sin RLS, AD-3).
    const user = await this.prisma.withTenantContext(tenantId, (tx) =>
      this.authRepository.findUserByTenantAndEmail(tx, tenantId, email),
    );

    if (
      !user ||
      user.emailVerifiedAt !== null ||
      user.passwordHash === null ||
      user.status === "suspended"
    ) {
      return;
    }

    const now = this.clock.now();
    // Un solo enlace canjeable por vez: los previos mueren ANTES de emitir el
    // nuevo (al revés, el nuevo moriría con ellos).
    await this.authRepository.invalidatePendingEmailVerificationTokens(user.id, now);

    await this.issueEmailVerification({
      tenantId,
      userId: user.id,
      email: user.email,
      firstName: user.firstName,
      // El idioma de la CUENTA, no el de quien pide el reenvío.
      locale: user.locale as "es" | "en",
      now,
    });
  }

  async verifyEmail(token: string, meta: RequestMeta): Promise<void> {
    const tokenHash = this.oneTimeTokenService.hash(token);
    const row = await this.authRepository.findEmailVerificationTokenByHash(tokenHash);
    const now = this.clock.now();

    // Misma clave para inexistente/usado/expirado (design §4): no le decimos
    // al atacante en cuál de los tres se equivocó.
    if (!row || row.usedAt !== null || row.expiresAt < now) {
      throw new BadRequestException({ message: "auth.token_invalid" });
    }

    await this.prisma.withTenantContext(row.tenantId, async (tx) => {
      await this.authRepository.activateUser(tx, row.userId, now);
      await this.authRepository.markEmailVerificationTokenUsed(tx, row.id, now);
      await this.auditService.record(tx, {
        tenantId: row.tenantId,
        userId: row.userId,
        action: "auth.email.verified",
        resourceType: "user",
        resourceId: row.userId,
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    });
  }

  /**
   * AUTH-REQ-03 (design §4): a prueba de enumeración — el mismo
   * `401 auth.invalid_credentials` sale de CUALQUIERA de: email inexistente,
   * password incorrecto, usuario invitado sin password. `argon2.verify`
   * corre SIEMPRE, incluso cuando ya sabemos que va a fallar, para que el
   * tiempo de CPU no delate cuál de los casos fue.
   *
   * F10-PASSKEY: con una passkey registrada, acertar la contraseña no abre la
   * sesión: devuelve el reto que se completa en `loginWithPasskey` o
   * `loginWithRecoveryCode`. Si no tiene y su administrador se la exige, el reto
   * es para registrarla (`loginWithNewPasskey`). Que la cuenta tiene passkey
   * solo lo sabe quien ya acertó la contraseña.
   *
   * F10-PASSKEY-05: si solo puede entrar desde equipos autorizados y este no lo
   * es, antes que todo eso responde el código con el que se pide permiso.
   */
  async login(input: LoginInput, meta: SessionMeta): Promise<LoginStep> {
    const tenantId = await this.authRepository.resolveTenantByEmail(input.email);

    if (!tenantId) {
      await this.hasher.verify(this.dummyHash, input.password);
      // AD-10: sin tenant no hay dónde auditar en DB (audit_logs exige
      // tenant_id NOT NULL) — esto va solo al log estructurado de pino.
      this.logger.warn("login fallido: email no registrado en ningún tenant");
      throw new UnauthorizedException({ message: "auth.invalid_credentials" });
    }

    // AD-1: lectura CORTA, cierra antes de verificar el hash.
    const user = await this.prisma.withTenantContext(tenantId, (tx) =>
      this.authRepository.findUserByTenantAndEmail(tx, tenantId, input.email),
    );

    if (!user || user.passwordHash === null) {
      await this.hasher.verify(this.dummyHash, input.password);
      throw new UnauthorizedException({ message: "auth.invalid_credentials" });
    }

    // argon2 SIEMPRE fuera de la tx (AD-1: ~80-150ms retendría una
    // conexión del pool).
    const passwordValid = await this.hasher.verify(user.passwordHash, input.password);

    if (!passwordValid) {
      await this.recordRefusal(user, "failed", meta);
      throw new UnauthorizedException({ message: "auth.invalid_credentials" });
    }

    if (user.status === "suspended") {
      await this.recordRefusal(user, "suspended", meta);
    }
    await this.assertCanSignIn(user);

    // W2 del verify de f1-auth, cobrado en producción (2026-08-14): el
    // throttle contaba TODOS los intentos, también los EXITOSOS. Un usuario
    // que acierta su password gastaba presupuesto anti-fuerza-bruta, así que
    // 5 logins legítimos en 15 min lo dejaban afuera — y a toda su oficina
    // detrás del mismo NAT. Acertar la password DEMUESTRA que no eres un
    // atacante adivinando: el acierto no gasta. Pero tampoco borra los fallos
    // de los demás (F10-SEC2-11): ver `clearAuthThrottle`.
    await this.clearAuthThrottle(meta.ip, input.email);

    return this.continueAfterPassword(user, meta);
  }

  /**
   * Lo que sigue a acertar la contraseña: la sesión o, si la persona tiene
   * passkeys o se las exigen, el segundo paso. Se revisa dos veces a propósito:
   * la primera passkey puede quedar registrada, o empezar a exigirse, justo
   * después de la primera revisión, y una sesión abierta entonces seguiría viva
   * sin haberla pedido. Con el equipo pasa lo mismo.
   */
  private async continueAfterPassword(user: User, meta: SessionMeta): Promise<LoginStep> {
    const { tenantId } = user;
    const pass = await this.deviceGate.readPass(tenantId, meta);
    const blocked = await this.deviceGate.screen(user, pass, meta);
    if (blocked) {
      return blocked;
    }
    const pending = await this.secondStep.start(user);

    if (!pending) {
      const session = await this.prisma.withTenantContext(tenantId, async (tx) => {
        await this.authRepository.holdUserForSession(tx, user.id);
        if (await this.authRepository.needsSecondStep(tx, user.id)) {
          return null;
        }
        const device = await this.deviceGate.admit(tx, user, pass, "sign_in");
        return device.allowed ? this.openSession(tx, user, meta, device) : null;
      });
      return session ?? this.continueAfterPassword(user, meta);
    }

    // Alguien sabe la contraseña: si el segundo paso no se completa, esta es la
    // única huella que queda.
    const { challengeId, request } = pending;
    const step =
      "passkeySetupRequired" in request ? "passkey_setup_required" : "second_step_required";
    await this.recordRefusal(user, step, meta, challengeId);
    return request;
  }

  /** F10-PASSKEY: el segundo paso, con la passkey de quien acertó la contraseña. */
  loginWithPasskey(
    challengeToken: string,
    response: AuthenticationResponseJSON,
    meta: SessionMeta,
  ): Promise<LoginResult> {
    return this.finishSecondStep(
      challengeToken,
      "login",
      (challenge) => this.secondStep.verifyPasskey(challenge, response),
      meta,
    );
  }

  /**
   * F10-PASSKEY-03: el segundo paso de quien no tiene passkey y su administrador
   * se la exige: la registra y entra. Los códigos de respaldo van en la
   * respuesta, porque es la única vez que se pueden ver.
   */
  async loginWithNewPasskey(
    challengeToken: string,
    input: { name: string; response: RegistrationResponseJSON },
    meta: SessionMeta,
  ): Promise<LoginResult> {
    return this.finishSecondStep(
      challengeToken,
      "setup",
      (challenge) => this.secondStep.verifyNewPasskey(challenge, input, meta),
      meta,
      (user) => this.secondStep.announceNewPasskey(user, input.name),
    );
  }

  /** F10-PASSKEY: el segundo paso para quien no tiene a la mano su passkey. */
  loginWithRecoveryCode(
    challengeToken: string,
    code: string,
    meta: SessionMeta,
  ): Promise<LoginResult> {
    return this.finishSecondStep(
      challengeToken,
      "login",
      (challenge) => this.secondStep.verifyRecoveryCode(challenge, code),
      meta,
      (user) => this.notifyRecoveryCodeUsed(user),
    );
  }

  private async finishSecondStep(
    challengeToken: string,
    purpose: "login" | "setup",
    verify: (challenge: AuthChallenge) => Promise<VerifiedSecondStep>,
    meta: SessionMeta,
    announce?: (user: User) => void,
  ): Promise<LoginResult> {
    const challenge = await this.secondStep.claimAttempt(challengeToken, purpose);
    const { tenantId, userId } = challenge;

    let verified: VerifiedSecondStep;
    try {
      verified = await verify(challenge);
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        await this.recordRefusal(
          { id: userId, tenantId },
          "second_step_failed",
          meta,
          challenge.id,
        );
      }
      throw error;
    }

    // Todo se revisa otra vez: entre los dos pasos caben cinco minutos, y en
    // ellos pudieron suspender a la persona o desactivar el negocio.
    const user = await this.prisma.withTenantContext(tenantId, (tx) =>
      this.authRepository.findUserById(tx, userId),
    );
    if (!user) {
      throw new UnauthorizedException({ message: "auth.invalid_credentials" });
    }
    await this.assertCanSignIn(user);

    // El reto se canjea en la MISMA transacción que abre la sesión: usado dos
    // veces a la vez, abre una sola. Si entre los dos pasos quitaron el equipo o
    // limitaron a la persona, nada se guarda: ni la passkey nueva ni el código.
    const pass = await this.deviceGate.readPass(tenantId, meta);
    const openedAt = this.clock.now();
    const result = await this.prisma.withTenantContext(tenantId, async (tx) => {
      await verified.hold(tx);
      const device = await this.deviceGate.admit(tx, user, pass, "sign_in");
      if (!device.allowed) {
        throw deviceRefused(device.refusal);
      }
      const recoveryCodes = await verified.settle(tx);
      const session = await this.openSession(tx, user, meta, device, {
        kind: verified.kind,
        challengeId: challenge.id,
      });
      return { ...session, ...(recoveryCodes && { recoveryCodes }) };
    });
    // La primera passkey cerró lo que se hubiera abierto solo con la contraseña.
    // El corte es de ANTES de firmar: uno posterior mataría la sesión que nace.
    if (verified.kind === "new_passkey") {
      await this.bumpPermEpoch(userId, openedAt);
    }
    // Como en el primer paso, acertar no gasta. Solo la IP: el segundo paso no
    // lleva correo, así que en el contador del correo no hay nada que devolver.
    await this.refundThrottle(authIpThrottleKey(meta.ip));
    announce?.(user);
    return result;
  }

  /**
   * Un intento que todavía no abrió la sesión, en su propia transacción. Son los
   * que lee «Inicios de sesión» (F10-SIGNINS), junto con `auth.login.success` y
   * los del equipo. `challengeId` dice de qué intento es, si lleva segundo paso.
   */
  private async recordRefusal(
    { id, tenantId }: Pick<User, "id" | "tenantId">,
    step:
      | "failed"
      | "suspended"
      | "second_step_required"
      | "passkey_setup_required"
      | "second_step_failed",
    meta: RequestMeta,
    challengeId?: string,
  ): Promise<void> {
    await this.prisma.withTenantContext(tenantId, (tx) =>
      this.auditService.record(tx, {
        tenantId,
        userId: id,
        action: `auth.login.${step}`,
        resourceType: "user",
        resourceId: id,
        ...(challengeId && { after: { challengeId } }),
        ip: meta.ip,
        userAgent: meta.userAgent,
      }),
    );
  }

  /**
   * Quién puede entrar, ya con la contraseña comprobada: por eso un 403 aquí no
   * le revela nada a quien no la tenga.
   */
  private async assertCanSignIn(
    user: Pick<User, "tenantId" | "status" | "emailVerifiedAt">,
  ): Promise<void> {
    if (user.status === "suspended") {
      throw new ForbiddenException({ message: "auth.account_suspended" });
    }

    // F7-LIFECYCLE-04: un negocio DESACTIVADO no entra. `tenants` no lleva
    // RLS: se lee fuera de la transacción.
    const negocio = await this.prisma.tenant.findUnique({
      where: { id: user.tenantId },
      select: { suspendedAt: true },
    });
    if (negocio?.suspendedAt) {
      throw new ForbiddenException({ message: "auth.tenant_suspended" });
    }

    if (user.emailVerifiedAt === null) {
      throw new ForbiddenException({ message: "auth.email_not_verified" });
    }
  }

  /**
   * Abre la sesión: la familia de refresh, el access token y lo que la
   * aplicación necesita para arrancar. El único lugar que lo hace, con o sin
   * segundo paso. Quien llama ya tomó a la persona (`holdUserForSession` o
   * `lockPasskeys`) y ya comprobó, en esta transacción, que la sesión se puede
   * abrir, también desde este equipo.
   */
  private async openSession(
    tx: Prisma.TransactionClient,
    user: User,
    meta: RequestMeta,
    device: Extract<DeviceAdmission, { allowed: true }>,
    secondStep?: { kind: VerifiedSecondStep["kind"]; challengeId: string },
  ): Promise<LoginResult> {
    const { tenantId } = user;
    // Se leyó antes de esperar a la persona: si entre tanto la suspendieron, esta
    // sesión nacería después de que se cerraron las suyas.
    const { status, isSupport } = await tx.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { status: true, isSupport: true },
    });
    if (status === "suspended") {
      throw new ForbiddenException({ message: "auth.account_suspended" });
    }
    const permissions = await this.authRepository.resolvePermissionCodes(tx, user.id);
    const tenantRow = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: TENANT_SELECT,
    });
    const { token: rawRefreshToken, tokenHash } = this.oneTimeTokenService.generate();
    const refreshExpiresAt = this.refreshTokenService.buildExpiry();
    const familyId = randomUUID();

    await this.authRepository.createRefreshToken(tx, {
      tenantId,
      userId: user.id,
      tokenHash,
      familyId,
      expiresAt: refreshExpiresAt,
      deviceId: device.deviceId,
      ...sessionOrigin(meta),
      ...(secondStep && { mfaAt: this.clock.now() }),
    });

    await this.auditService.record(tx, {
      tenantId,
      userId: user.id,
      action: "auth.login.success",
      resourceType: "user",
      resourceId: user.id,
      ...((secondStep || device.deviceName) && {
        after: {
          ...(secondStep && {
            secondStep: secondStep.kind,
            challengeId: secondStep.challengeId,
          }),
          ...(device.deviceName && { device: device.deviceName }),
        },
      }),
      ip: meta.ip,
      userAgent: meta.userAgent,
    });

    const locale = user.locale as "es" | "en";
    const accessToken = this.tokenService.signAccessToken({
      sub: user.id,
      tenantId,
      permissions,
      locale,
      ...(secondStep && { mfa: true }),
      sid: familyId,
    });

    // F7-WEB-01: el MISMO mapper que GET /me (patrón A1) — el resolver ya viene
    // cacheado de Redis, esto no agrega un roundtrip a la DB.
    const subscription = toSubscriptionBlock(
      await this.entitlements.resolve(tenantId),
      tenantRow.timezone,
    );

    return {
      accessToken,
      expiresIn: this.accessTtlSeconds,
      refreshToken: rawRefreshToken,
      refreshExpiresAt,
      ...(device.deviceCookie && { deviceCookie: device.deviceCookie }),
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        secondLastName: user.secondLastName,
        locale,
        permissions,
        // F7-WEB-10: solo para MOSTRAR el link del backoffice — el guard
        // del server re-verifica las cuatro llaves en cada request.
        isPlatformAdmin: user.isPlatformAdmin,
        tenant: toTenantBlock(tenantRow),
        subscription: isSupport ? withoutSupportBlockedModules(subscription) : subscription,
        // F11-SITE-LEGAL-03: un BOOLEANO, no la versión. El front no tiene
        // que saber comparar etiquetas de versión: solo si abre el diálogo.
        // Dormido es siempre `false`, así que el front de hoy no cambia.
        mustAcceptTerms: this.terms.mustAccept(user.termsVersion),
      },
    };
  }

  /**
   * AUTH-REQ-05/06/11 (design §4). `rawToken` viene de la cookie
   * `sp_refresh` — el controller es responsable de limpiarla en CUALQUIER
   * error (catch genérico), acá solo se orquesta la lógica de dominio.
   */
  async refresh(rawToken: string | undefined, meta: SessionMeta): Promise<RefreshResult> {
    if (!rawToken) {
      throw new UnauthorizedException({ message: "auth.missing_refresh_token" });
    }

    const tokenHash = this.oneTimeTokenService.hash(rawToken);
    const row = await this.authRepository.findRefreshTokenByHash(tokenHash);

    if (!row) {
      throw new UnauthorizedException({ message: "auth.invalid_refresh_token" });
    }

    // AUTH-REQ-06: reuso de un token ya rotado/revocado — robo probable.
    // Revocar la familia entera necesita auditar (audit_logs tiene RLS), por
    // eso SÍ abre contexto acá aunque refresh_tokens no tenga RLS (AD-3).
    // F10-SEC2-15: un token usado hace menos de 30 s no es robo sino una
    // respuesta perdida: sigue abajo y la rotación lo reconoce como gracia.
    const enGracia = this.refreshTokenService.isWithinReuseGrace(row.usedAt, row.revokedAt);
    if ((row.usedAt !== null || row.revokedAt !== null) && !enGracia) {
      await this.prisma.withTenantContext(row.tenantId, async (tx) => {
        await this.refreshTokenService.revokeFamily(tx, row.familyId);
        await this.auditService.record(tx, {
          tenantId: row.tenantId,
          userId: row.userId,
          action: "auth.refresh.reuse_detected",
          resourceType: "refresh_token_family",
          resourceId: row.familyId,
          ip: meta.ip,
          userAgent: meta.userAgent,
        });
      });
      throw new UnauthorizedException({ message: "auth.token_reused" });
    }

    if (row.expiresAt < this.clock.now()) {
      throw new UnauthorizedException({ message: "auth.invalid_refresh_token" });
    }

    const oldestCreatedAt = await this.authRepository.findOldestFamilyCreatedAt(row.familyId);
    if (oldestCreatedAt && this.refreshTokenService.isFamilyOverCap(oldestCreatedAt)) {
      throw new UnauthorizedException({ message: "auth.invalid_refresh_token" });
    }

    // F10-PASSKEY-05: el equipo se revisa en CADA renovación, no solo al entrar.
    const person = { tenantId: row.tenantId, id: row.userId };
    const pass = await this.deviceGate.readPass(row.tenantId, meta);
    if (await this.deviceGate.rejectCopy(person, pass, meta, row.familyId)) {
      throw deviceRefused("device_not_authorized");
    }

    // C1 (verify #271): el `withTenantContext` de acá abajo es un
    // `$transaction` de Prisma (AD-1) — un `throw` DENTRO del callback hace
    // ROLLBACK de TODO lo escrito en esa transacción, incluida la
    // revocación de familia y el audit que las ramas `reused`/suspendido
    // acaban de grabar. Por eso el callback NUNCA throwea: siempre devuelve
    // un `RefreshOutcome` y el `$transaction` comitea sin importar la rama.
    // Recién DESPUÉS de que la promesa resuelve (commit ya hecho) se
    // inspecciona el outcome y se throwea AFUERA — el mismo patrón que ya
    // usa el camino secuencial de reuso más arriba (líneas ~307-321).
    const outcome = await this.prisma.withTenantContext(
      row.tenantId,
      async (tx): Promise<RefreshOutcome> => {
        await this.authRepository.holdUserForSession(tx, row.userId);
        const user = await this.authRepository.findUserById(tx, row.userId);

        // AUTH-REQ-11: re-chequeo de estado EN CADA rotación — una
        // suspensión aplicada a mitad de sesión corta el refresh acá.
        if (user === null || user.status !== "active") {
          // W7 (verify #271): revocar la familia también acá — sin esto el
          // refresh token de un usuario suspendido queda vivo
          // (usedAt=null, revokedAt=null) hasta expirar por su cuenta; si
          // se levanta la suspensión, una sesión robada previa revive.
          await this.refreshTokenService.revokeFamily(tx, row.familyId);
          return { kind: "suspended" };
        }

        // F7-LIFECYCLE-04: el NEGOCIO desactivado corta el refresh igual que
        // el usuario suspendido, y por la misma razón revoca la familia.
        const negocio = await tx.tenant.findUnique({
          where: { id: row.tenantId },
          select: { suspendedAt: true },
        });
        if (negocio?.suspendedAt) {
          await this.refreshTokenService.revokeFamily(tx, row.familyId);
          return { kind: "tenant_suspended" };
        }

        // Antes de rotar: el candado del equipo va antes que el de sus sesiones.
        const device = await this.deviceGate.admit(tx, person, pass, "renewal");
        if (!device.allowed) {
          await this.refreshTokenService.revokeFamily(tx, row.familyId);
          await this.auditService.record(tx, {
            tenantId: row.tenantId,
            userId: row.userId,
            action: `auth.refresh.${device.refusal}`,
            resourceType: "user",
            resourceId: row.userId,
            ip: meta.ip,
            userAgent: meta.userAgent,
          });
          return { kind: "device_refused", refusal: device.refusal };
        }

        const rotation = await this.refreshTokenService.markUsedOrRevokeFamily(
          tx,
          row.id,
          row.familyId,
        );

        // `grace` sigue igual que `rotated`: otro token de la misma familia.
        if (rotation === "reused") {
          await this.auditService.record(tx, {
            tenantId: row.tenantId,
            userId: row.userId,
            action: "auth.refresh.reuse_detected",
            resourceType: "refresh_token_family",
            resourceId: row.familyId,
            ip: meta.ip,
            userAgent: meta.userAgent,
          });
          return { kind: "reused" };
        }

        // F10-PASSKEY: renovar no pide la passkey otra vez, ni la olvida. Se
        // lee de nuevo porque `row` es de antes del candado.
        const mfaAt = await this.authRepository.findSessionMfaAt(tx, row.id);

        // Permisos re-resueltos FRESCOS desde DB (design §4): es lo que
        // hace que un epoch bumpeado (AD-8) propague apenas el usuario
        // refresca.
        const permissions = await this.authRepository.resolvePermissionCodes(tx, user.id);
        const { token: newRawToken, tokenHash: newTokenHash } = this.oneTimeTokenService.generate();
        const refreshExpiresAt = this.refreshTokenService.buildExpiry();

        await this.authRepository.createRefreshToken(tx, {
          tenantId: row.tenantId,
          userId: user.id,
          tokenHash: newTokenHash,
          familyId: row.familyId,
          expiresAt: refreshExpiresAt,
          mfaAt,
          deviceId: device.deviceId,
          ...sessionOrigin(meta),
        });

        const locale = user.locale as "es" | "en";
        const accessToken = this.tokenService.signAccessToken({
          sub: user.id,
          tenantId: row.tenantId,
          permissions,
          locale,
          ...(mfaAt && { mfa: true }),
          sid: row.familyId,
        });

        return {
          kind: "ok",
          result: {
            accessToken,
            expiresIn: this.accessTtlSeconds,
            refreshToken: newRawToken,
            refreshExpiresAt,
          },
        };
      },
    );

    if (outcome.kind === "suspended") {
      throw new ForbiddenException({ message: "auth.account_suspended" });
    }
    if (outcome.kind === "tenant_suspended") {
      throw new ForbiddenException({ message: "auth.tenant_suspended" });
    }
    if (outcome.kind === "device_refused") {
      throw deviceRefused(outcome.refusal);
    }
    if (outcome.kind === "reused") {
      throw new UnauthorizedException({ message: "auth.token_reused" });
    }
    return outcome.result;
  }

  /**
   * AUTH-REQ-07: revoca la FAMILIA entera (no solo el token) — cerrar
   * sesión en un dispositivo no debe dejar un token rotable colgando.
   * Silencioso a propósito: sin cookie, token inexistente o ya revocado,
   * el resultado observable es el mismo (204) — el controller SIEMPRE
   * limpia la cookie después de llamar acá.
   */
  async logout(rawToken: string | undefined, meta: RequestMeta): Promise<void> {
    if (!rawToken) {
      return;
    }

    const tokenHash = this.oneTimeTokenService.hash(rawToken);
    const row = await this.authRepository.findRefreshTokenByHash(tokenHash);

    if (!row) {
      return;
    }

    await this.prisma.withTenantContext(row.tenantId, async (tx) => {
      await this.refreshTokenService.revokeFamily(tx, row.familyId);
      await this.auditService.record(tx, {
        tenantId: row.tenantId,
        userId: row.userId,
        action: "auth.logout",
        resourceType: "user",
        resourceId: row.userId,
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    });
  }

  /**
   * AUTH-REQ-08 (design §4): a prueba de enumeración — SIEMPRE resuelve sin
   * error, exista o no el email; el controller responde el MISMO 202 en
   * ambos casos. El trabajo real (invalidar tokens previos + crear uno
   * nuevo + mail) solo ocurre si el email existe.
   */
  // `meta` (ip/userAgent) se recibe por simetría con el resto del módulo
  // pero NO se usa: AUTH-REQ-15 no exige auditar forgot-password (solo el
  // reset completado), y filtrar más info acá arriesgaría enumeración.
  async forgotPassword(email: string, _meta: RequestMeta): Promise<void> {
    const tenantId = await this.authRepository.resolveTenantByEmail(email);

    if (!tenantId) {
      return;
    }

    // AD-1: lectura CORTA dentro de withTenantContext (users tiene RLS);
    // cierra antes de tocar password_reset_tokens (sin RLS, AD-3).
    const user = await this.prisma.withTenantContext(tenantId, (tx) =>
      this.authRepository.findUserByTenantAndEmail(tx, tenantId, email),
    );

    if (!user) {
      return;
    }

    const now = this.clock.now();
    // Design §4: invalidar tokens de reset previos SIN usar del usuario
    // antes de emitir uno nuevo.
    await this.authRepository.invalidatePendingPasswordResetTokens(user.id, now);

    const { token, tokenHash } = this.oneTimeTokenService.generate();
    const expiresAt = new Date(now.getTime() + PASSWORD_RESET_TTL_MS);

    await this.authRepository.createPasswordResetToken({
      tenantId,
      userId: user.id,
      tokenHash,
      expiresAt,
    });

    // D3 (#347): fragmento, no query string — ver nota en registerTenant().
    const link = `${this.appUrl}/reset-password#token=${token}`;
    const locale = user.locale as "es" | "en";

    // Fire-and-forget (AD-9): un fallo del proveedor de mail JAMÁS rompe el
    // request.
    this.mailer
      .send({
        to: user.email,
        template: "reset-password",
        vars: { firstName: user.firstName, link },
        locale,
      })
      .catch((error: unknown) => {
        this.logger.error(
          `Fallo al enviar mail de reset de password a ${user.email}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
  }

  /**
   * AUTH-REQ-09/10/13 (design §4): password nuevo + token consumido +
   * TODAS las familias de refresh revocadas (no solo una, a diferencia de
   * logout) + bump de `perm-epoch:{userId}` (mata los access tokens vivos,
   * AD-8) + audit `auth.password.reset`.
   */
  async resetPassword(token: string, password: string, meta: RequestMeta): Promise<void> {
    const tokenHash = this.oneTimeTokenService.hash(token);
    const row = await this.authRepository.findPasswordResetTokenByHash(tokenHash);
    const now = this.clock.now();

    // Misma clave para inexistente/usado/expirado (mismo criterio que
    // verify-email): no le decimos al atacante en cuál se equivocó.
    if (!row || row.usedAt !== null || row.expiresAt < now) {
      throw new BadRequestException({ message: "auth.token_invalid" });
    }

    // AD-1: argon2 (~80-150ms) SIEMPRE fuera de cualquier $transaction.
    const passwordHash = await this.hasher.hash(password);

    await this.prisma.withTenantContext(row.tenantId, async (tx) => {
      const user = await this.authRepository.findUserById(tx, row.userId);
      // Design §4: usar el link de reset prueba el control del email — si
      // todavía no estaba verificado, el reset lo verifica de paso.
      const emailVerifiedAt = user && user.emailVerifiedAt === null ? now : null;
      // Y si esa verificación ocurre sobre un usuario invited, se promueve
      // a active con la MISMA semántica que verify-email — sin esto queda
      // un estado roto: login pasa (chequea emailVerifiedAt) pero el primer
      // refresh expulsa (exige active). suspended jamás se promueve: la
      // suspensión es administrativa, no de verificación.
      const promoteToActive = emailVerifiedAt !== null && user?.status === "invited";

      await this.authRepository.updateUserPassword(
        tx,
        row.userId,
        passwordHash,
        emailVerifiedAt,
        promoteToActive,
      );
      await this.authRepository.markPasswordResetTokenUsed(tx, row.id, now);
      // F10-PASSKEY: un segundo paso a medias nació de la contraseña anterior.
      await this.secondStep.cancelPending(tx, row.userId);
      // AUTH-REQ-09: TODAS las familias del usuario, no solo una (logout
      // solo revoca la familia de la sesión actual).
      await this.authRepository.revokeAllRefreshTokensForUser(tx, row.userId, now);
      await this.auditService.record(tx, {
        tenantId: row.tenantId,
        userId: row.userId,
        action: "auth.password.reset",
        resourceType: "user",
        resourceId: row.userId,
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    });

    await this.bumpPermEpoch(row.userId, now);
  }

  /**
   * W1 del backlog de f1-auth (AUTH-REQ-10/13) — cambio de password de un
   * usuario YA autenticado. La secuencia es la parte peligrosa y está fijada
   * por tests; no reordenar:
   *
   * 1. Verificar `currentPassword` → 401 `auth.invalid_credentials`, la MISMA
   *    clave que login: un 401 distinto acá le diría a quien robó un access
   *    token que la cuenta existe y que solo le falta la password.
   * 2. Recién entonces validar la política de la password nueva. Al revés, un
   *    atacante con token robado sabría si su intento fue rechazado por la
   *    política (400) o por la password (401) — y cada intento fallido
   *    quedaría sin auditar.
   * 3. Hashear FUERA de toda transacción (AD-1: argon2 son ~80-150ms
   *    reteniendo una conexión del pool de 50).
   * 4. En una sola tx: password + revocación de las OTRAS familias + audit.
   * 5. Bump de `perm-epoch:{userId}` DESPUÉS del commit (AD-8) — mata los
   *    access tokens vivos de las otras sesiones.
   * 6. Y RECIÉN AHÍ firmar el token nuevo. `JwtAuthGuard` compara
   *    `iat < maxEpoch`: firmar antes del bump devolvería un token nacido
   *    muerto y el usuario se auto-expulsaría al cambiar su propia password.
   *
   * Defensa en profundidad sobre el paso 6: aunque el cliente ignore el
   * token devuelto, su próxima request dará 401 y el interceptor de refresh
   * lo recupera solo, porque su familia sigue viva (es la única que no
   * revocamos). Eso NO es excusa para no devolverlo — es la red debajo.
   */
  async changePassword(
    user: AuthUser,
    input: ChangePasswordInput,
    rawRefreshToken: string | undefined,
    meta: SessionMeta,
  ): Promise<ChangePasswordResult> {
    const now = this.clock.now();

    // AD-1: lectura CORTA, cierra antes de verificar el hash.
    const row = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      this.authRepository.findUserById(tx, user.userId),
    );

    // `passwordHash === null` es un usuario invitado que nunca fijó password:
    // no puede haber llegado hasta acá con un JWT, pero si llegara, el
    // `verify` contra el dummy mantiene el costo constante y el 401 idéntico.
    const passwordValid = await this.hasher.verify(
      row?.passwordHash ?? this.dummyHash,
      input.currentPassword,
    );

    if (!row || row.passwordHash === null || !passwordValid) {
      await this.prisma.withTenantContext(user.tenantId, (tx) =>
        this.auditService.record(tx, {
          tenantId: user.tenantId,
          userId: user.userId,
          action: "auth.password.change_failed",
          resourceType: "user",
          resourceId: user.userId,
          ip: meta.ip,
          userAgent: meta.userAgent,
        }),
      );
      throw new UnauthorizedException({ message: "auth.invalid_credentials" });
    }

    // Acertar la contraseña no gasta intentos, como al entrar: cinco cambios
    // seguidos dejaban a la tienda entera sin poder iniciar sesión.
    await this.refundThrottle(authIpThrottleKey(meta.ip));

    // Paso 2: MISMO validador que register y reset (AUTH-REQ-10 exige la
    // misma política en los tres) — importado del DTO, no reescrito acá.
    if (!passwordSchema.safeParse(input.newPassword).success) {
      throw new BadRequestException({ message: "auth.weak_password" });
    }

    // Paso 3: AD-1, argon2 SIEMPRE fuera de cualquier $transaction.
    const passwordHash = await this.hasher.hash(input.newPassword);

    const currentFamilyId = await resolveOwnFamilyId(
      this.authRepository,
      this.oneTimeTokenService,
      rawRefreshToken,
      user.userId,
    );

    const pass = await this.deviceGate.readPass(user.tenantId, meta);

    const permissions = await this.prisma.withTenantContext(user.tenantId, async (tx) => {
      // Aquí se firma un token nuevo: si entre tanto le exigieron la passkey, o
      // registró una desde otra sesión, uno que no la usó no se alarga por esta
      // puerta. Vuelve a entrar, y ahí se le pide. Lo mismo si lo limitaron a
      // equipos autorizados y este no lo es.
      const { count, required } = await this.authRepository.lockPasskeys(tx, user.userId);
      const device = await this.deviceGate.admit(tx, row, pass, "renewal");
      if (!device.allowed || (!user.mfa && (required || count > 0))) {
        throw new UnauthorizedException({ message: "auth.token_stale" });
      }
      await this.authRepository.updateUserPassword(tx, user.userId, passwordHash, null, false);
      await this.secondStep.cancelPending(tx, user.userId);
      await this.authRepository.revokeOtherRefreshTokenFamiliesForUser(
        tx,
        user.userId,
        currentFamilyId,
        now,
      );
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "auth.password.changed",
        resourceType: "user",
        resourceId: user.userId,
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      // Frescos de DB, igual que en cada rotación de refresh.
      return this.authRepository.resolvePermissionCodes(tx, user.userId);
    });

    // Paso 5 ANTES del paso 6 — ver el docblock. El reloj se relee acá para
    // que el epoch quede lo más tarde posible (los ~100ms del argon2 de
    // arriba son ventana en la que otra sesión podría emitir un token).
    //
    // Por qué este orden es una GARANTÍA y no una casualidad: `iat` y el
    // epoch se miden ambos en unix SEGUNDOS. Con bump antes de la firma,
    // `signTime >= bumpTime` ⇒ `floor(signTime) >= floor(bumpTime)` ⇒
    // `iat >= epoch` SIEMPRE, y el guard (`iat < maxEpoch`) nunca lo rechaza.
    // Invertirlo no rompe siempre: rompe solo cuando la firma y el bump caen
    // a ambos lados de un borde de segundo — un deslogueo intermitente
    // imposible de reproducir en soporte. Por eso el candado de este orden es
    // el test UNITARIO de `invocationCallOrder` en auth.service.spec.ts: el
    // e2e verifica el resultado, pero con granularidad de segundo no puede
    // distinguir el orden de forma determinista.
    await this.bumpPermEpoch(user.userId, this.clock.now());

    const sessionId = user.sessionId ?? currentFamilyId;
    const accessToken = this.tokenService.signAccessToken({
      sub: user.userId,
      tenantId: user.tenantId,
      permissions,
      locale: row.locale as "es" | "en",
      ...(user.mfa && { mfa: true }),
      ...(sessionId && { sid: sessionId }),
    });

    return { accessToken, expiresIn: this.accessTtlSeconds };
  }

  /**
   * Emite un enlace de verificación de 24 h y manda el correo `verify-email`:
   * el MISMO para el registro y para el reenvío (F10-MANFIX-11), así que un
   * cambio en uno no puede dejar al otro atrás. El token se espera (si la base
   * falla, quien llama tiene que enterarse); el correo no.
   */
  private async issueEmailVerification(params: {
    tenantId: string;
    userId: string;
    email: string;
    firstName: string;
    locale: "es" | "en";
    now: Date;
  }): Promise<void> {
    const { token, tokenHash } = this.oneTimeTokenService.generate();

    await this.authRepository.createEmailVerificationToken({
      tenantId: params.tenantId,
      userId: params.userId,
      tokenHash,
      expiresAt: new Date(params.now.getTime() + EMAIL_VERIFICATION_TTL_MS),
    });

    // D3 (#347): el token viaja por fragmento, no por query string, para que
    // JAMÁS aparezca en un access log de servidor (el fragmento no viaja al
    // servidor). Ver apps/web/src/lib/auth/token-from-url.ts.
    const link = `${this.appUrl}/verify-email#token=${token}`;

    // Fire-and-forget: un fallo del proveedor de mail JAMÁS rompe el
    // request (AD-9) — el dominio de MAIL_FROM todavía no tiene SPF/DKIM
    // verificados en Resend.
    this.mailer
      .send({
        to: params.email,
        template: "verify-email",
        vars: { firstName: params.firstName, link },
        locale: params.locale,
      })
      .catch((error: unknown) => {
        this.logger.error(
          `Fallo al enviar mail de verificación a ${params.email}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
  }

  /**
   * F10-PASSKEY: usar un código de respaldo es raro. Si no fue su dueño, este
   * correo es como se entera. Fire-and-forget, como los demás (AD-9).
   */
  private notifyRecoveryCodeUsed(user: User): void {
    this.mailer
      .send({
        to: user.email,
        template: "recovery-code-used",
        vars: { firstName: user.firstName, link: `${this.appUrl}/profile` },
        locale: user.locale === "en" ? "en" : "es",
      })
      .catch((error: unknown) => {
        this.logger.error(
          `Fallo al avisar del uso de un código de respaldo: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
  }

  /**
   * Ajusta los contadores de throttle tras una autenticación EXITOSA (ver el
   * comentario en `login`), sin borrar lo que no es del dueño (F10-SEC2-11):
   *
   * - la cuenta de su correo DESDE ESA IP se borra: sus errores de dedo antes
   *   de acertar son suyos;
   * - a la IP y al tope del correo solo se les devuelve el intento que salió
   *   bien. Los fallos de antes siguen contando: entrar a la cuenta propia no
   *   reinicia el límite de una IP que viene probando correos ajenos, ni el
   *   de un correo que reciben intentos desde otras IP.
   *
   * Fail-open con WARN, mismo criterio que el resto de lo que toca Redis: si
   * Redis no responde, el peor caso es que el usuario conserve un contador
   * que expira solo — nunca romper un login que ya fue válido.
   */
  private async clearAuthThrottle(ip: string | undefined, email: string): Promise<void> {
    const normalizedEmail = normalizeThrottleEmail(email);

    try {
      if (normalizedEmail) {
        await this.redis.del(authEmailIpThrottleKey(ip, normalizedEmail));
      }
    } catch (error) {
      this.warnThrottleUnavailable(error);
    }
    await this.refundThrottle(
      authIpThrottleKey(ip),
      ...(normalizedEmail ? [authEmailThrottleKey(normalizedEmail)] : []),
    );
  }

  private async refundThrottle(...keys: string[]): Promise<void> {
    try {
      await refundAttempt(this.redis, ...keys);
    } catch (error) {
      this.warnThrottleUnavailable(error);
    }
  }

  private warnThrottleUnavailable(error: unknown): void {
    this.logger.warn(
      `Redis inalcanzable al liberar el throttle tras un login exitoso: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  /**
   * AD-8: `SET` SIN TTL (inevictable con volatile-ttl) — valor en unix
   * SEGUNDOS, misma unidad que `iat`. Fail-open consciente si Redis está
   * caído (mismo criterio que JwtAuthGuard): el peor caso es degradar a la
   * revocación de refresh tokens ya garantizada por la tx de arriba; el
   * access token viejo (15 min) sigue vivo hasta expirar por su cuenta.
   */
  private async bumpPermEpoch(userId: string, now: Date): Promise<void> {
    try {
      await this.redis.set(`perm-epoch:${userId}`, String(Math.floor(now.getTime() / 1000)));
    } catch (error) {
      this.logger.warn(
        `Redis inalcanzable al bumpear perm-epoch:${userId}, fail-open: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}

/** Lo que sigue a acertar la contraseña: la sesión, o lo que falta para abrirla. */
export type LoginStep =
  | LoginResult
  | SecondStepRequired
  | PasskeySetupRequired
  | DeviceApprovalRequired;

export interface LoginInput {
  email: string;
  password: string;
}

export interface LoginResult {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
  /** Solo al registrar, para poder entrar, la primera passkey (F10-PASSKEY-03). */
  recoveryCodes?: string[];
  /** F10-PASSKEY-05: la credencial nueva del equipo; ausente si no cambió. */
  deviceCookie?: DeviceCookie;
  user: {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    secondLastName: string | null;
    locale: "es" | "en";
    permissions: string[];
    isPlatformAdmin: boolean;
    // A1 del design de f1-web-onboard: MISMO shape que `MeProfile.tenant`
    // (users.service.ts) — evita el store con dos emisores divergentes.
    tenant: TenantBlock;
    /** F7-WEB-01: mismo shape que `MeProfile.subscription` (patrón A1). */
    subscription: SubscriptionBlock;
    /**
     * F11-SITE-LEGAL-03: mismo campo que `MeProfile` (patrón A1) — el store
     * del front lo lee igual venga del login o del bootstrap. Dormido es
     * siempre `false`.
     */
    mustAcceptTerms: boolean;
  };
}

export interface RefreshResult {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

export interface ChangePasswordResult {
  accessToken: string;
  expiresIn: number;
}

// C1 (verify #271): discriminada para que el callback de `withTenantContext`
// en `refresh()` NUNCA throwee — ver el comentario en `refresh()`.
type RefreshOutcome =
  | { kind: "suspended" }
  | { kind: "tenant_suspended" }
  | { kind: "device_refused"; refusal: DeviceRefusal }
  | { kind: "reused" }
  | { kind: "ok"; result: RefreshResult };
