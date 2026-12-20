import {
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  type BusinessType,
  type DeleteTenantInput,
  type InternalAccountInput,
  MODULE_KEYS,
  type ModuleKey,
  type SuspendTenantInput,
  shortName,
  tenantLifecycle,
  toBusinessType,
} from "@sellpoint/shared";
import type Redis from "ioredis";
import { CLOCK, type ClockPort } from "../../infrastructure/clock/clock.port";
import { HASHER, type HashPort } from "../../infrastructure/crypto/hash.port";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { REDIS_CLIENT } from "../../infrastructure/redis/redis.module";
import { AuditService } from "../audit/audit.service";
import { consumeAttempt } from "../auth/attempt-counter";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";
import { EntitlementsService } from "../billing/entitlements.service";

const PURGE_MAX_ATTEMPTS = 5;
const PURGE_ATTEMPTS_WINDOW_S = 15 * 60;

/** F7-LIFECYCLE-03 — el ciclo de vida del negocio, como lo pinta el backoffice. */
export interface TenantLifecycleView {
  suspendedAt: string | null;
  suspendedBy: { id: string; name: string } | null;
  reason: string | null;
  suspendedDays: number;
  /** F7-LIFECYCLE-10 — años de retención legal si es CLIENTE; `null` si nunca pagó. */
  retentionYears: number | null;
  deletableAt: string | null;
  deletable: boolean;
}

/**
 * Cuenta interna (2026-12-20): sin vencimiento, sin correos de cobro y fuera
 * del MRR. `markedBy` vive en el negocio del administrador que la puso.
 */
export interface TenantInternalView {
  isInternal: boolean;
  reason: string | null;
  markedAt: string | null;
  markedBy: { id: string; name: string } | null;
}

export interface TenantOverview {
  tenant: {
    name: string;
    country: string | null;
    currency: string;
    timezone: string;
    onboarded: boolean;
    /** F10-BIZTYPE-04 — el tipo de negocio, o `null` si no lo ha elegido. */
    businessType: BusinessType | null;
    /** F9-RESTO-34 — las mesas encendidas para este negocio (`tenants.uses_restaurant`). */
    usesRestaurant: boolean;
    /** F10-VARIANT-08 — los modelos con variantes encendidos (`tenants.uses_variants`). */
    usesVariants: boolean;
  };
  users: { active: number; invited: number; suspended: number };
  counts: { products: number; services: number; subcatalogs: number; warehouses: number };
  subscription: {
    planCode: string;
    planName: string | null;
    /** `none` cuando el negocio nunca tuvo suscripción (mismo criterio que el backoffice de cobros). */
    status: string;
    billingCycle: string | null;
    dueAt: string | null;
    customPrice: string | null;
  };
  modules: ModuleKey[];
  lifecycle: TenantLifecycleView;
  internal: TenantInternalView;
}

/**
 * F9-ADMIN-02 — el resumen de UN negocio para el expediente del backoffice.
 *
 * `tenants` no lleva RLS y se lee con el cliente base; todo lo demás va en
 * UN `withTenantContext(tenantId de la URL)`: son tablas de negocio y el
 * bypass de billing no las abre (a propósito).
 */
