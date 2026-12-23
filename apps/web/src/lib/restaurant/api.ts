import type {
  RestaurantOrderDetail,
  RestaurantOrderGuestsInput,
  RestaurantOrderJoinInput,
  RestaurantOrderLineUpdate,
  RestaurantOrderList,
  RestaurantOrderListStatus,
  RestaurantOrderMoveInput,
  RestaurantOrderRoundInput,
  RestaurantReasonInput,
  RestaurantSettings,
  RestaurantSettingsUpdate,
  RestaurantSplitInput,
  RestaurantTable,
  RestaurantTableInput,
  RestaurantTableRemoval,
  RestaurantTablesBulkInput,
  RestaurantTablesBulkResult,
  RestaurantTableUpdate,
} from "@sellpoint/shared";
import { api } from "@/lib/api";
import { imprimirPdf } from "@/lib/download";
import type { LookupResult } from "@/lib/pos/api";
import { getTicketWidthPreference, type TicketWidth } from "@/lib/ticket-width";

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
  RestaurantOrderDetail,
  RestaurantOrderGuestsInput,
  RestaurantOrderJoinInput,
  RestaurantOrderLineUpdate,
  RestaurantOrderList,
  RestaurantOrderListStatus,
  RestaurantOrderMoveInput,
  RestaurantOrderRoundInput,
  RestaurantReasonInput,
  RestaurantSettings,
  RestaurantSettingsUpdate,
  RestaurantSplitInput,
  RestaurantTable,
  RestaurantTableInput,
  RestaurantTableRemoval,
  RestaurantTablesBulkInput,
  RestaurantTablesBulkResult,
  RestaurantTableUpdate,
};

/** Lo que el salón y «Cuentas» necesitan de una sucursal para elegirla. */
export interface RestaurantWarehouse {
  id: string;
  name: string;
}

/**
 * Las sucursales del RESTAURANTE: las activas dentro del alcance del usuario,
 * con `restaurant:read`. El Mesero no cobra (`pos:sell`) ni administra
 * sucursales (`warehouses:read`), y las otras dos listas le respondían 403.
 */
export async function listRestaurantWarehouses(): Promise<RestaurantWarehouse[]> {
  const { data } = await api.get<RestaurantWarehouse[]>("/restaurant/warehouses");
  return data;
}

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

/**
 * F9-RESTO-28 — los filtros de «Cuentas», el historial. Solo viaja lo que
 * tiene valor: un `from: ""` haría que el API rechace la consulta por formato.
 */
export interface ListRestaurantOrdersParams {
  /** Uno de los estados o `all`; sin él, el API devuelve solo las abiertas. */
  status?: RestaurantOrderListStatus;
  /** Sin él, todas las sucursales del alcance del usuario. */
  warehouseId?: string;
  tableId?: string;
  /** Días del calendario del negocio (`YYYY-MM-DD`) sobre la hora en que se abrió la cuenta. */
  from?: string;
  to?: string;
  /** La página siguiente empieza después de esta cuenta (`nextCursor` de la anterior). */
  cursor?: string;
}

/** Una página de cuentas, de la más reciente a la más vieja, con las ventas que cobraron cada una. */
export async function listRestaurantOrders(
  params: ListRestaurantOrdersParams,
): Promise<RestaurantOrderList> {
  const { data } = await api.get<RestaurantOrderList>("/restaurant/orders", { params });
  return data;
}

// ─────────────────────────────────────────────────────────────────────────
// F9-RESTO-23 a 25 — la cuenta de una mesa
// ─────────────────────────────────────────────────────────────────────────
//
// Toda acción sobre la cuenta responde el detalle completo (los renglones por
// persona, las cuentas a pagar y el estimado): la pantalla lo pinta tal cual,
// sin volver a pedirlo.

export async function getRestaurantOrder(id: string): Promise<RestaurantOrderDetail> {
  const { data } = await api.get<RestaurantOrderDetail>(`/restaurant/orders/${id}`);
  return data;
}

/**
 * F10-TIPS-REG — el buscador de la cuenta: el de la caja (misma respuesta),
 * contra la sucursal de la cuenta y con `restaurant:attend`, así que el
 * Mesero, que no cobra, también busca. 409 si la cuenta ya no está abierta.
 */
export async function lookupRestaurantOrder(orderId: string, q: string): Promise<LookupResult> {
  const { data } = await api.get<LookupResult>(`/restaurant/orders/${orderId}/lookup`, {
    params: { q },
  });
  return data;
}

/**
 * Una ronda: todos sus renglones en UN `POST`, y se guardan todos o ninguno.
 * Lo que ya no alcanza (lo comprometido en otras cuentas abiertas) responde
 * 422 `restaurant.not_enough_stock` nombrando el componente que falta.
 */
export async function addRestaurantOrderRound(
  id: string,
  input: RestaurantOrderRoundInput,
): Promise<RestaurantOrderDetail> {
  const { data } = await api.post<RestaurantOrderDetail>(`/restaurant/orders/${id}/lines`, input);
  return data;
}

/** Corregir la cantidad, la nota o la persona de un renglón que aún no va en una cuenta a pagar. */
export async function updateRestaurantOrderLine(
  id: string,
  lineId: string,
  input: RestaurantOrderLineUpdate,
): Promise<RestaurantOrderDetail> {
  const { data } = await api.patch<RestaurantOrderDetail>(
    `/restaurant/orders/${id}/lines/${lineId}`,
    input,
  );
  return data;
}

/** Anular un renglón con su motivo: no se borra, queda quién, cuándo y por qué. */
export async function voidRestaurantOrderLine(
  id: string,
  lineId: string,
  input: RestaurantReasonInput,
): Promise<RestaurantOrderDetail> {
  const { data } = await api.post<RestaurantOrderDetail>(
    `/restaurant/orders/${id}/lines/${lineId}/void`,
    input,
  );
  return data;
}

