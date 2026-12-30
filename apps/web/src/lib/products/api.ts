import { api } from "@/lib/api";

/** Espejo de los DTO de `apps/api/src/modules/products` (F2-PROD/PRESENT/BOM). */
export interface ProductListItem {
  id: string;
  sku: string;
  name: string;
  baseUnit: string;
  isComposite: boolean;
  isActive: boolean;
  /** F4-TAX-15: el impuesto del artículo; null = el default del negocio. */
  taxGroupId: string | null;
  attributes: Record<string, unknown>;
  /** Precio de la presentación predeterminada, ya como string decimal. */
  price: string | null;
  /**
   * F10-PRESCODE: la presentación cuyo código de barras o código interno es
   * EXACTAMENTE lo que se buscó (la bolsa de 10 kg escaneada). `null` si se
   * encontró por nombre, sku o un pedazo de código. Opcional porque solo lo
   * trae la búsqueda, no el detalle.
   */
  matchedPresentation?: { id: string; name: string } | null;
  /**
   * F10-BULK-07: todas las presentaciones del producto, de la menor a la
   * mayor y con su `isActive`; el buscador de Entradas, Salidas y Traspasos
   * ofrece las activas como botones. Opcional: durante un deploy, un API
   * anterior no las manda.
   */
  presentations?: ListedPresentation[];
}

/** Una presentación tal como la trae cada resultado de `GET /products`. */
export interface ListedPresentation {
  id: string;
  name: string;
  /** Decimal en texto, como toda cantidad del API. */
  factor: string;
  isActive: boolean;
  /**
   * F10-BULK — la presentación BASE del producto: la de factor 1 que nació
   * con él. Solo ahí la cantidad lleva el botón «kg | g»; «Bolsa 1 Kg» también
   * vale 1, pero ahí la cantidad son bolsas. Opcional: un API anterior no lo
   * manda, y sin él no hay botón.
   */
  isBase?: boolean;
}

export interface Presentation {
  id: string;
  productId: string;
  name: string;
  factor: string;
  isPurchasable: boolean;
  isSellable: boolean;
  isDefaultSale: boolean;
  allowFractionalInput: boolean;
  barcode: string | null;
  /** F10-PRESCODE: el código interno de la presentación («BOLSA10K»). */
  code?: string | null;
  price: string | null;
  cost: string | null;
  isActive: boolean;
  /**
   * F10-BULK — la presentación BASE del producto: la de factor 1 que nació
   * con él. Solo ahí la cantidad lleva el botón «kg | g»; «Bolsa 1 Kg» también
   * vale 1, pero ahí la cantidad son bolsas. Opcional: un API anterior no lo
   * manda, y sin él no hay botón.
   */
  isBase?: boolean;
}

export interface ProductDetail
  extends Omit<ProductListItem, "price" | "matchedPresentation" | "presentations"> {
  /** El modelo del que es una talla o un color; `null` o ausente si va suelto. */
  modelId?: string | null;
  stockMin: string;
  location: string | null;
  presentations: Presentation[];
  /** Opt-in al control de lote y caducidad (F3-LOTS-01). */
  tracksLots?: boolean;
  /**
   * Si hay existencias asignadas a lotes. Lo calcula el servidor para que el
   * formulario sepa deshabilitar el checkbox ANTES de que el usuario lo
   * intente: el 409 después sería explicar tarde algo que la pantalla podía
   * decir de entrada.
   */
  hasLotStock?: boolean;
  /**
   * F10-UNITFIX — por qué la unidad base ya no se cambia desde el formulario
   * (la clave del mensaje del API), o null si se puede. Lo calcula el servidor
   * para que la ficha lo diga de entrada y no con un 409 al guardar.
   * Opcional: un API anterior no lo manda.
   */
  baseUnitLock?: BaseUnitLock | null;
}

export type BaseUnitLock =
  | "products.base_unit_locked_by_movements"
  | "products.base_unit_locked_by_stock"
  | "products.base_unit_locked_by_composition";

/** Lo que el diálogo enseña antes de corregir la unidad base (F10-UNITFIX). */
export interface BaseUnitCorrectionPreview {
  from: string;
  to: string;
  /** Cuántos movimientos de inventario se van a leer en la unidad nueva. */
  movements: number;
  /** La existencia de todas las sucursales juntas. */
  stock: string;
}

export interface CompositionLine {
  id: string;
  componentProductId: string;
  quantity: string;
  wastePercentage: string;
  notes: string | null;
  component: { id: string; sku: string; name: string; baseUnit: string };
}

export interface Availability {
  units: number;
  limitedBy: { productId: string; sku: string; name: string } | null;
}

export interface CostEstimate {
  total: string;
  lines: { productId: string; sku: string; name: string; quantity: string; cost: string }[];
}

export interface ProductPage {
  total: number;
  page: number;
  pageSize: number;
  items: ProductListItem[];
}

export interface ListProductsParams {
  query?: string;
  composite?: boolean;
  page?: number;
  pageSize?: number;
}

export async function listProducts(params: ListProductsParams = {}): Promise<ProductPage> {
  const { data } = await api.get<ProductPage>("/products", {
    params: {
      ...(params.query ? { query: params.query } : {}),
      ...(params.composite !== undefined ? { composite: String(params.composite) } : {}),
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 20,
    },
  });
  return data;
}

