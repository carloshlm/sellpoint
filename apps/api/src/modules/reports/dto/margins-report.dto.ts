import { z } from "zod";

/**
 * Qué le pasa a cada presentación al venderla HOY (S6.3), de peor a mejor y al
 * final lo que no se puede calcular:
 *  · `loss` — el precio sin impuesto es menor que el costo: «Pierdes».
 *  · `break-even` — son iguales: «Sin ganancia».
 *  · `low` — deja algo, pero menos de `LOW_MARGIN_PCT`: «Margen bajo».
 *  · `healthy` — de ahí para arriba: «Bien».
 *  · `no-cost` y `no-price` — falta un dato. Sin ninguno de los dos es
 *    `no-price`: sin precio no se puede vender, y es lo primero que falta.
 */
export const MARGIN_STATUSES = [
  "loss",
  "break-even",
  "low",
  "healthy",
  "no-cost",
  "no-price",
] as const;

export type MarginStatus = (typeof MARGIN_STATUSES)[number];

/** Los filtros de «Costo contra precio» (S6.5 y S6.6): los mismos para la pantalla y el Excel. */
export const marginsReportQuerySchema = z
  .object({
    /** Parcial e insensible, sobre el código interno y el nombre. */
    search: z.string().trim().min(1).max(200).optional(),
    status: z.enum(MARGIN_STATUSES).optional(),
    /**
     * «Margen menor que … %». Se queda como TEXTO y Postgres lo compara como
     * `numeric`; `z.coerce.number()` además leería un filtro vacío como cero.
     */
    maxMargin: z
      .string()
      .trim()
      .regex(/^-?\d{1,9}(\.\d{1,4})?$/)
      .optional(),
    sortBy: z.enum(["margin", "profit", "name"]).default("margin"),
    sortDir: z.enum(["asc", "desc"]).default("asc"),
    page: z.coerce.number().int().positive().default(1),
    pageSize: z.coerce.number().int().positive().max(100).default(20),
  })
  .strict();

export type MarginsReportQueryDto = z.infer<typeof marginsReportQuerySchema>;

/** El export no pagina: baja lo que los filtros dejen, hasta el tope. */
export const marginsExportQuerySchema = marginsReportQuerySchema
  .omit({ page: true, pageSize: true })
  .extend({ format: z.enum(["csv", "xlsx"]).default("xlsx") });

export type MarginsExportQueryDto = z.infer<typeof marginsExportQuerySchema>;
