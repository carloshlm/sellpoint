import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiError } from "@/lib/api";
import {
  bulkCreateRestaurantTables,
  createRestaurantTable,
  getRestaurantSettings,
  type ListRestaurantTablesParams,
  listRestaurantTables,
  type OpenRestaurantOrderInput,
  openRestaurantOrder,
  type RestaurantOrderOpened,
  type RestaurantSettings,
  type RestaurantSettingsUpdate,
  type RestaurantSettingsView,
  type RestaurantTable,
  type RestaurantTableInput,
  type RestaurantTableRemoval,
  type RestaurantTablesBulkInput,
  type RestaurantTablesBulkResult,
  type RestaurantTableUpdate,
  removeRestaurantTable,
  updateRestaurantSettings,
  updateRestaurantTable,
} from "./api";

export const RESTAURANT_QUERY_KEY = ["restaurant"] as const;
const TABLES_KEY = [...RESTAURANT_QUERY_KEY, "tables"] as const;
const SETTINGS_KEY = [...RESTAURANT_QUERY_KEY, "settings"] as const;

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
