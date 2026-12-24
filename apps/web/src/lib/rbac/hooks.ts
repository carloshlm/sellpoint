import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiError } from "@/lib/api";
import type { ActiveSession } from "@/lib/auth/api";
import type { PasskeyList } from "@/lib/auth/passkeys";
import { resyncSession } from "@/lib/auth/session-resync";
import { useAuthStore } from "@/stores/auth.store";
import {
  type CreateRoleInput,
  type CreateUserInput,
  closeUserSessions,
  createRole,
  createUser,
  deleteRole,
  getUserPasskeys,
  getUserSessions,
  getWarehouseScope,
  listPermissions,
  listRoles,
  listUsers,
  type PermissionGroup,
  type RoleSummary,
  reactivateUser,
  replaceWarehouseScope,
  resendInvitation,
  resetUserPasskeys,
  suspendUser,
  type UpdateRoleInput,
  type UpdateUserInput,
  type UserDetail,
  updateRole,
  updateUser,
} from "./api";

/**
 * Queries y mutaciones de `lib/rbac/`. A diferencia de `lib/auth/hooks.ts`
 * (donde la invalidación vive en cada container), acá vive DENTRO del hook:
 * es la misma decisión que `watchSessionIdentity` en `query-client.ts` — una
 * consecuencia de la mutación, no un paso que un container futuro pueda
 * olvidar repetir (D3 del design).
 */

export const USERS_QUERY_KEY = ["rbac", "users"] as const;
export const ROLES_QUERY_KEY = ["rbac", "roles"] as const;
export const PERMISSIONS_QUERY_KEY = ["rbac", "permissions"] as const;
/** Clave POR usuario: el alcance de Ana no puede pisar el de Beto en caché. */
export const warehouseScopeQueryKey = (userId: string) =>
  ["rbac", "users", userId, "warehouse-scope"] as const;

export function useUsers() {
  return useQuery<UserDetail[], ApiError>({ queryKey: USERS_QUERY_KEY, queryFn: listUsers });
}

export function useRoles(options?: { enabled?: boolean }) {
  return useQuery<RoleSummary[], ApiError>({
    queryKey: ROLES_QUERY_KEY,
    queryFn: listRoles,
    enabled: options?.enabled ?? true,
  });
}

/**
 * Catálogo COMPLETO de permisos posibles (agrupado por módulo). Nombre
 * deliberadamente distinto de `usePermissions()` (`lib/auth/permissions.ts`):
 * ese es el gating del ACTOR sobre SUS permisos; este es el catálogo entero
 * que alimenta el editor de roles.
 */
export function usePermissionsCatalog() {
  return useQuery<PermissionGroup[], ApiError>({
    queryKey: PERMISSIONS_QUERY_KEY,
    queryFn: listPermissions,
  });
}

export function useCreateUser() {
  const queryClient = useQueryClient();
  return useMutation<UserDetail, ApiError, CreateUserInput>({
    mutationFn: createUser,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: USERS_QUERY_KEY });
    },
  });
}

/**
 * D3 del design: si el actor edita sus PROPIOS roles vía `PATCH /users/:id`,
 * re-sincroniza la sesión (`resyncSession()`) para que `user.permissions` del
 * store no quede stale. Editar a OTRO usuario no toca el epoch del actor —
 * pedir `/me` ahí sería la request inútil que S6 (f1-web-auth) mandó evitar.
 */
export function useUpdateUser() {
  const queryClient = useQueryClient();
  const actorId = useAuthStore((state) => state.user?.id);
  return useMutation<UserDetail, ApiError, { id: string; input: UpdateUserInput }>({
    mutationFn: ({ id, input }) => updateUser(id, input),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({ queryKey: USERS_QUERY_KEY });
      if (variables.id === actorId) {
        // W5 (verify-report #341): sin `.catch()`, un `getMe()` fallido acá
        // (red caída, refresh de token revocado) queda como unhandled
        // promise rejection. La mutación de `updateUser` ya tuvo éxito —
        // degradamos con gracia: el store simplemente queda con los
        // permisos viejos hasta el próximo resync exitoso (nav/gates lo
        // intentan de nuevo en la siguiente mutación de roles).
        void resyncSession().catch(() => {});
      }
    },
  });
}

/**
 * F3-NAV-03. `enabled` porque en el alta todavía no hay id que consultar: el endpoint
 * necesita un `:id` y el usuario nace recién al guardar.
 */
