import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiError } from "@/lib/api";
import { useCartStore } from "@/stores/cart.store";
import {
  type CashboxSession,
  type CashMovement,
  type CashMovementsList,
  type CreateCashMovementInput,
  type CreateQuoteInput,
  type CreateSaleInput,
  cancelCashMovement,
  cancelQuote,
  cancelSale,
  closeSession,
  createCashMovement,
  createQuote,
  createSale,
  createSaleChannel,
  deleteSaleChannel,
  getQuoteForSale,
  getSession,
  getSessionTotals,
  type ListQuotesQuery,
  type ListSalesQuery,
  type LookupResult,
  listCashMovements,
  listPosWarehouses,
  listQuotes,
  listQuoteWarehouses,
  listSaleChannels,
  listSales,
  lookup,
  lookupModelVariants,
  type ModelVariantsLookup,
  type OpenSessionInput,
  openSession,
  type PosWarehouse,
  type Quote,
  type QuoteForSale,
  type QuotesPage,
  type Sale,
  type SaleChannel,
  type SaleChannelInput,
  type SaleChannelUpdate,
  type SalesPage,
  type SessionArqueo,
  type SessionTotal,
  updateSaleChannel,
} from "./api";

export const POS_SESSION_KEY = ["pos", "session"] as const;

/**
 * `enabled` para quien NO vende (2026-09-12): el Panel monta la tarjeta del
 * vendedor siempre —un hook no puede vivir detrás de un `if`— y sin el
 * interruptor pediría el turno a alguien que no tiene `pos:sell`, que es un
 * 403 en la pestaña Red por cada carga del panel de un auditor.
 */
export function useSession(enabled = true) {
  return useQuery<{ session: CashboxSession | null }, ApiError>({
    queryKey: POS_SESSION_KEY,
    queryFn: getSession,
    enabled,
    // F10-SEC2-26: el cliente ya no vuelve a pedir al regresar a la app, el
    // turno sí. Si se cerró en otro equipo mientras el celular estaba
    // bloqueado, la cajera seguiría viendo la caja abierta.
    refetchOnWindowFocus: true,
  });
}

/** El arqueo del turno: lo leen el cierre y el panel del vendedor. */
const POS_SESSION_TOTALS_KEY = [...POS_SESSION_KEY, "totals"] as const;

/**
 * Los totales solo tienen sentido con un turno abierto: sin él, el API
 * devuelve una lista vacía y consultarlo sería una llamada de más en cada
 * render de la pantalla de venta.
 */
export function useSessionTotals(enabled: boolean) {
  return useQuery<SessionArqueo, ApiError>({
    queryKey: POS_SESSION_TOTALS_KEY,
    queryFn: getSessionTotals,
    enabled,
    // F10-SEC2-26: el cierre compara el efectivo contado contra este
    // esperado; con uno viejo, la diferencia del corte sale mal.
    refetchOnWindowFocus: true,
  });
}

/**
 * F10-CASHMOV-04 — las entradas y los retiros del turno. Dentro de
 * `POS_SESSION_KEY`: abrir o cerrar el turno también los invalida.
 */
const POS_CASH_MOVEMENTS_KEY = [...POS_SESSION_KEY, "movements"] as const;

/**
 * Solo la pide el diálogo de «Efectivo» al abrirse: vender no paga esta
 * consulta. Desde F10-CASHREASON-07 trae también los pagos desde la caja.
 */
export function useCashMovements() {
  return useQuery<CashMovementsList, ApiError>({
    queryKey: POS_CASH_MOVEMENTS_KEY,
    queryFn: listCashMovements,
  });
}

/**
 * Registrar o anular un movimiento cambia el esperado: se vuelven a pedir el
 * arqueo (la barra y el cierre) y la lista. Nada más: el turno y la búsqueda
 * del carrito no cambiaron. Exportada para los pagos y las entradas que entran
 * por Gastos (F10-CASHREASON-08): mueven el mismo cajón.
 */
export function refreshCashDrawer(queryClient: ReturnType<typeof useQueryClient>) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: POS_SESSION_TOTALS_KEY }),
    queryClient.invalidateQueries({ queryKey: POS_CASH_MOVEMENTS_KEY }),
  ]);
}

export function useCreateCashMovement() {
  const queryClient = useQueryClient();
  return useMutation<CashMovement, ApiError, CreateCashMovementInput>({
    mutationFn: (input) => createCashMovement(input),
    onSuccess: () => refreshCashDrawer(queryClient),
  });
}

export function useCancelCashMovement() {
  const queryClient = useQueryClient();
  return useMutation<CashMovement, ApiError, { id: string; reason: string; code?: string }>({
    mutationFn: ({ id, ...input }) => cancelCashMovement(id, input),
    onSuccess: () => refreshCashDrawer(queryClient),
  });
}

/**
 * F10-MANFIX-08 — las listas de sucursales del punto de venta, una por
 * permiso: la de «Abrir turno» (`pos:sell`) y la del armador de cotizaciones
 * (`pos:quote`). Claves propias, fuera de `POS_SESSION_KEY` y de
 * `POS_QUOTES_KEY`: abrir un turno o generar una cotización invalida esas, y
 * eso no tiene por qué volver a pedir la lista.
 */
