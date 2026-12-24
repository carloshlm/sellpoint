import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client";
import { CLOCK, type ClockPort } from "../../infrastructure/clock/clock.port";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { PermEpochService } from "../../infrastructure/redis/perm-epoch.service";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import { AuthRepository } from "../auth/repositories/auth.repository";
import { SessionsService } from "../auth/sessions/sessions.service";
import { DEVICE_ADMIN_PERMISSION } from "../auth/trusted-devices/device-gate.service";
import type { AuthUser } from "../auth/types/auth-user";
import { EntitlementsService } from "../billing/entitlements.service";
import { PlanLimitService } from "../billing/plan-limit.service";
import { PlanRequiredException } from "../billing/plan-required.exception";
import { assertNoRoleAssignmentEscalation } from "../roles/role-assignment-guard";
import { assertTenantRetainsAdmin } from "../roles/tenant-admin-guard";
import type { CreateUserDto } from "./dto/create-user.dto";
import type { UpdateUserDto } from "./dto/update-user.dto";
import { assertCanEditSupport } from "./support-user-guard";
import { UserInvitationService } from "./user-invitation.service";

export interface UserRoleRef {
  id: string;
  name: string;
  /** F10-MANFIX-22: la clave del rol de fábrica; `null` en uno personalizado. */
  systemKey: string | null;
}

/**
 * Lo que se lee de cada rol de un usuario para responder: el mismo `select` en
 * las seis consultas, así que un campo nuevo del rol se agrega en un lugar.
 */
const ROLE_REF_SELECT = { id: true, name: true, systemKey: true } as const;

/** Lo que acompaña a un usuario en cada respuesta: sus roles y cuántas passkeys tiene. */
const USER_DETAIL_INCLUDE = {
  roles: { select: { role: { select: ROLE_REF_SELECT } } },
  _count: { select: { passkeys: true } },
} as const;

interface ResolvedRole extends UserRoleRef {
  permissionCodes: string[];
}

export interface UserDetail {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  secondLastName: string | null;
  status: string;
  locale: string;
  /** F3-HOME-01. El almacén desde el que opera por defecto. */
  defaultWarehouseId: string | null;
  roles: UserRoleRef[];
  /** F10-PASSKEY: `0` = entra solo con su contraseña. */
  passkeyCount: number;
  /** F10-PASSKEY-03: si no tiene passkey, la registra la próxima vez que entre. */
  passkeyRequired: boolean;
  /** F10-PASSKEY-05: solo entra desde los equipos autorizados del negocio. */
  trustedDeviceRequired: boolean;
  /** F10-PASSKEY-06: cuántas passkeys puede tener. */
  maxPasskeys: number;
  /** F10-SIGNINS-02: es de SellPointy, para dar soporte. Lo marca el backoffice. */
  isSupport: boolean;
}

/**
 * F1-RBAC-03. CRUD administrativo de usuarios (distinto de `UsersService`,
 * que es self-service para `PATCH /me`). CERO SQL directo — mismo molde.
 *
 * `suspend()` bumpea `perm-epoch:{userId}` (target, NO el actor) tras el
 * commit — mismo criterio post-commit que `RolesService.update` y
 * `AuthService.resetPassword`: mata los access tokens vigentes del usuario
 * suspendido en su próxima request, sin esperar los 15 min. login/refresh
 * ya rechazan `status=suspended` (f1-auth AUTH-REQ-04/11) — el epoch cubre
 * la ventana que ellos no cubren (un access token YA emitido y todavía
 * vigente).
 *
 * `create()`/`update()` validan `roleIds` con
 * `assertNoRoleAssignmentEscalation` (W1b, hardening post-verify #274
 * pasada 2): el actor debe poseer TODOS los permisos efectivos de los
 * roles que AGREGA. Es la misma clase de confused deputy que W1 de
 * `RolesService` (que impide ACUÑAR un permiso no poseído), por otra
 * puerta: acá nada impedía TOMAR un rol EXISTENTE que ya lo tiene.
 */
/**
 * F10-SEC2-18 — el backoffice reactiva usuarios de un negocio sin pasar por el
 * límite del plan (como antes): soporte puede devolverle el acceso a alguien
 * aunque el negocio esté lleno. Todo lo que hace el propio negocio lo respeta.
 */
export interface PlanLimitOptions {
  omitPlanLimit?: boolean;
}

