import type { PlanCode } from "./billing";
import { MODULE_KEYS, type ModuleKey } from "./modules";

/**
 * F9-PLANMOD-01 — la escalera de planes y la clase «módulo de plan».
 *
 * Hay dos clases de módulo (Carlos, 2026-09-10):
 * - el vertical PACTADO (`reception`, `medical_clinic`): `minPlan: null`,
 *   solo existe por una fila en `tenant_modules` y activarlo fuerza Premium
 *   con precio pactado (LEY 4 de F9);
 * - el módulo DE PLAN (`expenses` desde Basic, `purchases` y
 *   `trusted_devices` desde Pro, `restaurant`, `variants` y `sign_in_history`
 *   desde Plus): se incluye solo con el plan contratado, y puede pactarse como add-on a un plan
 *   menor sin tocar el plan.
 *
 * Vive en su propio archivo porque `billing.ts` ya importa `modules.ts`: un
 * `PlanCode` dentro de `modules.ts` sería un ciclo. Este archivo importa de
 * los dos y nadie lo importa de vuelta.
 */
export const PLAN_RANK: Record<PlanCode, number> = {
  free: 0,
  basic: 1,
  pro: 2,
  plus: 3,
  premium: 4,
};

/** ¿`planCode` cubre un módulo cuyo plan mínimo es `minPlan`? `null` = solo se pacta. */
export function planCovers(planCode: PlanCode, minPlan: PlanCode | null): boolean {
  if (minPlan === null) {
    return false;
  }
  return PLAN_RANK[planCode] >= PLAN_RANK[minPlan];
}

export const MODULE_MIN_PLAN: Record<ModuleKey, PlanCode | null> = {
  reception: null,
  medical_clinic: null,
  purchases: "pro",
  expenses: "basic",
  // F9-RESTO-02 (Carlos, 2026-11-27): «restaurante ya requiere un sistema más
  // sofisticado que una venta directa desde el mostrador». Como viaja con el
  // plan, también lo recibe una farmacia en Plus: por eso nace APAGADO y se
  // enciende en Mi perfil (`tenants.uses_restaurant`, F9-RESTO-32).
  restaurant: "plus",
  // F10-VARIANT-00 (Carlos, 2026-12-06): «Plus». Como el restaurante, viaja
  // con el plan y nace APAGADO en el negocio: se enciende en Mi perfil
  // (`tenants.uses_variants`, F10-VARIANT-08).
  variants: "plus",
  // F10-PASSKEY-05 (Carlos, 2026-12-22): «Desde Pro». La passkey protege la
  // cuenta y va en todos los planes; limitar los equipos le sirve a quien ya
  // tiene encargados y varias computadoras.
  trusted_devices: "pro",
  // F10-SIGNINS (Carlos, 2026-12-24): «desde plus».
  sign_in_history: "plus",
};

export function planIncludesModule(planCode: PlanCode, moduleKey: ModuleKey): boolean {
  return planCovers(planCode, MODULE_MIN_PLAN[moduleKey]);
}

/** Los módulos que el plan incluye, en el orden del catálogo (determinista). */
export function planModules(planCode: PlanCode): ModuleKey[] {
  return MODULE_KEYS.filter((key) => planIncludesModule(planCode, key));
}
