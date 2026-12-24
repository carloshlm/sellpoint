import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ApiError } from "@/lib/api";
import { getSignIns, type SignInFilters, type SignInPage } from "./api";

export function useSignIns(filters: SignInFilters) {
  return useQuery<SignInPage, ApiError>({
    queryKey: ["auth", "sign-ins", filters],
    queryFn: () => getSignIns(filters),
    // Cambiar de página o de filtro no borra la tabla mientras llega la otra.
    placeholderData: keepPreviousData,
  });
}
