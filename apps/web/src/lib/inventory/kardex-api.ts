import { api } from "@/lib/api";
import { descargarBlob, nombreDeDescarga } from "@/lib/download";

/** Espejo de `KardexService`. Los decimales viajan como string. */
export interface KardexRow {
  id: string;
  createdAt: string;
  direction: "entry" | "exit";
  reasonCode: string;
  reasonNote: string | null;
  reference: string | null;
  quantity: string;
  unitCost: string | null;
  location: string | null;
  /** El saldo que QUEDÓ en ese almacén después de esta línea. */
  balanceAfter: string;
  document: { id: string; folio: string; type: string; status: string };
  warehouse: { id: string; name: string };
  linkedWarehouse: { id: string; name: string } | null;
  presentation: {
    id: string;
    name: string;
    factor: string;
    quantityInPresentation: string;
  } | null;
  lot: { id: string; lotCode: string; expiresAt: string | null } | null;
  parentProduct: { id: string; sku: string; name: string } | null;
  createdBy: { id: string; name: string };
}

export interface KardexPage {
  rows: KardexRow[];
  total: number;
  page: number;
  pageSize: number;
  isComposite: boolean;
}

export interface StockLotRow {
  lotId: string;
  lotCode: string;
  expiresAt: string | null;
  location: string;
  quantity: string;
  /**
   * YA venció (estrictamente antes de hoy). Distinto de `expiringSoon`: son
   * excluyentes, y el vencido es el que FEFO despacha PRIMERO.
   */
  expired: boolean;
  expiringSoon: boolean;
}

export interface StockRow {
  warehouseId: string;
  name: string;
  quantity: string;
  /** `null` si nunca se movió nada en ese almacén — distinto de cero. */
  updatedAt: string | null;
  lots?: StockLotRow[];
  /**
   * Lo que no tiene lote en ese almacén (Carlos, 2026-10-31): el total menos
   * lo que está en lotes. `null` cuando no queda nada sin lote.
   */
  unlottedQuantity?: string | null;
}

export interface StockSummary {
  isComposite: boolean;
  rows: StockRow[];
  total: string;
  stockMin: string;
  belowMin: boolean;
  baseUnit: string;
  availability?: {
    units: number;
    limitingComponent: { productId: string; sku: string; name: string } | null;
  };
}

export interface InTransitRow {
  productId: string;
  sku: string;
  name: string;
  baseUnit: string;
  quantity: string;
  transfers: number;
}

export interface KardexParams {
  warehouseId?: string;
  from?: string;
  to?: string;
  direction?: "entry" | "exit";
  reasonCode?: string;
  page?: number;
  pageSize?: number;
}

export async function getKardex(productId: string, params: KardexParams): Promise<KardexPage> {
  const { data } = await api.get<KardexPage>(`/products/${productId}/kardex`, { params });
  return data;
}

export async function getStock(productId: string): Promise<StockSummary> {
  const { data } = await api.get<StockSummary>(`/products/${productId}/stock`);
  return data;
}

/** Un lote del REGISTRO del producto (`product_lots`): existe aunque no tenga existencias. */
export interface ProductLotRow {
  id: string;
  lotCode: string;
  expiresAt: string | null;
  totalQuantity: string;
  byWarehouse: { warehouseId: string; warehouseName: string; location: string; quantity: string }[];
}

/**
 * Todos los lotes del producto, con o sin stock. Es lo que hay que mirar para
 * que «la caducidad siga al lote»: `getStock` solo trae los que tienen
 * existencias, y un lote agotado sigue teniendo SU fecha (Carlos, 2026-09-11).
 */
export async function listProductLots(productId: string): Promise<ProductLotRow[]> {
  const { data } = await api.get<ProductLotRow[]>(`/products/${productId}/lots`);
  return data;
}

export async function getInTransit(productId: string): Promise<{ rows: InTransitRow[] }> {
  const { data } = await api.get<{ rows: InTransitRow[] }>("/inventory/in-transit", {
    params: { productId },
  });
  return data;
}

/**
 * Corregir un lote mal cargado. Cambiar `expiresAt` REORDENA el FEFO de todo
 * el stock de ese lote — por eso el API lo audita con before/after y la
 * pantalla lo advierte antes de mandar.
 */
export async function updateLot(
  productId: string,
  lotId: string,
  input: { lotCode?: string; expiresAt?: string | null },
): Promise<{ id: string; lotCode: string; expiresAt: string | null }> {
  const { data } = await api.patch<{ id: string; lotCode: string; expiresAt: string | null }>(
    `/products/${productId}/lots/${lotId}`,
    input,
  );
  return data;
}

/** Un lote de una asignación: código, caducidad y cuánto lleva, en unidad base. */
export interface AssignLotInput {
  lotCode: string;
  expiresAt: string;
  quantity: number;
}

/**
 * Le pone lote a lo que quedó «Sin lote» en una sucursal: lo que entró antes
 * de prender el control por lote. El total no cambia; el kardex lo cuenta con
 * el motivo «Asignación de lote».
 *
 * `expectedUnlotted` (F10-SEC2 lote 6) es lo que la pantalla mostraba «Sin
 * lote», en unidad base: si ya no coincide con lo que hay, el API responde 409
 * `inventory.lot_assign_unlotted_changed` y trae en `unlotted` lo que hay
 * ahora. Así un reintento no reparte dos veces.
 */
export async function assignLots(
  productId: string,
  input: { warehouseId: string; expectedUnlotted?: number; lots: AssignLotInput[] },
): Promise<{ document: { id: string; folio: string } }> {
  const { data } = await api.post<{ document: { id: string; folio: string } }>(
    `/products/${productId}/lots/assign`,
    input,
  );
  return data;
}

/**
 * F5-KDX-02 — el kardex en Excel, con los filtros que están puestos.
 *
 * Sin `page` ni `pageSize`: el endpoint del export no pagina y su schema es
 * `.strict()`, así que mandárselos responde 400 (el bug que apareció en
 * producción con los reportes de stock y ventas, 2026-08-24).
 */
export async function downloadKardex(
  productId: string,
  filtros: Omit<KardexParams, "page" | "pageSize"> = {},
  format: "csv" | "xlsx" = "xlsx",
): Promise<void> {
  const { data, headers } = await api.get<Blob>(`/reports/kardex/${productId}/export`, {
    params: { ...filtros, format },
    responseType: "blob",
  });
  await descargarBlob(data, nombreDeDescarga(headers, `kardex.${format}`));
}