export function useWarehouseScope(userId: string | undefined) {
  return useQuery<string[], ApiError>({
    queryKey: warehouseScopeQueryKey(userId ?? "nuevo"),
    queryFn: () => getWarehouseScope(userId as string),
    enabled: Boolean(userId),
  });
}

export function useReplaceWarehouseScope() {
  const queryClient = useQueryClient();
  return useMutation<string[], ApiError, { userId: string; warehouseIds: string[] }>({
    mutationFn: ({ userId, warehouseIds }) => replaceWarehouseScope(userId, warehouseIds),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: warehouseScopeQueryKey(variables.userId),
      });
      // El alcance cambia lo que ese usuario ve en TODOS los selectores de
      // almacén, así que la lista acotada queda vieja al instante.
      void queryClient.invalidateQueries({ queryKey: ["warehouses"] });
    },
  });
}

export function useSuspendUser() {
  const queryClient = useQueryClient();
  return useMutation<UserDetail, ApiError, string>({
    mutationFn: suspendUser,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: USERS_QUERY_KEY });
    },
  });
}

export function useReactivateUser() {
  const queryClient = useQueryClient();
  return useMutation<UserDetail, ApiError, string>({
    mutationFn: reactivateUser,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: USERS_QUERY_KEY });
    },
  });
}

/** F10-PASSKEY: se pide al abrir el diálogo, no por cada fila del listado. */
export function useUserPasskeys(userId: string, { enabled }: { enabled: boolean }) {
  return useQuery<PasskeyList, ApiError>({
    enabled,
    queryKey: [...USERS_QUERY_KEY, userId, "passkeys"],
    queryFn: () => getUserPasskeys(userId),
  });
}

export function useResetUserPasskeys() {
  const queryClient = useQueryClient();
  return useMutation<PasskeyList, ApiError, string>({
    mutationFn: resetUserPasskeys,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: USERS_QUERY_KEY });
    },
  });
}

const userSessionsKey = (userId: string) => [...USERS_QUERY_KEY, userId, "sessions"] as const;

/** F10-SESS: se pide al abrir el diálogo, y siempre al día. */
export function useUserSessions(userId: string, { enabled }: { enabled: boolean }) {
  return useQuery<ActiveSession[], ApiError>({
    enabled,
    queryKey: userSessionsKey(userId),
    queryFn: () => getUserSessions(userId),
    staleTime: 0,
  });
}

/** Una por su `familyId`, o todas con `null`. */
export function useCloseUserSessions(userId: string) {
  const queryClient = useQueryClient();
  return useMutation<ActiveSession[], ApiError, string | null>({
    mutationFn: (familyId) => closeUserSessions(userId, familyId),
    onSuccess: (sessions) => queryClient.setQueryData(userSessionsKey(userId), sessions),
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: userSessionsKey(userId) });
    },
  });
}

export function useResendInvitation() {
  const queryClient = useQueryClient();
  return useMutation<UserDetail, ApiError, string>({
    mutationFn: resendInvitation,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: USERS_QUERY_KEY });
    },
  });
}

export function useCreateRole() {
  const queryClient = useQueryClient();
  return useMutation<RoleSummary, ApiError, CreateRoleInput>({
    mutationFn: createRole,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ROLES_QUERY_KEY });
    },
  });
}

/**
 * D3 del design: `roles.service.ts` bumpea el epoch de TENANT al mutar un
 * rol — no hay forma barata de saber si el actor está en ese rol, así que
 * SIEMPRE re-sincroniza. Es la conducta que hace verdadero "modificar
 * permisos aplica en la próxima request" (criterio "Verificar" del tablero).
 */
export function useUpdateRole() {
  const queryClient = useQueryClient();
  return useMutation<RoleSummary, ApiError, { id: string; input: UpdateRoleInput }>({
    mutationFn: ({ id, input }) => updateRole(id, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ROLES_QUERY_KEY });
      // W5 (verify-report #341): mismo fix que `useUpdateUser` — sin
      // `.catch()`, un `getMe()` fallido queda como unhandled rejection.
      void resyncSession().catch(() => {});
    },
  });
}

export function useDeleteRole() {
  const queryClient = useQueryClient();
  return useMutation<void, ApiError, string>({
    mutationFn: deleteRole,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ROLES_QUERY_KEY });
    },
  });
}