@Injectable()
export class AdminTenantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    @Inject(CLOCK) private readonly clock: ClockPort,
    @Inject(HASHER) private readonly hasher: HashPort,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly entitlements: EntitlementsService,
  ) {}

  /**
   * `viewer` es el administrador que mira: quien desactivó el negocio vive en
   * SU tenant (`users` tiene RLS), así que el nombre se lee en ese contexto.
   */
  async overview(tenantId: string, viewer: AuthUser): Promise<TenantOverview> {
    const fila = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        name: true,
        country: true,
        currency: true,
        timezone: true,
        onboarded: true,
        businessType: true,
        usesRestaurant: true,
        usesVariants: true,
        suspendedAt: true,
        suspendedById: true,
        suspendedReason: true,
        isInternal: true,
        internalReason: true,
        internalMarkedAt: true,
        internalMarkedById: true,
      },
    });
    if (!fila) {
      throw new NotFoundException({ message: "billing.tenant_not_found" });
    }
    const {
      suspendedAt,
      suspendedById,
      suspendedReason,
      businessType,
      isInternal,
      internalReason,
      internalMarkedAt,
      internalMarkedById,
      ...datos
    } = fila;
    const tenant = { ...datos, businessType: toBusinessType(businessType) };
    const lifecycle = await this.lifecycleDe(
      { id: tenantId, country: fila.country, suspendedAt, suspendedById, suspendedReason },
      viewer,
    );
    const internal = await this.internalDe(
      { isInternal, internalReason, internalMarkedAt, internalMarkedById },
      viewer,
    );

    return this.prisma.withTenantContext(tenantId, async (tx) => {
      const [
        active,
        invited,
        suspended,
        products,
        services,
        subcatalogs,
        warehouses,
        sub,
        modulos,
      ] = await Promise.all([
        tx.user.count({ where: { tenantId, status: "active" } }),
        tx.user.count({ where: { tenantId, status: "invited" } }),
        tx.user.count({ where: { tenantId, status: "suspended" } }),
        tx.product.count({ where: { tenantId } }),
        tx.service.count({ where: { tenantId } }),
        // Subcatálogos = los catálogos que el negocio creó; los de sistema
        // (productos, almacenes, servicios) no son suyos.
        tx.catalog.count({ where: { tenantId, isSystem: false } }),
        tx.warehouse.count({ where: { tenantId, isActive: true } }),
        tx.tenantSubscription.findUnique({ where: { tenantId }, include: { plan: true } }),
        tx.tenantModule.findMany({
          where: { tenantId },
          select: { moduleKey: true },
          orderBy: { moduleKey: "asc" },
        }),
      ]);
      const conocidas = new Set<string>(MODULE_KEYS);
      return {
        tenant,
        users: { active, invited, suspended },
        counts: { products, services, subcatalogs, warehouses },
        subscription: sub
          ? {
              planCode: sub.plan.code,
              planName: sub.plan.name,
              status: sub.status,
              billingCycle: sub.billingCycle ?? null,
              dueAt: sub.dueAt?.toISOString() ?? null,
              customPrice: sub.customPrice === null ? null : String(sub.customPrice),
            }
          : {
              planCode: "free",
              planName: null,
              status: "none",
              billingCycle: null,
              dueAt: null,
              customPrice: null,
            },
        modules: modulos.map((m) => m.moduleKey).filter((k): k is ModuleKey => conocidas.has(k)),
        lifecycle,
        internal,
      };
    });
  }

  private async lifecycleDe(
    fila: {
      id: string;
      country: string | null;
      suspendedAt: Date | null;
      suspendedById: string | null;
      suspendedReason: string | null;
    },
    viewer: AuthUser,
  ): Promise<TenantLifecycleView> {
    const ciclo = await this.cicloDe(fila);
    const quien =
      fila.suspendedById === null
        ? null
        : await this.prisma.withTenantContext(viewer.tenantId, (tx) =>
            tx.user.findUnique({
              where: { id: fila.suspendedById as string },
              select: { id: true, firstName: true, lastName: true },
            }),
          );
    return {
      suspendedAt: fila.suspendedAt?.toISOString() ?? null,
      suspendedBy: quien ? { id: quien.id, name: shortName(quien) } : null,
      reason: fila.suspendedReason,
      suspendedDays: ciclo.suspendedDays,
      retentionYears: ciclo.retentionYears,
      deletableAt: ciclo.deletableAt?.toISOString() ?? null,
      deletable: ciclo.deletable,
    };
  }

  /**
   * F7-LIFECYCLE-10 — la regla completa de UN negocio: los 30 días de siempre
   * si nunca pagó, o la retención legal de su país si es cliente.
   */
  private async cicloDe(negocio: { id: string; country: string | null; suspendedAt: Date | null }) {
    return tenantLifecycle(
      {
        suspendedAt: negocio.suspendedAt,
        country: negocio.country,
        hasRealPayments: await this.esCliente(negocio.id),
      },
      this.clock.now(),
    );
  }

  /**
   * ¿Tiene al menos un pago REAL? Lo responde la base
   * (`tenant_retention_years()`), que es la misma pregunta que se hace
   * `purge_tenant()` antes de borrar: UNA sola definición de «pago real», y
   * `SECURITY DEFINER` porque los pagos de otro negocio están tras RLS.
   */
  private async esCliente(tenantId: string): Promise<boolean> {
    const [fila] = await this.prisma.$queryRaw<{ anios: number | null }[]>`
      SELECT tenant_retention_years(${tenantId}::uuid) AS anios`;
    return fila?.anios !== null && fila?.anios !== undefined;
  }

  /**
   * Desactivar = «ya no entra». Reversible: fecha, quién y motivo en
   * `tenants`, y los refresh tokens del negocio borrados en la MISMA
   * transacción (la sesión muere en el próximo refresh, sin esperar al TTL).
   * La auditoría va en el negocio del ACTOR: el auditado puede desaparecer
   * después (F7-LIFECYCLE-05) y `audit_logs` cuelga de su tenant.
   */
  async suspend(
    admin: AuthUser,
    tenantId: string,
    input: SuspendTenantInput,
    meta: RequestMeta,
  ): Promise<TenantLifecycleView> {
    const negocio = await this.cargarAjeno(admin, tenantId);
    if (negocio.suspendedAt !== null) {
      throw new ConflictException({ message: "admin.tenant_already_suspended" });
    }
    const now = this.clock.now();
    await this.prisma.withTenantContext(tenantId, async (tx) => {
      await tx.tenant.update({
        where: { id: tenantId },
        data: { suspendedAt: now, suspendedById: admin.userId, suspendedReason: input.reason },
      });
      await tx.refreshToken.deleteMany({ where: { tenantId } });
      await this.auditarComoActor(tx, admin, {
        action: "tenant.suspended",
        tenantId,
        before: { suspendedAt: null },
        after: { suspendedAt: now.toISOString(), reason: input.reason },
        meta,
      });
    });
    return this.lifecycleDe(
      {
        id: tenantId,
        country: negocio.country,
        suspendedAt: now,
        suspendedById: admin.userId,
        suspendedReason: input.reason,
      },
      admin,
    );
  }

  async reactivate(
    admin: AuthUser,
    tenantId: string,
    meta: RequestMeta,
  ): Promise<TenantLifecycleView> {
    const negocio = await this.cargarAjeno(admin, tenantId);
    const desde = negocio.suspendedAt;
    if (desde === null) {
      throw new ConflictException({ message: "admin.tenant_not_suspended" });
    }
    await this.prisma.withTenantContext(tenantId, async (tx) => {
      await tx.tenant.update({
        where: { id: tenantId },
        data: { suspendedAt: null, suspendedById: null, suspendedReason: null },
      });
      await this.auditarComoActor(tx, admin, {
        action: "tenant.reactivated",
        tenantId,
        before: { suspendedAt: desde.toISOString(), reason: negocio.suspendedReason },
        after: { suspendedAt: null },
        meta,
      });
    });
    return this.lifecycleDe(
      {
        id: tenantId,
        country: negocio.country,
        suspendedAt: null,
        suspendedById: null,
        suspendedReason: null,
      },
      admin,
    );
  }

  /**
   * Cuenta interna (Carlos, 2026-12-20): el negocio deja de vencer, de recibir
   * correos de cobro y de contar en el MRR. A diferencia de desactivar, SÍ se
   * puede en el propio negocio: es justo el caso para el que existe (el negocio
   * donde vive el usuario del backoffice).
   *
   * El UPDATE condicional decide entre dos clics a la vez: solo uno cambia la
   * fila y escribe la bitácora; el otro recibe 409. La bitácora va en el
   * negocio del actor, como desactivar.
   */
  async markInternal(
    admin: AuthUser,
    tenantId: string,
    input: InternalAccountInput,
    meta: RequestMeta,
  ): Promise<TenantInternalView> {
    await this.cargarNegocio(tenantId);
    const now = this.clock.now();
    await this.prisma.withTenantContext(tenantId, async (tx) => {
      const { count } = await tx.tenant.updateMany({
        where: { id: tenantId, isInternal: false },
        data: {
          isInternal: true,
          internalReason: input.reason,
          internalMarkedAt: now,
          internalMarkedById: admin.userId,
        },
      });
      if (count === 0) {
        throw new ConflictException({ message: "admin.tenant_already_internal" });
      }
      await this.auditarComoActor(tx, admin, {
        action: "tenant.marked_internal",
        tenantId,
        before: { isInternal: false },
        after: { isInternal: true, reason: input.reason, markedAt: now.toISOString() },
        meta,
      });
    });
    // El plan efectivo se lee de la caché: sin esto, el negocio seguiría
    // viendo su vencimiento hasta 5 minutos.
    await this.entitlements.invalidate(tenantId);
    return this.internalDe(
      {
        isInternal: true,
        internalReason: input.reason,
        internalMarkedAt: now,
        internalMarkedById: admin.userId,
      },
      admin,
    );
  }

  /**
   * Quitar la marca: el negocio vuelve EXACTAMENTE a la suscripción que tenía
   * guardada (la marca nunca la tocó). Si su prueba o su periodo ya vencieron,
   * el siguiente barrido diario lo trata como a cualquiera, con su correo.
   */
  async unmarkInternal(
    admin: AuthUser,
    tenantId: string,
    input: InternalAccountInput,
    meta: RequestMeta,
  ): Promise<TenantInternalView> {
    await this.cargarNegocio(tenantId);
    await this.prisma.withTenantContext(tenantId, async (tx) => {
      const antes = await tx.tenant.findUnique({
        where: { id: tenantId },
        select: { internalReason: true },
      });
      const { count } = await tx.tenant.updateMany({
        where: { id: tenantId, isInternal: true },
        data: {
          isInternal: false,
          internalReason: null,
          internalMarkedAt: null,
          internalMarkedById: null,
        },
      });
      if (count === 0) {
        throw new ConflictException({ message: "admin.tenant_not_internal" });
      }
      await this.auditarComoActor(tx, admin, {
        action: "tenant.unmarked_internal",
        tenantId,
        before: { isInternal: true, reason: antes?.internalReason ?? null },
        after: { isInternal: false, reason: input.reason },
        meta,
      });
    });
    await this.entitlements.invalidate(tenantId);
    return { isInternal: false, reason: null, markedAt: null, markedBy: null };
  }

  /**
   * Eliminar = irreversible. Cuatro candados EN ORDEN, cada uno con su
   * código y cada uno dejando la base intacta:
   *  1. no es el propio negocio;
   *  2. ya pasó su plazo desactivado (`tenantLifecycle`): 30 días si nunca
   *     pagó; si es CLIENTE, la retención legal de su país (F7-LIFECYCLE-10:
   *     MX 10 años, CA y US 7). El 409 dice desde cuándo sí y por qué. La
   *     base repite este candado dentro de `purge_tenant()`;
   *  3. el nombre escrito es EXACTO (lo que evita borrar el de al lado);
   *  4. la contraseña del PROPIO administrador, verificada contra su hash —
   *     no un «secreto de borrado» compartido que nadie rota — con tope de
   *     cinco fallos por 15 minutos.
   * Luego, en UNA transacción del tenant del actor: `purge_tenant()` y la
   * auditoría con el snapshot de antes y el resumen que devolvió la función.
   */
  async purge(
    admin: AuthUser,
    tenantId: string,
    input: DeleteTenantInput,
    meta: RequestMeta,
  ): Promise<{ purged: true; name: string }> {
    const negocio = await this.cargarAjeno(admin, tenantId);
    const ciclo = await this.cicloDe(negocio);
    if (!ciclo.deletable) {
      // Un cliente lleva su propio código: «30 días desactivado» sería mentira.
      throw new ConflictException({
        ...(ciclo.retentionYears === null
          ? { message: "admin.tenant_not_deletable" }
          : { message: "admin.tenant_under_retention", args: { years: ciclo.retentionYears } }),
        deletableAt: ciclo.deletableAt?.toISOString() ?? null,
        retentionYears: ciclo.retentionYears,
      });
    }
    if (input.confirmName !== negocio.name) {
      throw new UnprocessableEntityException({ message: "admin.confirm_name_mismatch" });
    }
    await this.verificarPasswordDelAdmin(admin, input.password);

    // El snapshot se toma ANTES, en el contexto del negocio que se va: después
    // de la purga no queda nada que contar.
    const [users, sales] = await this.prisma.withTenantContext(tenantId, (tx) =>
      Promise.all([tx.user.count({ where: { tenantId } }), tx.sale.count({ where: { tenantId } })]),
    );
    const snapshot = {
      id: negocio.id,
      name: negocio.name,
      legalName: negocio.legalName,
      suspendedAt: negocio.suspendedAt?.toISOString() ?? null,
      suspendedReason: negocio.suspendedReason,
      users,
      sales,
    };

    await this.prisma.withTenantContext(admin.tenantId, async (tx) => {
      const [fila] = await tx.$queryRaw<
        { purge_tenant: Record<string, unknown> }[]
      >`SELECT purge_tenant(${tenantId}::uuid)`;
      await this.auditService.record(tx, {
        tenantId: admin.tenantId,
        userId: admin.userId,
        action: "tenant.purged",
        resourceType: "tenant",
        resourceId: tenantId,
        before: snapshot,
        after: (fila?.purge_tenant ?? {}) as never,
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    });
    await this.entitlements.invalidate(tenantId);
    return { purged: true, name: negocio.name };
  }

  /**
   * La contraseña del administrador que pide el borrado, contra SU hash,
   * con cinco intentos por 15 minutos en Redis (misma escala que el throttle
   * del login). Acertar libera el contador.
   *
   * F10-SEC2-11: el intento se cuenta ANTES de verificar, y en el mismo paso
   * de Redis se revisa el tope (`consumeAttempt`): de muchas peticiones
   * simultáneas, como mucho cinco llegan a argon2 y el resto recibe 429.
   */
  private async verificarPasswordDelAdmin(admin: AuthUser, password: string): Promise<void> {
    const key = `throttle:admin-purge:${admin.userId}`;
    // Ventana fija: los quince minutos corren desde el primer fallo, como antes.
    const cabe = await consumeAttempt(
      this.redis,
      key,
      PURGE_MAX_ATTEMPTS,
      PURGE_ATTEMPTS_WINDOW_S,
      "fixed",
    );
    if (!cabe) {
      throw new HttpException({ message: "admin.too_many_attempts" }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const fila = await this.prisma.withTenantContext(admin.tenantId, (tx) =>
      tx.user.findUnique({ where: { id: admin.userId }, select: { passwordHash: true } }),
    );
    // argon2 fuera de la transacción (AD-1 de auth): no retiene conexión.
    const valida =
      fila?.passwordHash !== null && fila?.passwordHash !== undefined
        ? await this.hasher.verify(fila.passwordHash, password)
        : false;
    if (!valida) {
      throw new UnauthorizedException({ message: "admin.password_mismatch" });
    }
    await this.redis.del(key);
  }

  /** Un negocio AJENO que existe: el backoffice nunca se toca a sí mismo. */
  private async cargarAjeno(admin: AuthUser, tenantId: string) {
    if (tenantId === admin.tenantId) {
      throw new ConflictException({ message: "admin.cannot_touch_own_tenant" });
    }
    const negocio = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        name: true,
        legalName: true,
        country: true,
        suspendedAt: true,
        suspendedReason: true,
      },
    });
    if (!negocio) {
      throw new NotFoundException({ message: "billing.tenant_not_found" });
    }
    return negocio;
  }

  /** El negocio existe (404 si no). Sin el candado del propio negocio de `cargarAjeno`. */
  private async cargarNegocio(tenantId: string): Promise<void> {
    const negocio = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true },
    });
    if (!negocio) {
      throw new NotFoundException({ message: "billing.tenant_not_found" });
    }
  }

  /** Quién puso la marca vive en el negocio del administrador que mira (`users` tiene RLS). */
  private async internalDe(
    fila: {
      isInternal: boolean;
      internalReason: string | null;
      internalMarkedAt: Date | null;
      internalMarkedById: string | null;
    },
    viewer: AuthUser,
  ): Promise<TenantInternalView> {
    const quien =
      fila.internalMarkedById === null
        ? null
        : await this.prisma.withTenantContext(viewer.tenantId, (tx) =>
            tx.user.findUnique({
              where: { id: fila.internalMarkedById as string },
              select: { id: true, firstName: true, lastName: true },
            }),
          );
    return {
      isInternal: fila.isInternal,
      reason: fila.internalReason,
      markedAt: fila.internalMarkedAt?.toISOString() ?? null,
      markedBy: quien ? { id: quien.id, name: shortName(quien) } : null,
    };
  }

  /**
   * Cambia el contexto RLS al tenant del actor DENTRO de la misma
   * transacción y escribe la auditoría ahí. `audit_logs` exige que
   * `tenant_id` coincida con `app.tenant_id` (WITH CHECK).
   */
  private async auditarComoActor(
    tx: Parameters<AuditService["record"]>[0],
    admin: AuthUser,
    entrada: {
      action: string;
      tenantId: string;
      before: Record<string, unknown>;
      after: Record<string, unknown>;
      meta: RequestMeta;
    },
  ): Promise<void> {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${admin.tenantId}::text, true)`;
    await this.auditService.record(tx, {
      tenantId: admin.tenantId,
      userId: admin.userId,
      action: entrada.action,
      resourceType: "tenant",
      resourceId: entrada.tenantId,
      before: entrada.before as never,
      after: entrada.after as never,
      ip: entrada.meta.ip,
      userAgent: entrada.meta.userAgent,
    });
  }

  /** El nombre del negocio como parte de un nombre de archivo. */
  async fileSlug(tenantId: string): Promise<string> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { name: true },
    });
    const base = (tenant?.name ?? "negocio")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return base || "negocio";
  }
}
