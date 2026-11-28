import { saleChannelInputSchema, saleChannelUpdateSchema } from "@sellpoint/shared";
import { z } from "zod";

/**
 * F10-CHANNEL-03 — los cuerpos del catálogo de canales. El contrato vive en
 * shared (`sale-channels.ts`) porque el formulario de Mi perfil valida con
 * los mismos topes; aquí solo se le da nombre del lado del API.
 */
export const createSaleChannelSchema = saleChannelInputSchema;
export const updateSaleChannelSchema = saleChannelUpdateSchema;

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
