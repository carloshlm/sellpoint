import { api } from "@/lib/api";
import type { CashMovement } from "@/lib/pos/api";

/**
 * F10-CASHREASON-08 — lo que la caja usa del catálogo de Gastos: pagar con el
 * efectivo del turno y registrar una entrada con un motivo del negocio. Todo
 * entra por `/expenses/cashbox/*` (Gastos usa al punto de venta, nunca al
 * revés), con el módulo de Gastos y el permiso de vender: sin el módulo el API
 * responde 402, así que la pantalla ni pregunta.
 */

/** Una categoría como la ve el cajero: sin estado ni orden, ya filtrada por el API. */
export interface CashboxCategory {
  id: string;
  code: string;
  name: string;
}

/**
 * `payments`: las de gasto activas que el dueño marcó «Se puede pagar desde
 * la caja». `entries`: las de entrada activas. Las dos en el orden del
 * catálogo.
 */
export interface CashboxCategories {
  payments: CashboxCategory[];
  entries: CashboxCategory[];
}

/**
 * Un pago desde la caja: un GASTO pagado en efectivo del cajón del turno, no
 * un movimiento. `amount` es lo que salió del cajón (el total del gasto, sin
 * impuesto aparte) y `description`, la nota o, sin ella, el nombre de la
 * categoría. `cancelable` lo calcula el API: el pago es de quien pregunta y su
 * turno sigue abierto.
 */
export interface CashboxPayment {
  id: string;
  folio: string;
  amount: string;
  description: string;
  category: { id: string; name: string };
  createdAt: string;
  createdBy: { id: string; name: string };
  status: "active" | "canceled";
  cancelable: boolean;
}

/** `code`: el código de autorización del negocio, como en un retiro; solo si se pidió. */
export interface CreateCashboxPaymentInput {
  categoryId: string;
  amount: number;
  note?: string;
  code?: string;
}

/** Una entrada no pide código, como cualquier entrada. */
export interface CreateCashboxEntryInput {
  categoryId: string;
  amount: number;
  note?: string;
}

export async function listCashboxCategories(): Promise<CashboxCategories> {
  const { data } = await api.get<CashboxCategories>("/expenses/cashbox/categories");
  return data;
}

/**
 * Pagar desde la caja. `idempotencyKey` la genera el diálogo al abrirse, no
 * el clic: si la petición se repite (un reintento de la red), el API devuelve
 * el MISMO gasto en lugar de restar dos veces del cajón.
 */
export async function createCashboxPayment(
  input: CreateCashboxPaymentInput,
  idempotencyKey: string,
): Promise<CashboxPayment> {
  const { data } = await api.post<CashboxPayment>("/expenses/cashbox", input, {
    headers: { "Idempotency-Key": idempotencyKey },
  });
  return data;
}

/** La entrada del catálogo: un movimiento de entrada con su categoría. */
export async function createCashboxEntry(input: CreateCashboxEntryInput): Promise<CashMovement> {
  const { data } = await api.post<CashMovement>("/expenses/cashbox/entries", input);
  return data;
}

/**
 * El cajero anula SU pago mientras su turno sigue abierto. No pide código:
 * anular devuelve el dinero al efectivo esperado.
 */
export async function cancelCashboxPayment(id: string, reason: string): Promise<CashboxPayment> {
  const { data } = await api.post<CashboxPayment>(`/expenses/cashbox/${id}/cancel`, { reason });
  return data;
}
