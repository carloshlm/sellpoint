import type { ViewAsClaim } from "./jwt-payload";

export interface AuthUser {
  userId: string;
  tenantId: string;
  permissions: string[];
  locale: "es" | "en";
  /**
   * Presente solo cuando un operador del backoffice está VIENDO la aplicación
   * como esta persona. `userId` y `tenantId` son los de ella; quién mira está
   * aquí. `ViewAsGuard` lo usa para que la petición no pueda escribir.
   */
  viewAs?: ViewAsClaim & { expiresAt: string };
  /** F10-PASSKEY: presente si esta sesión pasó el segundo paso del login. */
  mfa?: true;
  /** F10-SESS: la sesión de esta petición (`RefreshToken.familyId`). */
  sessionId?: string;
}
