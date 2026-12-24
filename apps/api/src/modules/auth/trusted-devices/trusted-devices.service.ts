import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { fullName } from "@sellpoint/shared";
import type { Prisma } from "../../../generated/prisma/client";
import { CLOCK, type ClockPort } from "../../../infrastructure/clock/clock.port";
import { PrismaService } from "../../../infrastructure/prisma/prisma.service";
import { AuditService } from "../../audit/audit.service";
import type { RequestMeta } from "../auth.service";
import { AuthRepository } from "../repositories/auth.repository";
import { OneTimeTokenService } from "../services/one-time-token.service";
import { resolveOwnFamilyId } from "../services/own-family";
import type { AuthUser } from "../types/auth-user";
import { describeBrowser } from "./describe-browser";
import { type DeviceCookie, type DeviceCredential, serializeCredential } from "./device-credential";
import { CAN_ADMIN_DEVICES, DeviceGateService } from "./device-gate.service";
import type { AuthorizeDeviceDto, UpdateDeviceDto } from "./trusted-device.schemas";

export interface TrustedDeviceSummary {
  id: string;
  name: string;
  browser: string | null;
  os: string | null;
  authorizedAt: string;
  authorizedBy: string | null;
  lastUsedAt: string | null;
  lastUsedBy: string | null;
  /** Es el navegador desde el que se está mirando la lista. */
  current: boolean;
  /** Quiénes pueden entrar desde él; `null` = todos (F10-PASSKEY-07). */
  users: { id: string; name: string }[] | null;
}

export interface DeviceRequestSummary {
  id: string;
  code: string;
  browser: string | null;
  os: string | null;
  requestedAt: string;
  requestedById: string | null;
  requestedBy: string | null;
}

export interface TrustedDeviceList {
  devices: TrustedDeviceSummary[];
  requests: DeviceRequestSummary[];
}

/** Lo que identifica al navegador de quien administra: su equipo y su sesión. */
export interface OwnBrowser {
  credential: DeviceCredential | null;
  refreshToken: string | undefined;
}

const PERSON_NAME = { select: { firstName: true, lastName: true, secondLastName: true } } as const;

type PersonName = Parameters<typeof fullName>[0];

interface LastUse {
  id: string;
  lastUsedAt: Date | null;
  lastUsedBy: (PersonName & { isSupport: boolean }) | null;
}

/**
 * F10-PASSKEY-05 — la administración de los equipos autorizados: verlos,
 * autorizar el propio, aprobar las solicitudes, nombrarlos y quitarlos. Quién
 * entra desde cuál lo decide `DeviceGateService`.
 */
