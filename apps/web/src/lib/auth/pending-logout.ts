import { isViewAsTab } from "@/lib/auth/view-as";

/**
 * F10-OFFLINE — alguien cerró su sesión y el servidor no se enteró, porque no
 * había red. La cookie que mantiene la sesión solo la puede borrar el servidor:
 * sin esta nota, la siguiente persona que abriera la app con red entraría a la
 * cuenta que se «cerró».
 *
 * La pestaña de «Ver como» no participa: ahí no hay sesión propia que cerrar, y
 * la cookie es la del operador.
 */
const STORAGE_KEY = "sellpoint.pendingLogout";

export function markPendingLogout(): void {
  if (isViewAsTab()) return;
  try {
    localStorage.setItem(STORAGE_KEY, "1");
  } catch {
    // Sin almacenamiento no hay cómo recordarlo; en esta pestaña se sale igual.
  }
}

export function clearPendingLogout(): void {
  if (isViewAsTab()) return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Sin almacenamiento nunca se guardó.
  }
}

export function hasPendingLogout(): boolean {
  if (isViewAsTab()) return false;
  try {
    return localStorage.getItem(STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}