const POS_WAREHOUSES_KEY = ["pos", "warehouses"] as const;

/**
 * `enabled` en falso no la pide: el salón del restaurante (F9-RESTO-22) la
 * usa solo para quien cobra sin `warehouses:read` (el Cajero).
 */
export function usePosWarehouses(enabled = true) {
  return useQuery<PosWarehouse[], ApiError>({
    queryKey: [...POS_WAREHOUSES_KEY, "sell"],
    queryFn: listPosWarehouses,
    enabled,
  });
}

export function useQuoteWarehouses() {
  return useQuery<PosWarehouse[], ApiError>({
    queryKey: [...POS_WAREHOUSES_KEY, "quote"],
    queryFn: listQuoteWarehouses,
  });
}

export function useOpenSession() {
  const queryClient = useQueryClient();
  return useMutation<CashboxSession, ApiError, OpenSessionInput>({
    // Envuelto y no `mutationFn: openSession` a propósito: pasado directo,
    // React Query le manda el CONTEXTO como segundo argumento (gotcha ya
    // documentado en `movements-documents.test.tsx`).
    mutationFn: (input) => openSession(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: POS_SESSION_KEY }),
  });
}

/**
 * `onClosed` va en la MUTACIÓN y no en el `mutate`: al cerrar, la pantalla
 * del arqueo se desmonta y React Query ya no llama los callbacks de un
 * `mutate` sin dueño. Quien lo pasa (la ruta) sigue montado y puede avisar.
 */
export function useCloseSession(onClosed?: (session: CashboxSession) => void) {
  const queryClient = useQueryClient();
  return useMutation<
    { session: CashboxSession; totals: SessionTotal[] },
    ApiError,
    { declaredCash: number; note?: string }
  >({
    mutationFn: (input) => closeSession(input),
    onSuccess: (data) => {
      if (data?.session) {
        onClosed?.(data.session);
      }
      // El carrito es del turno: cerrarlo lo vacía, también lo guardado, para
      // que no reaparezca en el siguiente (Carlos, 2026-11-01). Vive AQUÍ y no
      // en el `mutate` de la pantalla: al cerrar, la pantalla se desmonta y
      // React Query ya no llama los callbacks de un `mutate` sin dueño.
      useCartStore.getState().clear();
      return queryClient.invalidateQueries({ queryKey: POS_SESSION_KEY });
    },
  });
}

/**
 * F4-CART-01 — la búsqueda del mostrador.
 *
 * `enabled` con dos condiciones: hay texto y hay turno. Sin turno el API
 * responde 409, así que consultarlo sería pedirle a React Query que reintente
 * un error que ya sabemos que va a llegar.
 *
 * `staleTime` corto y no cero: el cajero teclea y borra sobre el mismo input, y
 * volver a la consulta anterior tiene que ser instantáneo. Corto, porque el
 * stock se mueve — una respuesta de hace un minuto ya puede estar ofreciendo lo
 * último que se vendió.
 */
export function useLookup(q: string, enabled: boolean, warehouseId?: string, groupModels = false) {
  const termino = q.trim();
  return useQuery<LookupResult, ApiError>({
    // El almacén entra en la CLAVE: la misma búsqueda contra dos bodegas son
    // dos respuestas distintas, y compartir caché entre ellas ofrecería stock
    // de una sucursal en la otra. `groupModels` también: con él, la lista
    // trae menos (F10-VARIANT-14).
    queryKey: [...POS_SESSION_KEY, "lookup", termino, warehouseId ?? null, groupModels],
    queryFn: () => lookup(termino, warehouseId, { groupModels }),
    enabled: enabled && termino.length > 0,
    staleTime: 10_000,
  });
}

/**
 * F10-VARIANT-12 — las variantes de un modelo que la caja puede vender. Bajo
 * la clave del turno, como la búsqueda: cobrar o cerrar el turno la refresca,
 * y el almacén va en la clave por la misma razón que allá.
 */
export function useModelVariantsLookup(modelId: string, warehouseId?: string) {
  return useQuery<ModelVariantsLookup, ApiError>({
    queryKey: [...POS_SESSION_KEY, "lookup-model", modelId, warehouseId ?? null],
    queryFn: () => lookupModelVariants(modelId, warehouseId),
  });
}

/**
 * F4-UI-02 — cobrar.
 *
 * La clave de idempotencia la manda QUIEN LLAMA, no este hook: tiene que nacer
 * cuando se abre el modal y sobrevivir a los reintentos. Si el hook la generara,
 * cada intento traería una distinta y la protección contra el doble tap se
 * evaporaría sin que nadie lo notara hasta ver dos folios por una sola venta.
 *
 * Al terminar se invalida el turno: los totales del arqueo cambiaron.
 */
export function useCreateSale() {
  const queryClient = useQueryClient();
  return useMutation<Sale, ApiError, { input: CreateSaleInput; idempotencyKey: string }>({
    mutationFn: ({ input, idempotencyKey }) => createSale(input, idempotencyKey),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: POS_SESSION_KEY }),
  });
}

