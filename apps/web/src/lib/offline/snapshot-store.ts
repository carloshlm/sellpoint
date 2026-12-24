import type { PriceSnapshotProduct, PriceSnapshotResponse } from "@sellpoint/shared";

/**
 * F10-OFFLINE-02 — la copia de precios tal como queda guardada en el equipo.
 *
 * Nada de aquí identifica a una persona ni es del negocio más allá de sus
 * precios: `owner` son dos identificadores. Ver el contrato de
 * `price-snapshot.ts` en shared, que es la lista blanca de lo que se guarda.
 */
export interface StoredSnapshot
  extends Pick<PriceSnapshotResponse, "generatedAt" | "taxMode" | "currency"> {
  /** `negocio:usuario` (ver `snapshotOwner`). */
  owner: string;
  /**
   * Cuándo se confirmó con el servidor, en el reloj de ESTE equipo: con ese
   * reloj se mide su edad, y así un equipo con la hora corrida la mide bien.
   */
  syncedAt: number;
  /** Cuándo se bajó entera por última vez, en el reloj de este equipo. */
  fullAt: number;
  /** La zona del negocio, para decir de qué hora son los precios. */
  timezone: string;
  products: PriceSnapshotProduct[];
}

/** Dónde vive la copia. Las pruebas usan un doble en memoria: jsdom no trae IndexedDB. */
export interface SnapshotStore {
  read(owner: string): Promise<StoredSnapshot | null>;
  /** La más reciente, sin saber de quién es: al abrir sin red no hay sesión. */
  readLatest(): Promise<StoredSnapshot | null>;
  /** Guarda la copia y quita cualquier otra: en un equipo solo vive una. */
  replace(snapshot: StoredSnapshot): Promise<void>;
  remove(owner: string): Promise<void>;
  clear(): Promise<void>;
}

const DB_NAME = "sellpoint-offline";
/** Súbela si cambia la forma de `StoredSnapshot`: la copia vieja se tira y se vuelve a bajar. */
const DB_VERSION = 1;
const STORE_NAME = "price-snapshots";

export function indexedDbSnapshotStore(): SnapshotStore {
  let opening: Promise<IDBDatabase> | null = null;

  const open = (): Promise<IDBDatabase> => {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const name of [...db.objectStoreNames]) db.deleteObjectStore(name);
        db.createObjectStore(STORE_NAME, { keyPath: "owner" });
      };
      request.onsuccess = () => {
        const db = request.result;
        // Otra pestaña trae una versión más nueva: si esta no suelta la suya,
        // aquella se queda esperando.
        db.onversionchange = () => {
          db.close();
          opening = null;
        };
        db.onclose = () => {
          opening = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch((error: unknown) => {
      opening = null;
      throw error;
    });
    return opening;
  };

  /**
   * Una operación en su transacción. Se da por hecha al terminar la
   * TRANSACCIÓN y no la petición: sin espacio en disco, `put` contesta bien y
   * lo que falla es el cierre.
   */
  const run = async <T>(
    mode: IDBTransactionMode,
    work: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> => {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      const request = work(tx.objectStore(STORE_NAME));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  };

  return {
    read: async (owner) =>
      (await run<StoredSnapshot | undefined>("readonly", (store) => store.get(owner))) ?? null,
    readLatest: async () => {
      const all = await run<StoredSnapshot[]>("readonly", (store) => store.getAll());
      return all.sort((a, b) => b.syncedAt - a.syncedAt)[0] ?? null;
    },
    replace: async (snapshot) => {
      await run("readwrite", (store) => {
        store.clear();
        return store.put(snapshot);
      });
    },
    remove: async (owner) => {
      await run("readwrite", (store) => store.delete(owner));
    },
    clear: async () => {
      await run("readwrite", (store) => store.clear());
    },
  };
}
