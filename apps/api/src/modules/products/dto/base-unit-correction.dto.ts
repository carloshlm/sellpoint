import { z } from "zod";

/**
 * F10-UNITFIX — la unidad a la que se corrige la unidad base. Sirve igual
 * para la vista previa (`?baseUnit=`) y para la corrección (cuerpo): que la
 * unidad exista lo revisa `assertKnownUnit`, con su propio mensaje.
 */
export const baseUnitCorrectionSchema = z.object({
  baseUnit: z.string().trim().min(1).max(32),
});

export type BaseUnitCorrectionDto = z.infer<typeof baseUnitCorrectionSchema>;
