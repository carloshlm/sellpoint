import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { hasPermission } from "@/lib/auth/permissions";
import { useAuthStore } from "@/stores/auth.store";
import { snapshotOwner, syncPriceSnapshot, usePriceSnapshotState } from "./price-snapshot";
import { cacheLoadedAssets, forgetCachedAssets, warmShell } from "./warm-shell";

const MINUTE_MS = 60_000;
/** Cada cuánto se pide lo que cambió, con la app abierta. */
const SYNC_EVERY_MS = 15 * MINUTE_MS;
/** Al entrar, al volver la red o a la pestaña: si la copia es más joven, no se pide. */
const RECENT_MS = 5 * MINUTE_MS;

/**
 * F10-OFFLINE-02 — mantiene al día la copia de precios mientras haya sesión.
 * Vive en la raíz: la caja, el panel y cualquier pantalla la actualizan.
 *
 * Solo con la pestaña a la vista: una olvidada en segundo plano no tiene por
 * qué pedir el catálogo cada quince minutos.
 */
export function usePriceSnapshotSync(): void {
  const router = useRouter();
  const owner = useAuthStore((s) => (s.accessToken && s.user ? snapshotOwner(s.user) : null));
  const sells = useAuthStore((s) => s.user !== null && hasPermission(s.user, "pos:sell"));

  useEffect(() => {
    if (owner === null) return;
    if (!sells) {
      // Le quitaron el permiso: esto borra la copia que tuviera.
      void syncPriceSnapshot();
      return;
    }

    let alive = true;
    const sync = async (minAgeMs: number) => {
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      // Si el servidor no contestaba, se pregunta sin esperar: la pantalla dice
      // «Sin conexión» hasta que conteste.
      const { reachable } = usePriceSnapshotState.getState();
      const saved = await syncPriceSnapshot(reachable ? minAgeMs : 0);
      if (alive && saved && usePriceSnapshotState.getState().reachable) {
        await warmShell(router);
      }
    };
    const syncIfOld = () => void sync(RECENT_MS);

    syncIfOld();
    // Se revisa cada minuto y se pide cada quince: el navegador atrasa los
    // relojes de una pestaña escondida, y así no se le va la vuelta entera.
    const timer = window.setInterval(() => void sync(SYNC_EVERY_MS), MINUTE_MS);
    window.addEventListener("online", syncIfOld);
    document.addEventListener("visibilitychange", syncIfOld);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener("online", syncIfOld);
      document.removeEventListener("visibilitychange", syncIfOld);
    };
  }, [owner, sells, router]);

  // El worker llega después que la página en la primera visita, y cambia con
  // cada versión de `sw.js`.
  useEffect(() => {
    const worker = navigator.serviceWorker;
    if (!worker?.addEventListener) return;
    const onNewWorker = () => {
      forgetCachedAssets();
      void cacheLoadedAssets();
    };
    worker.addEventListener("controllerchange", onNewWorker);
    return () => worker.removeEventListener("controllerchange", onNewWorker);
  }, []);
}
