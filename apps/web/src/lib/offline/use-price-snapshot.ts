import { useEffect, useState } from "react";
import { useAuthStore } from "@/stores/auth.store";
import { readPriceSnapshot, syncPriceSnapshot, usePriceSnapshotState } from "./price-snapshot";
import type { StoredSnapshot } from "./snapshot-store";

/** Al abrir la consulta se pide lo último, salvo que se acabe de pedir. */
const REFRESH_ON_OPEN_MS = 60_000;

/**
 * F10-OFFLINE-03 — la copia que esta pantalla puede enseñar. `undefined` es que
 * todavía se está leyendo; `null`, que no hay.
 *
 * Se vuelve a leer cuando cambia (`version`) y al volver a la pestaña: otra
 * pestaña pudo ponerla al día, o borrarla al cerrar la sesión.
 */
export function usePriceSnapshot(): StoredSnapshot | null | undefined {
  const version = usePriceSnapshotState((s) => s.version);
  const userId = useAuthStore((s) => s.user?.id);
  const [snapshot, setSnapshot] = useState<StoredSnapshot | null>();

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` y `userId` no se usan, avisan que hay que releer
  useEffect(() => {
    let alive = true;
    const read = () => {
      void readPriceSnapshot().then((next) => {
        if (alive) setSnapshot(next);
      });
    };
    const readIfVisible = () => {
      if (document.visibilityState === "visible") read();
    };
    read();
    document.addEventListener("visibilitychange", readIfVisible);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", readIfVisible);
    };
  }, [version, userId]);

  useEffect(() => {
    if (userId !== undefined) void syncPriceSnapshot(REFRESH_ON_OPEN_MS);
  }, [userId]);

  return snapshot;
}
