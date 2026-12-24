import { useEffect } from "react";
import { create } from "zustand";
import { getMe, logout, refreshSession } from "@/lib/auth/api";
import { clearPendingLogout, hasPendingLogout } from "@/lib/auth/pending-logout";
import { closeViewAs, isViewAsTab, VIEW_AS_PATH, viewAsToken } from "@/lib/auth/view-as";
import { purgeAllPriceSnapshots } from "@/lib/offline/price-snapshot";
import { useAuthStore } from "@/stores/auth.store";
import { purgeQuickCatalogDraft } from "@/stores/quick-catalog-draft";

/**
 * Bootstrap de sesión al cargar la app: el access token vive SOLO en memoria
 * (auth.store), así que un reload lo mata aunque la cookie httpOnly de
 * refresh siga viva. Antes de decidir una ruta protegida hay que preguntarle
 * al backend "¿esta cookie todavía vale?" — si vale, se reconstruye la sesión
 * (token + `GET /me`); si no, sesión limpia y a /login.
 *
 * ── Decisión: refresh propio, NO el del interceptor ──
 * El interceptor de F1-WEB-AUTH-02 refresca REACTIVAMENTE (ante un 401 de una
 * request con token). Acá no hay token ni request que falle: es un refresh
 * PROACTIVO de arranque. Se llama `POST /auth/refresh` vía la instancia
 * principal — sin recursión porque `/auth/refresh` está en PUBLIC_AUTH_PATHS
 * del interceptor — y con single-flight PROPIO (`bootstrapPromise`): corre a
 * lo sumo una vez por carga de página, aunque StrictMode monte los efectos
 * dos veces. No compite con el single-flight del interceptor: mientras el
 * bootstrap está `pending`, el gate de ProtectedRoute todavía no montó UI
 * protegida, así que no hay requests autenticadas en vuelo.
 */

export type SessionStatus = "pending" | "authenticated" | "anonymous" | "unavailable";

/**
 * Cuántas veces se reintenta un fallo TEMPORAL antes de rendirse, y cuánto se
 * espera entre intentos. Un 429 del límite global vive como mucho 60 s, así
 * que dos esperas cortas cubren el caso real —recargar rápido— sin dejar al
 * usuario mirando un spinner eterno si el backend está de verdad caído.
 */
const REINTENTOS_TEMPORALES = 2;
const ESPERA_MS = 1500;

/**
 * Cada cuánto se vuelve a intentar una sesión que quedó «no disponible». El
 * aviso `online` del navegador no basta: con el módem encendido y sin internet,
 * el equipo cree tener red y nadie avisa cuando regresa.
 */
const RETRY_UNAVAILABLE_MS = 30_000;

/**
 * ¿Este fallo significa que la sesión se ACABÓ, o solo que ahora no se pudo?
 *
 * Un 401 es definitivo: la cookie no vale (expiró, la familia se revocó). Un
 * 429, un 5xx o un fallo de red son temporales — y tratarlos como sesión
 * muerta expulsa al usuario y le hace perder lo que estuviera haciendo.
 *
 * Le pasó a Carlos (2026-08-31): quince recargas en quince segundos tocaron
 * el límite global de 100/minuto, el refresh del arranque recibió 429, y el
 * `catch` ciego de acá lo mandó al login con la sesión perfectamente viva.
 */
function esSesionMuerta(error: unknown): boolean {
  const status = (error as { statusCode?: number } | null | undefined)?.statusCode;
  return status === 401 || status === 403;
}

const esperar = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * El token con el que arranca esta pestaña. La de «Ver como» usa el suyo y
 * NUNCA la cookie de sesión, que es la del operador; si la vista ya terminó,
 * es una sesión muerta.
 */
async function startingToken(): Promise<string> {
  if (isViewAsTab()) {
    const token = viewAsToken();
    if (token === null) throw { statusCode: 401 };
    return token;
  }
  return (await refreshSession()).accessToken;
}

interface SessionState {
  status: SessionStatus;
}

export const useSessionStore = create<SessionState>(() => ({
  status: "pending" as SessionStatus,
}));

/** El bootstrap en curso (o ya terminado): una sola vez por carga de página. */
let bootstrapPromise: Promise<void> | null = null;

export function bootstrapSession(): Promise<void> {
  bootstrapPromise ??= runBootstrap();
  return bootstrapPromise;
}

