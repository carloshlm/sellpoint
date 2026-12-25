/** Donde `lazyRouteComponent` (TanStack Router) anota cada recarga que ya hizo. */
const ROUTER_RELOAD_PREFIX = "tanstack_router_reload:";
const BUILD_KEY = "sellpoint.build";

/**
 * F10-SCREENERR — una recarga automática por VERSIÓN, no por pestaña.
 *
 * Cuando falta un archivo tras una actualización, el enrutador recarga una vez
 * y lo anota con el mensaje del navegador, para no recargar sin fin. Chrome
 * incluye el archivo en el mensaje y cada actualización cuenta aparte; Safari
 * dice siempre lo mismo («Importing a module script failed.»), así que con la
 * app instalada en un iPad la segunda actualización ya no recargaba.
 *
 * Al arrancar una versión distinta se borran esas notas. Con la misma versión
 * se quedan: si el archivo falta de verdad, sale la pantalla de error.
 */
export function allowReloadForBuild(build: string): void {
  try {
    if (sessionStorage.getItem(BUILD_KEY) === build) {
      return;
    }
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(ROUTER_RELOAD_PREFIX)) {
        sessionStorage.removeItem(key);
      }
    }
    sessionStorage.setItem(BUILD_KEY, build);
  } catch {
    // Sin almacenamiento (modo privado estricto) la app arranca igual.
  }
}
