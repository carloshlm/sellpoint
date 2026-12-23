import {
  type InfiniteData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { ApiError } from "@/lib/api";
import { usePermissions } from "@/lib/auth/permissions";
import type { LookupResult } from "@/lib/pos/api";
import { POS_QUOTES_KEY, POS_SALES_KEY, POS_SESSION_KEY } from "@/lib/pos/hooks";
import { useScopedWarehouses } from "@/lib/warehouses/hooks";
import {
  addRestaurantOrderRound,
  bulkCreateRestaurantTables,
  cancelRestaurantCheck,
  cancelRestaurantOrder,
  changeRestaurantOrderGuests,
  createRestaurantTable,
  getRestaurantOrder,
  getRestaurantSettings,
  joinRestaurantTable,
  type ListRestaurantOrdersParams,
  type ListRestaurantTablesParams,
  listRestaurantOrders,
  listRestaurantTables,
  listRestaurantWarehouses,
  lookupRestaurantOrder,
  moveRestaurantOrder,
  type OpenRestaurantOrderInput,
  openRestaurantOrder,
  type RestaurantOrderDetail,
  type RestaurantOrderGuestsInput,
  type RestaurantOrderJoinInput,
  type RestaurantOrderLineUpdate,
  type RestaurantOrderList,
  type RestaurantOrderMoveInput,
  type RestaurantOrderOpened,
  type RestaurantOrderRoundInput,
  type RestaurantReasonInput,
  type RestaurantSettings,
  type RestaurantSettingsUpdate,
  type RestaurantSettingsView,
  type RestaurantSplitInput,
  type RestaurantTable,
  type RestaurantTableInput,
  type RestaurantTableRemoval,
  type RestaurantTablesBulkInput,
  type RestaurantTablesBulkResult,
  type RestaurantTableUpdate,
  type RestaurantWarehouse,
  removeRestaurantTable,
  splitRestaurantOrder,
  undoRestaurantCheck,
  unjoinRestaurantTable,
  updateRestaurantOrderLine,
  updateRestaurantSettings,
  updateRestaurantTable,
  voidRestaurantCheckCharge,
  voidRestaurantOrderLine,
} from "./api";

export const RESTAURANT_QUERY_KEY = ["restaurant"] as const;
const TABLES_KEY = [...RESTAURANT_QUERY_KEY, "tables"] as const;
const SETTINGS_KEY = [...RESTAURANT_QUERY_KEY, "settings"] as const;
const ORDERS_KEY = [...RESTAURANT_QUERY_KEY, "orders"] as const;
const WAREHOUSES_KEY = [...RESTAURANT_QUERY_KEY, "warehouses"] as const;

/** La clave de la cuenta de una mesa: cada acción sobre ella la reemplaza con el detalle que responde. */
export const restaurantOrderKey = (orderId: string) => [...ORDERS_KEY, orderId] as const;
/** La del historial («Cuentas»): `list` no choca con el id de una cuenta, que es un uuid. */
const ORDERS_LIST_KEY = [...ORDERS_KEY, "list"] as const;

/**
 * Las sucursales que el usuario puede elegir en el salón y en el historial:
 * con `warehouses:read`, las del inventario; el Cajero y el Mesero no lo tienen
 * y usan las del restaurante (`GET /restaurant/warehouses`, con
 * `restaurant:read`). No las de la caja: exigen `pos:sell`, y el Mesero no
 * cobra. Se devuelve en la forma que `WarehouseSelect` recibe por `source`.
 */
export function useRestaurantWarehouses() {
  const { has } = usePermissions();
  const leeSucursales = has("warehouses:read");
  const delInventario = useScopedWarehouses(leeSucursales);
  const delRestaurante = useQuery<RestaurantWarehouse[], ApiError>({
    queryKey: WAREHOUSES_KEY,
    queryFn: listRestaurantWarehouses,
    enabled: !leeSucursales,
  });
  const sucursales = leeSucursales ? delInventario : delRestaurante;
  return { data: sucursales.data, isPending: sucursales.isPending };
}

/**
 * F9-RESTO-19 — los hooks del módulo Restaurante. Toda mutación de mesas
 * invalida TODAS las listas de mesas: el salón y «Configurar mesas» piden la
 * misma ruta con filtros distintos, y una mesa nueva tiene que verse en las dos.
 */
export function useRestaurantTables(
  params: ListRestaurantTablesParams,
  options: { enabled?: boolean; refetchInterval?: number } = {},
) {
  return useQuery<RestaurantTable[], ApiError>({
    queryKey: [...TABLES_KEY, params],
    queryFn: () => listRestaurantTables(params),
    enabled: options.enabled ?? true,
    refetchInterval: options.refetchInterval,
    // F10-SEC2-17: con la pantalla fuera de la vista (otra pestaña, el
    // celular bloqueado) no se sondea. Es el valor por omisión: va escrito
    // para que nadie lo prenda sin ver que cada celular del local suma
    // peticiones a la misma IP que la caja.
    refetchIntervalInBackground: false,
    // Al volver a la vista lo pide enseguida: el cliente ya no lo hace por
    // omisión (F10-SEC2-26) y un salón viejo deja abrir una segunda cuenta
    // en una mesa ocupada o no ver que otra ya se cobró.
    refetchOnWindowFocus: true,
    placeholderData: (previous) => previous,
  });
}

function useMutacionDeMesas<TData, TInput>(mutationFn: (input: TInput) => Promise<TData>) {
  const queryClient = useQueryClient();
  return useMutation<TData, ApiError, TInput>({
    mutationFn,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: TABLES_KEY });
    },
  });
}

