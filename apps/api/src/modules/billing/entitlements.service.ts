import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  MODULE_KEYS,
  type ModuleKey,
  type PlanCode,
  type PlanFeatures,
  planFeaturesSchema,
  planModules,
} from "@sellpoint/shared";
import type { Redis } from "ioredis";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { REDIS_CLIENT } from "../../infrastructure/redis/redis.tokens";

/**
 * Lo que el plan del tenant le permite HOY. Es lo que consumen el
 * SubscriptionGuard, el gate de ventas del POS y los emisores hacia el
 * front — por eso las fechas van como ISO strings: el objeto viaja tal
 * cual por Redis (JSON) y por HTTP sin doble conversión.
 */
export interface Entitlements {
  planCode: PlanCode;
  planName: string;
  status: string;
  billingCycle: "monthly" | "yearly" | null;
  writeAccess: boolean;
  stockControl: boolean;
  dailySalesLimit: number | null;
  maxUsers: number | null;
  maxWarehouses: number | null;
  features: PlanFeatures;
  /**
   * F9-MOD-03 / F9-PLANMOD-03 — los módulos del negocio, de dos clases: los
   * INCLUIDOS por el plan contratado (`plan-modules.ts`: Gastos desde Basic,
   * Compras desde Pro) y los PACTADOS (`tenant_modules`). Los pactados van
   * ATADOS al plan efectivo: un negocio que cayó a free no los conserva
   * aunque sus filas sigan (reactivar los devuelve). Los incluidos siguen al
   * plan CONTRATADO: el que se atrasa sigue leyendo sus gastos y
   * `writeAccess=false` corta las escrituras — la doctrina del kardex.
   */
  modules: ModuleKey[];
  trialEndsAt: string | null;
  dueAt: string | null;
  graceEndsAt: string | null;
}

const CACHE_TTL_SECONDS = 300;

type PlanRow = {
  code: string;
  name: string;
  maxUsers: number | null;
  maxWarehouses: number | null;
  dailySalesLimit: number | null;
  writeAccess: boolean;
  stockControl: boolean;
  features: unknown;
};

/**
 * F7-CORE-01/02 — el resolver del plan efectivo, con su caché.
 *
 * ── La regla única ──────────────────────────────────────────────────────
 *
 *   trialing | active | past_due → el plan de la suscripción
 *   free | canceled | SIN fila   → el plan `free` (fail-closed con WARN)
 *
 * `canceled` cae a free sin mirar fechas porque a ese estado solo se llega
 * cuando el período pagado ya venció: cancelar con período vivo deja
 * `cancel_at_period_end=true` con el status intacto (ver BillingService).
 *
 * ── El caché ────────────────────────────────────────────────────────────
 *
 * Redis `entitlements:v2:{tenantId}`, TTL 300s, con DEL explícito en todo
 * cambio de plan/estado/pago (BillingService y el cron). NO va en el JWT: un
 * access token de 15 minutos conservaría el plan viejo después de la
 * degradación de las 3 AM. Y si Redis se cae, el fallback es POSTGRES —
 * mismo criterio que PermEpochService: jamás "todo permitido".
 */
/**
 * La versión va en la llave (F9-PLANLIST-02): cuando la matriz gana un flag
 * por migración, lo cacheado antes del deploy no lo trae y el guard lo lee
 * como `undefined` —apagado— hasta que el TTL vence: cinco minutos de 402 en
 * órdenes de compra para un Plus. Subir la versión deja esas entradas
 * huérfanas en vez de vigentes. Redis las expira solo.
 */
const cacheKey = (tenantId: string) => `entitlements:v2:${tenantId}`;

