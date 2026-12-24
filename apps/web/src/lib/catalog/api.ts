import { api } from "@/lib/api";
import type { ListProductsParams, ProductPage } from "@/lib/products/api";

/**
 * S7.5 — los productos desactivados del catálogo. Es el MISMO endpoint y la
 * misma forma que `listProducts`, que sin decir nada trae solo los activos: de
 * ahí salen también los buscadores de compras y movimientos, y ninguno de
 * ellos tiene que ver un producto retirado.
 */
export async function listDeactivatedProducts(
  params: ListProductsParams & { modelId?: string } = {},
): Promise<ProductPage> {
  const { data } = await api.get<ProductPage>("/products", {
    params: {
      status: "inactive",
      ...(params.query ? { query: params.query } : {}),
      ...(params.composite !== undefined ? { composite: String(params.composite) } : {}),
      ...(params.modelId ? { modelId: params.modelId } : {}),
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 20,
    },
  });
  return data;
}

export interface DeactivateProductsResult {
  deactivated: { id: string; sku: string; name: string }[];
  /** Los que no se pudieron; `message` ya viene en el idioma de la persona. */
  rejected: {
    id: string;
    /** `null` si el producto ya no existe. */
    sku: string | null;
    name: string | null;
    code: string;
    message: string;
    /** Dónde quedan existencias, si el motivo es ese. */
    warehouses?: { name: string; quantity: string }[];
  }[];
}

/** S7.3 — varios de una vez (hasta 100). Uno que no se puede no detiene a los demás. */
export async function deactivateProducts(ids: string[]): Promise<DeactivateProductsResult> {
  const { data } = await api.post<DeactivateProductsResult>("/products/deactivate", { ids });
  return data;
}
