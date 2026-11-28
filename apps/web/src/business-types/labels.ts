import type { BusinessType } from "@sellpoint/shared";

/**
 * F10-BIZTYPE — la clave del texto de un tipo de negocio. Las etiquetas viven
 * en `common.businessTypes.<código>` porque las usan el asistente inicial, Mi
 * perfil y el backoffice; el código del tipo nunca se pinta tal cual.
 */
export function businessTypeLabelKey(type: BusinessType): `common.businessTypes.${BusinessType}` {
  return `common.businessTypes.${type}`;
}
