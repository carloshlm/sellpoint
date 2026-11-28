import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiError } from "@/lib/api";
import {
  addRestaurantOrderRound,
  bulkCreateRestaurantTables,
  cancelRestaurantOrder,
  createRestaurantTable,
  getRestaurantOrder,
  getRestaurantSettings,
  type ListRestaurantTablesParams,
  listRestaurantTables,
  moveRestaurantOrder,
  type OpenRestaurantOrderInput,
  openRestaurantOrder,
  type RestaurantOrderDetail,
  type RestaurantOrderLineUpdate,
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
  removeRestaurantTable,
  splitRestaurantOrder,
  undoRestaurantCheck,
  updateRestaurantOrderLine,
  updateRestaurantSettings,
  updateRestaurantTable,
  voidRestaurantOrderLine,
} from "./api";

export const RESTAURANT_QUERY_KEY = ["restaurant"] as const;
const TABLES_KEY = [...RESTAURANT_QUERY_KEY, "tables"] as const;
const SETTINGS_KEY = [...RESTAURANT_QUERY_KEY, "settings"] as const;
const ORDERS_KEY = [...RESTAURANT_QUERY_KEY, "orders"] as const;

/** La clave de la cuenta de una mesa: cada acción sobre ella la reemplaza con el detalle que responde. */
export const restaurantOrderKey = (orderId: string) => [...ORDERS_KEY, orderId] as const;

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
 * F9-RESTO-23 — la cuenta de una mesa. `refetchInterval`: otro mesero pudo
 * pedir en la misma cuenta, o la caja cobrar una de sus cuentas a pagar.
 */
export function useRestaurantOrder(orderId: string, options: { refetchInterval?: number } = {}) {
  return useQuery<RestaurantOrderDetail, ApiError>({
    queryKey: restaurantOrderKey(orderId),
    queryFn: () => getRestaurantOrder(orderId),
    refetchInterval: options.refetchInterval,
  });
}

/**
 * Toda acción sobre la cuenta responde su detalle: se guarda como la cuenta
 * vigente (sin pedirla otra vez) y se invalidan las mesas, porque el salón
 * pinta el estimado, el estado y la mesa de cada cuenta.
 */
function useAccionDeCuenta<TInput>(
  orderId: string,
  mutationFn: (input: TInput) => Promise<RestaurantOrderDetail>,
) {
  const queryClient = useQueryClient();
  return useMutation<RestaurantOrderDetail, ApiError, TInput>({
    mutationFn,
    onSuccess: (detail) => {
      queryClient.setQueryData(restaurantOrderKey(orderId), detail);
      void queryClient.invalidateQueries({ queryKey: TABLES_KEY });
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
