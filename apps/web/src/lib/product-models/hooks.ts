import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiError } from "@/lib/api";
import { usePlan } from "@/lib/billing/use-plan";
import type { ListProductsParams, ProductPage } from "@/lib/products/api";
import { PRODUCTS_QUERY_KEY } from "@/lib/products/hooks";
import { useAuthStore } from "@/stores/auth.store";
import {
  addProductModelValue,
  type CreateProductModelInput,
  createProductModel,
  getProductModel,
  getProductModelStock,
  type ListProductModelsParams,
  listModelProducts,
  listProductModels,
  type ProductModelDetail,
  type ProductModelPage,
  type ProductModelPricesInput,
  type ProductModelStock,
  type ProductModelValueInput,
  removeProductModelValue,
  updateProductModelPrices,
} from "./api";

export const PRODUCT_MODELS_QUERY_KEY = ["product-models"] as const;

/**
 * F10-VARIANT-09 — ¿este negocio usa los modelos con tallas y colores?
 * «Como las mesas»: el plan incluye el módulo `variants` Y el interruptor de
 * Mi perfil está encendido. Incluido en el plan no es encendido: apagado, el
 * listado de Productos se ve como siempre y las pantallas del modelo no se
 * abren (sin el módulo, el API contesta 402 y abriría la vitrina de planes).
 */
export function useVariantsEnabled(): boolean {
  const { hasModule } = usePlan();
  const usesVariants = useAuthStore((state) => state.user?.tenant?.usesVariants ?? false);
  return hasModule("variants") && usesVariants;
}

/** La búsqueda de modelos, por nombre o código. La usa también la caja (F10-VARIANT-12). */
export function useProductModels(
  params: ListProductModelsParams,
  options: { enabled?: boolean } = {},
) {
  return useQuery<ProductModelPage, ApiError>({
    queryKey: [...PRODUCT_MODELS_QUERY_KEY, "list", params],
    queryFn: () => listProductModels(params),
    placeholderData: (previous) => previous,
    enabled: options.enabled ?? true,
  });
}

export function productModelQueryKey(id: string) {
  return [...PRODUCT_MODELS_QUERY_KEY, id] as const;
}

/** El modelo con sus ejes y todas sus variantes. */
export function useProductModel(id: string | undefined) {
  return useQuery<ProductModelDetail, ApiError>({
    queryKey: productModelQueryKey(id ?? ""),
    queryFn: () => getProductModel(id as string),
    enabled: Boolean(id),
  });
}

/** La existencia de cada variante en una sucursal, o la suma del alcance con `null`. */
export function useProductModelStock(id: string | undefined, warehouseId: string | null) {
  return useQuery<ProductModelStock, ApiError>({
    queryKey: [...productModelQueryKey(id ?? ""), "stock", warehouseId],
    queryFn: () => getProductModelStock(id as string, warehouseId),
    enabled: Boolean(id),
    // Cambiar de sucursal no deja la tabla en blanco mientras llega la otra.
    placeholderData: (previous) => previous,
  });
}

/**
 * Cada escritura del modelo crea, reactiva, archiva o cambia de precio a sus
 * variantes, que son productos: se refrescan los modelos Y el catálogo.
 */
function useInvalidateModelsAndProducts() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: PRODUCT_MODELS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: PRODUCTS_QUERY_KEY });
  };
}

export function useCreateProductModel() {
  const invalidate = useInvalidateModelsAndProducts();
  return useMutation<ProductModelDetail, ApiError, CreateProductModelInput>({
    mutationFn: (input) => createProductModel(input),
    onSuccess: invalidate,
  });
}

export function useAddProductModelValue(id: string) {
  const invalidate = useInvalidateModelsAndProducts();
  return useMutation<ProductModelDetail, ApiError, ProductModelValueInput>({
    mutationFn: (input) => addProductModelValue(id, input),
    onSuccess: invalidate,
  });
}

export function useRemoveProductModelValue(id: string) {
  const invalidate = useInvalidateModelsAndProducts();
  return useMutation<ProductModelDetail, ApiError, ProductModelValueInput>({
    mutationFn: (input) => removeProductModelValue(id, input),
    onSuccess: invalidate,
  });
}

export function useUpdateProductModelPrices(id: string) {
  const invalidate = useInvalidateModelsAndProducts();
  return useMutation<ProductModelDetail, ApiError, ProductModelPricesInput>({
    mutationFn: (input) => updateProductModelPrices(id, input),
    onSuccess: invalidate,
  });
}

/**
 * F10-VARIANT-11 — la página del listado de Productos con solo las variantes
 * de un modelo. La clave empieza con `products` para que toda escritura del
 * catálogo la refresque, como al listado de siempre.
 */
export function useModelProducts(
  params: ListProductsParams & { modelId: string },
  options: { enabled?: boolean } = {},
) {
  return useQuery<ProductPage, ApiError>({
    queryKey: [...PRODUCTS_QUERY_KEY, "list", params],
    queryFn: () => listModelProducts(params),
    placeholderData: (previous) => previous,
    enabled: options.enabled ?? true,
  });
}
