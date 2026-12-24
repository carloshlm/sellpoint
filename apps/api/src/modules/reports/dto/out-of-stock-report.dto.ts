import { z } from "zod";
import { idField } from "../../../common/http/id-field";

/** Los filtros de «Agotados» (S7.1): los mismos para la pantalla y el Excel. */
export const outOfStockReportQuerySchema = z
  .object({
    /** Sin ella, las existencias de todas las sucursales del alcance, sumadas. */
    warehouseId: idField().optional(),
    /** Parcial e insensible, sobre el código interno y el nombre. */
    search: z.string().trim().min(1).max(200).optional(),
    page: z.coerce.number().int().positive().default(1),
    pageSize: z.coerce.number().int().positive().max(100).default(20),
  })
  .strict();

export type OutOfStockReportQueryDto = z.infer<typeof outOfStockReportQuerySchema>;

/** El export no pagina: baja lo que los filtros dejen, hasta el tope. */
export const outOfStockExportQuerySchema = outOfStockReportQuerySchema
  .omit({ page: true, pageSize: true })
  .extend({ format: z.enum(["csv", "xlsx"]).default("xlsx") });

export type OutOfStockExportQueryDto = z.infer<typeof outOfStockExportQuerySchema>;
