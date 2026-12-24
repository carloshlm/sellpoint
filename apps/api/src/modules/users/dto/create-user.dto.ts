import { maxPasskeysSchema } from "@sellpoint/shared";
import { z } from "zod";

// F1-RBAC-03: usuario nace `invited` (mismo estado que el owner en
// register-tenant) — sin password, no puede loguear todavía. El flujo de
// aceptación de invitación (setear password) queda fuera de este batch,
// ver apply-progress. `roleIds` exige al menos un rol: un usuario sin
// ningún rol nace con `permissions: []`, indistinguible del catálogo vacío
// (gate W3 de f1-auth) — mejor no permitir ese estado desde el alta.
export const createUserSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  secondLastName: z.string().trim().min(1).max(100).optional(),
  locale: z.enum(["es", "en"]).optional(),
  roleIds: z.array(z.uuid()).min(1),
  /**
   * F3-HOME-01. A diferencia del ALCANCE (otro recurso, otro `PUT`), el
   * asignado es una COLUMNA: viaja en el mismo `tx.user.create` y no hay
   * escritura parcial posible si algo falla.
   */
  defaultWarehouseId: z.uuid().nullish(),
  /** F10-PASSKEY-03: si no tiene passkey, la registra al entrar. */
  passkeyRequired: z.boolean().optional(),
  /** F10-PASSKEY-05: solo entra desde los equipos autorizados. Desde Pro. */
  trustedDeviceRequired: z.boolean().optional(),
  /** F10-PASSKEY-06: cuántas passkeys puede tener, de 1 a 5. */
  maxPasskeys: maxPasskeysSchema.optional(),
});

export type CreateUserDto = z.infer<typeof createUserSchema>;