/** Cambiar la cuenta a otra mesa libre, activa y de la misma sucursal. */
export async function moveRestaurantOrder(
  id: string,
  input: RestaurantOrderMoveInput,
): Promise<RestaurantOrderDetail> {
  const { data } = await api.post<RestaurantOrderDetail>(`/restaurant/orders/${id}/move`, input);
  return data;
}

/**
 * F9-RESTO-35 — cambiar las personas de la cuenta (arriman una silla, o alguien
 * se fue): de 1 a 30, sin importar los lugares de la mesa. Si un renglón no
 * anulado va a nombre de una persona que se quitaría, el API responde 422
 * `restaurant.guests_below_seats`.
 */
export async function changeRestaurantOrderGuests(
  id: string,
  input: RestaurantOrderGuestsInput,
): Promise<RestaurantOrderDetail> {
  const { data } = await api.patch<RestaurantOrderDetail>(`/restaurant/orders/${id}/guests`, input);
  return data;
}

/**
 * F9-RESTO-36 — unir otra mesa de la misma sucursal a esta cuenta. Una libre
 * queda ocupada por esta cuenta; una ocupada (sin cuentas a pagar) suma su
 * cuenta a esta. Unida a otra cuenta abierta → 409 `restaurant.table_joined`;
 * con cuentas a pagar → 409 `restaurant.join_has_checks`.
 */
export async function joinRestaurantTable(
  id: string,
  input: RestaurantOrderJoinInput,
): Promise<RestaurantOrderDetail> {
  const { data } = await api.post<RestaurantOrderDetail>(`/restaurant/orders/${id}/join`, input);
  return data;
}

/** Separar una mesa unida: queda libre y lo pedido se queda en la cuenta. */
export async function unjoinRestaurantTable(
  id: string,
  tableId: string,
): Promise<RestaurantOrderDetail> {
  const { data } = await api.delete<RestaurantOrderDetail>(
    `/restaurant/orders/${id}/join/${tableId}`,
  );
  return data;
}

/** Cancelar la cuenta con su motivo: solo si nada se cobró; la mesa queda libre. */
export async function cancelRestaurantOrder(
  id: string,
  input: RestaurantReasonInput,
): Promise<RestaurantOrderDetail> {
  const { data } = await api.post<RestaurantOrderDetail>(`/restaurant/orders/${id}/cancel`, input);
  return data;
}

/**
 * Pedir la cuenta: una sola, una por persona o armada a mano. El API emite
 * una cotización `COT-` por cada cuenta a pagar, que la caja cobra por su folio.
 */
export async function splitRestaurantOrder(
  id: string,
  input: RestaurantSplitInput,
): Promise<RestaurantOrderDetail> {
  const { data } = await api.post<RestaurantOrderDetail>(`/restaurant/orders/${id}/checks`, input);
  return data;
}

/** Rehacer una cuenta a pagar pendiente: sus renglones vuelven a pendientes. Cobrada → 409. */
export async function undoRestaurantCheck(
  id: string,
  checkId: string,
): Promise<RestaurantOrderDetail> {
  const { data } = await api.delete<RestaurantOrderDetail>(
    `/restaurant/orders/${id}/checks/${checkId}`,
  );
  return data;
}

/**
 * F10-RESTO-CUENTAS — cancelar UNA cuenta por cobrar con su motivo: su
 * cotización se cancela y sus renglones quedan anulados. Si ya no queda nada
 * por cobrar, la mesa se cierra (o se cancela, si no se cobró nada). Cobrada →
 * 409 `restaurant.check_already_charged`; sin motivo → 422
 * `restaurant.cancel_reason_required`.
 */
export async function cancelRestaurantCheck(
  id: string,
  checkId: string,
  reason: string,
): Promise<RestaurantOrderDetail> {
  const input: RestaurantReasonInput = { reason };
  const { data } = await api.post<RestaurantOrderDetail>(
    `/restaurant/orders/${id}/checks/${checkId}/cancel`,
    input,
  );
  return data;
}

/**
 * F10-RESTO-CUENTAS — «Anular cobro» (o «Volver a cobrar», si su venta ya se
 * anuló en el historial): anula la venta de una cuenta cobrada, como el
 * historial, y la cuenta vuelve a «Por cobrar» con un folio nuevo. Solo con
 * la mesa abierta (si ya cerró → 409 `restaurant.void_needs_open_order`) y
 * con `pos:cancel`; el motivo, de 3 a 200 caracteres.
 */
export async function voidRestaurantCheckCharge(
  id: string,
  checkId: string,
  reason: string,
): Promise<RestaurantOrderDetail> {
  const input: RestaurantReasonInput = { reason };
  const { data } = await api.post<RestaurantOrderDetail>(
    `/restaurant/orders/${id}/checks/${checkId}/void-charge`,
    input,
  );
  return data;
}

/**
 * F9-RESTO-17 — el papel de una cuenta a pagar, antes de cobrarla: dice
 * «Cuenta» (en inglés, «Bill»), la mesa y «Cuenta 2 de 3». Directo al cuadro
 * de impresión, como el ticket de la caja, al ancho de papel de ESTA
 * computadora.
 */
export async function printRestaurantCheck(
  checkId: string,
  folio: string,
  width: TicketWidth = getTicketWidthPreference(),
): Promise<void> {
  const { data } = await api.get<Blob>(`/restaurant/checks/${checkId}/ticket`, {
    responseType: "blob",
    params: { width },
  });
  imprimirPdf(data, `${folio}.pdf`);
}
