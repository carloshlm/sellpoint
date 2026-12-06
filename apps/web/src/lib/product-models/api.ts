import type {
  CreateProductModelInput,
  ProductModelDetail,
  ProductModelPage,
  ProductModelRef,
  ProductModelStock,
  ProductModelSummary,
  ProductModelVariant,
} from "@sellpoint/shared";
import { api } from "@/lib/api";
import type { ListProductsParams, ProductListItem, ProductPage } from "@/lib/products/api";

/**
 * F10-VARIANT-09 a 11 — el cliente HTTP de los modelos con variantes («Tenis
 * Runner» en tallas y colores). Los contratos viven en shared
 * (`product-models.ts`); aquí solo se nombran las rutas del API.
 *
 * Sin el módulo `variants`, TODO `/product-models` responde 402 (también las
 * lecturas), y un 402 abre la vitrina de planes: por eso nada de aquí se
 * llama detrás de `useVariantsEnabled()` apagado. La caja (F10-VARIANT-12)
 * usa este mismo cliente para buscar un modelo y ver su existencia.
 */
export type {
  CreateProductModelInput,
  ProductModelDetail,
  ProductModelPage,
  ProductModelRef,
  ProductModelStock,
  ProductModelSummary,
  ProductModelVariant,
};

/** Los ejes se nombran por su posición: 1 es el primero («Talla»), 2 el segundo («Color»). */
export type ProductModelAxisPosition = 1 | 2;

export interface ListProductModelsParams {
  /** Busca por nombre o código del modelo. */
  query?: string;
  includeArchived?: boolean;
  page?: number;
  pageSize?: number;
}

/** `GET /product-models`: la búsqueda de modelos, paginada. */
export async function listProductModels(
  params: ListProductModelsParams = {},
): Promise<ProductModelPage> {
  const { data } = await api.get<ProductModelPage>("/product-models", {
    params: {
      ...(params.query ? { query: params.query } : {}),
      ...(params.includeArchived ? { includeArchived: "true" } : {}),
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 20,
    },
  });
  return data;
}

/** `GET /product-models/:id`: el modelo con todas sus variantes, también las archivadas. */
export async function getProductModel(id: string): Promise<ProductModelDetail> {
  const { data } = await api.get<ProductModelDetail>(`/product-models/${id}`);
  return data;
}

/**
 * `GET /product-models/:id/stock`: la existencia de cada variante sin
 * archivar. Sin sucursal, la suma de las del alcance del usuario.
 */
export async function getProductModelStock(
  id: string,
  warehouseId?: string | null,
): Promise<ProductModelStock> {
  const { data } = await api.get<ProductModelStock>(`/product-models/${id}/stock`, {
    params: warehouseId ? { warehouseId } : {},
  });
  return data;
}

/**
 * `POST /product-models`: el modelo y un producto por combinación, todo o
 * nada. 409 `products.model_code_taken`, o `products.model_variant_sku_taken`
 * con `skus[]` (los códigos internos que ya usa otro producto).
 */
export async function createProductModel(
  input: CreateProductModelInput,
): Promise<ProductModelDetail> {
  const { data } = await api.post<ProductModelDetail>("/product-models", input);
  return data;
}

export interface ProductModelValueInput {
  axis: ProductModelAxisPosition;
  value: string;
}

/** `POST /product-models/:id/values`: agrega un valor y crea (o reactiva) sus variantes. */
export async function addProductModelValue(
  id: string,
  input: ProductModelValueInput,
): Promise<ProductModelDetail> {
  const { data } = await api.post<ProductModelDetail>(`/product-models/${id}/values`, input);
  return data;
}

/**
 * `DELETE /product-models/:id/values?axis=&value=`: quita un valor y archiva
 * sus variantes. 409 `products.model_value_in_stock` con `variants[]` si
 * alguna todavía tiene existencia.
 */
export async function removeProductModelValue(
  id: string,
  input: ProductModelValueInput,
): Promise<ProductModelDetail> {
  const { data } = await api.delete<ProductModelDetail>(`/product-models/${id}/values`, {
    params: { axis: input.axis, value: input.value },
  });
  return data;
}

export interface ProductModelPricesInput {
  /** `null` quita el precio, igual que en un producto; ausente, no lo toca. */
  price?: number | null;
  cost?: number | null;
  /** Solo estas variantes; sin la lista, todas las del modelo. */
  variantIds?: string[];
}

/** `PATCH /product-models/:id/prices`: el mismo precio o costo para todas o las elegidas. */
export async function updateProductModelPrices(
  id: string,
  input: ProductModelPricesInput,
): Promise<ProductModelDetail> {
  const { data } = await api.patch<ProductModelDetail>(`/product-models/${id}/prices`, input);
  return data;
}

// ─────────────────────────────────────────────────────────────────────────
// F10-VARIANT-11 — el listado de productos sabe de modelos
// ─────────────────────────────────────────────────────────────────────────

/** Un producto del listado con su modelo: `GET /products` lo trae desde F10-VARIANT-11. */
export type ProductListItemWithModel = ProductListItem & { model?: ProductModelRef | null };

/**
 * El modelo de un producto del listado, o `null` si no es variante de nada.
 * Opcional en el tipo porque durante un deploy un API anterior no lo manda.
 */
export function listedModelOf(item: ProductListItem): ProductModelRef | null {
  return (item as ProductListItemWithModel).model ?? null;
}

/**
 * `GET /products?modelId=`: la página del listado con solo las variantes de un
 * modelo. Es el MISMO endpoint y la misma forma que `listProducts`; vive aquí
 * porque el filtro es de este módulo, y el listado lo usa solo con el módulo
 * encendido y un modelo elegido.
 */
export async function listModelProducts(
  params: ListProductsParams & { modelId: string },
): Promise<ProductPage> {
  const { data } = await api.get<ProductPage>("/products", {
    params: {
      modelId: params.modelId,
      ...(params.query ? { query: params.query } : {}),
      ...(params.composite !== undefined ? { composite: String(params.composite) } : {}),
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 20,
    },
  });
  return data;
}
