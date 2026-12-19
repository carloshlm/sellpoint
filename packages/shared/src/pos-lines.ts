import { z } from "zod";

/**
 * F4-CONCEPT-01 — los tipos de línea de una cotización y de una venta.
 *
 * `product` y `service` son los de siempre. `concept` es lo que no está en
 * ningún catálogo del POS —un flete, un anticipo, un estudio de laboratorio
 * que emite un módulo vertical—: una descripción y un precio, sin stock y
 * sin ledger. La base espeja esta lista con un CHECK de forma por tipo
 * (`quote_lines_kind_shape`, `sale_items_kind_shape`); la lista canónica vive
 * acá, como `MODULE_KEYS`, para que el API, el web y el ticket hablen de lo
 * mismo.
 *
 * La regla de seguridad que acompaña al concepto (decisión de Carlos,
 * 2026-09-03): se COTIZA con `pos:quote` y se COBRA solo cargando esa
 * cotización por folio. La venta nunca acepta un precio del cliente.
 */
export const POS_LINE_KINDS = ["product", "service", "concept"] as const;
export type PosLineKind = (typeof POS_LINE_KINDS)[number];
export const posLineKindSchema = z.enum(POS_LINE_KINDS);

/**
 * F10-SEC2 (2026-12-19, Carlos) — cuántos renglones lleva como máximo una
 * venta y cualquier cotización que la caja pueda cobrar: la de la caja, la de
 * una orden del consultorio y cada cuenta del restaurante.
 *
 * Es el mismo tope que ya tienen las compras, las órdenes de compra, las
 * recepciones y los documentos de inventario. Una cotización grande de
 * ferretería para una obra llega a un par de cientos de renglones; más de 500
 * solo los arma una petición propia, y cada renglón es trabajo del servidor
 * dentro de la transacción del cobro. Va igual en la cotización que en la
 * venta: si la cotización aceptara más, no se podría cobrar.
 */
export const SALE_LINES_MAX = 500;

/** Lo que define a un concepto al cotizarlo: el texto del papel y su precio. */
export const conceptLineSchema = z.object({
  description: z.string().trim().min(1).max(200),
  unitPrice: z.number().min(0),
  /** F4-TAX-08: el grupo de impuesto del concepto; null o ausente = el default del negocio. */
  taxGroupId: z.string().uuid().nullable().optional(),
});
export type ConceptLine = z.infer<typeof conceptLineSchema>;