export function useCreateRestaurantTable() {
  return useMutacionDeMesas<RestaurantTable, RestaurantTableInput>((input) =>
    createRestaurantTable(input),
  );
}

export function useBulkCreateRestaurantTables() {
  return useMutacionDeMesas<RestaurantTablesBulkResult, RestaurantTablesBulkInput>((input) =>
    bulkCreateRestaurantTables(input),
  );
}

export function useUpdateRestaurantTable() {
  return useMutacionDeMesas<RestaurantTable, { id: string; input: RestaurantTableUpdate }>(
    ({ id, input }) => updateRestaurantTable(id, input),
  );
}

export function useRemoveRestaurantTable() {
  return useMutacionDeMesas<RestaurantTableRemoval, string>((id) => removeRestaurantTable(id));
}

/** Abrir la cuenta de una mesa: el salón la verá ocupada en cuanto se refresque. */
export function useOpenRestaurantOrder() {
  return useMutacionDeMesas<RestaurantOrderOpened, OpenRestaurantOrderInput>((input) =>
    openRestaurantOrder(input),
  );
}

/** La configuración del módulo. `enabled` en falso no la pide (sin el módulo, el API responde 402). */
export function useRestaurantSettings(enabled = true) {
  return useQuery<RestaurantSettingsView, ApiError>({
    queryKey: SETTINGS_KEY,
    queryFn: () => getRestaurantSettings(),
    enabled,
  });
}

export function useUpdateRestaurantSettings() {
  const queryClient = useQueryClient();
  return useMutation<RestaurantSettings, ApiError, RestaurantSettingsUpdate>({
    mutationFn: (input) => updateRestaurantSettings(input),
    // Se mezcla con lo leído: el `PUT` responde la configuración, y `offered`
    // (F9-RESTO-34) sale solo de la lectura.
    onSuccess: (settings) => {
      queryClient.setQueryData<RestaurantSettingsView>(SETTINGS_KEY, (previo) => ({
        ...previo,
        ...settings,
      }));
    },
  });
}

/**
 * F9-RESTO-28 — «Cuentas», el historial, por páginas con el cursor del API
 * (`nextCursor`): cambiar un filtro cambia la clave y vuelve a empezar desde
 * la más reciente; «Ver más» pide la página siguiente y la suma.
 */
export function useRestaurantOrders(
  params: Omit<ListRestaurantOrdersParams, "cursor">,
  options: { enabled?: boolean } = {},
) {
  return useInfiniteQuery<
    RestaurantOrderList,
    ApiError,
    InfiniteData<RestaurantOrderList, string | null>,
    readonly unknown[],
    string | null
  >({
    queryKey: [...ORDERS_LIST_KEY, params],
    queryFn: ({ pageParam }) =>
      listRestaurantOrders({ ...params, ...(pageParam !== null && { cursor: pageParam }) }),
    initialPageParam: null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: options.enabled ?? true,
  });
}

/**
 * F9-RESTO-23 — la cuenta de una mesa. `refetchInterval`: otro mesero pudo
 * pedir en la misma cuenta, o la caja cobrar una de sus cuentas a pagar.
 */
export function useRestaurantOrder(orderId: string, options: { refetchInterval?: number } = {}) {
  return useQuery<RestaurantOrderDetail, ApiError>({
    queryKey: restaurantOrderKey(orderId),
    queryFn: () => getRestaurantOrder(orderId),
    refetchInterval: options.refetchInterval,
    // F10-SEC2-17: igual que el salón, nada mientras la pantalla no se ve.
    refetchIntervalInBackground: false,
    // F10-SEC2-26: y al volver, enseguida: con la cuenta vieja se cobraría
    // otro total (el sondeo de 15 s tardaría en ponerla al día).
    refetchOnWindowFocus: true,
  });
}

/**
 * F10-TIPS-REG — el buscador de «Pedir»: el de la cuenta, no el de la caja.
 * La sucursal sale de la cuenta (el API la lee de ella), así que la clave lleva
 * la cuenta y el texto. Mismo `staleTime` corto que el de la caja: las
 * existencias se mueven y una respuesta vieja ya puede ofrecer lo último que
 * se vendió.
 */
export function useRestaurantLookup(orderId: string, q: string, enabled: boolean) {
  const termino = q.trim();
  return useQuery<LookupResult, ApiError>({
    queryKey: [...RESTAURANT_QUERY_KEY, "lookup", orderId, termino],
    queryFn: () => lookupRestaurantOrder(orderId, termino),
    enabled: enabled && termino.length > 0,
    staleTime: 10_000,
  });
}

