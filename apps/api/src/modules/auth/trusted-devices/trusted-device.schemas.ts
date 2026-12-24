import { z } from "zod";

const name = z.string().trim().min(1).max(60);

/** F10-PASSKEY-07: quién puede entrar desde el equipo. `null` = todos. */
const userIds = z.array(z.uuid()).min(1).max(500).nullable();

export const authorizeDeviceSchema = z.object({ name, userIds: userIds.default(null) });
export type AuthorizeDeviceDto = z.infer<typeof authorizeDeviceSchema>;

/** Lo que no viaja se queda como estaba. */
export const updateDeviceSchema = z
  .object({ name: name.optional(), userIds: userIds.optional() })
  .refine((change) => change.name !== undefined || change.userIds !== undefined);
export type UpdateDeviceDto = z.infer<typeof updateDeviceSchema>;
