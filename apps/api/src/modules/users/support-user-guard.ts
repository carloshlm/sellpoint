import { ForbiddenException } from "@nestjs/common";
import type { AuthUser } from "../auth/types/auth-user";

/**
 * Al usuario de soporte de SellPointy no lo edita la gente del negocio (Carlos,
 * 2026-12-24): ni su nombre, ni sus roles, ni sus sucursales, ni cómo entra. Él
 * sí se edita a sí mismo.
 *
 * El negocio conserva lo que le quita el acceso: suspenderlo, cerrar sus sesiones
 * y quitarle las passkeys. Son sus datos, y siempre puede dejarlo afuera.
 */
export function assertCanEditSupport(
  actor: AuthUser,
  user: { id: string; isSupport: boolean },
): void {
  if (user.isSupport && user.id !== actor.userId) {
    throw new ForbiddenException({ message: "users.cannot_edit_support" });
  }
}
