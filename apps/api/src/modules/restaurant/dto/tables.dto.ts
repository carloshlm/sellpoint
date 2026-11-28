import {
  restaurantTableInputSchema,
  restaurantTablesBulkSchema,
  restaurantTableUpdateSchema,
} from "@sellpoint/shared";
import { z } from "zod";
import { idField } from "../../../common/http/id-field";

/**
 * F9-RESTO-06 — los cuerpos de las mesas. El contrato vive en shared
 * (`restaurant.ts`) porque «Configurar mesas» valida con los mismos topes;
 * aquí solo se le da nombre del lado del API.
 */
export const createTableSchema = restaurantTableInputSchema;
export const updateTableSchema = restaurantTableUpdateSchema;
export const bulkTablesSchema = restaurantTablesBulkSchema;

export const listTablesQuerySchema = z
  .object({
    // Un id de la consulta responde `common.invalid_id` si viene mal formado
    // (`query-ids.e2e-spec.ts`). Sin él, todas las sucursales del alcance.
    warehouseId: idField().optional(),
    // Texto y no `coerce.boolean`: "false" coaccionado sería `true`. El salón
    // pide `?active=true`; «Configurar mesas», todas.
    active: z
      .enum(["true", "false"])
      .transform((v) => v === "true")
      .optional(),
  })
  .strict();

export type CreateTableDto = z.infer<typeof createTableSchema>;
export type UpdateTableDto = z.infer<typeof updateTableSchema>;
export type BulkTablesDto = z.infer<typeof bulkTablesSchema>;
export type ListTablesQuery = z.infer<typeof listTablesQuerySchema>;
