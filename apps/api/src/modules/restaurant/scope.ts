import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";

/**
 * El `where` de lo que el alcance del usuario deja ver, para las mesas y las
 * cuentas por igual (las dos tienen `warehouseId`): con alcance total, todo;
 * con sucursales asignadas, solo esas; con alcance vacío, nada. Lo que queda
 * fuera no existe para él (404), igual que en las mesas (F9-RESTO-06).
 */
export function enElAlcance(scope: UserScope): { warehouseId?: { in: string[] } } {
  return scope.warehouseIds === "all" ? {} : { warehouseId: { in: scope.warehouseIds } };
}

/** ¿La sucursal está en el alcance del usuario? */
export function sucursalEnElAlcance(scope: UserScope, warehouseId: string): boolean {
  return scope.warehouseIds === "all" || scope.warehouseIds.includes(warehouseId);
}
