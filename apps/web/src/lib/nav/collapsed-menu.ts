/**
 * F10-MENU — si el menú se quedó contraído a íconos, por COMPUTADORA: depende
 * del tamaño de esa pantalla y no de la persona. Mismo criterio que el ancho
 * del ticket (`lib/ticket-width.ts`).
 *
 * En ventana privada o con el almacenamiento bloqueado, leer o escribir
 * revienta: el menú se ve completo y nada se rompe.
 */
const STORAGE_KEY = "sellpoint.menuCollapsed";

export function isMenuCollapsed(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberMenuCollapsed(collapsed: boolean): void {
  try {
    if (collapsed) localStorage.setItem(STORAGE_KEY, "1");
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Sin almacenamiento, la elección dura lo que dure esta pantalla.
  }
}
