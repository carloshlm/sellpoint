import { z } from "zod";
import { idField } from "../../../common/http/id-field";

/** Las fechas son días del negocio, los dos incluidos. Sin ellas, todo el historial. */
export const signInsQuerySchema = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  userId: idField().optional(),
  result: z.enum(["entered", "refused"]).optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(20),
});

export type SignInsQueryDto = z.infer<typeof signInsQuerySchema>;
