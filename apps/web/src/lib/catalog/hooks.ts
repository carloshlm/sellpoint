import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiError } from "@/lib/api";
import type { ListProductsParams, ProductPage } from "@/lib/products/api";
import { PRODUCTS_QUERY_KEY } from "@/lib/products/hooks";
import { type DeactivateProductsResult, deactivateProducts, listDeactivatedProducts } from "./api";

/** S7.5 — cuelga de `products`: reactivar uno desde la lista la refresca sola. */
export function useDeactivatedProducts(
  params: ListProductsParams & { modelId?: string },
  options?: { enabled?: boolean },
) {
  return useQuery<ProductPage, ApiError>({
    queryKey: [...PRODUCTS_QUERY_KEY, "deactivated", params],
    queryFn: () => listDeactivatedProducts(params),
    placeholderData: (previous) => previous,
    enabled: options?.enabled ?? true,
  });
}

export function useDeactivateProducts() {
  const queryClient = useQueryClient();
  return useMutation<DeactivateProductsResult, ApiError, string[]>({
    mutationFn: (ids) => deactivateProducts(ids),
    // También si falló: cada producto va en su transacción, así que un error a
    // media lista pudo dejar varios ya desactivados.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: PRODUCTS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ["reports"] });
    },
  });
}
