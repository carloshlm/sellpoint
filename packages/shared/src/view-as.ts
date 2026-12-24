import { z } from "zod";
import type { ModuleKey } from "./modules";

/**
 * «Ver como este usuario» (Carlos, 2026-12-20): el operador del backoffice abre
 * la aplicación tal como la ve una persona de un negocio, en solo lectura y sin
 * pedirle su contraseña.
 */

/** La vista dura esto y se cierra sola: no se renueva. */
export const VIEW_AS_TTL_MIN = 30;

/**
 * Los módulos que SellPointy no abre en el negocio de un cliente: ni en la vista
 * ni con un usuario marcado como soporte. El expediente clínico queda fuera porque
 * los términos del Consultorio (A9) dicen que nuestro personal no lo consulta.
 */
export const SUPPORT_BLOCKED_MODULES: readonly ModuleKey[] = ["medical_clinic"];

/** Entrar a la cuenta de alguien exige decir por qué: el motivo va a la bitácora. */
export const viewAsSchema = z.object({
  reason: z.string().trim().min(5).max(300),
});
export type ViewAsInput = z.infer<typeof viewAsSchema>;
