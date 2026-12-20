import {
  INVENTORY_DOCUMENT_TYPES,
  normalizeLotCode,
  QUANTITY_MAX,
  QUANTITY_SCALE,
  SELECTABLE_ENTRY_REASONS,
  SELECTABLE_EXIT_REASONS,
} from "@sellpoint/shared";
import { z } from "zod";
import { idField } from "../../../common/http/id-field";
import { moneyAmount } from "../../products/money";
import { countedAmount, quantityAmount } from "./movement.dto";

export const createDocumentSchema = z.object({
  type: z.enum(INVENTORY_DOCUMENT_TYPES),
  warehouseId: z.uuid(),
});

export const cancelDocumentSchema = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
});

/** Cuántos renglones admite un desglose: más presentaciones activas que esto no existen. */
export const COUNT_BREAKDOWN_MAX_ROWS = 50;

/**
 * Una cantidad del desglose: TEXTO decimal de cero o más, como viaja toda
 * cantidad del API (un número en el JSON se redondearía). El cero vale: es la
 * caja vacía. Los enteros de «Solo enteros» y que la presentación sea del
 * producto los revisa el servicio, que es quien conoce el producto.
 */
function countBreakdownQuantity() {
  return z
    .string()
    .trim()
    .regex(/^\d+(\.\d+)?$/, "inventory.count_breakdown_quantity")
    .refine(
      (quantity) => (quantity.split(".")[1]?.length ?? 0) <= QUANTITY_SCALE,
      "inventory.quantity_too_many_decimals",
    )
    .refine((quantity) => Number(quantity) <= QUANTITY_MAX, "inventory.quantity_too_large");
}

/**
 * El desglose de un renglón del conteo: `[{ presentationId, quantity }]`, con
 * `presentationId: null` para los sueltos en unidad base. Vacío no significa
 * nada (para borrarlo se manda `null`), así que lleva al menos un renglón.
 */
export function countBreakdownField() {
  return z
    .array(
      z.object({
        presentationId: z.uuid().nullable(),
        quantity: countBreakdownQuantity(),
      }),
    )
    .min(1, "inventory.count_breakdown_rows")
    .max(COUNT_BREAKDOWN_MAX_ROWS, "inventory.count_breakdown_rows");
}

export type CountBreakdownInput = z.infer<ReturnType<typeof countBreakdownField>>;

/**
 * La línea de un BORRADOR, no la de un asiento.
 *
 * `quantity` es opcional a propósito: quien está cargando 80 productos agrega
 * la fila y después escribe la cantidad, y perder ese trabajo porque el
 * autoguardado rechazó una línea a medio llenar sería exactamente el problema
 * que el borrador vino a resolver. La validación dura es del `confirm`.
 */
export const upsertDocumentLineSchema = z.object({
  productId: z.uuid(),
  presentationId: z.uuid().nullish(),
  quantity: quantityAmount().nullish(),
  unitCost: moneyAmount().nullish(),
  lotCode: lotCodeField().nullish(),
  expiresAt: z.iso.date().nullish(),
  location: z.string().trim().max(64).nullish(),
  counted: countedAmount().nullish(),
  /**
   * F10-BULK-11 — «Contar por presentaciones». Si viene, el API calcula
   * `counted` desde él y el `counted` del mismo cuerpo no gana
   * (`count-breakdown.ts`). `null` lo borra.
   */
  countBreakdown: countBreakdownField().nullish(),
});

export const replaceDocumentLinesSchema = z.object({
  lines: z.array(upsertDocumentLineSchema).max(500),
});

export type CreateDocumentDto = z.infer<typeof createDocumentSchema>;
export type CancelDocumentDto = z.infer<typeof cancelDocumentSchema>;
export type UpsertDocumentLineDto = z.infer<typeof upsertDocumentLineSchema>;
export type ReplaceDocumentLinesDto = z.infer<typeof replaceDocumentLinesSchema>;

/** Modo de carga: `replace` pisa lo que había; `append` suma al final. */
export const importDocumentLinesSchema = z.object({
  file: z.string().min(1),
  format: z.enum(["csv", "xlsx"]).default("csv"),
  mode: z.enum(["replace", "append"]).default("append"),
});

export const documentTemplateQuerySchema = z.object({
  type: z.enum(INVENTORY_DOCUMENT_TYPES),
  format: z.enum(["csv", "xlsx"]).default("csv"),
  /**
   * Solo el conteo físico lo usa: su plantilla sale POBLADA con el teórico de
   * ese almacén (F3-COUNT-01). Los otros dos tipos siguen bajando la plantilla
   * vacía con su fila de ejemplo.
   */
  warehouseId: idField().optional(),
});

export type ImportDocumentLinesDto = z.infer<typeof importDocumentLinesSchema>;
export type DocumentTemplateQueryDto = z.infer<typeof documentTemplateQuerySchema>;

/**
 * Filtros del listado. `type` es obligatorio porque las tres pantallas
 * (Entradas, Salidas, Inventario) son el MISMO componente con distinto tipo:
 * un listado sin tipo no corresponde a ninguna.
 *
 * `status` por defecto trae borradores y confirmados. Los anulados quedan
 * fuera salvo que se pidan: crear un borrador es barato y va a haber anulados
 * vacíos, que no tienen por qué ensuciar la vista de todos los días.
 */
export const listDocumentsQuerySchema = z.object({
  type: z.enum(INVENTORY_DOCUMENT_TYPES),
  status: z.enum(["draft", "confirmed", "canceled"]).optional(),
  warehouseId: idField().optional(),
  createdBy: idField().optional(),
  /** El folio del documento o su referencia (la referencia llega a 120 caracteres). */
  folio: z.string().trim().min(1).max(120).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(20),
});

export type ListDocumentsQueryDto = z.infer<typeof listDocumentsQuerySchema>;

/**
 * El código de lote entra NORMALIZADO: mayúsculas y dígitos. `product_lots`
 * tiene `@@unique([productId, lotCode])`, así que `STM01` y `stm01` serían dos
 * lotes distintos del mismo producto — existencias partidas y FEFO tratándolos
 * por separado. Se hace acá y no solo en la pantalla porque cualquier otro
 * camino al API (una importación, otro cliente) se saltaría la regla.
 *
 * El `min(1)` va DESPUÉS del transform a propósito: `"---"` normaliza a vacío,
 * y eso tiene que ser un 400 —«ese código no sirve»— y no un lote sin nombre.
 */
export function lotCodeField() {
  return z.string().trim().max(64).transform(normalizeLotCode).pipe(z.string().min(1).max(64));
}

/**
 * La cabecera del borrador: lo que se edita mientras se carga (autoguardado).
 *
 * `reasonCode` acepta **todos** los motivos seleccionables de las dos
 * direcciones porque el mismo endpoint sirve a entradas y salidas; que el
 * motivo corresponda al TIPO del documento lo valida el confirm, que es quien
 * sabe qué documento es.
 */
export const updateDocumentSchema = z.object({
  reasonCode: z.enum([...SELECTABLE_ENTRY_REASONS, ...SELECTABLE_EXIT_REASONS]).optional(),
  reference: z.string().trim().min(1).max(120).nullish(),
  reasonNote: z.string().trim().min(1).max(500).nullish(),
  authorizedBy: z.uuid().nullish(),
  linkedWarehouseId: z.uuid().nullish(),
});

export type UpdateDocumentDto = z.infer<typeof updateDocumentSchema>;
