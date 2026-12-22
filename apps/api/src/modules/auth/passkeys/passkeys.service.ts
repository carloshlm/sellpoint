import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { MAX_PASSKEYS_PER_USER } from "@sellpoint/shared";
import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/server";
import type { Redis } from "ioredis";
import type { Env } from "../../../config/env.schema";
import { Prisma, type User, type UserPasskey } from "../../../generated/prisma/client";
import { CLOCK, type ClockPort } from "../../../infrastructure/clock/clock.port";
import { HASHER, type HashPort } from "../../../infrastructure/crypto/hash.port";
import { PrismaService } from "../../../infrastructure/prisma/prisma.service";
import { PermEpochService } from "../../../infrastructure/redis/perm-epoch.service";
import { REDIS_CLIENT } from "../../../infrastructure/redis/redis.module";
import { AuditService } from "../../audit/audit.service";
import { MAILER, type MailerPort, type TransactionalMailTemplate } from "../../mail/mailer.port";
import { refundAttempt } from "../attempt-counter";
import type { RequestMeta } from "../auth.service";
import { authIpThrottleKey } from "../auth-throttle.keys";
import { AuthRepository } from "../repositories/auth.repository";
import { OneTimeTokenService } from "../services/one-time-token.service";
import { resolveOwnFamilyId } from "../services/own-family";
import { TokenService } from "../services/token.service";
import type { AuthUser } from "../types/auth-user";
import { AuthChallengeService } from "./auth-challenge.service";
import type { AddPasskeyDto } from "./passkey.schemas";
import { generateRecoveryCode, hashRecoveryCode, RECOVERY_CODE_COUNT } from "./recovery-codes";
import { WebauthnService } from "./webauthn.service";

/** Lo que se ve de una passkey. Nunca su identificador ni su llave. */
export interface PasskeyView {
  id: string;
  name: string;
  /** `true` si se copia a los demás equipos de la misma cuenta (iCloud, Google…). */
  synced: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface PasskeyList {
  passkeys: PasskeyView[];
  recoveryCodesLeft: number;
}

/** El token que reemplaza al de la sesión actual: el anterior quedó obsoleto. */
export interface RenewedToken {
  accessToken: string;
  expiresIn: number;
}

export interface PasskeyAdded extends RenewedToken {
  passkey: PasskeyView;
  /** Solo con la primera passkey, y solo esta vez: después no se pueden volver a ver. */
  recoveryCodes?: string[];
}

/**
 * F10-PASSKEY — las passkeys de cada persona: las suyas en «Mi perfil», y el
 * rescate por su administrador o por el backoffice.
 *
 * Con una passkey registrada, agregar otra, quitarla o pedir códigos nuevos
 * exige una sesión que ya pasó el segundo paso (`user.mfa`). Si bastara la
 * contraseña, quien la robara agregaría su propia passkey y el segundo paso no
 * protegería nada.
 */
@Injectable()
export class PasskeysService {
  private readonly logger = new Logger(PasskeysService.name);
  private readonly appUrl: string;
  private readonly accessTtlSeconds: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly authRepository: AuthRepository,
    private readonly webauthn: WebauthnService,
    private readonly challenges: AuthChallengeService,
    private readonly oneTimeTokenService: OneTimeTokenService,
    private readonly tokenService: TokenService,
    private readonly auditService: AuditService,
    private readonly permEpochService: PermEpochService,
    @Inject(HASHER) private readonly hasher: HashPort,
    @Inject(CLOCK) private readonly clock: ClockPort,
    @Inject(MAILER) private readonly mailer: MailerPort,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    configService: ConfigService<Env, true>,
  ) {
    this.appUrl = configService.get("APP_URL", { infer: true });
    this.accessTtlSeconds = configService.get("JWT_ACCESS_TTL_MIN", { infer: true }) * 60;
  }

  // ── «Mi perfil» ──────────────────────────────────────────────────────────

  async list({ tenantId, userId }: AuthUser): Promise<PasskeyList> {
    return this.prisma.withTenantContext(tenantId, (tx) => readPasskeys(tx, userId));
  }

  async startRegistration(
    user: AuthUser,
    currentPassword: string,
    meta: RequestMeta,
  ): Promise<{ challengeToken: string; options: PublicKeyCredentialCreationOptionsJSON }> {
    const person = await this.confirmPassword(user, currentPassword, meta);
    const existing = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      tx.userPasskey.findMany({ where: { userId: user.userId } }),
    );
    assertCanManage(user, existing.length);
    assertHasRoom(existing.length);

