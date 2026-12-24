import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ADMIN_TENANT_KEY } from "@/lib/admin/hooks";
import { useAdminTenantScope } from "@/lib/admin/scope";
import type { ApiError } from "@/lib/api";
import { getSignIns, type SignInFilters, type SignInPage } from "./api";

/** Los del negocio de la sesión o, dentro del expediente del backoffice, los del que se mira. */
export function useSignIns(filters: SignInFilters) {
  const { tenantId, basePath } = useAdminTenantScope();
  return useQuery<SignInPage, ApiError>({
    queryKey: tenantId
      ? [...ADMIN_TENANT_KEY, tenantId, "sign-ins", filters]
      : ["auth", "sign-ins", filters],
    queryFn: () => getSignIns(filters, tenantId ? `${basePath}/sign-ins` : "/auth/sign-ins"),
    // Cambiar de página o de filtro no borra la tabla mientras llega la otra.
    placeholderData: keepPreviousData,
  });
}
