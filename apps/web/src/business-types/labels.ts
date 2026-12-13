import type { BusinessType } from "@sellpoint/shared";

/**
 * F10-BIZTYPE — la clave del texto de un tipo de negocio. Las etiquetas viven
 * en `common.businessTypes.<código>` porque las usan el asistente inicial, Mi
 * perfil y el backoffice; el código del tipo nunca se pinta tal cual.
 */
export function businessTypeLabelKey(type: BusinessType): `common.businessTypes.${BusinessType}` {
  return `common.businessTypes.${type}`;
}

/**
 * La ayuda de «Usar modelos con tallas y colores» en el asistente, con ejemplos
 * del tipo elegido (Carlos, 2026-12-13): una tienda de cosméticos lee «un
 * labial» y una ferretería, «una pintura». Son dos claves en orden: i18next usa
 * la del tipo y, si ese tipo no tiene texto propio, la general. Así el código
 * no compara ningún tipo (barrera de F10-BIZTYPE-07).
 */
export function usesVariantsHintKeys(type: BusinessType | ""): string[] {
  return [`onboarding.step1.usesVariantsHintByType.${type}`, "onboarding.step1.usesVariantsHint"];
}
