import type { RestaurantOrderDetail } from "@sellpoint/shared";

/**
 * F9-RESTO-36 — cómo se nombran las mesas de una cuenta: la suya y después las
 * unidas, en el orden en que las manda el API («Mesa 3 + Mesa 1»). Sin mesas
 * unidas, solo el nombre de la mesa.
 */
export function orderTablesLabel(order: Pick<RestaurantOrderDetail, "table" | "joinedTables">) {
  return [order.table, ...order.joinedTables].map((table) => table.name).join(" + ");
}