export const POS_SALES_KEY = ["pos", "sales"] as const;

/** F4-UI-03 — el historial. Las anuladas vienen marcadas, no escondidas. */
export function useSales(query: ListSalesQuery) {
  return useQuery<SalesPage, ApiError>({
    queryKey: [...POS_SALES_KEY, query],
    queryFn: () => listSales(query),
  });
}

/**
 * Anular.
 *
 * Invalida el historial Y el turno: el arqueo cambia, porque una venta anulada
 * deja de sumar al total del cajón. Olvidar lo segundo dejaría la pantalla de
 * cierre contando dinero que ya no está.
 */
export function useCancelSale() {
  const queryClient = useQueryClient();
  return useMutation<Sale, ApiError, { id: string; reason: string }>({
    mutationFn: ({ id, reason }) => cancelSale(id, reason),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: POS_SALES_KEY });
      void queryClient.invalidateQueries({ queryKey: POS_SESSION_KEY });
    },
  });
}

export const POS_QUOTES_KEY = ["pos", "quotes"] as const;

export function useQuotes(query: ListQuotesQuery) {
  return useQuery<QuotesPage, ApiError>({
    queryKey: [...POS_QUOTES_KEY, query],
    queryFn: () => listQuotes(query),
  });
}

export function useCreateQuote() {
  const queryClient = useQueryClient();
  return useMutation<Quote, ApiError, CreateQuoteInput>({
    mutationFn: (input) => createQuote(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: POS_QUOTES_KEY }),
  });
}

export function useCancelQuote() {
  const queryClient = useQueryClient();
  return useMutation<Quote, ApiError, { id: string; reason?: string }>({
    mutationFn: ({ id, reason }) => cancelQuote(id, reason),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: POS_QUOTES_KEY }),
  });
}

/**
 * F4-QUOTE-04 — la cotización lista para cobrar.
 *
 * `retry: false` a propósito: los errores que devuelve son de NEGOCIO —el folio
 * no existe, ya se cargó, ya se canceló— y reintentarlos no cambia la
 * respuesta, solo retrasa el momento en que el cajero lee qué pasó.
 *
 * `staleTime: 0`: los precios y la disponibilidad se recalculan en cada
 * consulta. Servir una respuesta cacheada acá mostraría un stock de hace un
 * minuto justo en la pantalla que existe para decir la verdad de HOY.
 */
export function useQuoteForSale(folio: string) {
  return useQuery<QuoteForSale, ApiError>({
    queryKey: [...POS_QUOTES_KEY, "for-sale", folio],
    queryFn: () => getQuoteForSale(folio),
    enabled: folio.trim() !== "",
    retry: false,
    staleTime: 0,
  });
}

/**
 * F10-CHANNEL-08 — los canales de venta del negocio. Una sola clave para
 * todos: la caja, el historial, los reportes y Mi perfil leen el mismo
 * catálogo, y cualquier cambio lo invalida para los cuatro.
 */
export const POS_SALE_CHANNELS_KEY = ["pos", "sale-channels"] as const;

/** Todos los canales, también los desactivados (Mi perfil, filtros del historial). */
export function useSaleChannels(enabled = true) {
  return useQuery<SaleChannel[], ApiError>({
    queryKey: [...POS_SALE_CHANNELS_KEY, "all"],
    queryFn: () => listSaleChannels(),
    enabled,
  });
}

/**
 * Solo los ACTIVOS, en su orden: lo que la caja ofrece al cobrar. También lo
 * usa la tarjeta «Restaurante» (F9-RESTO) para elegir el canal de las ventas
 * en mesa. Una lista vacía significa «el negocio no usa canales»: la caja no
 * pinta nada nuevo.
 */
export function useActiveSaleChannels(enabled = true) {
  return useQuery<SaleChannel[], ApiError>({
    queryKey: [...POS_SALE_CHANNELS_KEY, "active"],
    queryFn: () => listSaleChannels({ active: true }),
    enabled,
    // La caja lo pide al abrir la pantalla de venta y el cobro lo lee de la
    // caché: con `staleTime` 0, cada cobro repetiría la consulta (una por
    // venta). Un cambio en Mi perfil la invalida en este navegador; en otra
    // caja se ve a los cinco minutos o al recargar.
    staleTime: 5 * 60_000,
  });
}

export function useCreateSaleChannel() {
  const queryClient = useQueryClient();
  return useMutation<SaleChannel, ApiError, SaleChannelInput>({
    mutationFn: (input) => createSaleChannel(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: POS_SALE_CHANNELS_KEY }),
  });
}

export function useUpdateSaleChannel() {
  const queryClient = useQueryClient();
  return useMutation<SaleChannel, ApiError, { id: string; input: SaleChannelUpdate }>({
    mutationFn: ({ id, input }) => updateSaleChannel(id, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: POS_SALE_CHANNELS_KEY }),
  });
}

export function useDeleteSaleChannel() {
  const queryClient = useQueryClient();
  return useMutation<void, ApiError, string>({
    mutationFn: (id) => deleteSaleChannel(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: POS_SALE_CHANNELS_KEY }),
  });
}
