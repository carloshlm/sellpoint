import { z } from "zod";

/**
 * F10-OFFLINE-01 — `since` es el `generatedAt` de la copia que ya tiene el
 * equipo: con él viaja solo lo que cambió. Sin él, el catálogo entero.
 */
export const priceSnapshotQuerySchema = z.object({
  since: z.iso.datetime({ offset: true }).optional(),
});

export type PriceSnapshotQuery = z.infer<typeof priceSnapshotQuerySchema>;
