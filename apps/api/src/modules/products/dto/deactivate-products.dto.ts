import { z } from "zod";
import { idField } from "../../../common/http/id-field";

/**
 * S7.3 — cuántos se desactivan de una vez: los que caben en la página más
 * grande de un reporte. Cada uno es su propia transacción, así que el tope es
 * también lo más que puede tardar la petición.
 */
const MAX_PRODUCTS = 100;

/** Un id repetido se atiende una sola vez. */
export const deactivateProductsSchema = z
  .object({
    ids: z
      .array(idField())
      .min(1)
      .max(MAX_PRODUCTS)
      .transform((ids) => [...new Set(ids)]),
  })
  .strict();

export type DeactivateProductsDto = z.infer<typeof deactivateProductsSchema>;
