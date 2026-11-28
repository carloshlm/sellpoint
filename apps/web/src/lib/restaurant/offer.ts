import type { AuthUser } from "@/stores/auth.store";

/**
 * F9-RESTO-27 — ¿se le OFRECEN las mesas a este negocio en Mi perfil? Por
 * ahora, si su plan incluye el módulo o lo tiene pactado.
 *
 * Vive sola, en una función, porque la regla va a cambiar: F9-RESTO-34 hará
 * que `GET /restaurant/settings` responda `offered` y la tarjeta se guiará
 * por ese dato. Cambiarla aquí cambia la tarjeta entera.
 */
export function restaurantOffered(user: AuthUser): boolean {
  return user.subscription.modules.includes("restaurant");
}
