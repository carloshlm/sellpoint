const HOUR_MS = 60 * 60_000;

/** Desde aquí la fecha de los precios se dice en rojo. */
export const SNAPSHOT_OLD_MS = 24 * HOUR_MS;
/** Desde aquí ya no se enseñan precios: solo nombre y ubicación. */
export const SNAPSHOT_EXPIRED_MS = 7 * 24 * HOUR_MS;

export type SnapshotAge = "fresh" | "old" | "expired";

/**
 * F10-OFFLINE-03 — qué tan vieja es la copia, con los plazos de Carlos
 * (2026-12-24). La distancia va sin signo: si alguien atrasó el reloj del
 * equipo, una copia «del futuro» tampoco se puede dar por reciente.
 */
export function snapshotAge(syncedAt: number, now: number): SnapshotAge {
  const age = Math.abs(now - syncedAt);
  if (age >= SNAPSHOT_EXPIRED_MS) return "expired";
  return age >= SNAPSHOT_OLD_MS ? "old" : "fresh";
}