@Injectable()
export class EntitlementsService {
  private readonly logger = new Logger(EntitlementsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async resolve(tenantId: string): Promise<Entitlements> {
    const key = cacheKey(tenantId);

    try {
      const cached = await this.redis.get(key);
      if (cached) {
        return JSON.parse(cached) as Entitlements;
      }
    } catch (error) {
      this.warnRedis("leer", key, error);
    }

    const entitlements = await this.resolveFromDb(tenantId);

    try {
      await this.redis.set(key, JSON.stringify(entitlements), "EX", CACHE_TTL_SECONDS);
    } catch (error) {
      this.warnRedis("escribir", key, error);
    }

    return entitlements;
  }

  /** DEL explícito: lo llama todo cambio de plan/estado/pago y el cron. */
  async invalidate(tenantId: string): Promise<void> {
    try {
      await this.redis.del(cacheKey(tenantId));
    } catch (error) {
      this.warnRedis("invalidar", cacheKey(tenantId), error);
    }
  }

  private async resolveFromDb(tenantId: string): Promise<Entitlements> {
    return this.prisma.withTenantContext(tenantId, async (tx) => {
      const sub = await tx.tenantSubscription.findUnique({
        where: { tenantId },
        // `tenants` no lleva RLS: la marca de cuenta interna llega en el mismo JOIN.
        include: { plan: true, tenant: { select: { isInternal: true } } },
      });

      if (!sub) {
        // Tenant anterior a F7 sin backfill, o un bug de provisioning: no se
        // regala acceso — se degrada a free y se deja rastro.
        this.logger.warn(`Tenant ${tenantId} sin fila de suscripción: resolviendo plan free`);
        const freePlan = await tx.plan.findUniqueOrThrow({ where: { code: "free" } });
        return this.toEntitlements(freePlan as PlanRow, "free", null, null, null, null, []);
      }

      // Cuenta interna (2026-12-20): su plan contratado sigue vivo aunque la
      // fila diga otra cosa, y se informa como activo y SIN fechas: ni banner
      // de prueba, ni días restantes, ni «venció». La fila no se toca (el CHECK
      // de la base no admite un `active` sin vencimiento), así que al quitar la
      // marca el negocio vuelve a lo que de verdad tiene.
      const interna = sub.tenant.isInternal;
      const planVivo =
        interna ||
        sub.status === "trialing" ||
        sub.status === "active" ||
        sub.status === "past_due";
      const planEfectivo = planVivo
        ? (sub.plan as PlanRow)
        : ((await tx.plan.findUniqueOrThrow({ where: { code: "free" } })) as PlanRow);
      // F9-PLANMOD-03 — dos clases: los INCLUIDOS por el plan CONTRATADO
      // (`sub.plan.code`, no el efectivo: el que se atrasa sigue LEYENDO y el
      // `writeAccess` corta las escrituras) y los PACTADOS, que solo se
      // conceden con el plan VIVO: caer a free los apaga sin borrar nada. La
      // unión sale en el orden del catálogo, sin duplicados.
      const incluidos = planModules(sub.plan.code as PlanCode);
      const pactados = planVivo ? await this.resolveModules(tx, tenantId) : [];
      const modules = MODULE_KEYS.filter(
        (key) => incluidos.includes(key) || pactados.includes(key),
      );

      return this.toEntitlements(
        planEfectivo,
        interna ? "active" : sub.status,
        (sub.billingCycle as "monthly" | "yearly" | null) ?? null,
        interna ? null : sub.trialEndsAt,
        interna ? null : sub.dueAt,
        interna ? null : sub.graceEndsAt,
        modules,
      );
    });
  }

  /**
   * Las filas de `tenant_modules` filtradas contra el catálogo: una clave que
   * ya no existe en `MODULE_KEYS` (módulo retirado) se descarta con WARN —
   * la suscripción de nadie revienta por una fila huérfana.
   */
  private async resolveModules(
    tx: Prisma.TransactionClient,
    tenantId: string,
  ): Promise<ModuleKey[]> {
    const filas = await tx.tenantModule.findMany({
      where: { tenantId },
      select: { moduleKey: true },
      orderBy: { moduleKey: "asc" },
    });
    const conocidas = new Set<string>(MODULE_KEYS);
    const modules: ModuleKey[] = [];
    for (const { moduleKey } of filas) {
      if (conocidas.has(moduleKey)) {
        modules.push(moduleKey as ModuleKey);
      } else {
        this.logger.warn(
          `Tenant ${tenantId} tiene el módulo «${moduleKey}», que ya no está en el catálogo: se ignora`,
        );
      }
    }
    return modules;
  }

  private toEntitlements(
    plan: PlanRow,
    status: string,
    billingCycle: "monthly" | "yearly" | null,
    trialEndsAt: Date | null,
    dueAt: Date | null,
    graceEndsAt: Date | null,
    modules: ModuleKey[],
  ): Entitlements {
    return {
      planCode: plan.code as PlanCode,
      planName: plan.name,
      status,
      billingCycle,
      writeAccess: plan.writeAccess,
      stockControl: plan.stockControl,
      dailySalesLimit: plan.dailySalesLimit,
      maxUsers: plan.maxUsers,
      maxWarehouses: plan.maxWarehouses,
      // Zod y no un cast: un JSONB con basura revienta acá, en un lugar con
      // nombre, no como un `undefined` silencioso en el guard.
      features: planFeaturesSchema.parse(plan.features),
      modules,
      trialEndsAt: trialEndsAt?.toISOString() ?? null,
      dueAt: dueAt?.toISOString() ?? null,
      graceEndsAt: graceEndsAt?.toISOString() ?? null,
    };
  }

  private warnRedis(accion: string, key: string, error: unknown): void {
    this.logger.warn(
      `Redis inalcanzable al ${accion} ${key}, fail-open a Postgres: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
