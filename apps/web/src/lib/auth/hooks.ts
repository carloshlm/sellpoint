import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiError } from "@/lib/api";
import {
  type ActiveSession,
  acceptTerms,
  type ChangePasswordInput,
  changePassword,
  closeOtherSessions,
  closeSession,
  forgotPassword,
  getSessions,
  type LoginInput,
  type LoginStep,
  login,
  logout,
  type MyProfileSummary,
  type RefreshResponse,
  type RegisterTenantInput,
  type RegisterTenantResponse,
  registerTenant,
  resendVerification,
  resetPassword,
  type TermsAcceptanceResponse,
  type UpdateMyProfileInput,
  updateMyLocale,
  updateMyProfile,
  verifyEmail,
} from "@/lib/auth/api";
import { clearPendingLogout, markPendingLogout } from "@/lib/auth/pending-logout";

/**
 * Mutaciones de auth: capa de lógica para los containers (rutas). La
 * navegación y el manejo del store quedan en cada container — acá solo vive
 * el wiring React Query ↔ API con errores tipados como ApiError.
 */

/** `gcTime: 0`: la contraseña viaja en las variables, y no debe sobrevivir al formulario. */
export function useLogin() {
  return useMutation<LoginStep, ApiError, LoginInput>({ mutationFn: login, gcTime: 0 });
}

export function useRegisterTenant() {
  return useMutation<RegisterTenantResponse, ApiError, RegisterTenantInput>({
    mutationFn: registerTenant,
  });
}

export function useVerifyEmail() {
  return useMutation<void, ApiError, string>({ mutationFn: verifyEmail });
}

/**
 * Cerrar sesión también sin red: React Query detiene por omisión lo que no
 * tiene red, y el botón no hacía nada. El cierre se anota ANTES de pedirlo, así
 * que si no llega al servidor se termina en cuanto se pueda (`pending-logout`).
 */
export function useLogout() {
  return useMutation<void, ApiError, void>({
    mutationFn: async () => {
      markPendingLogout();
      await logout();
      clearPendingLogout();
    },
    networkMode: "always",
  });
}

export function useForgotPassword() {
  return useMutation<void, ApiError, string>({ mutationFn: forgotPassword });
}

/** F10-MANFIX-11: pide otro correo de verificación para el email dado. */
export function useResendVerification() {
  return useMutation<void, ApiError, string>({ mutationFn: resendVerification });
}

export function useResetPassword() {
  return useMutation<void, ApiError, { token: string; password: string }>({
    mutationFn: ({ token, password }) => resetPassword(token, password),
  });
}

/** Clave de la lista de sesiones: el cambio de password la invalida (mató otras). */
export const SESSIONS_QUERY_KEY = ["auth", "sessions"] as const;

export function useChangePassword() {
  return useMutation<RefreshResponse, ApiError, ChangePasswordInput>({
    mutationFn: changePassword,
  });
}

export function useActiveSessions(enabled = true) {
  return useQuery<ActiveSession[], ApiError>({
    queryKey: SESSIONS_QUERY_KEY,
    queryFn: getSessions,
    enabled,
  });
}

/**
 * El API devuelve las que quedan: con eso se actualiza la lista. Si falla, se
 * vuelve a pedir, porque lo más común es que esa sesión ya estuviera cerrada.
 */
function useSessionsMutation<T>(mutationFn: (input: T) => Promise<ActiveSession[]>) {
  const queryClient = useQueryClient();
  return useMutation<ActiveSession[], ApiError, T>({
    mutationFn: (input) => mutationFn(input),
    onSuccess: (sessions) => queryClient.setQueryData(SESSIONS_QUERY_KEY, sessions),
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: SESSIONS_QUERY_KEY });
    },
  });
}

export function useCloseSession() {
  return useSessionsMutation<string>(closeSession);
}

export function useCloseOtherSessions() {
  return useSessionsMutation<void>(closeOtherSessions);
}

export function useUpdateLocale() {
  return useMutation<{ locale: string }, ApiError, "es" | "en">({ mutationFn: updateMyLocale });
}

/** F11-SITE-LEGAL-03: sella la aceptación de quien ya tenía cuenta. */
export function useAcceptTerms() {
  return useMutation<TermsAcceptanceResponse, ApiError, void>({ mutationFn: acceptTerms });
}

/** "Tus datos" editable (2026-08-26): PATCH parcial de nombre y apellidos. */
export function useUpdateMyProfile() {
  return useMutation<MyProfileSummary, ApiError, UpdateMyProfileInput>({
    mutationFn: updateMyProfile,
  });
}
