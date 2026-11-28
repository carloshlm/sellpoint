import { Injectable } from "@nestjs/common";
import type { RestaurantTableOrderBrief, RestaurantTableState } from "@sellpoint/shared";
import type { Prisma } from "../../generated/prisma/client";

/** Lo que una mesa ocupada tiene encima: su estado y su cuenta abierta. */
export interface TableOccupancy {
  state: Exclude<RestaurantTableState, "free">;
  order: RestaurantTableOrderBrief;
}

/**
 * F9-RESTO-06 — quién está sentado en cada mesa: la COSTURA entre las mesas y
 * las cuentas abiertas.
 *
 * Las mesas (F9-RESTO-06) llegan antes que las cuentas (`restaurant_orders`,
 * F9-RESTO-08), y tres reglas de las mesas dependen de ellas: el estado que
 * pinta el salón, que una mesa ocupada no se desactiva (409) y que una mesa
 * con cuentas no se borra sino que se desactiva. `TablesService` las aplica
 * preguntándole SOLO a este servicio, así que el día que existan las cuentas
 * se llena este archivo y las mesas no cambian.
 *
 * Hoy no hay tabla de cuentas: ninguna mesa está ocupada y ninguna tiene
 * historial. **F9-RESTO-09 lo llena** con `restaurant_orders` (`status =
 * 'open'` → ocupada, con folio, comensales, apertura y total estimado;
 * F9-RESTO-14/15 suman «por cobrar» cuando hay una cuenta a pagar pendiente),
 * leyendo TODAS las mesas pedidas en una sola consulta, nunca una por mesa.
 */
@Injectable()
export class TableOccupancyService {
  /** Las mesas ocupadas de entre `tableIds`; una mesa libre no aparece en el mapa. */
  async occupancyOf(
    _tx: Prisma.TransactionClient,
    _tenantId: string,
    _tableIds: readonly string[],
  ): Promise<Map<string, TableOccupancy>> {
    return new Map();
  }

  /** ¿La mesa tuvo alguna vez una cuenta? Con historial se desactiva en lugar de borrarse. */
  async hasOrders(
    _tx: Prisma.TransactionClient,
    _tenantId: string,
    _tableId: string,
  ): Promise<boolean> {
    return false;
  }
}
