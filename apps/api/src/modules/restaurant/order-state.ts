import type { RestaurantCheckStatus, RestaurantLineState } from "@sellpoint/shared";
import type { QuoteStatus } from "../../generated/prisma/client";

/**
 * F9-RESTO-09 — los estados de cobro, DERIVADOS de la cotización (ley 28,
 * invariante 6): ninguna tabla del módulo guarda si algo se cobró, así que no
 * hay dos verdades que sincronizar.
 *
 * La regla es la misma que filtra el SQL del estimado y de lo comprometido
 * (`q.status IS DISTINCT FROM 'loaded'`): un renglón está COBRADO cuando la
 * cotización de su cuenta a pagar ya se cargó en una venta, y nada más.
 */
export interface CobroDeRenglon {
  voidedAt: Date | null;
  check: { canceledAt: Date | null; quote: { status: QuoteStatus } } | null;
}

/**
 * Anulado, cobrado, por cobrar en una cuenta a pagar viva, o pendiente (sin
 * cuenta a pagar, o con una cancelada: rehacer la división lo devuelve aquí).
 */
export function lineState(line: CobroDeRenglon): RestaurantLineState {
  if (line.voidedAt !== null) return "voided";
  if (line.check === null) return "pending";
  if (line.check.quote.status === "loaded") return "charged";
  if (line.check.canceledAt === null && line.check.quote.status === "open") return "billing";
  return "pending";
}

/** `open` → pendiente, `loaded` → cobrada, `canceled` (o la cuenta a pagar cancelada) → cancelada. */
export function checkStatus(check: {
  canceledAt: Date | null;
  quote: { status: QuoteStatus };
}): RestaurantCheckStatus {
  if (check.quote.status === "loaded") return "charged";
  if (check.canceledAt !== null || check.quote.status === "canceled") return "canceled";
  return "pending";
}
