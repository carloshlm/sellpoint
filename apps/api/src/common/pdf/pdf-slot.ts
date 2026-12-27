import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { ServiceUnavailableException } from "@nestjs/common";
import { FifoSlot } from "../concurrency/fifo-slot";

/**
 * F10-SEC2-30 — un solo PDF de hoja carta a la vez por proceso.
 *
 * pdfmake acomoda la hoja sin soltar el procesador: una orden de 500 renglones
 * lo ocupa alrededor de 0.3 s, y varias seguidas dejaban a las cajas
 * esperando. Con este lugar pasan de una en una, y antes de cada una el API
 * atiende lo que esté pendiente.
 *
 * El ticket de la venta y el del turno de Recepción NO pasan por aquí: son
 * cortos y salen mientras el cliente espera, así que no deben formarse detrás
 * de una orden larga.
 *
 * Es una fila aparte de la de las hojas de cálculo: una exportación de 10,000
 * renglones no tiene por qué detener la impresión de una compra.
 */
const pdfSlot = new FifoSlot();

/** Igual que las hojas de cálculo: el navegador abandona la petición a los 10 s. */
export const PDF_SLOT_WAIT_MS = 5_000;

/** Los segundos para reintentar tras el 503. */
export const PDF_RETRY_AFTER_SECONDS = 5;

/** La fila no avanzó a tiempo: 503 con su mensaje y el encabezado `Retry-After`. */
export class PdfBusyException extends ServiceUnavailableException {
  readonly retryAfterSeconds = PDF_RETRY_AFTER_SECONDS;

  constructor() {
    super({ message: "common.pdf_busy" });
  }
}

/** Corre `task` cuando le toque; si no le tocó a tiempo, `PdfBusyException`. */
export function withPdfSlot<T>(task: () => Promise<T>): Promise<T> {
  return pdfSlot.run(
    async () => {
      await yieldToEventLoop();
      return task();
    },
    { waitMs: PDF_SLOT_WAIT_MS, onTimeout: () => new PdfBusyException() },
  );
}
