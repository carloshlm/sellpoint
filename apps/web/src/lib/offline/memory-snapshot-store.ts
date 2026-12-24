import type { SnapshotStore, StoredSnapshot } from "./snapshot-store";

/**
 * Solo para pruebas: la misma interfaz que IndexedDB, en memoria. Clona al
 * guardar y al leer, como IndexedDB: así una prueba no pasa por compartir el
 * mismo objeto.
 */
export function memorySnapshotStore(): SnapshotStore & { owners: () => string[] } {
  const rows = new Map<string, StoredSnapshot>();
  const copy = (row: StoredSnapshot | undefined) =>
    row === undefined ? null : structuredClone(row);
  return {
    owners: () => [...rows.keys()],
    read: async (owner) => copy(rows.get(owner)),
    readLatest: async () => copy([...rows.values()].sort((a, b) => b.syncedAt - a.syncedAt)[0]),
    replace: async (snapshot) => {
      rows.clear();
      rows.set(snapshot.owner, structuredClone(snapshot));
    },
    remove: async (owner) => {
      rows.delete(owner);
    },
    clear: async () => {
      rows.clear();
    },
  };
}
