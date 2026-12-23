import { z } from "zod";

export const deviceNameSchema = z.object({ name: z.string().trim().min(1).max(60) });
export type DeviceNameDto = z.infer<typeof deviceNameSchema>;
