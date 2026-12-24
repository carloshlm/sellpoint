import { randomInt } from "node:crypto";
import { ForbiddenException, Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Env } from "../../../config/env.schema";
import type { Prisma } from "../../../generated/prisma/client";
import { CLOCK, type ClockPort } from "../../../infrastructure/clock/clock.port";
import { PrismaService } from "../../../infrastructure/prisma/prisma.service";
import { PermEpochService } from "../../../infrastructure/redis/perm-epoch.service";
import { AuditService } from "../../audit/audit.service";
import { EntitlementsService } from "../../billing/entitlements.service";
import { MAILER, type MailerPort } from "../../mail/mailer.port";
import type { RequestMeta } from "../auth.service";
import { AuthRepository } from "../repositories/auth.repository";
import { OneTimeTokenService } from "../services/one-time-token.service";
import { RefreshTokenService } from "../services/refresh-token.service";
import {
  type DeviceCookie,
  type DeviceCookieReader,
  type DeviceCredential,
  parseCredential,
  serializeCredential,
} from "./device-credential";

/** El permiso de quien aprueba y quita equipos. A quien lo tiene no se le limita. */
export const DEVICE_ADMIN_PERMISSION = "users:manage";

/** Lo que espera una solicitud: el administrador puede contestar al día siguiente. */
export const DEVICE_REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_REQUESTS_PER_PERSON = 5;

/**
 * Un secreto recién cambiado no se vuelve a cambiar, ni mata al anterior, en
 * este tiempo: dos pestañas que entran a la vez traen la misma credencial, y sin
 * el margen una de las dos parecería una copia.
 */
export const DEVICE_ROTATION_GRACE_MS = 30_000;

/** Lo de siempre de una petición, más la cookie del equipo. */
export interface SessionMeta extends RequestMeta {
  deviceCookie?: DeviceCookieReader;
}

/** Lo que trae el navegador, leído una vez por petición. */
export interface DevicePass {
  /** El negocio tiene el módulo y su plan está vivo. Si no, no se limita a nadie. */
  enabled: boolean;
  credential: DeviceCredential | null;
}

/** La contraseña está bien, pero este equipo necesita que un administrador lo apruebe. */
export interface DeviceApprovalRequired {
  deviceApprovalRequired: true;
  code: string;
  deviceCookie?: DeviceCookie;
}

/**
 * Por qué no se entra desde aquí: el equipo no está autorizado, o lo está solo
 * para otras personas (F10-PASSKEY-07).
 */
export type DeviceRefusal = "device_not_authorized" | "device_not_for_user";

export type DeviceAdmission =
  | {
      allowed: true;
      /** `null`: un equipo sin autorizar. */
      deviceId: string | null;
      deviceName: string | null;
      deviceCookie?: DeviceCookie;
    }
  | { allowed: false; refusal: DeviceRefusal };

/**
 * 403 y no 401: con un 401 la web intentaría renovar la sesión, y lo que falta
 * no es una sesión sino permiso para este equipo.
 */
export function deviceRefused(refusal: DeviceRefusal): ForbiddenException {
  return new ForbiddenException({ message: `auth.${refusal}` });
}

/** Quien administra usuarios: nunca queda fuera de un equipo, para que siempre haya quien autorice. */
export const CAN_ADMIN_DEVICES = {
  roles: {
    some: {
      role: { permissions: { some: { permission: { code: DEVICE_ADMIN_PERMISSION } } } },
    },
  },
} satisfies Prisma.UserWhereInput;

interface PresentedDevice {
  id: string;
  status: "pending" | "active";
  limitedToUsers: boolean;
  name: string | null;
  code: string | null;
  secretHash: string;
  previousSecretHash: string | null;
  rotatedAt: Date;
  expiresAt: Date | null;
  /** `replaced`: conoce el equipo, pero su secreto ya se cambió y no es el anterior. */
  secret: "current" | "previous" | "replaced";
}

interface Person {
  tenantId: string;
  id: string;
}

/**
 * F10-PASSKEY-05 — ¿se puede abrir o renovar una sesión desde este equipo?
 *
 * La autorización es del navegador y no de quien lo usa: en una caja compartida
 * se autoriza una vez, y cerrar sesión no la quita.
 *
 * Los candados van siempre en este orden: la persona, el equipo y sus sesiones.
 */