export async function getProduct(id: string): Promise<ProductDetail> {
  const { data } = await api.get<ProductDetail>(`/products/${id}`);
  return data;
}

export interface UpsertProductInput {
  sku?: string;
  name?: string;
  baseUnit?: string;
  stockMin?: number;
  location?: string | null;
  isComposite?: boolean;
  tracksLots?: boolean;
  attributes?: Record<string, unknown>;
  price?: number | null;
  cost?: number | null;
  /** F4-TAX-15: null = el default del negocio. */
  taxGroupId?: string | null;
  isActive?: boolean;
}

export async function createProduct(input: UpsertProductInput): Promise<ProductDetail> {
  const { data } = await api.post<ProductDetail>("/products", input);
  return data;
}

export async function updateProduct(id: string, input: UpsertProductInput): Promise<ProductDetail> {
  const { data } = await api.patch<ProductDetail>(`/products/${id}`, input);
  return data;
}

/**
 * F10-UNITFIX — las mismas reglas que la corrección (mismo 409) y los números
 * del producto, para enseñarlos antes de confirmar.
 */
export async function previewBaseUnitCorrection(
  id: string,
  baseUnit: string,
): Promise<BaseUnitCorrectionPreview> {
  const { data } = await api.get<BaseUnitCorrectionPreview>(
    `/products/${id}/base-unit-correction`,
    { params: { baseUnit } },
  );
  return data;
}

/** F10-UNITFIX — corrige la etiqueta de la unidad base; no convierte cantidades. */
export async function correctBaseUnit(id: string, baseUnit: string): Promise<ProductDetail> {
  const { data } = await api.post<ProductDetail>(`/products/${id}/base-unit-correction`, {
    baseUnit,
  });
  return data;
}

export async function deleteProduct(id: string): Promise<void> {
  await api.delete(`/products/${id}`);
}

export interface UpsertPresentationInput {
  name?: string;
  factor?: number;
  isPurchasable?: boolean;
  isSellable?: boolean;
  isDefaultSale?: boolean;
  allowFractionalInput?: boolean;
  barcode?: string | null;
  /** F10-PRESCODE: `null` lo borra. */
  code?: string | null;
  price?: number | null;
  cost?: number | null;
  isActive?: boolean;
}

export async function listPresentations(productId: string): Promise<Presentation[]> {
  const { data } = await api.get<Presentation[]>(`/products/${productId}/presentations`);
  return data;
}

export async function createPresentation(
  productId: string,
  input: UpsertPresentationInput,
): Promise<Presentation> {
  const { data } = await api.post<Presentation>(`/products/${productId}/presentations`, input);
  return data;
}

export async function updatePresentation(
  productId: string,
  presentationId: string,
  input: UpsertPresentationInput,
): Promise<Presentation> {
  const { data } = await api.patch<Presentation>(
    `/products/${productId}/presentations/${presentationId}`,
    input,
  );
  return data;
}

export async function deletePresentation(productId: string, presentationId: string): Promise<void> {
  await api.delete(`/products/${productId}/presentations/${presentationId}`);
}

export interface CompositionInput {
  lines: {
    componentId: string;
    quantity: number;
    wastePercentage: number;
    notes?: string;
  }[];
}

export async function getComposition(productId: string): Promise<CompositionLine[]> {
  const { data } = await api.get<CompositionLine[]>(`/products/${productId}/composition`);
  return data;
}

export async function replaceComposition(
  productId: string,
  input: CompositionInput,
): Promise<CompositionLine[]> {
  const { data } = await api.post<CompositionLine[]>(`/products/${productId}/composition`, input);
  return data;
}

export async function getAvailability(productId: string): Promise<Availability> {
  const { data } = await api.get<Availability>(`/products/${productId}/availability`);
  return data;
}

export async function getCostEstimate(productId: string): Promise<CostEstimate> {
  const { data } = await api.get<CostEstimate>(`/products/${productId}/cost-estimate`);
  return data;
}

// ─────────────────────────────────────────────────────────────────────────
// F10-QUICKCAT — la carga rápida
// ─────────────────────────────────────────────────────────────────────────

/** Espejo de `BarcodeLookupResult` (apps/api/src/modules/products). */
export interface BarcodeLookup {
  /**
   * `tenant`: el negocio ya lo tiene · `global`: lo conoce el catálogo
   * compartido · `unknown`: nadie lo conoce todavía.
   */
  status: "tenant" | "global" | "unknown";
  /** El código con el que hay que dar de alta, ya limpio si es un GTIN. */
  code: string;
  gtin14: string | null;
  tenant: {
    productId: string;
    presentationId: string;
    sku: string;
    name: string;
    price: string | null;
  } | null;
  global: {
    name: string;
    /** ISO 639-1 del nombre sugerido, o `null` si el catálogo no lo sabe. */
    lang: string | null;
    brand: string | null;
    unitSize: string | null;
  } | null;
  contributable: boolean;
}

export async function lookupBarcode(code: string): Promise<BarcodeLookup> {
  const { data } = await api.get<BarcodeLookup>("/products/barcode-lookup", { params: { code } });
  return data;
}

export interface QuickAddInput {
  lines: { code: string; name: string; price: number }[];
}

export interface QuickAddReport {
  created: number;
  updated: number;
  contributed: number;
}

export async function quickAddProducts(input: QuickAddInput): Promise<QuickAddReport> {
  const { data } = await api.post<QuickAddReport>("/products/quick", input);
  return data;
}
