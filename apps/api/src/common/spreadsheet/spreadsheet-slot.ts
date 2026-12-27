import { ServiceUnavailableException } from "@nestjs/common";
import { FifoSlot } from "../concurrency/fifo-slot";

/**
 * F10-SEC2-26 (S4-14) — una sola hoja de cálculo pesada a la vez por proceso.
 *
 * El API es un solo proceso de Node. Armar un xlsx de 10,000 renglones o leer
 * uno de 25,000 ocupa el procesador y la memoria durante uno o dos segundos;
 * varios a la vez dejaban a las cajas esperando turno detrás de todos ellos.
 * Con este lugar único, las hojas de cálculo pasan de una en una y las cajas
 * se atienden entre renglón y renglón de la que está en curso.
 *
 * Lo usan `parseSpreadsheet` (toda importación) y `serializeSpreadsheet` (toda
 * exportación: las de `exportWithLimit` y también las plantillas que salen con
 * el catálogo entero, como la de productos o la del conteo). Solo cubre el
 * armado o la lectura del archivo, nunca las consultas a la base: el lugar se
 * ocupa el menor tiempo posible.
 *
 * ── Por qué 5 segundos de espera ────────────────────────────────────────
 *
 * El navegador abandona una petición a los 10 s (`timeout` de `apps/web`
 * `lib/api.ts`). Una exportación de 10,000 renglones tarda alrededor de 1.5 s
 * en el servidor de producción (3,301 ventas, medio segundo), así que en 5 s
 * pasan dos o tres que estaban antes en la fila, y a la que esperaba todavía
 * le quedan otros 5 s para su propio archivo y sus consultas. Esperar más
 * sería trabajar para nadie: el navegador ya se habría ido.
 */
export const SPREADSHEET_SLOT_WAIT_MS = 5_000;

/** Los segundos para reintentar tras el 503: lo mismo que se esperó en la fila. */
export const SPREADSHEET_RETRY_AFTER_SECONDS = 5;

/**
 * La fila no avanzó a tiempo: 503 con su mensaje traducido. `retryAfterSeconds`
 * es el valor del encabezado `Retry-After` de la respuesta.
 */
export class SpreadsheetBusyException extends ServiceUnavailableException {
  readonly retryAfterSeconds = SPREADSHEET_RETRY_AFTER_SECONDS;

  constructor() {
    super({ message: "common.spreadsheet_busy" });
  }
}

/** El lugar de TODO el proceso: importaciones y exportaciones comparten la misma fila. */
const heavySpreadsheetSlot = new FifoSlot();

/**
 * Corre `task` cuando le toque su turno. Si en `SPREADSHEET_SLOT_WAIT_MS` no le
 * tocó, lanza `SpreadsheetBusyException` (503) sin correrla.
 *
 * No es reentrante: una operación que ya tiene el lugar no debe volver a
 * pedirlo (se esperaría a sí misma hasta agotarse).
 */
export function withSpreadsheetSlot<T>(task: () => Promise<T>): Promise<T> {
  return heavySpreadsheetSlot.run(task, {
    waitMs: SPREADSHEET_SLOT_WAIT_MS,
    onTimeout: () => new SpreadsheetBusyException(),
  });
}
