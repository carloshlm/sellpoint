import { businessTypeHasTrait } from "@sellpoint/shared";
import type { AuthUser } from "@/stores/auth.store";

/**
 * F9-RESTO-27/33 — ¿se le OFRECEN las mesas a este negocio en Mi perfil?
 *
 * Su plan tiene que incluir el módulo (o tenerlo pactado), y además su tipo
 * atiende en mesa (rasgo `tableService`, nunca el código del tipo: barrera de
 * F10-BIZTYPE-07) o el módulo ya está encendido. Lo segundo cubre a quien
 * cambia su tipo a uno sin mesas: cambiar el tipo NO apaga el módulo ni borra
 * nada, así que la tarjeta sigue ahí mientras esté encendido.
 *
 * Vive sola, en una función, porque la regla va a cambiar: F9-RESTO-34 hará
 * que `GET /restaurant/settings` responda `offered` (que suma «ya tiene mesas
 * dadas de alta») y la tarjeta se guiará por ese dato.
 */
export function restaurantOffered(user: AuthUser): boolean {
  return (
    user.subscription.modules.includes("restaurant") &&
    (businessTypeHasTrait(user.tenant.businessType, "tableService") || user.tenant.usesRestaurant)
  );
}
