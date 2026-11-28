import type {
  RestaurantSettings,
  RestaurantSettingsUpdate,
  RestaurantTable,
  RestaurantTableInput,
  RestaurantTableRemoval,
  RestaurantTablesBulkInput,
  RestaurantTablesBulkResult,
  RestaurantTableUpdate,
} from "@sellpoint/shared";
import { api } from "@/lib/api";

/**
 * F9-RESTO-19 — el cliente HTTP del módulo Restaurante: las mesas, la
 * configuración y abrir la cuenta de una mesa. Los contratos viven en shared
 * (`restaurant.ts`); aquí solo se nombran las rutas del API.
 *
 * Sin el módulo, TODO responde 402 (también las lecturas), y un 402 abre la
 * vitrina de planes: por eso las pantallas del módulo no llaman nada detrás
 * de `RestaurantGate`.
 */
export type {
  RestaurantSettings,
  RestaurantSettingsUpdate,
  RestaurantTable,
  RestaurantTableInput,
  RestaurantTableRemoval,
  RestaurantTablesBulkInput,
  RestaurantTablesBulkResult,
  RestaurantTableUpdate,
};

export interface ListRestaurantTablesParams {
  /** Sin él, las mesas de todas las sucursales del alcance del usuario. */
  warehouseId?: string;
  /** El salón pide solo las activas; «Configurar mesas», todas. */
  active?: boolean;
}

export async function listRestaurantTables(
  params: ListRestaurantTablesParams = {},
): Promise<RestaurantTable[]> {
  const { data } = await api.get<RestaurantTable[]>("/restaurant/tables", {
    params: {
      ...(params.warehouseId ? { warehouseId: params.warehouseId } : {}),
      ...(params.active !== undefined ? { active: String(params.active) } : {}),
    },
  });
  return data;
}

export async function createRestaurantTable(input: RestaurantTableInput): Promise<RestaurantTable> {
  const { data } = await api.post<RestaurantTable>("/restaurant/tables", input);
  return data;
}

/** «Mesa 1» a «Mesa 12» de un golpe; el API salta los nombres que ya existen. */
export async function bulkCreateRestaurantTables(
  input: RestaurantTablesBulkInput,
): Promise<RestaurantTablesBulkResult> {
  const { data } = await api.post<RestaurantTablesBulkResult>("/restaurant/tables/bulk", input);
  return data;
}

export async function updateRestaurantTable(
  id: string,
  input: RestaurantTableUpdate,
): Promise<RestaurantTable> {
  const { data } = await api.patch<RestaurantTable>(`/restaurant/tables/${id}`, input);
  return data;
}

/** Sin cuentas se borra; con historial de cuentas, el API la desactiva. */
export async function removeRestaurantTable(id: string): Promise<RestaurantTableRemoval> {
  const { data } = await api.delete<RestaurantTableRemoval>(`/restaurant/tables/${id}`);
  return data;
}

/**
 * F9-RESTO-34 — lo que devuelve `GET /restaurant/settings`: la configuración y
 * `offered`, si Mi perfil le ofrece la tarjeta «Restaurante» a este negocio (su
 * tipo atiende en mesa, o el módulo está encendido, o ya tiene mesas dadas de
 * alta). Opcional en el tipo: si no viene, la tarjeta usa la regla de
 * F9-RESTO-33 (`restaurantOffered`).
 */
export type RestaurantSettingsView = RestaurantSettings & { offered?: boolean };

export async function getRestaurantSettings(): Promise<RestaurantSettingsView> {
  const { data } = await api.get<RestaurantSettingsView>("/restaurant/settings");
  return data;
}

export async function updateRestaurantSettings(
  input: RestaurantSettingsUpdate,
): Promise<RestaurantSettings> {
  const { data } = await api.put<RestaurantSettings>("/restaurant/settings", input);
  return data;
}

/** F9-RESTO-09 — abrir la cuenta de una mesa libre: la mesa y cuántos comensales. */
export interface OpenRestaurantOrderInput {
  tableId: string;
  guests: number;
}

/**
 * Lo que la pantalla usa de la cuenta recién abierta: su id, para entrar a
 * ella, y su folio (`CTA-000001`). El API puede devolver la cuenta entera;
 * aquí solo se nombra lo que se lee.
 *
 * Si la mesa ya tiene una cuenta abierta (otro mesero ganó), el API responde
 * 409 `restaurant.table_busy` con `orderId` y `folio` de esa cuenta, como el
 * 409 de la consulta abierta del consultorio: la pantalla entra a ella.
 */
export interface RestaurantOrderOpened {
  id: string;
  folio: string;
}

export async function openRestaurantOrder(
  input: OpenRestaurantOrderInput,
): Promise<RestaurantOrderOpened> {
  const { data } = await api.post<RestaurantOrderOpened>("/restaurant/orders", input);
  return data;
}