@Injectable()
export class UsersAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly permEpochService: PermEpochService,
    @Inject(CLOCK) private readonly clock: ClockPort,
    private readonly userInvitationService: UserInvitationService,
    private readonly planLimits: PlanLimitService,
    private readonly authRepository: AuthRepository,
    private readonly entitlements: EntitlementsService,
    private readonly sessions: SessionsService,
  ) {}

  async create(
    actor: AuthUser,
    input: CreateUserDto,
    meta: RequestMeta,
    opciones: PlanLimitOptions = {},
  ): Promise<UserDetail> {
    const canLimitDevices =
      input.trustedDeviceRequired === true && (await this.hasTrustedDevices(actor.tenantId));

    const detail = await this.prisma.withTenantContext(actor.tenantId, async (tx) => {
      // F10-SEC2-18: el lugar se cuenta aquí, con candado, no solo en el guard.
      if (!opciones.omitPlanLimit) {
        await this.planLimits.assertRoomFor(tx, actor.tenantId, "users");
      }
      const roles = await this.resolveRoles(tx, actor.tenantId, input.roleIds);
      // W1b (verify #274 pasada 2): un user nuevo arranca sin roles -> TODO
      // roleIds pedido es "delta agregado".
      assertNoRoleAssignmentEscalation(actor, roles);
      if (input.trustedDeviceRequired) {
        assertCanLimitDevices(
          canLimitDevices,
          roles.flatMap((role) => role.permissionCodes),
        );
      }

      let user: {
        id: string;
        email: string;
        firstName: string;
        lastName: string;
        secondLastName: string | null;
        status: string;
        locale: string;
        passkeyRequired: boolean;
        trustedDeviceRequired: boolean;
        maxPasskeys: number;
        isSupport: boolean;
      };

      // El usuario nace sin alcance (lista vacía = todos), así que acá no hay
      // pertenencia que verificar: solo que el almacén exista y esté activo.
      if (input.defaultWarehouseId) {
        await this.assertAssignableWarehouse(tx, actor.tenantId, input.defaultWarehouseId, []);
      }

      try {
        user = await tx.user.create({
          data: {
            tenantId: actor.tenantId,
            email: input.email,
            firstName: input.firstName,
            lastName: input.lastName,
            secondLastName: input.secondLastName,
            locale: input.locale ?? "es",
            defaultWarehouseId: input.defaultWarehouseId ?? null,
            passkeyRequired: input.passkeyRequired ?? false,
            trustedDeviceRequired: input.trustedDeviceRequired ?? false,
            maxPasskeys: input.maxPasskeys,
            status: "invited",
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ConflictException({ message: "users.email_taken" });
        }
        throw error;
      }

      await tx.userRole.createMany({
        data: roles.map((role) => ({ userId: user.id, roleId: role.id })),
      });

      await this.auditService.record(tx, {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: "user.created",
        resourceType: "user",
        resourceId: user.id,
        after: {
          email: input.email,
          roleIds: input.roleIds,
          ...(input.passkeyRequired && { passkeyRequired: true }),
          ...(input.trustedDeviceRequired && { trustedDeviceRequired: true }),
          ...(input.maxPasskeys !== undefined && { maxPasskeys: input.maxPasskeys }),
        },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });

      return this.toDetail(user, roles, 0);
    });

    // Gap S1: post-commit, nunca dentro de la tx (`password_reset_tokens` no
    // tiene RLS, AD-3). Si el alta tiró (email duplicado, escalada W1b,
    // roleIds inválidos) nunca se llega acá: no hay invitación para un
    // usuario que no existe.
    await this.userInvitationService.send({
      tenantId: actor.tenantId,
      userId: detail.id,
      email: detail.email,
      firstName: detail.firstName,
      locale: detail.locale as "es" | "en",
    });

    return detail;
  }

  /**
   * Gap S1: el mail se pierde, cae en spam, o el invitado deja vencer los 7
   * días. Re-emitir INVALIDA el link anterior
   * (`invalidatePendingPasswordResetTokens` dentro de
   * `UserInvitationService.send`) — nunca hay dos links canjeables a la vez.
   *
   * Solo para `invited`: sobre un usuario `active` sería un reset de password
   * disfrazado que un admin podría dispararle a cualquiera (el dueño de la
   * cuenta tiene `POST /auth/forgot-password` para eso), y sobre uno
   * `suspended` reviviría un acceso que se cortó a propósito.
   */
  async resendInvitation(actor: AuthUser, userId: string, meta: RequestMeta): Promise<UserDetail> {
    const detail = await this.prisma.withTenantContext(actor.tenantId, async (tx) => {
      const user = await tx.user.findFirst({
        where: { id: userId, tenantId: actor.tenantId },
        include: USER_DETAIL_INCLUDE,
      });

      if (!user) {
        throw new NotFoundException({ message: "users.not_found" });
      }

      if (user.status !== "invited") {
        throw new ConflictException({ message: "users.not_invited" });
      }

      await this.auditService.record(tx, {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: "user.invitation_resent",
        resourceType: "user",
        resourceId: userId,
        ip: meta.ip,
        userAgent: meta.userAgent,
      });

      return this.toDetail(
        user,
        user.roles.map((ur) => ur.role),
        user._count.passkeys,
      );
    });

    await this.userInvitationService.send({
      tenantId: actor.tenantId,
      userId: detail.id,
      email: detail.email,
      firstName: detail.firstName,
      locale: detail.locale as "es" | "en",
    });

    return detail;
  }

  async list(actor: AuthUser): Promise<UserDetail[]> {
    return this.prisma.withTenantContext(actor.tenantId, async (tx) => {
      const users = await tx.user.findMany({
        where: { tenantId: actor.tenantId },
        include: USER_DETAIL_INCLUDE,
        orderBy: { createdAt: "asc" },
      });

      return users.map((user) =>
        this.toDetail(
          user,
          user.roles.map((ur) => ur.role),
          user._count.passkeys,
        ),
      );
    });
  }

  async findOne(actor: AuthUser, userId: string): Promise<UserDetail> {
    return this.prisma.withTenantContext(actor.tenantId, async (tx) => {
      const user = await tx.user.findFirst({
        where: { id: userId, tenantId: actor.tenantId },
        include: USER_DETAIL_INCLUDE,
      });

      if (!user) {
        throw new NotFoundException({ message: "users.not_found" });
      }

      return this.toDetail(
        user,
        user.roles.map((ur) => ur.role),
        user._count.passkeys,
      );
    });
  }

  async update(
    actor: AuthUser,
    userId: string,
    input: UpdateUserDto,
    meta: RequestMeta,
  ): Promise<UserDetail> {
    const canLimitDevices =
      input.trustedDeviceRequired === true && (await this.hasTrustedDevices(actor.tenantId));

    const { detail, mustRenewSession } = await this.prisma.withTenantContext(
      actor.tenantId,
      async (tx) => {
        const before = await tx.user.findFirst({
          where: { id: userId, tenantId: actor.tenantId },
          select: {
            id: true,
            status: true,
            passkeyRequired: true,
            trustedDeviceRequired: true,
            maxPasskeys: true,
            isSupport: true,
            roles: { select: { roleId: true } },
          },
        });

        if (!before) {
          throw new NotFoundException({ message: "users.not_found" });
        }
        assertCanEditSupport(actor, before);

        const data: {
          firstName?: string;
          lastName?: string;
          secondLastName?: string | null;
          locale?: "es" | "en";
          defaultWarehouseId?: string | null;
          passkeyRequired?: boolean;
          trustedDeviceRequired?: boolean;
          maxPasskeys?: number;
        } = {};

        // Primero: toma a la persona, y ese candado va antes que cualquier otro.
        // También antes de cambiar roles, para que nadie se los baje a alguien
        // y le quite la exigencia en la misma petición.
        const newPasskeyRule = changed(input.passkeyRequired, before.passkeyRequired);
        const newDeviceRule = changed(input.trustedDeviceRequired, before.trustedDeviceRequired);
        const newPasskeyLimit = changed(input.maxPasskeys, before.maxPasskeys);
        let sessionsClosed = false;
        if (
          newPasskeyRule !== undefined ||
          newDeviceRule !== undefined ||
          newPasskeyLimit !== undefined
        ) {
          const passkeyCount = await this.lockForAccessRules(tx, actor, userId);
          if (newPasskeyRule !== undefined) {
            sessionsClosed = await this.changePasskeyRule(
              tx,
              actor,
              userId,
              newPasskeyRule,
              passkeyCount,
            );
            data.passkeyRequired = newPasskeyRule;
          }
          if (newPasskeyLimit !== undefined) {
            data.maxPasskeys = newPasskeyLimit;
          }
        }

        if (input.firstName !== undefined) data.firstName = input.firstName;
        if (input.lastName !== undefined) data.lastName = input.lastName;
        if (input.secondLastName !== undefined) data.secondLastName = input.secondLastName;
        if (input.locale !== undefined) data.locale = input.locale;

        // F3-HOME-01: acá SÍ hay alcance que consultar — el usuario ya existe.
        if (input.defaultWarehouseId !== undefined) {
          if (input.defaultWarehouseId === null) {
            data.defaultWarehouseId = null;
          } else {
            const scopes = await tx.userWarehouseScope.findMany({
              where: { userId },
              select: { warehouseId: true },
            });
            await this.assertAssignableWarehouse(
              tx,
              actor.tenantId,
              input.defaultWarehouseId,
              scopes.map((scope) => scope.warehouseId),
            );
            data.defaultWarehouseId = input.defaultWarehouseId;
          }
        }

        let rolesChanged = false;

        if (input.roleIds !== undefined) {
          const roles = await this.resolveRoles(tx, actor.tenantId, input.roleIds);
          const beforeRoleIds = before.roles.map((r) => r.roleId);
          rolesChanged = !sameSet(beforeRoleIds, input.roleIds);

          if (rolesChanged) {
            // W1b (verify #274 pasada 2): solo se valida el DELTA agregado
            // (roles NUEVOS respecto de `beforeRoleIds`) — quitarle a
            // alguien roles que ya tenía no es escalada, sigue permitido
            // sin pasar por acá. DEBE correr ANTES del swap: si tira, la tx
            // no debe haber mutado nada todavía.
            const addedRoles = roles.filter((role) => !beforeRoleIds.includes(role.id));
            assertNoRoleAssignmentEscalation(actor, addedRoles);

            await tx.userRole.deleteMany({ where: { userId } });
            await tx.userRole.createMany({
              data: input.roleIds.map((roleId) => ({ userId, roleId })),
            });
            // W2 (verify #274): quitarle al ÚLTIMO admin activo su rol
            // admin (reasignándolo a otro rol) es el mismo lockout que
            // vaciarle los permisos al rol — mismo guard, mismo criterio
            // post-mutación dentro de la tx.
            await assertTenantRetainsAdmin(tx, actor.tenantId);
          }
        }

        // Después de los roles: a quien termina administrando usuarios no se le
        // limita. Si el puesto le llega ahora, el límite se quita solo.
        const limited = input.trustedDeviceRequired ?? before.trustedDeviceRequired;
        if (limited && (newDeviceRule !== undefined || rolesChanged)) {
          const permissions = await this.authRepository.resolvePermissionCodes(tx, userId);
          if (input.trustedDeviceRequired) {
            assertCanLimitDevices(canLimitDevices || newDeviceRule === undefined, permissions);
          } else if (permissions.includes(DEVICE_ADMIN_PERMISSION)) {
            data.trustedDeviceRequired = false;
          }
        }
        if (newDeviceRule !== undefined) {
          data.trustedDeviceRequired = newDeviceRule;
        }
        if (newDeviceRule) {
          // Lo que tiene abierto en un equipo autorizado sigue abierto.
          const closed = await this.authRepository.revokeRefreshTokensOutsideDevices(
            tx,
            userId,
            this.clock.now(),
          );
          sessionsClosed = sessionsClosed || closed;
        }

        if (Object.keys(data).length > 0) {
          await tx.user.update({ where: { id: userId }, data });
        }

        await this.auditService.record(tx, {
          tenantId: actor.tenantId,
          userId: actor.userId,
          action: "user.updated",
          resourceType: "user",
          resourceId: userId,
          after: { ...data, roleIds: input.roleIds },
          ip: meta.ip,
          userAgent: meta.userAgent,
        });

        const updated = await tx.user.findFirstOrThrow({
          where: { id: userId },
          include: USER_DETAIL_INCLUDE,
        });

        return {
          detail: this.toDetail(
            updated,
            updated.roles.map((ur) => ur.role),
            updated._count.passkeys,
          ),
          mustRenewSession: rolesChanged || sessionsClosed,
        };
      },
    );

    // Post-commit (mismo criterio que RolesService.update): cambiar los
    // roles de un user cambia sus permisos efectivos — se propaga sin
    // esperar los 15 min del access token. Exigirle una passkey a quien no
    // tiene, o limitarlo a los equipos autorizados, cerró sesiones suyas:
    // también corta en el acto.
    if (mustRenewSession) {
      await this.permEpochService.bumpUserEpoch(userId, this.clock.now());
    }

    return detail;
  }

  /**
   * F10-PASSKEY-03/05. Toma a la persona antes de cambiar CÓMO entra (con
   * passkey, desde qué equipos): mientras tanto no se le abre otra sesión.
   * Devuelve cuántas passkeys tiene.
   *
   * Nadie cambia la regla de quien puede más que él, igual que con el rescate
   * (`PasskeysService.resetOf`): un encargado que administra usuarios no le
   * baja la protección a la dueña.
   */
  private async lockForAccessRules(
    tx: Prisma.TransactionClient,
    actor: AuthUser,
    userId: string,
  ): Promise<number> {
    const { count } = await this.authRepository.lockPasskeys(tx, userId);
    const theirs = await this.authRepository.resolvePermissionCodes(tx, userId);
    if (theirs.some((code) => !actor.permissions.includes(code))) {
      throw new ForbiddenException({ message: "users.cannot_change_higher_passkey_rule" });
    }
    return count;
  }

  /**
   * F10-PASSKEY-03. Quien no tiene passkey deja de tener sesiones: las abrió
   * solo con su contraseña, y al volver a entrar la registra. Devuelve si las
   * cerró.
   */
  private async changePasskeyRule(
    tx: Prisma.TransactionClient,
    actor: AuthUser,
    userId: string,
    required: boolean,
    passkeyCount: number,
  ): Promise<boolean> {
    if (!required || passkeyCount > 0) {
      return false;
    }
    if (actor.userId === userId) {
      throw new ConflictException({ message: "users.register_own_passkey_first" });
    }
    await this.authRepository.revokeAllRefreshTokensForUser(tx, userId, this.clock.now());
    return true;
  }

  /** F10-PASSKEY-05. Se lee antes de la transacción: puede ir a Redis o a otra conexión. */
  private async hasTrustedDevices(tenantId: string): Promise<boolean> {
    const { modules } = await this.entitlements.resolve(tenantId);
    return modules.includes("trusted_devices");
  }

  async suspend(actor: AuthUser, userId: string, meta: RequestMeta): Promise<UserDetail> {
    if (actor.userId === userId) {
      throw new ConflictException({ message: "users.cannot_suspend_self" });
    }

    const now = this.clock.now();
    let closed: string[] = [];

    const detail = await this.prisma.withTenantContext(actor.tenantId, async (tx) => {
      const user = await tx.user.findFirst({
        where: { id: userId, tenantId: actor.tenantId },
        include: USER_DETAIL_INCLUDE,
      });

      if (!user) {
        throw new NotFoundException({ message: "users.not_found" });
      }

      // F10-SESS: revocadas de verdad y no solo cortadas. Si no, la de un celular
      // que se quedó apagado volvería a servir al reactivarlo.
      closed = await this.sessions.closeAll(tx, userId);

      const updated = await tx.user.update({
        where: { id: userId },
        data: { status: "suspended" },
      });

      // W2 (verify #274): con `status` ya mutado dentro de esta misma tx,
      // este usuario deja de contar como "activo" para la invariante — si
      // era el último admin activo del tenant, tira 409 y Prisma revierte
      // el update completo.
      await assertTenantRetainsAdmin(tx, actor.tenantId);

      await this.auditService.record(tx, {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: "user.suspended",
        resourceType: "user",
        resourceId: userId,
        before: { status: user.status },
        after: { status: "suspended" },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });

      return this.toDetail(
        updated,
        user.roles.map((ur) => ur.role),
        user._count.passkeys,
      );
    });

    await this.sessions.cutAccess(closed);
    await this.permEpochService.bumpUserEpoch(userId, now);

    return detail;
  }

  async reactivate(
    actor: AuthUser,
    userId: string,
    meta: RequestMeta,
    opciones: PlanLimitOptions = {},
  ): Promise<UserDetail> {
    return this.prisma.withTenantContext(actor.tenantId, async (tx) => {
      const user = await tx.user.findFirst({
        where: { id: userId, tenantId: actor.tenantId },
        include: USER_DETAIL_INCLUDE,
      });

      if (!user) {
        throw new NotFoundException({ message: "users.not_found" });
      }

      if (user.status !== "suspended") {
        throw new ConflictException({ message: "users.not_suspended" });
      }
      // F10-SEC2-18: un suspendido no ocupa lugar; al volver, sí.
      if (!opciones.omitPlanLimit) {
        await this.planLimits.assertRoomFor(tx, actor.tenantId, "users");
      }

      const updated = await tx.user.update({ where: { id: userId }, data: { status: "active" } });

      await this.auditService.record(tx, {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: "user.reactivated",
        resourceType: "user",
        resourceId: userId,
        before: { status: "suspended" },
        after: { status: "active" },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });

      return this.toDetail(
        updated,
        user.roles.map((ur) => ur.role),
        user._count.passkeys,
      );
    });
  }

  /**
   * Devuelve, ADEMÁS de `{id, name, systemKey}`, los `permissionCodes` efectivos de
   * cada rol — necesarios para el guard W1b (`assertNoRoleAssignmentEscalation`)
   * sin una query extra. `toDetail()` es responsable de NO filtrar
   * `permissionCodes` al DTO de respuesta.
   */
  private async resolveRoles(
    tx: Prisma.TransactionClient,
    tenantId: string,
    roleIds: readonly string[],
  ): Promise<ResolvedRole[]> {
    const uniqueIds = [...new Set(roleIds)];
    const roles = await tx.role.findMany({
      where: { id: { in: uniqueIds }, tenantId },
      select: {
        ...ROLE_REF_SELECT,
        permissions: { select: { permission: { select: { code: true } } } },
      },
    });

    if (roles.length !== uniqueIds.length) {
      throw new BadRequestException({ message: "users.invalid_role_ids" });
    }

    return roles.map((role) => ({
      id: role.id,
      name: role.name,
      systemKey: role.systemKey,
      permissionCodes: role.permissions.map((p) => p.permission.code),
    }));
  }

  /**
   * F3-HOME-01. Un almacén asignable tiene que existir, ser del tenant, estar
   * ACTIVO y —si el usuario tiene alcance— estar DENTRO de ese alcance: si no,
   * tendría por defecto un almacén que no puede operar.
   *
   * `scopeIds` se pasa explícito porque los dos llamadores lo conocen distinto:
   * al crear no hay alcance todavía, al editar hay que leerlo.
   */
  private async assertAssignableWarehouse(
    tx: Prisma.TransactionClient,
    tenantId: string,
    warehouseId: string,
    scopeIds: readonly string[],
  ): Promise<void> {
    const warehouse = await tx.warehouse.findFirst({
      where: { id: warehouseId, tenantId, isActive: true },
      select: { id: true },
    });
    if (!warehouse) {
      throw new ConflictException({ message: "users.default_warehouse_invalid" });
    }
    // Alcance VACÍO es "sin restricción" (default permisivo), así que nunca
    // choca: solo se valida la pertenencia cuando hay una lista de verdad.
    if (scopeIds.length > 0 && !scopeIds.includes(warehouseId)) {
      throw new ConflictException({ message: "users.default_warehouse_out_of_scope" });
    }
  }

  private toDetail(
    user: {
      id: string;
      email: string;
      firstName: string;
      lastName: string;
      secondLastName: string | null;
      status: string;
      locale: string;
      defaultWarehouseId?: string | null;
      passkeyRequired: boolean;
      trustedDeviceRequired: boolean;
      maxPasskeys: number;
      isSupport: boolean;
    },
    roles: UserRoleRef[],
    passkeyCount: number,
  ): UserDetail {
    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      secondLastName: user.secondLastName,
      defaultWarehouseId: user.defaultWarehouseId ?? null,
      status: user.status,
      locale: user.locale,
      // Reconstruido explícito: `roles` puede venir de `resolveRoles()`
      // (`ResolvedRole`, con `permissionCodes` interno para el guard W1b) —
      // nunca debe filtrarse al DTO de respuesta.
      roles: roles.map((role) => ({ id: role.id, name: role.name, systemKey: role.systemKey })),
      passkeyCount,
      passkeyRequired: user.passkeyRequired,
      trustedDeviceRequired: user.trustedDeviceRequired,
      maxPasskeys: user.maxPasskeys,
      isSupport: user.isSupport,
    };
  }
}

/** El valor pedido, solo si es distinto del que ya tiene. */
function changed<T>(requested: T | undefined, current: T): T | undefined {
  return requested === current ? undefined : requested;
}

/**
 * F10-PASSKEY-05. El módulo es del plan (Pro o Plus), y a quien administra
 * usuarios no se le limita: siempre queda alguien que apruebe los equipos.
 */
function assertCanLimitDevices(hasModule: boolean, permissions: readonly string[]): void {
  if (!hasModule) {
    throw new PlanRequiredException("billing.module_not_enabled", { module: "trusted_devices" });
  }
  if (permissions.includes(DEVICE_ADMIN_PERMISSION)) {
    throw new ConflictException({ message: "users.device_rule_not_for_admins" });
  }
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  const setA = new Set(a);
  return b.every((id) => setA.has(id));
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}
