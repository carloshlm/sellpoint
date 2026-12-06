import { businessTypeHasTrait } from "@sellpoint/shared";
import type { AuthUser } from "@/stores/auth.store";

/**
 * F10-VARIANT-08 — ¿se le OFRECEN los modelos con tallas y colores a este
 * negocio en Mi perfil? «Como las mesas» (Carlos, 2026-12-06).
 *
 * Su plan tiene que incluir el módulo `variants` (o tenerlo pactado), y además
 * su tipo vende por talla, color o medida (rasgo `sellsVariants`, nunca el
 * código del tipo: barrera de F10-BIZTYPE-07) o el módulo ya está encendido.
 * Lo segundo cubre a quien cambia su tipo a uno sin el rasgo, o a quien se lo
 * encendió el backoffice: cambiar el tipo NO apaga el módulo ni borra nada,
 * así que la tarjeta sigue ahí mientras esté encendido.
 */
export function variantsOffered(user: AuthUser): boolean {
  return (
    user.subscription.modules.includes("variants") &&
    (businessTypeHasTrait(user.tenant.businessType, "sellsVariants") || user.tenant.usesVariants)
  );
}
