import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiError } from "@/lib/api";
import type { CashMovement } from "@/lib/pos/api";
import { refreshCashDrawer } from "@/lib/pos/hooks";
import { SHIFTS_REPORT_KEY } from "@/lib/reports/hooks";
import {
  type CashboxCategories,
  type CashboxPayment,
  type CreateCashboxEntryInput,
  type CreateCashboxPaymentInput,
  type CreateCashboxWithdrawalInput,
  cancelCashboxPayment,
  createCashboxEntry,
  createCashboxPayment,
  createCashboxWithdrawal,
  listCashboxCategories,
} from "./cashbox-api";
import { EXPENSES_QUERY_KEY, EXPENSES_SUMMARY_KEY } from "./hooks";

export const CASHBOX_CATEGORIES_KEY = ["expenses", "cashbox", "categories"] as const;

/**
 * F10-CASHREASON-08 — las categorías que el cajero puede usar. `enabled` es
 * el módulo de Gastos: sin él no hay llamada (el API respondería 402) y el
 * diálogo de efectivo queda como antes.
 */
export function useCashboxCategories(enabled: boolean) {
  return useQuery<CashboxCategories, ApiError>({
    queryKey: CASHBOX_CATEGORIES_KEY,
    queryFn: listCashboxCategories,
    enabled,
  });
}

/**
 * Un pago es un gasto que sale del cajón: cambia el esperado del turno (el
 * arqueo y la lista del diálogo), el listado y el resumen de Gastos, y el
 * reporte de cierres.
 */
function refrescarPago(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: EXPENSES_QUERY_KEY });
  void queryClient.invalidateQueries({ queryKey: EXPENSES_SUMMARY_KEY });
  void queryClient.invalidateQueries({ queryKey: SHIFTS_REPORT_KEY });
  return refreshCashDrawer(queryClient);
}

export function useCreateCashboxPayment() {
  const queryClient = useQueryClient();
  return useMutation<
    CashboxPayment,
    ApiError,
    { input: CreateCashboxPaymentInput; idempotencyKey: string }
  >({
    mutationFn: ({ input, idempotencyKey }) => createCashboxPayment(input, idempotencyKey),
    onSuccess: () => refrescarPago(queryClient),
  });
}

/** Un movimiento del catálogo no toca Gastos: solo el cajón y el reporte de cierres. */
function refrescarMovimiento(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: SHIFTS_REPORT_KEY });
  return refreshCashDrawer(queryClient);
}

/** Una entrada es un movimiento: no toca Gastos, solo el cajón y el reporte de cierres. */
export function useCreateCashboxEntry() {
  const queryClient = useQueryClient();
  return useMutation<CashMovement, ApiError, CreateCashboxEntryInput>({
    mutationFn: (input) => createCashboxEntry(input),
    onSuccess: () => refrescarMovimiento(queryClient),
  });
}

/** F10-CASHCAT — un traslado del catálogo también es un movimiento, no un gasto. */
export function useCreateCashboxWithdrawal() {
  const queryClient = useQueryClient();
  return useMutation<CashMovement, ApiError, CreateCashboxWithdrawalInput>({
    mutationFn: (input) => createCashboxWithdrawal(input),
    onSuccess: () => refrescarMovimiento(queryClient),
  });
}

export function useCancelCashboxPayment() {
  const queryClient = useQueryClient();
  return useMutation<CashboxPayment, ApiError, { id: string; reason: string }>({
    mutationFn: ({ id, reason }) => cancelCashboxPayment(id, reason),
    onSuccess: () => refrescarPago(queryClient),
  });
}
