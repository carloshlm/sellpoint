import { z } from "zod";

/**
 * Lo más que puede tener una persona, y lo que tiene si nadie eligió otro número
 * (Carlos, 2026-12-24): celular, computadora, tableta y una llave de repuesto.
 * El administrador elige de 1 a 5 por usuario (`users.max_passkeys`).
 */
export const MAX_PASSKEYS_PER_USER = 5;

export const maxPasskeysSchema = z.number().int().min(1).max(MAX_PASSKEYS_PER_USER);

/** Quitarle el segundo paso a alguien exige decir por qué: el motivo va a la bitácora. */
export const passkeyRescueSchema = z.object({
  reason: z.string().trim().min(5).max(300),
});
export type PasskeyRescueInput = z.infer<typeof passkeyRescueSchema>;