    const options = await this.webauthn.registrationOptions(
      {
        id: person.id,
        email: person.email,
        displayName: `${person.firstName} ${person.lastName}`,
      },
      existing,
    );
    const challengeToken = await this.challenges.issue({
      tenantId: user.tenantId,
      userId: user.userId,
      purpose: "register",
      challenge: options.challenge,
    });
    return { challengeToken, options };
  }

  /**
   * La primera passkey cambia las reglas de la cuenta: cierra las otras
   * sesiones (se abrieron solo con la contraseña), marca ésta como verificada
   * y entrega los códigos de respaldo.
   */
  async finishRegistration(
    user: AuthUser,
    input: AddPasskeyDto,
    rawRefreshToken: string | undefined,
    meta: RequestMeta,
  ): Promise<PasskeyAdded> {
    const challenge = await this.challenges.claimAttempt(input.challengeToken, "register");
    const verified =
      challenge.userId === user.userId
        ? await this.webauthn.verifyRegistration(input.response, challenge.challenge)
        : null;
    if (!verified) {
      throw new BadRequestException({ message: "auth.passkey_not_registered" });
    }

    const familyId = await this.ownFamilyId(rawRefreshToken, user.userId);
    const now = this.clock.now();

    const { person, passkey, recoveryCodes } = await this.prisma.withTenantContext(
      user.tenantId,
      async (tx) => {
        await this.challenges.consume(tx, challenge.id);
        const count = await lockAndCountPasskeys(tx, user.userId);
        // Otra vez, ya con el candado: entre pedir el reto y guardar pudo
        // registrarse la primera desde otra pestaña.
        assertCanManage(user, count);
        assertHasRoom(count);

        const created = await this.createPasskey(tx, {
          ...verified,
          tenantId: user.tenantId,
          userId: user.userId,
          name: input.name,
        });
        const isFirst = count === 0;
        const codes = isFirst ? await this.replaceRecoveryCodes(tx, user) : undefined;
        if (isFirst) {
          await this.authRepository.revokeOtherRefreshTokenFamiliesForUser(
            tx,
            user.userId,
            familyId,
            now,
          );
          await this.authRepository.setMfaForUserSessions(tx, user.userId, now);
        }
        await this.audit(tx, user, "auth.passkey.added", meta, {
          passkeyId: created.id,
          name: created.name,
          first: isFirst,
        });
        return {
          person: await tx.user.findUniqueOrThrow({ where: { id: user.userId } }),
          passkey: created,
          recoveryCodes: codes,
        };
      },
    );

    // Después del commit y ANTES de firmar, por la misma razón que
    // `changePassword`: un token firmado antes del corte nacería muerto.
    if (recoveryCodes) {
      await this.permEpochService.bumpUserEpoch(user.userId, this.clock.now());
    }
    this.notify(person, "passkey-added", { passkeyName: passkey.name });
    return {
      passkey: toView(passkey),
      ...(recoveryCodes && { recoveryCodes }),
      ...(await this.renewToken(user, true)),
    };
  }

  async rename(user: AuthUser, passkeyId: string, name: string): Promise<PasskeyView> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const { count } = await tx.userPasskey.updateMany({
        where: { id: passkeyId, userId: user.userId },
        data: { name },
      });
      if (count !== 1) {
        throw new NotFoundException({ message: "auth.passkey_not_found" });
      }
      return toView(await tx.userPasskey.findUniqueOrThrow({ where: { id: passkeyId } }));
    });
  }

  /**
   * Quitar una passkey suele ser «perdí ese equipo»: por eso cierra las demás
   * sesiones. Al quitar la última se van también los códigos de respaldo, y la
   * cuenta vuelve a entrar solo con su contraseña.
   */
  async remove(
    user: AuthUser,
    passkeyId: string,
    currentPassword: string,
    rawRefreshToken: string | undefined,
    meta: RequestMeta,
  ): Promise<RenewedToken> {
    const person = await this.confirmPassword(user, currentPassword, meta);
    const familyId = await this.ownFamilyId(rawRefreshToken, user.userId);
    const now = this.clock.now();

    const { removed, remaining } = await this.prisma.withTenantContext(
      user.tenantId,
      async (tx) => {
        const count = await lockAndCountPasskeys(tx, user.userId);
        assertCanManage(user, count);
        const passkey = await tx.userPasskey.findFirst({
          where: { id: passkeyId, userId: user.userId },
        });
        if (!passkey) {
          throw new NotFoundException({ message: "auth.passkey_not_found" });
        }
        await tx.userPasskey.delete({ where: { id: passkey.id } });
        await this.authRepository.revokeOtherRefreshTokenFamiliesForUser(
          tx,
          user.userId,
          familyId,
          now,
        );
        if (count === 1) {
          await tx.userRecoveryCode.deleteMany({ where: { userId: user.userId } });
          await this.authRepository.setMfaForUserSessions(tx, user.userId, null);
        }
        await this.audit(tx, user, "auth.passkey.removed", meta, {
          passkeyId: passkey.id,
          name: passkey.name,
          remaining: count - 1,
        });
        return { removed: passkey, remaining: count - 1 };
      },
    );

    await this.permEpochService.bumpUserEpoch(user.userId, this.clock.now());
    this.notify(person, "passkey-removed", { passkeyName: removed.name });
    return this.renewToken(user, remaining > 0);
  }

  async renewRecoveryCodes(
    user: AuthUser,
    currentPassword: string,
    meta: RequestMeta,
  ): Promise<{ recoveryCodes: string[] }> {
    await this.confirmPassword(user, currentPassword, meta);
    const recoveryCodes = await this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const count = await lockAndCountPasskeys(tx, user.userId);
      if (count === 0) {
        throw new ConflictException({ message: "auth.passkey_none" });
      }
      assertCanManage(user, count);
      const codes = await this.replaceRecoveryCodes(tx, user);
      await this.audit(tx, user, "auth.recovery_codes.renewed", meta);
      return codes;
    });
    return { recoveryCodes };
  }

  // ── El administrador y el backoffice ─────────────────────────────────────

  async listOf(actor: AuthUser, userId: string): Promise<PasskeyList> {
    return this.prisma.withTenantContext(actor.tenantId, async (tx) => {
      await findPerson(tx, actor.tenantId, userId);
      return readPasskeys(tx, userId);
    });
  }

  /**
   * El rescate: quita TODAS las passkeys y los códigos de alguien y cierra sus
   * sesiones. No le da acceso a quien lo hace: la cuenta sigue pidiendo la
   * contraseña de su dueño, que ningún administrador conoce ni puede cambiar.
   *
   * Dentro del negocio, nadie se la quita a quien puede más que él: un
   * encargado que administra usuarios no le baja la protección a la dueña.
   *
   * `asOperator` es el backoffice: no lleva los permisos del negocio, y deja su
   * motivo en la misma transacción — si no se pudo registrar, no se quita nada.
   */
  async resetOf(
    actor: AuthUser,
    userId: string,
    meta: RequestMeta,
    asOperator?: { record: (tx: Prisma.TransactionClient, removed: number) => Promise<void> },
  ): Promise<PasskeyList> {
    if (actor.userId === userId) {
      throw new ConflictException({ message: "users.cannot_reset_own_passkeys" });
    }
    const now = this.clock.now();
    const person = await this.prisma.withTenantContext(actor.tenantId, async (tx) => {
      const target = await findPerson(tx, actor.tenantId, userId);
      // La cuenta del backoffice vive en un negocio, pero ve todos los demás:
      // el administrador de ese negocio no puede quitarle el segundo paso.
      if (target.isPlatformAdmin) {
        throw new ConflictException({ message: "users.cannot_reset_platform_passkeys" });
      }
      if (!asOperator) {
        const theirs = await this.authRepository.resolvePermissionCodes(tx, userId);
        if (theirs.some((code) => !actor.permissions.includes(code))) {
          throw new ForbiddenException({ message: "users.cannot_reset_higher_passkeys" });
        }
      }
      const removed = await lockAndCountPasskeys(tx, userId);
      if (removed === 0) {
        throw new ConflictException({ message: "users.no_passkeys" });
      }
      await tx.userPasskey.deleteMany({ where: { userId } });
      await tx.userRecoveryCode.deleteMany({ where: { userId } });
      await this.authRepository.revokeAllRefreshTokensForUser(tx, userId, now);
      await this.auditService.record(tx, {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: "user.passkeys_reset",
        resourceType: "user",
        resourceId: userId,
        before: { passkeys: removed },
        after: { passkeys: 0 },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      // Al final: mueve el contexto de la transacción al negocio del operador.
      await asOperator?.record(tx, removed);
      return target;
    });

    await this.permEpochService.bumpUserEpoch(userId, this.clock.now());
    this.notify(person, "passkeys-reset", {});
    return { passkeys: [], recoveryCodesLeft: 0 };
  }

  // ── Piezas ───────────────────────────────────────────────────────────────

  /**
   * Pide otra vez la contraseña: tener la sesión abierta no prueba quién está
   * frente a la pantalla. Un acierto no gasta el límite de intentos de la IP
   * (como al entrar): una tienda que da de alta a seis personas el mismo día
   * no debe quedarse sin poder entrar.
   */
  private async confirmPassword(
    user: AuthUser,
    currentPassword: string,
    meta: RequestMeta,
  ): Promise<User> {
    const person = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      this.authRepository.findUserById(tx, user.userId),
    );
    const matches =
      person?.passwordHash != null &&
      (await this.hasher.verify(person.passwordHash, currentPassword));
    if (!person || !matches) {
      await this.prisma.withTenantContext(user.tenantId, (tx) =>
        this.audit(tx, user, "auth.password.confirm_failed", meta),
      );
      throw new UnauthorizedException({ message: "auth.invalid_credentials" });
    }
    try {
      await refundAttempt(this.redis, authIpThrottleKey(meta.ip));
    } catch (error) {
      this.logger.warn(`Redis inalcanzable al devolver el intento: ${messageOf(error)}`);
    }
    return person;
  }

  private async createPasskey(
    tx: Prisma.TransactionClient,
    data: Prisma.UserPasskeyUncheckedCreateInput,
  ): Promise<UserPasskey> {
    try {
      return await tx.userPasskey.create({ data });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException({ message: "auth.passkey_already_registered" });
      }
      throw error;
    }
  }

  private async replaceRecoveryCodes(
    tx: Prisma.TransactionClient,
    { tenantId, userId }: AuthUser,
  ): Promise<string[]> {
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
    await tx.userRecoveryCode.deleteMany({ where: { userId } });
    await tx.userRecoveryCode.createMany({
      data: codes.map((code) => ({ tenantId, userId, codeHash: hashRecoveryCode(userId, code) })),
    });
    return codes;
  }

  private ownFamilyId(rawRefreshToken: string | undefined, userId: string) {
    return resolveOwnFamilyId(
      this.authRepository,
      this.oneTimeTokenService,
      rawRefreshToken,
      userId,
    );
  }

  private async renewToken(user: AuthUser, mfa: boolean): Promise<RenewedToken> {
    const permissions = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      this.authRepository.resolvePermissionCodes(tx, user.userId),
    );
    return {
      accessToken: this.tokenService.signAccessToken({
        sub: user.userId,
        tenantId: user.tenantId,
        permissions,
        locale: user.locale,
        ...(mfa && { mfa: true }),
      }),
      expiresIn: this.accessTtlSeconds,
    };
  }

  private audit(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    action: string,
    meta: RequestMeta,
    after?: Prisma.InputJsonObject,
  ): Promise<void> {
    return this.auditService.record(tx, {
      tenantId: user.tenantId,
      userId: user.userId,
      action,
      resourceType: "user",
      resourceId: user.userId,
      after,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  }

  /** Sin esperarlo: un correo que no sale no deshace lo que ya se guardó (AD-9). */
  private notify(
    person: Pick<User, "email" | "firstName" | "locale">,
    template: TransactionalMailTemplate,
    vars: Record<string, string>,
  ): void {
    this.mailer
      .send({
        to: person.email,
        template,
        vars: { firstName: person.firstName, link: `${this.appUrl}/profile`, ...vars },
        locale: person.locale === "en" ? "en" : "es",
      })
      .catch((error: unknown) => {
        this.logger.error(`Fallo al enviar el aviso ${template}: ${messageOf(error)}`);
      });
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** La primera se registra con la contraseña; de ahí en adelante, con el segundo paso. */
function assertCanManage(user: AuthUser, passkeyCount: number): void {
  if (passkeyCount > 0 && !user.mfa) {
    throw new ForbiddenException({ message: "auth.passkey_session_required" });
  }
}

function assertHasRoom(passkeyCount: number): void {
  if (passkeyCount >= MAX_PASSKEYS_PER_USER) {
    throw new ConflictException({ message: "auth.passkey_limit" });
  }
}

/**
 * Con la fila de la persona tomada, dos pestañas no registran «la primera» a la
 * vez ni quitan las dos últimas creyendo que queda otra.
 */
async function lockAndCountPasskeys(tx: Prisma.TransactionClient, userId: string): Promise<number> {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
  return tx.userPasskey.count({ where: { userId } });
}

async function findPerson(
  tx: Prisma.TransactionClient,
  tenantId: string,
  userId: string,
): Promise<User> {
  const person = await tx.user.findFirst({ where: { id: userId, tenantId } });
  if (!person) {
    throw new NotFoundException({ message: "users.not_found" });
  }
  return person;
}

async function readPasskeys(tx: Prisma.TransactionClient, userId: string): Promise<PasskeyList> {
  const passkeys = await tx.userPasskey.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
  });
  const recoveryCodesLeft = await tx.userRecoveryCode.count({ where: { userId, usedAt: null } });
  return { passkeys: passkeys.map(toView), recoveryCodesLeft };
}

function toView(passkey: UserPasskey): PasskeyView {
  return {
    id: passkey.id,
    name: passkey.name,
    synced: passkey.backedUp,
    createdAt: passkey.createdAt.toISOString(),
    lastUsedAt: passkey.lastUsedAt?.toISOString() ?? null,
  };
}
