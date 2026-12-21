import type { SubscriptionBlock } from "@sellpoint/shared";
import { create } from "zustand";
import type { TenantBlock } from "@/lib/tenant/api";

/**
 * Usuario autenticado tal como lo devuelve `POST /auth/login` (LoginResult.user
 * del API). `permissions` alimenta el gating de UI por rol en fases siguientes.
 *
 * `tenant` (F1-WEB-ONBOARD-01, A1 del design): MISMO shape en `POST /auth/login`
 * Y en `GET /me` — un solo punto de siembra para `OnboardingGate` y el wizard,
 * sin importar si el store se llenó por login o por bootstrap/resync (ver
 * discovery "El store de auth se llena por DOS emisores").
 */
export interface AuthUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  secondLastName: string | null;
  locale: "es" | "en";
  /**
   * F3-HOME-01. El almacén ASIGNADO del usuario: desde dónde opera por
   * defecto. Lo consumen los selectores de movimientos (F3-HOME-04) y, en F4,
   * la apertura del turno de caja.
   */
  defaultWarehouseId?: string | null;
  permissions: string[];
  /**
   * F7-WEB-10: SOLO para mostrar el link del backoffice — el guard del
   * server re-verifica las cuatro llaves en cada request. Opcional a
   * propósito: su ausencia es un link oculto, jamás un privilegio.
   */
  isPlatformAdmin?: boolean;
  tenant: TenantBlock;
  /**
   * F7-WEB-01 (A1): el plan efectivo del negocio, MISMO shape en login y en
   * GET /me — el tipo viene de @sellpoint/shared (subscriptionBlockSchema),
   * la única fuente. Lo consumen el PlanGate, el banner y el sidebar (F7-WEB).
   */
  subscription: SubscriptionBlock;
  /**
   * F11-SITE-LEGAL-03 (A1): si este usuario tiene que aceptar los términos
   * antes de seguir. MISMO campo en `POST /auth/login` y en `GET /me`, como
   * `tenant` y `subscription`. Opcional a propósito: su ausencia es «no hay
   * nada que aceptar», que es lo que responde el API mientras
   * `CURRENT_TERMS_VERSION` siga dormida.
   */
  mustAcceptTerms?: boolean;
  /**
   * Presente solo en la pestaña de «Ver como» (2026-12-20): un operador del
   * backoffice está mirando la cuenta de esta persona, en solo lectura, hasta
   * esta hora. Lo manda `GET /me`; el login nunca lo trae.
   */
  viewAs?: { expiresAt: string };
}

interface AuthState {
  /**
   * JWT de acceso — SOLO en memoria, nunca en localStorage. Al recargar la
   * página muere y se re-obtiene vía `/auth/refresh` (cookie httpOnly) —
   * eso lo hace el interceptor de F1-WEB-AUTH-02.
   */
  accessToken: string | null;
  user: AuthUser | null;
  /** Sesión completa post-login: token + usuario. */
  setAuth: (token: string, user: AuthUser) => void;
  /** Limpia toda la sesión (logout, refresh fallido). */
  clearAuth: () => void;
  /** Solo token: lo usa el refresh (F1-WEB-AUTH-02), que no devuelve user. */
  setToken: (token: string) => void;
  // NO agregar un `clearToken` que solo borre el token: existió, no tenía
  // llamadores, y era una trampa (S8 del re-verify). La purga de la caché de
  // React Query se dispara al cambiar la IDENTIDAD (`user.id`), así que
  // desloguear dejando `user` intacto NO purgaría y revivría en silencio el
  // CRITICAL C1 (el siguiente usuario viendo datos del anterior). Para cerrar
  // sesión hay UNA sola puerta: `clearAuth`.
  /**
   * Solo user: lo usa `/profile` al cambiar el idioma (F1-LOCALE-08), que
   * devuelve el usuario actualizado pero no un token nuevo. No-op si no había
   * sesión: sin `accessToken` un `user` suelto sería una sesión fantasma que
   * ProtectedRoute no reconoce.
   */
  setUser: (user: AuthUser) => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  accessToken: null,
  user: null,
  setAuth: (token, user) => set({ accessToken: token, user }),
  clearAuth: () => set({ accessToken: null, user: null }),
  setToken: (token) => set({ accessToken: token }),
  setUser: (user) => set((state) => (state.user === null ? state : { user })),
}));
