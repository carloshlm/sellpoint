import { z } from "zod";
import { PAYMENT_METHODS, type PaymentMethod } from "./inventory";

/**
 * F10-CHANNEL-01 — el canal de venta: por dónde llegó la venta (mostrador,
 * para llevar, una aplicación de reparto).
 *
 * Es del NÚCLEO y no de ningún módulo (ley de genericidad): le sirve igual a
 * un restaurante que a una farmacia que vende por aplicación, y la caja lo
 * registra sin saber nada de mesas. Cada negocio arma su catálogo con nombre
 * libre («Para llevar», «Uber Eats»); el TIPO es una lista fija para que los
 * reportes puedan agrupar sin leer nombres.
 *
 * Tres reglas que viajan con el contrato:
 * 1. El canal nunca es obligatorio: un negocio sin canales vende igual que
 *    antes y nadie nota la función hasta que da de alta el primero.
 * 2. El número de pedido de la aplicación (`channelRef`) solo existe con
 *    canal. Lo cierra también un CHECK en la base.
 * 3. Un canal en uso no se borra: se desactiva, y el reporte sigue mostrando
 *    su nombre.
 */
export const SALE_CHANNEL_KINDS = [
  "counter",
  "dine_in",
  "takeout",
  "delivery",
  "delivery_app",
  "other",
] as const;
export type SaleChannelKind = (typeof SALE_CHANNEL_KINDS)[number];
export const saleChannelKindSchema = z.enum(SALE_CHANNEL_KINDS);

/** El nombre visible del canal: de 1 a 40 caracteres, sin espacios a los lados. */
export const SALE_CHANNEL_NAME_MAX = 40;
/** El número de pedido de la aplicación, para conciliar: de 1 a 40 caracteres. */
export const SALE_CHANNEL_REF_MAX = 40;
/** Cuántos canales puede tener un negocio. Veinte sobran para cualquier mostrador. */
export const SALE_CHANNELS_MAX = 20;

/**
 * El valor especial del filtro de los reportes para las ventas SIN canal.
 * No choca con ningún id: los ids son UUID.
 */
export const SALE_CHANNEL_NONE = "none";

const nombre = z.string().trim().min(1).max(SALE_CHANNEL_NAME_MAX);

/**
 * Lo que se captura al dar de alta un canal. `defaultPaymentMethod` es el
 * método que la caja preselecciona al elegirlo: una aplicación deposita
 * después, y cobrarla como «Transferencia» evita que ese dinero entre al
 * esperado de la caja. Sin `isDefault` ni `isActive`, el API los toma en
 * `false` y `true`.
 */
export const saleChannelInputSchema = z
  .object({
    name: nombre,
    kind: saleChannelKindSchema,
    defaultPaymentMethod: z.enum(PAYMENT_METHODS).nullable().optional(),
    isDefault: z.boolean().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();
export type SaleChannelInput = z.infer<typeof saleChannelInputSchema>;

/** Editar: los mismos campos, todos opcionales, y al menos uno. */
export const saleChannelUpdateSchema = saleChannelInputSchema
  .partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: "pos.channel_empty_update" });
export type SaleChannelUpdate = z.infer<typeof saleChannelUpdateSchema>;

/** El número de pedido de la aplicación que la caja manda con la venta. */
export const saleChannelRefSchema = z.string().trim().min(1).max(SALE_CHANNEL_REF_MAX);

/** El filtro «Canal» de los reportes: un canal por su id o las ventas sin canal. */
export const saleChannelFilterSchema = z.union([z.literal(SALE_CHANNEL_NONE), z.uuid()]);
export type SaleChannelFilter = z.infer<typeof saleChannelFilterSchema>;

/** Un canal del catálogo, como lo devuelve `GET /pos/sale-channels`. */
export interface SaleChannel {
  id: string;
  name: string;
  kind: SaleChannelKind;
  defaultPaymentMethod: PaymentMethod | null;
  isDefault: boolean;
  isActive: boolean;
  sortOrder: number;
}

/** El canal tal como viaja dentro de una venta o una cotización. */
export type SaleChannelBrief = Pick<SaleChannel, "id" | "name" | "kind">;