@Injectable()
export class TrustedDevicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gate: DeviceGateService,
    private readonly authRepository: AuthRepository,
    private readonly oneTimeTokenService: OneTimeTokenService,
    private readonly auditService: AuditService,
    @Inject(CLOCK) private readonly clock: ClockPort,
  ) {}

  list(actor: AuthUser, credential: DeviceCredential | null): Promise<TrustedDeviceList> {
    return this.prisma.withTenantContext(actor.tenantId, (tx) => this.readList(tx, credential));
  }

  /** «Autorizar este equipo»: el navegador desde el que el administrador entró. */
  async authorizeOwn(
    actor: AuthUser,
    { name, userIds }: AuthorizeDeviceDto,
    own: OwnBrowser,
    meta: RequestMeta,
  ): Promise<{ list: TrustedDeviceList; deviceCookie?: DeviceCookie }> {
    const familyId = await this.ownFamilyId(actor, own);
    return this.prisma.withTenantContext(actor.tenantId, async (tx) => {
      const known = await this.gate.identify(tx, own);
      if (known?.status === "active" && known.secret !== "replaced") {
        throw new ConflictException({ message: "auth.device_already_authorized" });
      }
      let credential = own.credential;
      let deviceId: string;
      if (known?.status === "pending" && known.secret === "current") {
        // Un cajero ya lo había pedido desde aquí: se aprueba esa solicitud.
        deviceId = known.id;
        await tx.trustedDevice.update({
          where: { id: deviceId },
          data: this.approval(actor, name),
        });
      } else {
        const series = this.oneTimeTokenService.generate();
        const secret = this.oneTimeTokenService.generate();
        credential = { series: series.token, secret: secret.token };
        const created = await tx.trustedDevice.create({
          data: {
            ...this.approval(actor, name),
            tenantId: actor.tenantId,
            seriesHash: series.tokenHash,
            secretHash: secret.tokenHash,
            rotatedAt: this.clock.now(),
            userAgent: meta.userAgent?.slice(0, 512) ?? null,
            lastUsedAt: this.clock.now(),
            lastUsedById: actor.userId,
          },
        });
        deviceId = created.id;
      }
      // Su sesión ya está en un equipo autorizado: quitarlo también la alcanza.
      if (familyId) {
        await tx.refreshToken.updateMany({
          where: { familyId, revokedAt: null },
          data: { deviceId },
        });
      }
      await this.saveUsers(tx, actor.tenantId, deviceId, userIds);
      await this.audit(tx, actor, "device.authorized", deviceId, meta, {
        after: { name, userIds },
      });
      return {
        list: await this.readList(tx, credential),
        ...(credential &&
          credential !== own.credential && {
            deviceCookie: { tenantId: actor.tenantId, value: serializeCredential(credential) },
          }),
      };
    });
  }

  approve(
    actor: AuthUser,
    id: string,
    { name, userIds }: AuthorizeDeviceDto,
    credential: DeviceCredential | null,
    meta: RequestMeta,
  ): Promise<TrustedDeviceList> {
    return this.prisma.withTenantContext(actor.tenantId, async (tx) => {
      const { count } = await tx.trustedDevice.updateMany({
        where: { id, status: "pending", expiresAt: { gt: this.clock.now() } },
        data: this.approval(actor, name),
      });
      if (count !== 1) {
        throw new NotFoundException({ message: "auth.device_request_not_found" });
      }
      await this.saveUsers(tx, actor.tenantId, id, userIds);
      await this.audit(tx, actor, "device.authorized", id, meta, { after: { name, userIds } });
      return this.readList(tx, credential);
    });
  }

  /**
   * El nombre, quién puede entrar, o las dos cosas. Al limitarlo se cierran en el
   * acto las sesiones de los demás en ese equipo, menos las de quien administra
   * usuarios, que no queda fuera de ninguno.
   */
  async update(
    actor: AuthUser,
    id: string,
    { name, userIds }: UpdateDeviceDto,
    own: OwnBrowser,
    meta: RequestMeta,
  ): Promise<TrustedDeviceList> {
    const familyId = await this.ownFamilyId(actor, own);
    const { list, closed } = await this.prisma.withTenantContext(actor.tenantId, async (tx) => {
      // Quien esté entrando desde él termina antes, o espera y ya ve la lista nueva.
      const [device] = await tx.$queryRaw<{ name: string; limitedToUsers: boolean }[]>`
        SELECT name, limited_to_users AS "limitedToUsers" FROM trusted_devices
         WHERE id = ${id}::uuid AND status = 'active' FOR UPDATE`;
      if (!device) {
        throw new NotFoundException({ message: "auth.device_not_found" });
      }
      if (name !== undefined && name !== device.name) {
        await tx.trustedDevice.update({ where: { id }, data: { name } });
        await this.audit(tx, actor, "device.renamed", id, meta, {
          before: { name: device.name },
          after: { name },
        });
      }
      const affected =
        userIds === undefined
          ? []
          : await this.changeUsers(tx, actor, { id, ...device }, userIds, familyId, meta);
      return { list: await this.readList(tx, own.credential), closed: affected };
    });
    await this.gate.cutAccess(closed);
    return list;
  }

  /** Devuelve a quiénes se les cerró la sesión en ese equipo. */
  private async changeUsers(
    tx: Prisma.TransactionClient,
    actor: AuthUser,
    device: { id: string; limitedToUsers: boolean },
    userIds: string[] | null,
    ownFamilyId: string | null,
    meta: RequestMeta,
  ): Promise<string[]> {
    const listed = await tx.trustedDeviceUser.findMany({
      where: { deviceId: device.id },
      select: { userId: true },
    });
    const before = device.limitedToUsers ? listed.map(({ userId }) => userId).sort() : null;
    const after = userIds && [...new Set(userIds)].sort();
    if (JSON.stringify(before) === JSON.stringify(after)) {
      return [];
    }
    await this.saveUsers(tx, actor.tenantId, device.id, after);
    await this.audit(tx, actor, "device.users_changed", device.id, meta, {
      before: { userIds: before },
      after: { userIds: after },
    });
    if (!after) {
      return [];
    }
    const admins = await tx.user.findMany({ where: CAN_ADMIN_DEVICES, select: { id: true } });
    return this.gate.closeSessions(tx, device.id, ownFamilyId, [
      ...after,
      ...admins.map((admin) => admin.id),
    ]);
  }

  /** `null` = todos. */
  private async saveUsers(
    tx: Prisma.TransactionClient,
    tenantId: string,
    deviceId: string,
    userIds: string[] | null,
  ): Promise<void> {
    await tx.trustedDeviceUser.deleteMany({ where: { deviceId } });
    await tx.trustedDevice.update({
      where: { id: deviceId },
      data: { limitedToUsers: userIds !== null },
    });
    if (!userIds) {
      return;
    }
    const unique = [...new Set(userIds)];
    // La llave foránea no mira el negocio (se revisa sin RLS): esta cuenta, sí.
    if ((await tx.user.count({ where: { id: { in: unique } } })) !== unique.length) {
      throw new NotFoundException({ message: "auth.device_user_not_found" });
    }
    await tx.trustedDeviceUser.createMany({
      data: unique.map((userId) => ({ deviceId, userId, tenantId })),
    });
  }

  /**
   * Quita un equipo o rechaza una solicitud. Lo que estaba abierto en él se
   * cierra en el acto, sea de quien sea: puede ser una computadora perdida. Solo
   * se salva la sesión de quien lo está quitando.
   */
  async remove(
    actor: AuthUser,
    id: string,
    own: OwnBrowser,
    meta: RequestMeta,
  ): Promise<TrustedDeviceList> {
    const familyId = await this.ownFamilyId(actor, own);
    const { list, userIds } = await this.prisma.withTenantContext(actor.tenantId, async (tx) => {
      // Primero el equipo: quien esté entrando desde él termina antes, o espera y
      // ya no lo encuentra.
      const [device] = await tx.$queryRaw<{ status: string; name: string | null }[]>`
        SELECT status, name FROM trusted_devices WHERE id = ${id}::uuid FOR UPDATE`;
      if (!device) {
        throw new NotFoundException({ message: "auth.device_not_found" });
      }
      const affected = await this.gate.closeSessions(tx, id, familyId);
      await tx.trustedDevice.delete({ where: { id } });
      await this.audit(
        tx,
        actor,
        device.status === "active" ? "device.removed" : "device.request_rejected",
        id,
        meta,
        { before: { name: device.name } },
      );
      return { list: await this.readList(tx, own.credential), userIds: affected };
    });
    await this.gate.cutAccess(userIds);
    return list;
  }

  private approval(actor: AuthUser, name: string) {
    return {
      status: "active",
      name,
      code: null,
      expiresAt: null,
      authorizedById: actor.userId,
      authorizedAt: this.clock.now(),
    };
  }

  private async readList(
    tx: Prisma.TransactionClient,
    credential: DeviceCredential | null,
  ): Promise<TrustedDeviceList> {
    const seriesHash = credential && this.oneTimeTokenService.hash(credential.series);
    const rows = await tx.trustedDevice.findMany({
      where: { OR: [{ status: "active" }, { expiresAt: { gt: this.clock.now() } }] },
      orderBy: { createdAt: "asc" },
      include: {
        requestedBy: PERSON_NAME,
        authorizedBy: PERSON_NAME,
        lastUsedBy: { select: { ...PERSON_NAME.select, isSupport: true } },
        users: {
          select: { userId: true, user: PERSON_NAME },
          orderBy: [{ user: { firstName: "asc" } }, { userId: "asc" }],
        },
      },
    });
    const list: TrustedDeviceList = { devices: [], requests: [] };
    for (const row of rows) {
      const { id, name, code, authorizedAt } = row;
      const seenAs = describeBrowser(row.userAgent);
      if (name !== null && authorizedAt !== null) {
        const { lastUsedAt, lastUsedBy } = await this.lastUseByStaff(tx, row);
        list.devices.push({
          id,
          name,
          ...seenAs,
          authorizedAt: authorizedAt.toISOString(),
          authorizedBy: row.authorizedBy && fullName(row.authorizedBy),
          lastUsedAt: lastUsedAt?.toISOString() ?? null,
          lastUsedBy: lastUsedBy && fullName(lastUsedBy),
          current:
            credential !== null &&
            row.seriesHash === seriesHash &&
            this.gate.compareSecret(row, credential) !== "replaced",
          users: row.limitedToUsers
            ? row.users.map(({ userId, user }) => ({ id: userId, name: fullName(user) }))
            : null,
        });
      } else if (code !== null) {
        list.requests.push({
          id,
          code,
          ...seenAs,
          requestedAt: row.createdAt.toISOString(),
          requestedById: row.requestedById,
          requestedBy: row.requestedBy && fullName(row.requestedBy),
        });
      }
    }
    return list;
  }

  /**
   * El negocio no ve cuándo entra el soporte de SellPointy (F10-SIGNINS-02): si fue
   * el último en usarlo, se busca la última sesión de alguien más en ese equipo.
   */
  private async lastUseByStaff(
    tx: Prisma.TransactionClient,
    { id, lastUsedAt, lastUsedBy }: LastUse,
  ): Promise<Pick<LastUse, "lastUsedAt"> & { lastUsedBy: PersonName | null }> {
    if (!lastUsedBy?.isSupport) {
      return { lastUsedAt, lastUsedBy };
    }
    const session = await tx.refreshToken.findFirst({
      where: { deviceId: id, user: { isSupport: false } },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true, user: PERSON_NAME },
    });
    return { lastUsedAt: session?.createdAt ?? null, lastUsedBy: session?.user ?? null };
  }

  private ownFamilyId(actor: AuthUser, { refreshToken }: OwnBrowser): Promise<string | null> {
    return resolveOwnFamilyId(
      this.authRepository,
      this.oneTimeTokenService,
      refreshToken,
      actor.userId,
    );
  }

  private audit(
    tx: Prisma.TransactionClient,
    actor: AuthUser,
    action: string,
    deviceId: string,
    meta: RequestMeta,
    change: { before?: Prisma.InputJsonObject; after?: Prisma.InputJsonObject },
  ): Promise<void> {
    return this.auditService.record(tx, {
      tenantId: actor.tenantId,
      userId: actor.userId,
      action,
      resourceType: "trusted_device",
      resourceId: deviceId,
      ...change,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  }
}