async function runBootstrap(): Promise<void> {
  // La puerta de «Ver como» guarda su token y recarga: renovar aquí la sesión
  // del operador sería tocar una cookie que la vista promete no usar.
  if (window.location.pathname === VIEW_AS_PATH) {
    return;
  }

  // Navegación en caliente (login recién hecho): ya hay sesión, no hay nada
  // que revivir — y NO hay que pisar el token vigente con otro refresh.
  if (useAuthStore.getState().accessToken) {
    useSessionStore.setState({ status: "authenticated" });
    return;
  }

  // Alguien cerró esta sesión sin red: la cookie todavía vale, pero renovarla
  // sería devolverle la cuenta a quien abra la app ahora.
  if (hasPendingLogout()) {
    await finishPendingLogout();
    if (!signedInMeanwhile()) useSessionStore.setState({ status: "anonymous" });
    return;
  }

  for (let intento = 0; intento <= REINTENTOS_TEMPORALES; intento += 1) {
    try {
      const accessToken = await startingToken();
      if (signedInMeanwhile()) return;
      // Token primero: `GET /me` viaja con este Bearer (interceptor de request).
      useAuthStore.getState().setToken(accessToken);
      const user = await getMe();
      // El enlace `/view-as#token=…` solo abre vistas: con el token de una
      // sesión normal, alguien podría meterte en su cuenta sin que lo notes.
      if (isViewAsTab() && !user.viewAs) throw { statusCode: 401 };
      useAuthStore.getState().setAuth(accessToken, user);
      useSessionStore.setState({ status: "authenticated" });
      return;
    } catch (error) {
      if (signedInMeanwhile()) return;
      // Sesión muerta: no se deja a medias (token sin user) — todo o nada.
      // Insistir no la revive, así que se corta acá.
      if (esSesionMuerta(error)) {
        closeViewAs();
        // F10-SEC2-24: la sesión se acabó entre cargas de página (nadie la
        // «dejó» en esta), así que el borrador de la anterior se borra aquí.
        // Un fallo temporal, más abajo, NO lo borra: la sesión puede seguir viva.
        purgeQuickCatalogDraft();
        // F10-OFFLINE-02: tampoco se queda la copia de precios. En la pestaña
        // de «Ver como» la sesión que terminó es la de la vista, y la copia que
        // haya en el equipo es de la otra.
        if (!isViewAsTab()) void purgeAllPriceSnapshots();
        useSessionStore.setState({ status: "anonymous" });
        return;
      }
      if (intento < REINTENTOS_TEMPORALES) {
        await esperar(ESPERA_MS);
      }
    }
  }

  // Se agotaron los reintentos de un fallo temporal. Se limpia lo que haya
  // quedado a medias —un token sin user es peor que nada: ProtectedRoute
  // renderizaría la app sin usuario— pero **NO se declara anónimo**: la
  // cookie de refresh puede seguir siendo válida, y el usuario merece un
  // "reintentar" en vez de un login que le haga perder el trabajo.
  useAuthStore.getState().clearAuth();
  useSessionStore.setState({ status: "unavailable" });
}

/** Alguien entró por el login mientras se reintentaba: manda su sesión, no la vieja. */
function signedInMeanwhile(): boolean {
  if (useAuthStore.getState().user === null) return false;
  useSessionStore.setState({ status: "authenticated" });
  return true;
}

/** Si no llega al servidor, queda anotado para la próxima. */
async function finishPendingLogout(): Promise<void> {
  try {
    await logout();
    clearPendingLogout();
  } catch {
    // Sigue sin haber red, o el servidor no contesta.
  }
}

let retrying = false;

/**
 * F10-OFFLINE — la app abrió sin red y la sesión quedó sin confirmar: se vuelve
 * a intentar sin recargar, para que lo que haya en pantalla (la consulta de
 * precios) siga ahí y deje de decir que no hay conexión.
 */
async function retryUnavailableSession(): Promise<void> {
  if (hasPendingLogout() && useAuthStore.getState().user === null) {
    await finishPendingLogout();
    return;
  }
  if (retrying || useSessionStore.getState().status !== "unavailable") return;
  retrying = true;
  bootstrapPromise = runBootstrap().finally(() => {
    retrying = false;
  });
  await bootstrapPromise;
}

/** Container hook: dispara el bootstrap al montar la app (root layout). */
export function useSessionBootstrap(): void {
  useEffect(() => {
    void bootstrapSession();
    const retry = () => void retryUnavailableSession();
    window.addEventListener("online", retry);
    const id = window.setInterval(retry, RETRY_UNAVAILABLE_MS);
    return () => {
      window.removeEventListener("online", retry);
      window.clearInterval(id);
    };
  }, []);
}

export function useSessionStatus(): SessionStatus {
  return useSessionStore((state) => state.status);
}

/** Solo para tests: vuelve al estado de "página recién cargada". */
export function __resetSessionBootstrapForTests(): void {
  bootstrapPromise = null;
  retrying = false;
  useSessionStore.setState({ status: "pending" });
}
