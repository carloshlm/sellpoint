import { api } from "@/lib/api";
import { descargarBlob, imprimirPdf, nombreDeDescarga } from "@/lib/download";
import type {
  DocumentDetail,
  DocumentPage,
  DocumentSummary,
  ExpiredExit,
  ExpiredLotSelection,
  ExpiringRow,
  InventoryDocumentType,
  ListDocumentsParams,
  MovementReason,
  UpsertLineInput,
} from "./types";

export async function listExpiring(params: {
  days: number;
  warehouseId?: string;
  /** Solo lo que YA caducó: su propio filtro, no un plazo de cero días. */
  onlyExpired?: boolean;
}): Promise<ExpiringRow[]> {
  const { data } = await api.get<ExpiringRow[]>("/inventory/expiring", { params });
  return data;
}

/** Da salida a los lotes vencidos elegidos: un borrador por sucursal. */
export async function createExpiredExits(
  lots: readonly ExpiredLotSelection[],
): Promise<ExpiredExit[]> {
  const { data } = await api.post<ExpiredExit[]>("/inventory/expiring/exits", { lots });
  return data;
}

export async function listDocuments(params: ListDocumentsParams): Promise<DocumentPage> {
  const { data } = await api.get<DocumentPage>("/inventory/documents", { params });
  return data;
}

export async function getDocument(id: string): Promise<DocumentDetail> {
  const { data } = await api.get<DocumentDetail>(`/inventory/documents/${id}`);
  return data;
}

/** Crea el borrador y devuelve su folio: la pantalla navega al id que sale acá. */
export async function createDocument(input: {
  type: InventoryDocumentType;
  warehouseId: string;
}): Promise<DocumentSummary> {
  const { data } = await api.post<DocumentSummary>("/inventory/documents", input);
  return data;
}

export async function updateDocumentHeader(
  id: string,
  input: {
    reasonCode?: MovementReason;
    reference?: string | null;
    reasonNote?: string | null;
    authorizedBy?: string | null;
    linkedWarehouseId?: string | null;
  },
): Promise<DocumentSummary> {
  const { data } = await api.patch<DocumentSummary>(`/inventory/documents/${id}`, input);
  return data;
}

export async function cancelDocument(id: string, reason?: string): Promise<DocumentSummary> {
  const { data } = await api.post<DocumentSummary>(`/inventory/documents/${id}/cancel`, { reason });
  return data;
}

export async function confirmDocument(id: string): Promise<{ document: DocumentSummary }> {
  const { data } = await api.post<{ document: DocumentSummary }>(
    `/inventory/documents/${id}/confirm`,
    {},
  );
  return data;
}

export async function addDocumentLine(id: string, input: UpsertLineInput) {
  const { data } = await api.post(`/inventory/documents/${id}/lines`, input);
  return data;
}

export async function updateDocumentLine(
  id: string,
  lineId: string,
  input: Partial<UpsertLineInput>,
) {
  const { data } = await api.patch(`/inventory/documents/${id}/lines/${lineId}`, input);
  return data;
}

/**
 * En una salida, lo que no cabe en el lote del renglón pasa al siguiente lote.
 * Devuelve el renglón que lo recibió: uno nuevo, o el que ese lote ya tenía.
 */
export async function moveExcessToNextLot(id: string, lineId: string): Promise<{ id: string }> {
  const { data } = await api.post<{ id: string }>(
    `/inventory/documents/${id}/lines/${lineId}/next-lot`,
  );
  return data;
}

export async function removeDocumentLine(id: string, lineId: string): Promise<void> {
  await api.delete(`/inventory/documents/${id}/lines/${lineId}`);
}

/**
 * La plantilla de conteo, POBLADA con el teórico de ese almacén.
 *
 * Siempre como `blob`: el XLSX es binario y pedirlo como texto lo corrompe
 * (misma razón que `downloadImportTemplate` de productos).
 */
export async function downloadCountTemplate(
  warehouseId: string,
  format: "csv" | "xlsx" = "xlsx",
): Promise<void> {
  const { data, headers } = await api.get<Blob>("/inventory/documents/template", {
    params: { type: "physical_count", warehouseId, format },
    responseType: "blob",
  });

  await descargarBlob(data, nombreDeDescarga(headers, `conteo-fisico.${format}`));
}

export async function importDocumentLines(
  id: string,
  input: { file: string; format: "csv" | "xlsx"; mode: "replace" | "append" },
) {
  const { data } = await api.post(`/inventory/documents/${id}/lines/import`, input);
  return data;
}

/**
 * F3-DOC-09 — el papel de un movimiento, DIRECTO al cuadro de impresión
 * (Carlos, 2026-09-15): es lo que hacen la orden de compra y la compra, y lo
 * que se quiere hacer con una entrada recién confirmada — llevarla al archivo
 * en papel. Bajar el archivo y buscarlo en Descargas era un paso de más.
 *
 * Va por axios con `responseType: 'blob'` y no por un `<a href>`: el endpoint
 * exige el Bearer y un link plano iría sin token, con un 401 sin explicación.
 */
export async function printDocumentPdf(id: string, folio: string): Promise<void> {
  const { data } = await api.get<Blob>(`/inventory/documents/${id}/pdf`, {
    responseType: "blob",
  });

  imprimirPdf(data, `${folio}.pdf`);
}

/**
 * El mismo papel que `printDocumentPdf`, pero como ARCHIVO (Carlos,
 * 2026-10-30): quien lo quiere mandar por correo o guardarlo en una carpeta
 * no tiene por qué pasar por el cuadro de impresión. Se llama como el folio
 * —INV-000002.pdf—, el mismo nombre que pone el API.
 */
export async function downloadDocumentPdf(id: string, folio: string): Promise<void> {
  const { data } = await api.get<Blob>(`/inventory/documents/${id}/pdf`, {
    responseType: "blob",
  });

  await descargarBlob(data, `${folio}.pdf`);
}

/**
 * El mismo movimiento en Excel (Carlos, 2026-10-30): las mismas filas que el
 * papel, con las cantidades como número para poder sumarlas. Se llama como el
 * folio —INV-000019.xlsx—, igual que el PDF.
 */
export async function downloadDocumentSpreadsheet(id: string, folio: string): Promise<void> {
  const { data } = await api.get<Blob>(`/inventory/documents/${id}/xlsx`, {
    responseType: "blob",
  });

  await descargarBlob(data, `${folio}.xlsx`);
}

/**
 * F5-EXP-01 — los lotes por vencer, con el plazo que la pantalla tiene puesto.
 *
 * Permiso `inventory:read` y no `reports:read`: es la misma lectura que ya se
 * está viendo, en otro formato.
 */
export async function downloadExpiring(
  filtros: { days: number; warehouseId?: string; onlyExpired?: boolean },
  format: "csv" | "xlsx" = "xlsx",
): Promise<void> {
  const { data, headers } = await api.get<Blob>("/inventory/expiring/export", {
    params: { ...filtros, format },
    responseType: "blob",
  });
  await descargarBlob(data, nombreDeDescarga(headers, `vencimientos.${format}`));
}

/** F5-EXP-02 — lo que salió y todavía no llegó, partida por partida. */
export async function downloadInTransit(
  filtros: { productId?: string; originWarehouseId?: string } = {},
  format: "csv" | "xlsx" = "xlsx",
): Promise<void> {
  const { data, headers } = await api.get<Blob>("/inventory/in-transit/export", {
    params: { ...filtros, format },
    responseType: "blob",
  });
  await descargarBlob(data, nombreDeDescarga(headers, `en-transito.${format}`));
}
