import { isRealCalendarDate } from "@sellpoint/shared";
import { z } from "zod";

/**
 * F9-RECEP-05 — los cuerpos de los turnos. Generar un turno no exige cliente:
 * el «turno suelto» del botón de arriba es tan válido como el que sale del
 * registro. El filtro de fecha es un DÍA del calendario del negocio.
 */
export const createTurnSchema = z.object({
  customerId: z.uuid().optional(),
});

/**
 * F10-SEC2 lote 6 (r2-4) — la forma `AAAA-MM-DD` no alcanza: con solo la
 * regex, `new Date("2026-13-01")` llegaba a Prisma como fecha inválida (500 y
 * ruido en Sentry) y `new Date("2026-02-31")` se corría al 3 de marzo, así que
 * salían los turnos de otro día sin avisar. Un día que no existe responde
 * `reception.invalid_date` (la misma regla, `isRealCalendarDate`, que la fecha
 * de nacimiento de `upsert-customer.dto.ts`). Una fecha mal ESCRITA conserva la
 * clave de siempre, `reception.invalid_query`: eso no se pidió cambiar.
 */
const FORMA_DE_DIA = /^\d{4}-\d{2}-\d{2}$/;

export const listTurnsQuerySchema = z.object({
  date: z
    .string()
    .regex(FORMA_DE_DIA, "reception.invalid_query")
    // Zod 4 corre el refine aunque la regex ya haya fallado: si la forma está
    // mal, el aviso es solo el de la regex.
    .refine((valor) => !FORMA_DE_DIA.test(valor) || isRealCalendarDate(valor), {
      message: "reception.invalid_date",
    })
    .optional(),
});

export type CreateTurnDto = z.infer<typeof createTurnSchema>;
export type ListTurnsQuery = z.infer<typeof listTurnsQuerySchema>;
