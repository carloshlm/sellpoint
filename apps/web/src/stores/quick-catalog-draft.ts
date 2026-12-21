import { tabStorage } from "@/lib/auth/view-as";

/**
 * F10-SEC2-24 — la llave del borrador de la carga rápida y cómo se borra SIN
 * cargar su pantalla.
 *
 * El store (`quick-catalog.store.ts`) viaja en el chunk diferido de
 * `/catalog/products/quick`: si en esta carga de página nadie abrió esa
 * pantalla, su suscripción a la sesión no existe y el borrador seguiría en
 * `localStorage` después de cerrar sesión. Por eso la purga del disco vive
 * aquí, en un módulo ligero que importan la vigilancia de sesión
 * (`lib/query-client.ts`) y el arranque (`lib/auth/session-bootstrap.ts`),
 * que cargan siempre.
 */
export const QUICK_CATALOG_STORAGE_KEY = "sellpoint.quickCatalog";

export function purgeQuickCatalogDraft(): void {
  try {
    tabStorage().removeItem(QUICK_CATALOG_STORAGE_KEY);
  } catch {
    // Sin almacenamiento (modo privado estricto): no hay nada guardado que borrar.
  }
}
