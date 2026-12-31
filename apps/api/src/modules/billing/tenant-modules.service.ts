import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  MODULE_KEYS,
  MODULE_MIN_PLAN,
  type ModuleKey,
  type PlanCode,
  planIncludesModule,
} from "@sellpoint/shared";
import type { Env } from "../../config/env.schema";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import { ensureModuleRoles } from "../tenants/role-catalog";
import { BillingService } from "./billing.service";
import { EntitlementsService } from "./entitlements.service";
import { awaitingCertificationHere } from "./module-certification";

export interface EnableModuleInput {
  moduleKey: ModuleKey;
  /** El precio pactado del Premium. Obligatorio si el negocio no es Premium todavía (lo exige `changePlan`). */
  customPrice?: string;
  notes?: string | null;
  reason: string;
  changedBy?: string;
}

/**
 * F9-RESTO-34 y F10-VARIANT-08 — encender o apagar, desde el backoffice, un
 * módulo que además se enciende por negocio (las mesas, los modelos con
 * variantes).
 */
export interface ModuleSwitchInput {
  on: boolean;
  reason: string;
  changedBy?: string;
}

/** Lo que responde el interruptor de las mesas: cómo quedaron. */
export interface RestaurantSwitchResult {
  usesRestaurant: boolean;
}

/** F10-VARIANT-08 — lo que responde el interruptor de los modelos con variantes. */
export interface VariantsSwitchResult {
  usesVariants: boolean;
}

export interface DisableModuleInput {
  moduleKey: ModuleKey;
  reason: string;
  changedBy?: string;
}

/**
 * F9-MOD-04 — activar y desactivar módulos avanzados por negocio, desde el
 * backoffice.
 *
 * ── Activar ⇒ Premium con precio pactado ────────────────────────────────
 *
 * Un módulo vertical no está en ningún plan público: quien lo tiene es
 * Premium, con un precio pactado uno a uno. Por eso `enable` delega en
 * `BillingService.changePlan` cuando el plan vigente no es Premium — la
 * invariante «plan sin precio publicado exige `custom_price`» (422
 * `billing.custom_price_required`) vive ahí y NO se duplica acá. Si falla,
 * no queda fila de módulo.
 *
 * ── El que espera su certificación no se activa (F9-CLINIC-NOM024-06) ───
 *
 * En producción, `enable` rechaza el Consultorio antes de tocar nada: ni el
 * plan ni el precio cambian por un módulo que no se va a dar. Desactivar no
 * pasa por ahí, para poder apagar uno que ya estuviera activo.
 *
 * ── Desactivar NO degrada el plan ───────────────────────────────────────
 *
 * El cliente pagó Premium por un período; bajarlo automáticamente le
 * quitaría features y límites a mitad de período sin decisión comercial. El
 * plan y el precio se ajustan a mano con el PATCH de suscripción.
 *
 * ── Dos transacciones, a propósito ──────────────────────────────────────
 *
 * `changePlan` y la fila del módulo son dos transacciones. Un fallo entre
 * medias deja al negocio en Premium sin módulo: visible en el expediente y
 * corregible reintentando. Hacerlo atómico exigiría partir `changePlan`, el
 * corazón probado de F7, y no vale la pena para una operación manual del
 * dueño.
 *
 * ── Las mesas, por cliente (F9-RESTO-34) ────────────────────────────────
 *
 * Restaurante es un módulo de plan que además se ENCIENDE por negocio
 * (`tenants.uses_restaurant`, F9-RESTO-32). Pactarlo a un Basic o un Pro lo
 * deja encendido en la misma transacción que la fila del pacto: quien lo pide
 * es porque lo va a usar. Y el backoffice lo enciende o lo apaga a un negocio
 * que ya lo tiene (por plan o por pacto) SIN mirar su tipo de negocio: la
 * ferretería que cobra por mesa no necesita cambiar de giro.
 *
 * F10-VARIANT-08: los modelos con variantes siguen el mismo molde
 * (`tenants.uses_variants`): la papelería que vende por color tampoco
 * necesita cambiar de giro.
 */
/**
 * Los módulos que además se ENCIENDEN por negocio: su columna en `tenants` y
 * la acción de su rastro en la bitácora.
 */
const SWITCHABLE_MODULES = {
  restaurant: { field: "usesRestaurant", action: "tenant.restaurant_switch" },
  variants: { field: "usesVariants", action: "tenant.variants_switch" },
} as const satisfies Partial<Record<ModuleKey, { field: string; action: string }>>;

