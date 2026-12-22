import { z } from "zod";

/** Cuántas passkeys caben por persona: varias por equipo, sin crecer sin fin. */
export const MAX_PASSKEYS_PER_USER = 10;

/** Quitarle el segundo paso a alguien exige decir por qué: el motivo va a la bitácora. */
export const passkeyRescueSchema = z.object({
  reason: z.string().trim().min(5).max(300),
});
export type PasskeyRescueInput = z.infer<typeof passkeyRescueSchema>;
