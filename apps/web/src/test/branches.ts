import { act } from "@testing-library/react";
import { useAuthStore } from "@/stores/auth.store";

/**
 * F10-BRANCHTAG — el negocio de la prueba pasa a tener varias sucursales, y la
 * persona, la asignada que se diga (`null`: ninguna). Se llama DESPUÉS de
 * pintar la pantalla: los datos de prueba nacen con una sola sucursal, que es
 * como se ve casi todo, y la etiqueta sale en cuanto el negocio tiene más.
 */
export function giveSeveralBranches(defaultWarehouseId: string | null = "w1"): void {
  const { user, setUser } = useAuthStore.getState();
  if (user === null) throw new Error("La prueba no ha iniciado sesión.");
  act(() =>
    setUser({
      ...user,
      defaultWarehouseId,
      tenant: { ...user.tenant, hasMultipleWarehouses: true },
    }),
  );
}
