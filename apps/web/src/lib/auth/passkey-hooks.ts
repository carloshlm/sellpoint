import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiError } from "@/lib/api";
import type {
  LoginResponse,
  PasskeyRequired,
  PasskeySetupRequired,
  RefreshResponse,
} from "@/lib/auth/api";
import { SESSIONS_QUERY_KEY } from "@/lib/auth/hooks";
import {
  addPasskey,
  getPasskeys,
  type Passkey,
  type PasskeyAdded,
  type PasskeyError,
  type PasskeyList,
  removePasskey,
  renamePasskey,
  renewRecoveryCodes,
  type SignedInWithNewPasskey,
  signInWithNewPasskey,
  signInWithPasskey,
  signInWithRecoveryCode,
} from "@/lib/auth/passkeys";
import { useAuthStore } from "@/stores/auth.store";

const PASSKEYS_QUERY_KEY = ["auth", "passkeys"] as const;

export function usePasskeySignIn() {
  return useMutation<LoginResponse, PasskeyError, PasskeyRequired>({
    mutationFn: signInWithPasskey,
  });
}

export function usePasskeySetupSignIn() {
  return useMutation<
    SignedInWithNewPasskey,
    PasskeyError,
    { step: PasskeySetupRequired; name: string }
  >({ mutationFn: signInWithNewPasskey });
}

export function useRecoveryCodeSignIn() {
  return useMutation<LoginResponse, ApiError, { challengeToken: string; code: string }>({
    mutationFn: signInWithRecoveryCode,
  });
}

export function usePasskeys() {
  return useQuery<PasskeyList, ApiError>({ queryKey: PASSKEYS_QUERY_KEY, queryFn: getPasskeys });
}

/**
 * Registrar y quitar una passkey cierra las otras sesiones y deja obsoleto el
 * token de ésta. El API responde uno nuevo, y se guarda AQUÍ y antes de volver a
 * pedir las listas: si no, esas peticiones saldrían con el token muerto.
 */
function adoptSession(queryClient: QueryClient, { accessToken }: RefreshResponse): void {
  useAuthStore.getState().setToken(accessToken);
  void queryClient.invalidateQueries({ queryKey: PASSKEYS_QUERY_KEY });
  void queryClient.invalidateQueries({ queryKey: SESSIONS_QUERY_KEY });
}

export function useAddPasskey() {
  const queryClient = useQueryClient();
  return useMutation<PasskeyAdded, PasskeyError, { name: string; currentPassword: string }>({
    mutationFn: addPasskey,
    onSuccess: (added) => adoptSession(queryClient, added),
  });
}

export function useRemovePasskey() {
  const queryClient = useQueryClient();
  return useMutation<RefreshResponse, ApiError, { id: string; currentPassword: string }>({
    mutationFn: ({ id, currentPassword }) => removePasskey(id, currentPassword),
    onSuccess: (renewed) => adoptSession(queryClient, renewed),
  });
}

export function useRenamePasskey() {
  const queryClient = useQueryClient();
  return useMutation<Passkey, ApiError, { id: string; name: string }>({
    mutationFn: ({ id, name }) => renamePasskey(id, name),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: PASSKEYS_QUERY_KEY }),
  });
}

export function useRenewRecoveryCodes() {
  const queryClient = useQueryClient();
  return useMutation<string[], ApiError, string>({
    mutationFn: renewRecoveryCodes,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: PASSKEYS_QUERY_KEY });
    },
  });
}
