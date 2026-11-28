import { businessTypeHasTrait } from "@sellpoint/shared";
import type { AuthUser } from "@/stores/auth.store";

/**
 * F9-RESTO-27/33/34 — ¿se le OFRECEN las mesas a este negocio en Mi perfil?
 *
 * Su plan tiene que incluir el módulo (o tenerlo pactado), y además su tipo
 * atiende en mesa (rasgo `tableService`, nunca el código del tipo: barrera de
 * F10-BIZTYPE-07) o el módulo ya está encendido. Lo segundo cubre a quien
 * cambia su tipo a uno sin mesas: cambiar el tipo NO apaga el módulo ni borra
 * nada, así que la tarjeta sigue ahí mientras esté encendido.
 *
 * F9-RESTO-34 — `offered`, de `GET /restaurant/settings`, suma lo que el
 * negocio no sabe por sí solo: que ya tiene mesas dadas de alta. Así la
 * ferretería a la que el backoffice le encendió las mesas no pierde la tarjeta
 * si las apaga. El API calcula `offered` como «el tipo atiende en mesa, o el
 * módulo está encendido, o ya tiene mesas»: contiene a la regla de aquí, así
 * que sumarlas da lo mismo que `offered` cuando llega, y la regla sola mientras
 * carga o si el campo no viene.
 */
export function restaurantOffered(user: AuthUser, offered?: boolean): boolean {
  return (
    user.subscription.modules.includes("restaurant") && (offeredByRule(user) || offered === true)
  );
}

/**
 * La regla que el negocio resuelve sin preguntar (F9-RESTO-33). Cuando ya se la
 * ofrece, `offered` no cambiaría nada: la tarjeta no necesita pedirlo.
 */
export function offeredByRule(user: AuthUser): boolean {
  return (
    businessTypeHasTrait(user.tenant.businessType, "tableService") || user.tenant.usesRestaurant
  );
}
