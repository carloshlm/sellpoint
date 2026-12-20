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
 * F10-SEC2 lote 6 (r2-4) — `z.iso.date()` y no solo la forma `AAAA-MM-DD`:
 * con la regex, `new Date("2026-13-01")` llegaba a Prisma como fecha inválida
 * (500 y ruido en Sentry) y `new Date("2026-02-31")` se corría al 3 de marzo,
 * así que salían los turnos de otro día sin avisar. Es la misma regla del
 * listado de clientes (`upsert-customer.dto.ts`).
 */
export const listTurnsQuerySchema = z.object({
  date: z.iso.date("reception.invalid_date").optional(),
});

export type CreateTurnDto = z.infer<typeof createTurnSchema>;
export type ListTurnsQuery = z.infer<typeof listTurnsQuerySchema>;
