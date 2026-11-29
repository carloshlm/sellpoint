import { Injectable } from "@nestjs/common";
import type {
  RestaurantTable,
  RestaurantTableOrderBrief,
  RestaurantTableState,
} from "@sellpoint/shared";
import type { Prisma } from "../../generated/prisma/client";
import { estimarCuentas } from "./order-estimate";

/** Lo que una mesa ocupada tiene encima: su estado y su cuenta abierta. */
export interface TableOccupancy {
  state: Exclude<RestaurantTableState, "free">;
  /** La cuenta abierta que la ocupa; en una mesa unida, la principal. */
  order: RestaurantTableOrderBrief;
  /** F9-RESTO-36 — la mesa está unida a la cuenta de otra mesa; `null` si es su propia cuenta. */
  joinedTo: RestaurantTable["joinedTo"];
}

interface FilaOcupada {
  /** La mesa por la que se preguntó. */
  for_table: string;
  /** La mesa de la cuenta principal, si `for_table` está unida a ella; `null` si es su propia cuenta. */
  main_table_name: string | null;
  id: string;
  folio: string;
  guests: number;
  opened_at: Date;
  billing: boolean;
}

/**
 * F9-RESTO-06 — quién está sentado en cada mesa: la COSTURA entre las mesas y
 * las cuentas abiertas.
 *
 * Tres reglas de las mesas dependen de ella: el estado que pinta el salón,
 * que una mesa ocupada no se desactiva (409) y que una mesa con cuentas no se
 * borra sino que se desactiva. `TablesService` las aplica preguntándole SOLO
 * a este servicio.
 *
 * F9-RESTO-09 la llena con `restaurant_orders`: una mesa con su cuenta
 * `open` está OCUPADA (folio, comensales, apertura y total estimado), y POR
 * COBRAR si además tiene una cuenta a pagar viva cuya cotización espera la
 * caja (F9-RESTO-14/15 las emiten).
 *
 * F9-RESTO-36: una mesa UNIDA a la cuenta abierta de otra mesa está ocupada
 * por esa cuenta, con su mismo estado y su mismo resumen, y dice a qué mesa
 * se unió. Es DERIVADO: el puntero solo ocupa mientras la cuenta principal
 * está abierta, así que al cerrarse (la venta) o cancelarse, sus mesas unidas
 * quedan libres solas. Si una mesa tuviera las dos cosas, gana su cuenta
 * propia.
 *
 * El salón se refresca cada pocos segundos en el celular de cada mesero, así
 * que su costo no crece con las mesas: UNA consulta trae las cuentas
 * abiertas de TODAS las mesas pedidas, las propias (por el índice parcial de
 * abiertas) y las de las mesas unidas (por la llave de la cuenta), y el
 * estimado de todas sale de otra sola consulta más el contexto fiscal
 * (`estimarCuentas`). Sin cuentas abiertas, una sola consulta y nada más.
 */
@Injectable()
export class TableOccupancyService {
  /** Las mesas ocupadas de entre `tableIds`; una mesa libre no aparece en el mapa. */
  async occupancyOf(
    tx: Prisma.TransactionClient,
    tenantId: string,
    tableIds: readonly string[],
  ): Promise<Map<string, TableOccupancy>> {
    if (tableIds.length === 0) return new Map();
    const filas = await tx.$queryRaw<FilaOcupada[]>`
      SELECT x.for_table, x.main_table_name, o.id, o.folio, o.guests, o.opened_at,
             EXISTS (
               SELECT 1
                 FROM restaurant_checks c
                 JOIN quotes q ON q.id = c.quote_id
                WHERE c.order_id = o.id AND c.canceled_at IS NULL AND q.status = 'open'
             ) AS billing
        FROM (
          SELECT p.table_id AS for_table, NULL::text AS main_table_name, p.id AS order_id
            FROM restaurant_orders p
           WHERE p.tenant_id = ${tenantId}::uuid
             AND p.status = 'open'
             AND p.table_id = ANY(${[...tableIds]}::uuid[])
          UNION ALL
          SELECT t.id, mt.name::text, u.id
            FROM restaurant_tables t
            JOIN restaurant_orders u ON u.id = t.joined_to_order_id AND u.status = 'open'
            JOIN restaurant_tables mt ON mt.id = u.table_id
           WHERE t.tenant_id = ${tenantId}::uuid
             AND t.id = ANY(${[...tableIds]}::uuid[])
             AND t.joined_to_order_id IS NOT NULL
        ) x
        JOIN restaurant_orders o ON o.id = x.order_id`;
    if (filas.length === 0) return new Map();

    const { porCuenta } = await estimarCuentas(tx, tenantId, [...new Set(filas.map((f) => f.id))]);
    // Las propias primero: si una mesa trajera las dos, gana su cuenta.
    const ordenadas = [...filas].sort(
      (a, b) => Number(a.main_table_name !== null) - Number(b.main_table_name !== null),
    );
    const ocupadas = new Map<string, TableOccupancy>();
    for (const f of ordenadas) {
      if (ocupadas.has(f.for_table)) continue;
      ocupadas.set(f.for_table, {
        state: f.billing ? "billing" : "occupied",
        order: {
          id: f.id,
          folio: f.folio,
          guests: Number(f.guests),
          openedAt: f.opened_at.toISOString(),
          estimatedTotal: porCuenta.get(f.id)?.total.toFixed(2) ?? "0.00",
        },
        joinedTo:
          f.main_table_name === null
            ? null
            : { orderId: f.id, folio: f.folio, tableName: f.main_table_name },
      });
    }
    return ocupadas;
  }

  /** ¿La mesa tuvo alguna vez una cuenta? Con historial se desactiva en lugar de borrarse. */
  async hasOrders(
    tx: Prisma.TransactionClient,
    tenantId: string,
    tableId: string,
  ): Promise<boolean> {
    const una = await tx.restaurantOrder.findFirst({
      where: { tenantId, tableId },
      select: { id: true },
    });
    return una !== null;
  }
}