type SwitchableModule = keyof typeof SWITCHABLE_MODULES;
type SwitchField = (typeof SWITCHABLE_MODULES)[SwitchableModule]["field"];

/** La columna del interruptor de un módulo, o `undefined` si no se enciende por negocio. */
function switchFieldOf(moduleKey: ModuleKey): SwitchField | undefined {
  return moduleKey in SWITCHABLE_MODULES
    ? SWITCHABLE_MODULES[moduleKey as SwitchableModule].field
    : undefined;
}

/** `{ usesRestaurant: on }` o `{ usesVariants: on }`, según el interruptor. */
function switchData(field: SwitchField, on: boolean): Partial<Record<SwitchField, boolean>> {
  return { [field]: on };
}

@Injectable()
export class TenantModulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
    private readonly auditService: AuditService,
    private readonly entitlements: EntitlementsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async list(tenantId: string): Promise<ModuleKey[]> {
    return this.prisma.withTenantContext(tenantId, (tx) => this.listIn(tx, tenantId));
  }

  async enable(tenantId: string, input: EnableModuleInput): Promise<ModuleKey[]> {
    if (awaitingCertificationHere(this.config).includes(input.moduleKey)) {
      throw new ConflictException({ message: "billing.module_awaiting_certification" });
    }

    const sub = await this.prisma.withTenantContext(tenantId, (tx) =>
      tx.tenantSubscription.findUnique({ where: { tenantId }, include: { plan: true } }),
    );
    if (!sub) {
      // No se inventa la suscripción desde acá: sus fechas y su estado
      // saldrían de la nada. Primero se le registra un plan o un pago.
      throw new NotFoundException({ message: "billing.subscription_not_found" });
    }

    // F9-PLANMOD-04 — un módulo que el plan contratado ya incluye no se
    // pacta: una fila diría «activado» sin explicar nada. 409, no no-op.
    if (planIncludesModule(sub.plan.code as PlanCode, input.moduleKey)) {
      throw new ConflictException({ message: "billing.module_included_in_plan" });
    }

    // Solo el módulo PACTADO (`minPlan: null`) fuerza Premium (LEY 4). Un
    // módulo de plan pactado a un plan menor (Compras a un Basic) es un
    // add-on: fila en `tenant_modules` sin tocar el plan; si viene precio,
    // se aplica sobre el plan que tiene.
    const fuerzaPremium = MODULE_MIN_PLAN[input.moduleKey] === null;
    if (fuerzaPremium && sub.plan.code !== "premium") {
      await this.billing.changePlan(tenantId, {
        planCode: "premium",
        customPrice: input.customPrice,
        reason: input.reason,
        changedBy: input.changedBy,
      });
    } else if (input.customPrice !== undefined) {
      await this.billing.changePlan(tenantId, {
        customPrice: input.customPrice,
        reason: input.reason,
        changedBy: input.changedBy,
      });
    }

    const cambio = await this.prisma.withTenantContext(tenantId, async (tx) => {
      const existente = await tx.tenantModule.findUnique({
        where: { tenantId_moduleKey: { tenantId, moduleKey: input.moduleKey } },
      });
      if (existente) {
        return false;
      }
      await tx.tenantModule.create({
        data: {
          tenantId,
          moduleKey: input.moduleKey,
          enabledBy: input.changedBy,
          notes: input.notes ?? null,
        },
      });
      // F9-RESTO-34 y F10-VARIANT-08: pactar un módulo que se enciende por
      // negocio (las mesas, los modelos) lo deja encendido en la misma operación.
      const interruptor = switchFieldOf(input.moduleKey);
      if (interruptor !== undefined) {
        await tx.tenant.update({ where: { id: tenantId }, data: switchData(interruptor, true) });
      }
      await this.auditService.record(tx, {
        tenantId,
        userId: input.changedBy,
        action: "tenant_module.enabled",
        resourceType: "tenant_module",
        resourceId: input.moduleKey,
        // El actor es el dueño de la plataforma, un usuario de OTRO tenant:
        // quien lea este audit no lo va a encontrar en su tabla de usuarios.
        after: {
          moduleKey: input.moduleKey,
          reason: input.reason,
          ...(interruptor !== undefined && switchData(interruptor, true)),
          actor: { platformAdmin: true },
        },
      });
      // F10-SEC2-30: el Consultorio trae su rol «Médico», que nace con él.
      for (const rol of await ensureModuleRoles(tx, tenantId, input.moduleKey)) {
        await this.auditService.record(tx, {
          tenantId,
          userId: input.changedBy,
          action: "role.doctor_provisioned",
          resourceType: "role",
          resourceId: rol.id,
          after: { name: rol.name, systemKey: rol.systemKey, actor: { platformAdmin: true } },
        });
      }
      return true;
    });

    if (cambio) {
      await this.entitlements.invalidate(tenantId);
    }
    return this.list(tenantId);
  }

  /**
   * F9-RESTO-34 — encender o apagar las mesas de un negocio. Exige que el
   * negocio TENGA el módulo, por su plan o pactado (si no, 409
   * `billing.module_not_enabled`: no hay nada que encender), y no mira su tipo
   * de negocio. Apagarlo no borra mesas ni cuentas. Queda en la bitácora del
   * negocio quién, cuándo y por qué, como las demás acciones del backoffice.
   */
  async switchRestaurant(
    tenantId: string,
    input: ModuleSwitchInput,
  ): Promise<RestaurantSwitchResult> {
    return { usesRestaurant: await this.switchModule(tenantId, "restaurant", input) };
  }

  /**
   * F10-VARIANT-08 — lo mismo para los modelos con variantes: exige el módulo
   * `variants` (409 si no), no mira el tipo de negocio y apagarlo no borra
   * modelos ni variantes.
   */
  async switchVariants(tenantId: string, input: ModuleSwitchInput): Promise<VariantsSwitchResult> {
    return { usesVariants: await this.switchModule(tenantId, "variants", input) };
  }

  /** El interruptor de un módulo que se enciende por negocio; devuelve cómo quedó. */
  private async switchModule(
    tenantId: string,
    moduleKey: SwitchableModule,
    input: ModuleSwitchInput,
  ): Promise<boolean> {
    const { field, action } = SWITCHABLE_MODULES[moduleKey];
    const negocio = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true },
    });
    if (negocio === null) {
      throw new NotFoundException({ message: "billing.tenant_not_found" });
    }
    const { modules } = await this.entitlements.resolve(tenantId);
    if (!modules.includes(moduleKey)) {
      throw new ConflictException({ message: "billing.module_not_enabled" });
    }
    return this.prisma.withTenantContext(tenantId, async (tx) => {
      const antes = await tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { usesRestaurant: true, usesVariants: true },
      });
      if (antes[field] !== input.on) {
        await tx.tenant.update({ where: { id: tenantId }, data: switchData(field, input.on) });
        await this.auditService.record(tx, {
          tenantId,
          userId: input.changedBy,
          action,
          resourceType: "tenant",
          resourceId: tenantId,
          before: switchData(field, antes[field]),
          // El actor es el dueño de la plataforma, un usuario de OTRO tenant.
          after: {
            ...switchData(field, input.on),
            reason: input.reason,
            actor: { platformAdmin: true },
          },
        });
      }
      return input.on;
    });
  }

  async disable(tenantId: string, input: DisableModuleInput): Promise<ModuleKey[]> {
    const cambio = await this.prisma.withTenantContext(tenantId, async (tx) => {
      const { count } = await tx.tenantModule.deleteMany({
        where: { tenantId, moduleKey: input.moduleKey },
      });
      if (count === 0) {
        return false;
      }
      await this.auditService.record(tx, {
        tenantId,
        userId: input.changedBy,
        action: "tenant_module.disabled",
        resourceType: "tenant_module",
        resourceId: input.moduleKey,
        before: { moduleKey: input.moduleKey },
        after: { reason: input.reason, actor: { platformAdmin: true } },
      });
      return true;
    });

    if (cambio) {
      await this.entitlements.invalidate(tenantId);
    }
    return this.list(tenantId);
  }

  /** Las filas filtradas contra el catálogo: una clave retirada no se lista. */
  private async listIn(tx: Prisma.TransactionClient, tenantId: string): Promise<ModuleKey[]> {
    const filas = await tx.tenantModule.findMany({
      where: { tenantId },
      select: { moduleKey: true },
      orderBy: { moduleKey: "asc" },
    });
    const conocidas = new Set<string>(MODULE_KEYS);
    return filas.map((f) => f.moduleKey).filter((k): k is ModuleKey => conocidas.has(k));
  }
}
