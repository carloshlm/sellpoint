import { hasValidMoneyScale, MONEY_MAX } from "@sellpoint/shared";
import { z } from "zod";
import { idField } from "../../../common/http/id-field";
import { CASH_MOVEMENT_TEXT_MAX } from "../../pos/dto/cash-movement.dto";

/** El largo de la nota: es la descripción del gasto, que es VARCHAR(300). */
export const CASHBOX_PAYMENT_NOTE_MAX = 300;

const IMPORTE_INVALIDO = { message: "expenses.invalid_amount" } as const;

/**
 * F10-CASHREASON-04 — pagar desde la caja: una categoría de gasto marcada, el
 * importe que sale del cajón y una nota opcional (si no viene, la descripción
 * del gasto es el nombre de la categoría). `code` es el código de
 * autorización del negocio, con el mismo nombre y las mismas reglas que en
 * `POST /pos/session/movements`: si hace falta, y su forma, los revisa el
 * service, que sabe si el negocio lo tiene.
 *
 * Sin impuesto, sin fecha, sin método y sin sucursal: el gasto es el efectivo
 * que salió hoy del turno del cajero, y todo eso sale del turno.
 */
export const createCashboxPaymentSchema = z
  .object({
    categoryId: idField(),
    amount: z
      .number(IMPORTE_INVALIDO)
      .positive(IMPORTE_INVALIDO)
      .max(MONEY_MAX, IMPORTE_INVALIDO)
      .refine(hasValidMoneyScale, IMPORTE_INVALIDO),
    note: z
      .string()
      .trim()
      .max(CASHBOX_PAYMENT_NOTE_MAX, { message: "expenses.cashbox_note_too_long" })
      .nullish(),
    code: z.string().max(32).nullish(),
  })
  .strict();

export type CreateCashboxPaymentDto = z.infer<typeof createCashboxPaymentSchema>;

const IMPORTE_DE_ENTRADA_INVALIDO = { message: "pos.cash_movement_amount_invalid" } as const;

/**
 * F10-CASHREASON-05 — una entrada al cajón con motivo del catálogo: una
 * categoría de entrada de efectivo, el importe y una nota opcional (la pide el
 * service solo con el «Otro» sembrado, F10-CASHCAT-01). Es un movimiento de
 * efectivo del POS, así que el importe y la nota responden con sus mensajes
 * de siempre. No pide código: ninguna entrada lo pide.
 */
export const createCashboxEntrySchema = z
  .object({
    categoryId: idField(),
    amount: z
      .number(IMPORTE_DE_ENTRADA_INVALIDO)
      .positive(IMPORTE_DE_ENTRADA_INVALIDO)
      .max(MONEY_MAX, IMPORTE_DE_ENTRADA_INVALIDO)
      .refine(hasValidMoneyScale, IMPORTE_DE_ENTRADA_INVALIDO),
    note: z
      .string()
      .trim()
      .max(CASH_MOVEMENT_TEXT_MAX, { message: "pos.cash_movement_note_too_long" })
      .nullish(),
  })
  .strict();

export type CreateCashboxEntryDto = z.infer<typeof createCashboxEntrySchema>;

/**
 * F10-CASHCAT-01 — un retiro del cajón con motivo del catálogo (un traslado):
 * lo mismo que la entrada, más `code`, el código de autorización del negocio
 * con el mismo nombre y las mismas reglas que en `POST /pos/session/movements`
 * (si hace falta, y su forma, los revisa el service).
 */
export const createCashboxWithdrawalSchema = createCashboxEntrySchema
  .extend({ code: z.string().max(32).nullish() })
  .strict();

export type CreateCashboxWithdrawalDto = z.infer<typeof createCashboxWithdrawalSchema>;

/** El largo del motivo con que el cajero anula su pago. */
export const CASHBOX_CANCEL_REASON_MAX = 300;

/**
 * F10-CASHREASON-06 — el cajero anula su pago: con un motivo de 3 a 300
 * caracteres, recortado. No pide código: anular devuelve el dinero al
 * esperado.
 */
export const cancelCashboxPaymentSchema = z
  .object({
    reason: z
      .string({ message: "expenses.cancel_reason_required" })
      .trim()
      .min(3, { message: "expenses.cancel_reason_required" })
      .max(CASHBOX_CANCEL_REASON_MAX, { message: "expenses.cashbox_cancel_reason_too_long" }),
  })
  .strict();

export type CancelCashboxPaymentDto = z.infer<typeof cancelCashboxPaymentSchema>;

/**
 * La cabecera `Idempotency-Key`: un uuid que el diálogo genera al abrirse.
 * Es obligatoria: sin ella, un doble clic gastaría dos folios y restaría dos
 * veces del cajón.
 */
export const cashboxIdempotencyKeySchema = z.uuid({
  message: "expenses.cashbox_idempotency_key_invalid",
});
