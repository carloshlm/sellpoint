import { Injectable } from "@nestjs/common";
import type { RestaurantTableOrderBrief, RestaurantTableState } from "@sellpoint/shared";
import type { Prisma } from "../../generated/prisma/client";
import { estimarCuentas } from "./order-estimate";

/** Lo que una mesa ocupada tiene encima: su estado y su cuenta abierta. */
export interface TableOccupancy {
  state: Exclude<RestaurantTableState, "free">;
  order: RestaurantTableOrderBrief;
}

interface FilaAbierta {
  id: string;
  table_id: string;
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
 * El salón se refresca cada pocos segundos en el celular de cada mesero, así
 * que su costo no crece con las mesas: UNA consulta trae las cuentas
 * abiertas de TODAS las mesas pedidas (por el índice parcial de abiertas), y
 * el estimado de todas sale de otra sola consulta más el contexto fiscal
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
    const abiertas = await tx.$queryRaw<FilaAbierta[]>`
      SELECT o.id, o.table_id, o.folio, o.guests, o.opened_at,
             EXISTS (
               SELECT 1
                 FROM restaurant_checks c
                 JOIN quotes q ON q.id = c.quote_id
                WHERE c.order_id = o.id AND c.canceled_at IS NULL AND q.status = 'open'
             ) AS billing
        FROM restaurant_orders o
       WHERE o.tenant_id = ${tenantId}::uuid
         AND o.status = 'open'
         AND o.table_id = ANY(${[...tableIds]}::uuid[])`;
    if (abiertas.length === 0) return new Map();

    const { porCuenta } = await estimarCuentas(
      tx,
      tenantId,
      abiertas.map((a) => a.id),
    );
    return new Map(
      abiertas.map((a) => [
        a.table_id,
        {
          state: a.billing ? "billing" : "occupied",
          order: {
            id: a.id,
            folio: a.folio,
            guests: Number(a.guests),
            openedAt: a.opened_at.toISOString(),
            estimatedTotal: porCuenta.get(a.id)?.total.toFixed(2) ?? "0.00",
          },
        },
      ]),
    );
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