/**
 * Toda acción sobre la cuenta responde su detalle: se guarda como la cuenta
 * vigente (sin pedirla otra vez) y se invalidan las mesas, porque el salón
 * pinta el estimado, el estado y la mesa de cada cuenta. `tambien` son otras
 * consultas que la acción deja viejas (las de la caja, al anular un cobro).
 */
function useAccionDeCuenta<TInput>(
  orderId: string,
  mutationFn: (input: TInput) => Promise<RestaurantOrderDetail>,
  tambien: ReadonlyArray<readonly string[]> = [],
) {
  const queryClient = useQueryClient();
  return useMutation<RestaurantOrderDetail, ApiError, TInput>({
    mutationFn,
    onSuccess: (detail) => {
      queryClient.setQueryData(restaurantOrderKey(orderId), detail);
      void queryClient.invalidateQueries({ queryKey: TABLES_KEY });
      for (const queryKey of tambien) {
        void queryClient.invalidateQueries({ queryKey });
      }
    },
  });
}

/** Pedir: una ronda de renglones, en UN `POST`. */
export function useAddRestaurantRound(orderId: string) {
  return useAccionDeCuenta<RestaurantOrderRoundInput>(orderId, (input) =>
    addRestaurantOrderRound(orderId, input),
  );
}

/** F9-RESTO-24 — corregir la cantidad, la nota o la persona de un renglón. */
export function useUpdateRestaurantLine(orderId: string) {
  return useAccionDeCuenta<{ lineId: string; input: RestaurantOrderLineUpdate }>(
    orderId,
    ({ lineId, input }) => updateRestaurantOrderLine(orderId, lineId, input),
  );
}

/** Anular un renglón con su motivo. */
export function useVoidRestaurantLine(orderId: string) {
  return useAccionDeCuenta<{ lineId: string; input: RestaurantReasonInput }>(
    orderId,
    ({ lineId, input }) => voidRestaurantOrderLine(orderId, lineId, input),
  );
}

/** Cambiar la cuenta de mesa. */
export function useMoveRestaurantOrder(orderId: string) {
  return useAccionDeCuenta<RestaurantOrderMoveInput>(orderId, (input) =>
    moveRestaurantOrder(orderId, input),
  );
}

/** F9-RESTO-35 — cambiar las personas de la cuenta. */
export function useChangeRestaurantGuests(orderId: string) {
  return useAccionDeCuenta<RestaurantOrderGuestsInput>(orderId, (input) =>
    changeRestaurantOrderGuests(orderId, input),
  );
}

/** F9-RESTO-36 — unir otra mesa a la cuenta (si estaba ocupada, su cuenta se suma). */
export function useJoinRestaurantTable(orderId: string) {
  return useAccionDeCuenta<RestaurantOrderJoinInput>(orderId, (input) =>
    joinRestaurantTable(orderId, input),
  );
}

/** Separar una mesa unida: recibe el id de la mesa. */
export function useUnjoinRestaurantTable(orderId: string) {
  return useAccionDeCuenta<string>(orderId, (tableId) => unjoinRestaurantTable(orderId, tableId));
}

/** Cancelar la cuenta con su motivo. */
export function useCancelRestaurantOrder(orderId: string) {
  return useAccionDeCuenta<RestaurantReasonInput>(orderId, (input) =>
    cancelRestaurantOrder(orderId, input),
  );
}

/** F9-RESTO-25 — pedir la cuenta: una cotización por cada cuenta a pagar. */
export function useSplitRestaurantOrder(orderId: string) {
  return useAccionDeCuenta<RestaurantSplitInput>(orderId, (input) =>
    splitRestaurantOrder(orderId, input),
  );
}

/** Rehacer una cuenta a pagar pendiente. */
export function useUndoRestaurantCheck(orderId: string) {
  return useAccionDeCuenta<string>(orderId, (checkId) => undoRestaurantCheck(orderId, checkId));
}

/** Lo que recibe una acción de una cuenta por cobrar: cuál y por qué. */
interface CheckReasonInput {
  checkId: string;
  reason: string;
}

/**
 * F10-RESTO-CUENTAS — cancelar una cuenta por cobrar con su motivo. Su
 * cotización se cancela: la lista de cotizaciones de la caja queda vieja.
 */
export function useCancelRestaurantCheck(orderId: string) {
  return useAccionDeCuenta<CheckReasonInput>(
    orderId,
    ({ checkId, reason }) => cancelRestaurantCheck(orderId, checkId, reason),
    [POS_QUOTES_KEY],
  );
}

/**
 * F10-RESTO-CUENTAS — anular el cobro de una cuenta (o re-emitirla, si su
 * venta ya se anuló): vuelve a «Por cobrar» con un folio nuevo. Anular una
 * venta mueve el efectivo esperado del turno y el historial, como
 * `useCancelSale`; y la cotización nueva, la lista de cotizaciones.
 */
export function useVoidRestaurantCheckCharge(orderId: string) {
  return useAccionDeCuenta<CheckReasonInput>(
    orderId,
    ({ checkId, reason }) => voidRestaurantCheckCharge(orderId, checkId, reason),
    [POS_SALES_KEY, POS_SESSION_KEY, POS_QUOTES_KEY],
  );
}
