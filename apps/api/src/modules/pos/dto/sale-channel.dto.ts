import {
  SALE_CHANNEL_NONE,
  saleChannelInputSchema,
  saleChannelUpdateSchema,
} from "@sellpoint/shared";
import { z } from "zod";
import { INVALID_ID } from "../../../common/http/id-field";

/**
 * F10-CHANNEL-03 — los cuerpos del catálogo de canales. El contrato vive en
 * shared (`sale-channels.ts`) porque el formulario de Mi perfil valida con
 * los mismos topes; aquí solo se le da nombre del lado del API.
 */
export const createSaleChannelSchema = saleChannelInputSchema;
export const updateSaleChannelSchema = saleChannelUpdateSchema;

/**
 * F10-CHANNEL-07 — el filtro «Canal» del historial, del reporte y de su Excel:
 * un canal por su id o `none` («sin canal»). Es un id de la consulta, así que
 * un valor mal formado responde `common.invalid_id` como todos los demás
 * (`query-ids.e2e-spec.ts`), no el error genérico de la consulta.
 */
export function channelFilterField() {
  return z.union([z.literal(SALE_CHANNEL_NONE), z.uuid(INVALID_ID)], { error: INVALID_ID });
}

export const listSaleChannelsQuerySchema = z
  .object({
    // Texto y no `coerce.boolean`: "false" coaccionado sería `true`. La caja
    // pide `?active=true`; Mi perfil pide todos.
    active: z
      .enum(["true", "false"])
      .transform((v) => v === "true")
      .optional(),
  })
  .strict();

export type CreateSaleChannelDto = z.infer<typeof createSaleChannelSchema>;
export type UpdateSaleChannelDto = z.infer<typeof updateSaleChannelSchema>;
export type ListSaleChannelsQuery = z.infer<typeof listSaleChannelsQuerySchema>;
