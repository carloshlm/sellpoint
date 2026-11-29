import { hasValidMoneyScale, MONEY_MAX } from "@sellpoint/shared";
import { z } from "zod";
import { idField } from "../../../common/http/id-field";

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
    code: z.string().nullish(),
  })
  .strict();

export type CreateCashboxPaymentDto = z.infer<typeof createCashboxPaymentSchema>;

/**
 * La cabecera `Idempotency-Key`: un uuid que el diálogo genera al abrirse.
 * Es obligatoria: sin ella, un doble clic gastaría dos folios y restaría dos
 * veces del cajón.
 */
export const cashboxIdempotencyKeySchema = z.uuid({
  message: "expenses.cashbox_idempotency_key_invalid",
});
