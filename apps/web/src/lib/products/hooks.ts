import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiError } from "@/lib/api";
import {
  type Availability,
  type BaseUnitCorrectionPreview,
  type CompositionInput,
  type CompositionLine,
  type CostEstimate,
  correctBaseUnit,
  createPresentation,
  createProduct,
  deletePresentation,
  deleteProduct,
  getAvailability,
  getComposition,
  getCostEstimate,
  getProduct,
  type ListProductsParams,
  listPresentations,
  listProducts,
  type Presentation,
  type ProductDetail,
  type ProductPage,
  previewBaseUnitCorrection,
  type QuickAddInput,
  type QuickAddReport,
  quickAddProducts,
  replaceComposition,
  type UpsertPresentationInput,
  type UpsertProductInput,
  updatePresentation,
  updateProduct,
} from "./api";

export const PRODUCTS_QUERY_KEY = ["products"] as const;

export function productsQueryKey(params: ListProductsParams) {
  return ["products", "list", params] as const;
}

export function productQueryKey(id: string) {
  return ["products", id] as const;
}

export function useProducts(params: ListProductsParams, options?: { enabled?: boolean }) {
  return useQuery<ProductPage, ApiError>({
    queryKey: productsQueryKey(params),
    queryFn: () => listProducts(params),
    // El server pagina: sin esto la tabla parpadearía en cada cambio de página.
    placeholderData: (previous) => previous,
    // El buscador de líneas (F3-ENTRY-02) no consulta hasta que hay término:
    // sin esto, abrir la pantalla del documento traería medio catálogo.
    enabled: options?.enabled ?? true,
  });
}

export function useProduct(id: string | undefined) {
  return useQuery<ProductDetail, ApiError>({
    queryKey: productQueryKey(id ?? ""),
    queryFn: () => getProduct(id as string),
    enabled: Boolean(id),
  });
}

export function useCreateProduct() {
  const queryClient = useQueryClient();
  return useMutation<ProductDetail, ApiError, UpsertProductInput>({
    mutationFn: createProduct,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: PRODUCTS_QUERY_KEY });
    },
  });
}

export function useUpdateProduct() {
  const queryClient = useQueryClient();
  return useMutation<ProductDetail, ApiError, { id: string; input: UpsertProductInput }>({
    mutationFn: ({ id, input }) => updateProduct(id, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: PRODUCTS_QUERY_KEY });
    },
  });
}

/**
 * F10-UNITFIX — la vista previa de corregir la unidad base. Un 409 (decimales,
 * componente de otro producto) ES la respuesta, no una falla de red:
 * reintentarlo solo demoraría el aviso. Y los números tienen que ser los de
 * ahora, no los de la última vez que alguien abrió el diálogo.
 */
export function useBaseUnitCorrectionPreview(productId: string, baseUnit: string) {
  return useQuery<BaseUnitCorrectionPreview, ApiError>({
    queryKey: ["products", productId, "base-unit-correction", baseUnit],
    queryFn: () => previewBaseUnitCorrection(productId, baseUnit),
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
}

export function useCorrectBaseUnit() {
  const queryClient = useQueryClient();
  return useMutation<ProductDetail, ApiError, { id: string; baseUnit: string }>({
    mutationFn: ({ id, baseUnit }) => correctBaseUnit(id, baseUnit),
    onSuccess: () => {
      // Todo lo del producto se refresca MENOS la vista previa: el diálogo
      // sigue montado un instante y la pediría otra vez, ya con el producto
      // en la unidad nueva («ya está en esa unidad», 400).
      void queryClient.invalidateQueries({
        queryKey: PRODUCTS_QUERY_KEY,
        predicate: (query) => query.queryKey[2] !== "base-unit-correction",
      });
    },
  });
}

export function useDeleteProduct() {
  const queryClient = useQueryClient();
  return useMutation<void, ApiError, string>({
    mutationFn: deleteProduct,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: PRODUCTS_QUERY_KEY });
    },
  });
}

export function usePresentations(productId: string | undefined) {
  return useQuery<Presentation[], ApiError>({
    queryKey: ["products", productId ?? "", "presentations"],
    queryFn: () => listPresentations(productId as string),
    enabled: Boolean(productId),
  });
}

export function useCreatePresentation(productId: string) {
  const queryClient = useQueryClient();
  return useMutation<Presentation, ApiError, UpsertPresentationInput>({
    mutationFn: (input) => createPresentation(productId, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["products"] });
    },
  });
}

export function useUpdatePresentation(productId: string) {
  const queryClient = useQueryClient();
  return useMutation<
    Presentation,
    ApiError,
    { presentationId: string; input: UpsertPresentationInput }
  >({
    mutationFn: ({ presentationId, input }) => updatePresentation(productId, presentationId, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["products"] });
      // «Costo contra precio» corrige el precio y el costo sin salir del reporte.
      void queryClient.invalidateQueries({ queryKey: ["reports"] });
    },
  });
}

export function useDeletePresentation(productId: string) {
  const queryClient = useQueryClient();
  return useMutation<void, ApiError, string>({
    mutationFn: (presentationId) => deletePresentation(productId, presentationId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["products"] });
    },
  });
}

export function useComposition(productId: string | undefined) {
  return useQuery<CompositionLine[], ApiError>({
    queryKey: ["products", productId ?? "", "composition"],
    queryFn: () => getComposition(productId as string),
    enabled: Boolean(productId),
  });
}

export function useReplaceComposition(productId: string) {
  const queryClient = useQueryClient();
  return useMutation<CompositionLine[], ApiError, CompositionInput>({
    mutationFn: (input) => replaceComposition(productId, input),
    onSuccess: () => {
      // También availability y cost-estimate: cambiar la composición cambia
      // los dos, y son justo lo que el usuario está mirando.
      void queryClient.invalidateQueries({ queryKey: ["products", productId] });
    },
  });
}

export function useAvailability(productId: string | undefined, enabled = true) {
  return useQuery<Availability, ApiError>({
    queryKey: ["products", productId ?? "", "availability"],
    queryFn: () => getAvailability(productId as string),
    enabled: Boolean(productId) && enabled,
  });
}

export function useCostEstimate(productId: string | undefined, enabled = true) {
  return useQuery<CostEstimate, ApiError>({
    queryKey: ["products", productId ?? "", "cost-estimate"],
    queryFn: () => getCostEstimate(productId as string),
    enabled: Boolean(productId) && enabled,
  });
}

/**
 * F10-QUICKCAT — el alta en lote de la carga rápida.
 *
 * Invalida el catálogo entero porque el lote pudo crear decenas de productos y
 * actualizar el precio de otros tantos: reconciliar fila por fila sería más
 * código para el mismo resultado.
 */
export function useQuickAddProducts() {
  const queryClient = useQueryClient();
  return useMutation<QuickAddReport, ApiError, QuickAddInput>({
    mutationFn: quickAddProducts,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: PRODUCTS_QUERY_KEY });
    },
  });
}
