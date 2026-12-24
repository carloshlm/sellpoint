import type { ModuleKey } from "@sellpoint/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiError } from "@/lib/api";
import {
  disableModule,
  type EnableModuleInput,
  enableModule,
  type RestaurantSwitchInput,
  type RestaurantSwitchResult,
  switchRestaurant,
  switchVariants,
  updateCustomPrice,
  type VariantsSwitchResult,
} from "@/lib/billing/api";
import type { UserDetail } from "@/lib/rbac/api";
import {
  deleteTenant,
  getTenantOverview,
  listTenantUsers,
  markTenantInternal,
  reactivateTenant,
  reactivateTenantUser,
  resetTenantUserPasskeys,
  setTenantUserSupport,
  suspendTenant,
  suspendTenantUser,
  type TenantInternalView,
  type TenantLifecycleView,
  type TenantOverview,
  unmarkTenantInternal,
  type ViewAsSession,
  viewTenantUserAs,
} from "./api";

export const ADMIN_TENANT_KEY = ["admin", "tenant"] as const;

export function useTenantOverview(tenantId: string) {
  return useQuery<TenantOverview, ApiError>({
    queryKey: [...ADMIN_TENANT_KEY, tenantId, "overview"],
    queryFn: () => getTenantOverview(tenantId),
  });
}

export function useTenantUsers(tenantId: string) {
  return useQuery<UserDetail[], ApiError>({
    queryKey: [...ADMIN_TENANT_KEY, tenantId, "users"],
    queryFn: () => listTenantUsers(tenantId),
  });
}

/** Tras cualquier cambio se invalida TODO el expediente y la lista de cobros: los conteos cambian. */
function useInvalidateTenant(tenantId: string) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: [...ADMIN_TENANT_KEY, tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "billing"] });
  };
}

/** No invalida nada: ver la aplicación como alguien no cambia el negocio. */
export function useViewTenantUserAs(tenantId: string) {
  return useMutation<ViewAsSession, ApiError, { userId: string; reason: string }>({
    mutationFn: ({ userId, reason }) => viewTenantUserAs(tenantId, userId, reason),
  });
}

export function useResetTenantUserPasskeys(tenantId: string) {
  const invalidate = useInvalidateTenant(tenantId);
  return useMutation<void, ApiError, { userId: string; reason: string }>({
    mutationFn: ({ userId, reason }) => resetTenantUserPasskeys(tenantId, userId, reason),
    onSuccess: invalidate,
  });
}

export function useSetTenantUserSupport(tenantId: string) {
  const invalidate = useInvalidateTenant(tenantId);
  return useMutation<void, ApiError, { userId: string; isSupport: boolean }>({
    mutationFn: ({ userId, isSupport }) => setTenantUserSupport(tenantId, userId, isSupport),
    onSuccess: invalidate,
  });
}

export function useSuspendTenantUser(tenantId: string) {
  const invalidar = useInvalidateTenant(tenantId);
  return useMutation<UserDetail, ApiError, string>({
    mutationFn: (userId) => suspendTenantUser(tenantId, userId),
    onSuccess: invalidar,
  });
}

export function useReactivateTenantUser(tenantId: string) {
  const invalidar = useInvalidateTenant(tenantId);
  return useMutation<UserDetail, ApiError, string>({
    mutationFn: (userId) => reactivateTenantUser(tenantId, userId),
    onSuccess: invalidar,
  });
}

export function useEnableModule(tenantId: string) {
  const invalidar = useInvalidateTenant(tenantId);
  return useMutation<ModuleKey[], ApiError, EnableModuleInput>({
    mutationFn: (input) => enableModule(tenantId, input),
    onSuccess: invalidar,
  });
}

export function useDisableModule(tenantId: string) {
  const invalidar = useInvalidateTenant(tenantId);
  return useMutation<ModuleKey[], ApiError, { moduleKey: ModuleKey; reason: string }>({
    mutationFn: ({ moduleKey, reason }) => disableModule(tenantId, moduleKey, reason),
    onSuccess: invalidar,
  });
}

/** F9-RESTO-34 — las mesas encendidas o apagadas para este negocio, con motivo. */
export function useSwitchRestaurant(tenantId: string) {
  const invalidar = useInvalidateTenant(tenantId);
  return useMutation<RestaurantSwitchResult, ApiError, RestaurantSwitchInput>({
    mutationFn: (input) => switchRestaurant(tenantId, input),
    onSuccess: invalidar,
  });
}

/** F10-VARIANT-08 — los modelos con variantes encendidos o apagados para este negocio, con motivo. */
export function useSwitchVariants(tenantId: string) {
  const invalidar = useInvalidateTenant(tenantId);
  return useMutation<VariantsSwitchResult, ApiError, RestaurantSwitchInput>({
    mutationFn: (input) => switchVariants(tenantId, input),
    onSuccess: invalidar,
  });
}

/** El precio pactado, solo: sin activar ni desactivar módulos (Carlos, 2026-11-14). */
export function useUpdateCustomPrice(tenantId: string) {
  const invalidar = useInvalidateTenant(tenantId);
  return useMutation<void, ApiError, { customPrice: string | null; reason: string }>({
    mutationFn: (input) => updateCustomPrice(tenantId, input),
    onSuccess: invalidar,
  });
}

/** F7-LIFECYCLE-07 — desactivar, reactivar y eliminar el negocio entero. */
export function useSuspendTenant(tenantId: string) {
  const invalidar = useInvalidateTenant(tenantId);
  return useMutation<TenantLifecycleView, ApiError, string>({
    mutationFn: (reason) => suspendTenant(tenantId, reason),
    onSuccess: invalidar,
  });
}

/** Cuenta interna (2026-12-20): ponerla y quitarla, siempre con motivo. */
export function useMarkTenantInternal(tenantId: string) {
  const invalidar = useInvalidateTenant(tenantId);
  return useMutation<TenantInternalView, ApiError, string>({
    mutationFn: (reason) => markTenantInternal(tenantId, reason),
    onSuccess: invalidar,
  });
}

export function useUnmarkTenantInternal(tenantId: string) {
  const invalidar = useInvalidateTenant(tenantId);
  return useMutation<TenantInternalView, ApiError, string>({
    mutationFn: (reason) => unmarkTenantInternal(tenantId, reason),
    onSuccess: invalidar,
  });
}

export function useReactivateTenant(tenantId: string) {
  const invalidar = useInvalidateTenant(tenantId);
  return useMutation<TenantLifecycleView, ApiError, void>({
    mutationFn: () => reactivateTenant(tenantId),
    onSuccess: invalidar,
  });
}

export function useDeleteTenant(tenantId: string) {
  const invalidar = useInvalidateTenant(tenantId);
  return useMutation<
    { purged: true; name: string },
    ApiError,
    { password: string; confirmName: string }
  >({
    mutationFn: (input) => deleteTenant(tenantId, input),
    onSuccess: invalidar,
  });
}
