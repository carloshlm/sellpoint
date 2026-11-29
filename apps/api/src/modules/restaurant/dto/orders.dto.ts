import {
  RESTAURANT_ORDER_LIST_STATUSES,
  restaurantOrderGuestsSchema,
  restaurantOrderJoinSchema,
  restaurantOrderLineUpdateSchema,
  restaurantOrderMoveSchema,
  restaurantOrderOpenSchema,
  restaurantOrderRoundSchema,
  restaurantReasonSchema,
  restaurantSplitSchema,
} from "@sellpoint/shared";
import { z } from "zod";
import { idField } from "../../../common/http/id-field";

/**
 * F9-RESTO-09 a 14 — los cuerpos de la cuenta abierta. El contrato vive en
 * shared (`restaurant.ts`) porque la pantalla de la cuenta arma los mismos
 * cuerpos; aquí solo se les da nombre del lado del API.
 */
export const openOrderSchema = restaurantOrderOpenSchema;
export const orderRoundSchema = restaurantOrderRoundSchema;
export const updateOrderLineSchema = restaurantOrderLineUpdateSchema;
export const reasonSchema = restaurantReasonSchema;
export const moveOrderSchema = restaurantOrderMoveSchema;
/** F9-RESTO-35 — cambiar las personas de la cuenta (de 1 a 30). */
export const guestsOrderSchema = restaurantOrderGuestsSchema;
/** F9-RESTO-36 — unir otra mesa a la cuenta. */
export const joinTableSchema = restaurantOrderJoinSchema;
/** F9-RESTO-14 — pedir la cuenta: una sola, por comensal o armada a mano. */
export const splitSchema = restaurantSplitSchema;

/** Cuántas cuentas trae una página de la lista, como mucho. */
export const ORDERS_PAGE_MAX = 100;

export const listOrdersQuerySchema = z
  .object({
    // Sin estado, las abiertas: es lo que mira el salón. `all`: el historial
    // (F9-RESTO-18).
    status: z.enum(RESTAURANT_ORDER_LIST_STATUSES).default("open"),
    // F9-RESTO-18: las de una mesa, y las abiertas en un rango de DÍAS del
    // calendario del negocio (`YYYY-MM-DD`, el mismo contrato que ventas y
    // cotizaciones; la traducción a instantes es del servidor).
    tableId: idField().optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    // Un id de la consulta responde `common.invalid_id` si viene mal formado
    // (`query-ids.e2e-spec.ts`). Sin él, todas las sucursales del alcance.
    warehouseId: idField().optional(),
    // La página siguiente empieza después de esta cuenta (cursor de Prisma,
    // con desempate por id: skill sellpoint-capacidad).
    cursor: idField().optional(),
    limit: z.coerce.number().int().min(1).max(ORDERS_PAGE_MAX).default(50),
  })
  .strict();

export type OpenOrderDto = z.infer<typeof openOrderSchema>;
export type OrderRoundDto = z.infer<typeof orderRoundSchema>;
export type UpdateOrderLineDto = z.infer<typeof updateOrderLineSchema>;
export type ReasonDto = z.infer<typeof reasonSchema>;
export type MoveOrderDto = z.infer<typeof moveOrderSchema>;
export type GuestsOrderDto = z.infer<typeof guestsOrderSchema>;
export type JoinTableDto = z.infer<typeof joinTableSchema>;
export type SplitDto = z.infer<typeof splitSchema>;
export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;
