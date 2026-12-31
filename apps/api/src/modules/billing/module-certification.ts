import type { ConfigService } from "@nestjs/config";
import type { ModuleKey } from "@sellpoint/shared";
import type { Env } from "../../config/env.schema";

/**
 * F9-CLINIC-NOM024-06 — los módulos que en producción no se activan a ningún
 * negocio hasta tener su certificación.
 *
 * El Consultorio guarda expedientes clínicos, y la NOM-024-SSA3 pide certificar
 * el sistema antes de usarlo con pacientes. Carlos, 2026-12-30: «todavía no
 * quiero que lo pueda usar para pacientes hasta que no tenga la certificación».
 *
 * El día que se tenga, se quita de esta lista: es el único lugar que lo cierra.
 */
const REQUIRES_CERTIFICATION: readonly ModuleKey[] = ["medical_clinic"];

/**
 * Qué módulos esperan su certificación en este ambiente. En el sandbox,
 * ninguno: ahí se prueban.
 *
 * Al sandbox lo distingue su dirección, no su `NODE_ENV`, que también es
 * `production` (la misma regla que usa la barra de aviso del web). Cualquier
 * otra dirección cuenta como producción: ante la duda, queda cerrado.
 */
export function modulesAwaitingCertification(nodeEnv: string, appUrl: string): ModuleKey[] {
  const isRealBusiness =
    nodeEnv === "production" && !new URL(appUrl).hostname.startsWith("sandbox.");
  return isRealBusiness ? [...REQUIRES_CERTIFICATION] : [];
}

/** Lo mismo, leído de la configuración con la que arrancó el API. */
export function awaitingCertificationHere(config: ConfigService<Env, true>): ModuleKey[] {
  return modulesAwaitingCertification(
    config.get("NODE_ENV", { infer: true }),
    config.get("APP_URL", { infer: true }),
  );
}