@Injectable()
export class DeviceGateService {
  private readonly logger = new Logger(DeviceGateService.name);
  private readonly appUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    private readonly authRepository: AuthRepository,
    private readonly oneTimeTokenService: OneTimeTokenService,
    private readonly refreshTokenService: RefreshTokenService,
    private readonly auditService: AuditService,
    private readonly permEpochService: PermEpochService,
    @Inject(MAILER) private readonly mailer: MailerPort,
    @Inject(CLOCK) private readonly clock: ClockPort,
    configService: ConfigService<Env, true>,
  ) {
    this.appUrl = configService.get("APP_URL", { infer: true });
  }

  /**
   * Con el plan vencido tampoco se limita a nadie: aprobar un equipo es escribir,
   * y no habría quien pudiera hacerlo.
   */
  async readPass(tenantId: string, meta: SessionMeta): Promise<DevicePass> {
    const { modules, writeAccess } = await this.entitlements.resolve(tenantId);
    return {
      enabled: writeAccess && modules.includes("trusted_devices"),
      credential: parseCredential(meta.deviceCookie?.(tenantId)),
    };
  }

  /**
   * Justo después de la contraseña y ANTES de la passkey: en un equipo sin
   * permiso no se gasta un código de respaldo ni se registra nada. `null` = puede
   * seguir. No basta con esto: `admit` lo revisa otra vez al abrir la sesión.
   *
   * En un equipo que es solo de otras personas no se pide permiso: su
   * administrador ya decidió, y una solicitud nueva le quitaría la credencial.
   */
  async screen(
    person: Person,
    pass: DevicePass,
    meta: RequestMeta,
  ): Promise<DeviceApprovalRequired | null> {
    if (!pass.enabled) {
      return null;
    }
    await this.rejectCopy(person, pass, meta);
    const blocked = await this.prisma.withTenantContext(person.tenantId, async (tx) => {
      if (await this.isRestricted(tx, person.id)) {
        // De una en una por persona: si no, veinte intentos a la vez se cuentan antes
        // de guardarse y pasan del tope.
        await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${person.id}::uuid FOR NO KEY UPDATE`;
      }
      const device = await this.identify(tx, pass);
      const refusal = await this.judge(tx, person.id, device);
      if (!refusal) {
        return null;
      }
      await this.auditService.record(tx, {
        tenantId: person.tenantId,
        userId: person.id,
        action: `auth.login.${refusal}`,
        resourceType: "user",
        resourceId: person.id,
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return refusal === "device_not_authorized"
        ? this.requestApproval(tx, person, device, meta)
        : refusal;
    });
    // Fuera de la transacción: lanzarlo adentro borraría lo que se registró.
    if (blocked === "device_not_for_user") {
      throw deviceRefused(blocked);
    }
    return blocked;
  }

  /**
   * Dentro de la transacción que abre (`sign_in`) o renueva la sesión, con la
   * persona ya tomada. Toma el equipo: si alguien lo está quitando, espera y ya
   * no lo encuentra; si va primero, quien lo quita ve esta sesión y la cierra.
   */
  async admit(
    tx: Prisma.TransactionClient,
    person: Person,
    pass: DevicePass,
    moment: "sign_in" | "renewal",
  ): Promise<DeviceAdmission> {
    if (!pass.enabled) {
      return { allowed: true, deviceId: null, deviceName: null };
    }
    const device = await this.identify(tx, pass);
    const refusal = await this.judge(tx, person.id, device);
    if (refusal) {
      return { allowed: false, refusal };
    }
    if (!pass.credential || !isAuthorized(device)) {
      return { allowed: true, deviceId: null, deviceName: null };
    }

    const now = this.clock.now();
    const settled = now.getTime() - device.rotatedAt.getTime() > DEVICE_ROTATION_GRACE_MS;
    const used = { lastUsedAt: now, lastUsedById: person.id };
    if (moment === "sign_in" && settled) {
      const { token: secret, tokenHash: secretHash } = this.oneTimeTokenService.generate();
      const presented = this.oneTimeTokenService.hash(pass.credential.secret);
      await tx.trustedDevice.update({
        where: { id: device.id },
        data: { ...used, secretHash, previousSecretHash: presented, rotatedAt: now },
      });
      const value = serializeCredential({ series: pass.credential.series, secret });
      return {
        allowed: true,
        deviceId: device.id,
        deviceName: device.name,
        deviceCookie: { tenantId: person.tenantId, value },
      };
    }
    // El navegador ya usa el secreto nuevo: el anterior deja de valer.
    const retiresPrevious = settled && device.secret === "current";
    await tx.trustedDevice.update({
      where: { id: device.id },
      data: { ...used, ...(retiresPrevious && { previousSecretHash: null }) },
    });
    return { allowed: true, deviceId: device.id, deviceName: device.name };
  }

  /**
   * Un secreto que ya se reemplazó quiere decir que la credencial está en dos
   * lugares. No se sabe cuál es el bueno, así que se quita el equipo, se cierra lo
   * que estaba abierto en él y se avisa a quien puede autorizarlo otra vez.
   *
   * En su propia transacción: vale aunque después no se abra la sesión.
   */
  async rejectCopy(
    person: Person,
    pass: DevicePass,
    meta: RequestMeta,
    presentedFamilyId?: string,
  ): Promise<boolean> {
    if (!pass.enabled || !pass.credential) {
      return false;
    }
    const { tenantId } = person;
    const copied = await this.prisma.withTenantContext(tenantId, async (tx) => {
      const device = await this.identify(tx, pass);
      if (device?.status !== "active" || device.secret !== "replaced") {
        return null;
      }
      const userIds = await this.closeSessions(tx, device.id, null);
      if (presentedFamilyId) {
        await this.refreshTokenService.revokeFamily(tx, presentedFamilyId);
      }
      await tx.trustedDevice.delete({ where: { id: device.id } });
      await this.auditService.record(tx, {
        tenantId,
        userId: person.id,
        action: "device.copy_detected",
        resourceType: "trusted_device",
        resourceId: device.id,
        before: { name: device.name },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      const admins = await tx.user.findMany({
        where: { tenantId, status: "active", ...CAN_ADMIN_DEVICES },
        select: { email: true, firstName: true, locale: true },
      });
      return { deviceName: device.name ?? "", userIds, admins };
    });
    if (!copied) {
      return false;
    }
    await this.cutAccess(copied.userIds);
    for (const admin of copied.admins) {
      this.notifyCopy(admin, copied.deviceName);
    }
    return true;
  }

  /**
   * Cierra lo que se abrió o se renovó alguna vez en este equipo, menos lo de
   * `exceptUserIds`. Devuelve de quiénes era, para cortarles también el acceso
   * vigente (`cutAccess`) después de guardar.
   */
  async closeSessions(
    tx: Prisma.TransactionClient,
    deviceId: string,
    exceptFamilyId: string | null,
    exceptUserIds: string[] = [],
  ): Promise<string[]> {
    const open = await tx.refreshToken.findMany({
      where: {
        deviceId,
        revokedAt: null,
        ...(exceptFamilyId && { familyId: { not: exceptFamilyId } }),
        ...(exceptUserIds.length > 0 && { userId: { notIn: exceptUserIds } }),
      },
      distinct: ["familyId"],
      select: { familyId: true, userId: true },
    });
    await tx.refreshToken.updateMany({
      where: { familyId: { in: open.map(({ familyId }) => familyId) }, revokedAt: null },
      data: { revokedAt: this.clock.now() },
    });
    return [...new Set(open.map(({ userId }) => userId))];
  }

  /** Sin esperar los 15 minutos del token vigente. */
  async cutAccess(userIds: string[]): Promise<void> {
    const now = this.clock.now();
    await Promise.all(userIds.map((userId) => this.permEpochService.bumpUserEpoch(userId, now)));
  }

  /** El equipo de esta credencial, tomado hasta que termine la transacción. */
  async identify(
    tx: Prisma.TransactionClient,
    { credential }: Pick<DevicePass, "credential">,
  ): Promise<PresentedDevice | null> {
    if (!credential) {
      return null;
    }
    const seriesHash = this.oneTimeTokenService.hash(credential.series);
    const [device] = await tx.$queryRaw<Omit<PresentedDevice, "secret">[]>`
      SELECT id, status, limited_to_users AS "limitedToUsers", name, code,
             secret_hash AS "secretHash",
             previous_secret_hash AS "previousSecretHash", rotated_at AS "rotatedAt",
             expires_at AS "expiresAt"
        FROM trusted_devices WHERE series_hash = ${seriesHash} FOR UPDATE`;
    return device ? { ...device, secret: this.compareSecret(device, credential) } : null;
  }

  compareSecret(
    device: { secretHash: string; previousSecretHash: string | null },
    { secret }: DeviceCredential,
  ): PresentedDevice["secret"] {
    const presented = this.oneTimeTokenService.hash(secret);
    if (presented === device.secretHash) return "current";
    return presented === device.previousSecretHash ? "previous" : "replaced";
  }

  /**
   * La única regla de quién usa qué equipo, la misma al entrar y al renovar:
   * `null` = puede. La lista de un equipo limitado vale para todos, también para
   * quien no está limitado a equipos autorizados.
   */
  private async judge(
    tx: Prisma.TransactionClient,
    userId: string,
    device: PresentedDevice | null,
  ): Promise<DeviceRefusal | null> {
    if (!isAuthorized(device)) {
      return (await this.isRestricted(tx, userId)) ? "device_not_authorized" : null;
    }
    if (!device.limitedToUsers) {
      return null;
    }
    const listed = await tx.trustedDeviceUser.count({ where: { deviceId: device.id, userId } });
    return listed > 0 || (await this.administersDevices(tx, userId)) ? null : "device_not_for_user";
  }

  private async isRestricted(tx: Prisma.TransactionClient, userId: string): Promise<boolean> {
    const { trustedDeviceRequired } = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { trustedDeviceRequired: true },
    });
    return trustedDeviceRequired && !(await this.administersDevices(tx, userId));
  }

  /**
   * Quien administra usuarios nunca queda limitado, aunque el permiso le haya
   * llegado después por su rol: si no, el negocio podría quedarse sin nadie que
   * apruebe.
   */
  private async administersDevices(tx: Prisma.TransactionClient, userId: string): Promise<boolean> {
    const permissions = await this.authRepository.resolvePermissionCodes(tx, userId);
    return permissions.includes(DEVICE_ADMIN_PERMISSION);
  }

  private async requestApproval(
    tx: Prisma.TransactionClient,
    { tenantId, id: requestedById }: Person,
    device: PresentedDevice | null,
    meta: RequestMeta,
  ): Promise<DeviceApprovalRequired> {
    const now = this.clock.now();
    const userAgent = meta.userAgent?.slice(0, 512) ?? null;

    // Este navegador ya la pidió: sigue siendo la misma solicitud y el mismo código.
    if (
      device?.status === "pending" &&
      device.secret === "current" &&
      device.code !== null &&
      device.expiresAt !== null &&
      device.expiresAt > now
    ) {
      await tx.trustedDevice.update({
        where: { id: device.id },
        data: { requestedById, userAgent },
      });
      return { deviceApprovalRequired: true, code: device.code };
    }

    const waiting = await tx.trustedDevice.findMany({
      where: { status: "pending", expiresAt: { gt: now } },
      orderBy: { createdAt: "desc" },
      select: { id: true, code: true, requestedById: true },
    });
    const surplus = waiting
      .filter((request) => request.requestedById === requestedById)
      .slice(MAX_REQUESTS_PER_PERSON - 1);
    // Sin esperar a nadie: la que otro tiene tomada se está usando o aprobando en
    // este momento, y esperarla cruzaría los candados de dos cajas que entran a la vez.
    await tx.$executeRaw`
      DELETE FROM trusted_devices WHERE id IN (
        SELECT id FROM trusted_devices
         WHERE status = 'pending'
           AND (expires_at <= ${now} OR id = ANY(${surplus.map(({ id }) => id)}::uuid[]))
           FOR UPDATE SKIP LOCKED)`;

    const series = this.oneTimeTokenService.generate();
    const secret = this.oneTimeTokenService.generate();
    const code = pickCode(new Set(waiting.map((request) => request.code)));
    await tx.trustedDevice.create({
      data: {
        tenantId,
        status: "pending",
        code,
        seriesHash: series.tokenHash,
        secretHash: secret.tokenHash,
        rotatedAt: now,
        userAgent,
        requestedById,
        expiresAt: new Date(now.getTime() + DEVICE_REQUEST_TTL_MS),
        createdAt: now,
      },
    });
    const value = serializeCredential({ series: series.token, secret: secret.token });
    return { deviceApprovalRequired: true, code, deviceCookie: { tenantId, value } };
  }

  /** Sin esperarlo: un correo que no sale no deshace lo que ya se guardó (AD-9). */
  private notifyCopy(
    admin: { email: string; firstName: string; locale: string },
    deviceName: string,
  ): void {
    this.mailer
      .send({
        to: admin.email,
        template: "device-copied",
        vars: { firstName: admin.firstName, deviceName, link: `${this.appUrl}/system/devices` },
        locale: admin.locale === "en" ? "en" : "es",
      })
      .catch((error: unknown) => {
        this.logger.error(
          `Fallo al enviar el aviso device-copied: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
  }
}

function isAuthorized(device: PresentedDevice | null): device is PresentedDevice {
  return device?.status === "active" && device.secret !== "replaced";
}

/** Cuatro dígitos que no use otra solicitud en espera: dictado por teléfono, señala una sola. */
function pickCode(taken: Set<string | null>): string {
  let code: string;
  do {
    code = String(randomInt(10_000)).padStart(4, "0");
  } while (taken.has(code));
  return code;
}
