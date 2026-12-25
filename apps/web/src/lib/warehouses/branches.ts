import { useAuthStore } from "@/stores/auth.store";

/**
 * F10-BRANCHTAG — ¿el negocio tiene más de una sucursal activa? Con una sola
 * no hay cómo equivocarse, y ninguna pantalla la resalta.
 *
 * Sale del bloque del negocio y no de la lista de sucursales: el cajero y el
 * mesero no la pueden leer (`warehouses:read`). El `?? false` cubre el instante
 * de un despliegue en que la app nueva habla con el API anterior.
 */
export function useHasMultipleWarehouses(): boolean {
  return useAuthStore((s) => s.user?.tenant?.hasMultipleWarehouses ?? false);
}

/**
 * ¿Esta sucursal NO es la asignada de la persona? Sin asignada, ninguna es «la
 * suya» y no hay nada que avisar.
 */
export function useIsOtherWarehouse(warehouseId: string | null): boolean {
  const assigned = useAuthStore((s) => s.user?.defaultWarehouseId ?? null);
  return assigned !== null && warehouseId !== null && warehouseId !== assigned;
}
