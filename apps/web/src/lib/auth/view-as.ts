import { useAuthStore } from "@/stores/auth.store";

/**
 * «Ver como este usuario» (Carlos, 2026-12-20): el operador del backoffice abre
 * otra pestaña y ve la aplicación como la ve una persona de un negocio.
 *
 * ── Por qué la marca vive en `sessionStorage` ──
 * Es lo único que pertenece a UNA pestaña. La cookie de la sesión es del
 * navegador entero: sin esta marca, recargar la vista renovaría la sesión del
 * OPERADOR y pintaría su propio negocio donde un segundo antes estaba el del
 * cliente. Por eso la marca sobrevive al final de la vista (`ENDED`): una
 * pestaña de la vista nunca vuelve sola a ser una pestaña normal.
 *
 * El token sí se guarda aquí —el de una sesión normal solo vive en memoria—
 * porque la vista no tiene con qué renovarlo. Es de solo lectura y dura 30
 * minutos.
 */
const STORAGE_KEY = "sellpoint.viewAs";
const ENDED = "ended";

/** La puerta: `/view-as#token=…`. En ella todavía no hay sesión que revivir. */
export const VIEW_AS_PATH = "/view-as";

function read(): string | null {
  try {
    return sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Verdadero también cuando la vista ya terminó. */
export function isViewAsTab(): boolean {
  return read() !== null;
}

/** El token mientras la vista está abierta; `null` si terminó o si no es una vista. */
export function viewAsToken(): string | null {
  const value = read();
  return value === ENDED ? null : value;
}

/**
 * Devuelve `false` si el navegador no dejó guardar la marca: ahí NO se puede
 * seguir, porque sin marca la pestaña abriría la cuenta del operador.
 */
export function startViewAs(token: string): boolean {
  try {
    sessionStorage.setItem(STORAGE_KEY, token);
  } catch {
    return false;
  }
  return viewAsToken() === token;
}

/** Termina la vista: borra el token y la sesión en memoria. No avisa a nadie: no hay sesión que cerrar. */
export function closeViewAs(): void {
  if (isViewAsTab()) {
    startViewAs(ENDED);
  }
  useAuthStore.getState().clearAuth();
}

/** La pestaña vuelve a ser normal. Después hay que cargar la página entera. */
export function forgetViewAs(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Sin almacenamiento no había marca que quitar.
  }
}

/**
 * Dónde guarda ESTA pestaña el carrito y el borrador de la carga rápida. En la
 * vista van aparte: los del navegador son los del operador.
 */
export function tabStorage(): Storage {
  return isViewAsTab() ? sessionStorage : localStorage;
}
