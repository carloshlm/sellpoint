import type { AnyRouter } from "@tanstack/react-router";

/**
 * F10-OFFLINE-04 — deja en el equipo los archivos con los que la app abre sin
 * red.
 *
 * `/price-check` no está aquí a propósito: va dentro del archivo de entrada
 * (`codeSplitGroupings: []` en su ruta), así que abre siempre que abra la app.
 */

/**
 * Por dónde se entra: la app instalada abre en `/`, que lleva al panel, y la
 * caja se recarga en la suya. Ahí sale el aviso con «Consultar precios».
 */
export const OFFLINE_DOORS = ["/dashboard", "/pos"] as const;

/** Lo que ya pasó por el worker de ahora. */
const cached = new Set<string>();

/**
 * Llámala solo si el servidor acaba de contestar. Un archivo que falla al
 * precargarse deja su ruta marcada: TanStack Router recarga la página entera
 * al entrar a ella, y sin red esa recarga pierde la sesión.
 */
export async function warmShell(
  router: Pick<AnyRouter, "loadRouteChunk" | "routesByPath">,
): Promise<void> {
  await Promise.all(OFFLINE_DOORS.map((path) => router.loadRouteChunk(router.routesByPath[path])));
  await cacheLoadedAssets();
}

/**
 * El worker solo guarda lo que ve pasar, y en la primera visita la página carga
 * antes que él. Se vuelven a pedir los archivos que ya cargaron —salen de la
 * caché del navegador— para que pasen por él.
 */
export async function cacheLoadedAssets(): Promise<void> {
  if (!navigator.serviceWorker?.controller) return;
  const assets = `${window.location.origin}/assets/`;
  const pending = performance
    .getEntriesByType("resource")
    .map((entry) => entry.name)
    .filter((url) => url.startsWith(assets) && !cached.has(url));

  await Promise.all(
    [...new Set(pending)].map(async (url) => {
      cached.add(url);
      try {
        await fetch(url);
      } catch {
        cached.delete(url);
      }
    }),
  );
}

/** Otro worker tomó la página: su caché empieza vacía. */
export function forgetCachedAssets(): void {
  cached.clear();
}
