import type { PriceSnapshotProduct, PriceSnapshotResponse } from "@sellpoint/shared";
import { create } from "zustand";
import { type ApiError, api } from "@/lib/api";
import { hasPermission } from "@/lib/auth/permissions";
import { isViewAsTab } from "@/lib/auth/view-as";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { indexedDbSnapshotStore, type SnapshotStore, type StoredSnapshot } from "./snapshot-store";

/**
 * F10-OFFLINE-02 — la copia de precios y ubicaciones que el equipo guarda para
 * consultarlos sin conexión.
 *
 * ── Por qué la escribe la página y no el service worker ──
 * `public/sw.js` nunca guarda respuestas del API: un día guardó `/pos/lookup`
 * y la caja vendió con existencias viejas. Esta copia es otra cosa: se guarda
 * a propósito, con su fecha a la vista y sin existencias, que son el dato que
 * no puede ser viejo.
 *
 * ── Cuándo se borra, y cuándo no ──
 * Se borra cuando la persona deja la sesión (`watchSessionIdentity`) y cuando
 * el arranque confirma que ya no hay sesión (`session-bootstrap.ts`). Un fallo
 * de red NUNCA la borra: es el momento para el que existe.
 *
 * ── Sin red no se sabe quién la abre ──
 * Cualquiera con el equipo ve precios y ubicaciones, nunca costo ni
 * existencias. Carlos lo aceptó el 2026-12-24.
 */

const DAY_MS = 24 * 60 * 60_000;

/**
 * La copia entera se baja una vez al día. Lo que cambió llega con `since`,
 * pero un producto o una presentación que se BORRA no deja rastro que mandar.
 */
const FULL_EVERY_MS = DAY_MS;

/** El catálogo entero de un negocio grande no cabe en los 10 s de siempre con una red lenta. */
const DOWNLOAD_TIMEOUT_MS = 60_000;

interface PriceSnapshotState {
  /** Sube cada vez que la copia cambia o se borra: quien la muestra la vuelve a leer. */
  version: number;
  /**
   * Si el servidor contestó la última vez. `navigator.onLine` no lo sabe: con
   * el servidor caído, el equipo dice que hay red.
   */
  reachable: boolean;
}

export const usePriceSnapshotState = create<PriceSnapshotState>(() => ({
  version: 0,
  reachable: true,
}));

const announceChange = () => usePriceSnapshotState.setState((s) => ({ version: s.version + 1 }));

let store: SnapshotStore = indexedDbSnapshotStore();

/**
 * Las copias que ESTA pestaña ya vio, con la hora en que se confirmaron. Sirve
 * para no leer el disco solo por saber si toca pedir, y para notar que otra
 * pestaña la borró (ver `run`).
 */
const lastSynced = new Map<string, number>();

let running: { owner: string; promise: Promise<boolean> } | null = null;

export function snapshotOwner(user: Pick<AuthUser, "id" | "tenant">): string {
  return `${user.tenant.id}:${user.id}`;
}

/** De quién es la sesión de ahora, o `null` si no hay. */
function currentOwner(): string | null {
  const { accessToken, user } = useAuthStore.getState();
  return accessToken === null || user === null ? null : snapshotOwner(user);
}

/** Una hora «del futuro» (el reloj se atrasó) no cuenta como reciente. */
function isYoungerThan(timestamp: number, ageMs: number, now = Date.now()): boolean {
  return timestamp <= now && now - timestamp < ageMs;
}

/**
 * Pone al día la copia: la primera vez baja todo y después solo lo que cambió.
 * Contesta si el equipo tiene una copia de esta sesión. Nunca lanza: si no se
 * pudo, se queda la que había.
 *
 * `minAgeMs`: si la copia es más joven que eso, no se pide nada.
 */
export function syncPriceSnapshot(minAgeMs = 0): Promise<boolean> {
  const { accessToken, user } = useAuthStore.getState();
  // «Ver como»: el catálogo de un cliente no se guarda en el equipo del operador.
  if (accessToken === null || user === null || isViewAsTab() || user.viewAs !== undefined) {
    return Promise.resolve(false);
  }
  const owner = snapshotOwner(user);
  // Por persona y no global: quien entra no espera a la copia de quien salió.
  if (running?.owner === owner) {
    return running.promise;
  }
  const promise = run(user, owner, minAgeMs)
    // Sin almacén (modo privado, disco lleno) la app sigue igual, sin copia.
    .catch(() => false)
    .finally(() => {
      if (running?.promise === promise) running = null;
    });
  running = { owner, promise };
  return promise;
}

async function run(user: AuthUser, owner: string, minAgeMs: number): Promise<boolean> {
  if (!hasPermission(user, "pos:sell")) {
    await purgePriceSnapshot(owner);
    return false;
  }
  const known = lastSynced.get(owner);
  if (known !== undefined && isYoungerThan(known, minAgeMs)) {
    return true;
  }

  const saved = await store.read(owner);
  if (saved === null && known !== undefined) {
    // Estaba y ya no: se cerró la sesión en otra pestaña. Esta todavía tiene al
    // usuario en memoria, y volver a bajarla dejaría en el equipo la copia de
    // alguien que ya salió.
    return false;
  }
  if (saved !== null) {
    lastSynced.set(owner, saved.syncedAt);
    if (isYoungerThan(saved.syncedAt, minAgeMs)) return true;
  }

  const since =
    saved !== null && isYoungerThan(saved.fullAt, FULL_EVERY_MS) ? saved.generatedAt : undefined;
  const response = await download(since);
  // La respuesta puede llegar cuando la persona ya salió: su copia ya se borró
  // y no se vuelve a escribir.
  if (response === null || currentOwner() !== owner) {
    return saved !== null && currentOwner() === owner;
  }

  const now = Date.now();
  await store.replace({
    owner,
    generatedAt: response.generatedAt,
    syncedAt: now,
    fullAt: response.full || saved === null ? now : saved.fullAt,
    timezone: user.tenant.timezone,
    taxMode: response.taxMode,
    currency: response.currency,
    products: response.full ? response.products : merge(saved?.products ?? [], response),
  });
  lastSynced.set(owner, now);
  announceChange();
  if (saved === null) void requestPersistence();
  return true;
}

/** `null` = no se pudo. Un 4xx no es «sin conexión»: el servidor contestó. */
async function download(since: string | undefined): Promise<PriceSnapshotResponse | null> {
  try {
    const { data } = await api.get<PriceSnapshotResponse>("/pos/price-snapshot", {
      ...(since !== undefined && { params: { since } }),
      timeout: DOWNLOAD_TIMEOUT_MS,
    });
    usePriceSnapshotState.setState({ reachable: true });
    return data;
  } catch (error) {
    usePriceSnapshotState.setState({ reachable: !isServerUnreachable(error) });
    return null;
  }
}

/** Sin red, o con el servidor caído: lo que una pantalla llama «no hay conexión». */
export function isServerUnreachable(error: unknown): boolean {
  const status = (error as Partial<ApiError> | null | undefined)?.statusCode;
  return status === 0 || (typeof status === "number" && status >= 500);
}

function merge(
  saved: readonly PriceSnapshotProduct[],
  changes: Pick<PriceSnapshotResponse, "products" | "removedProductIds">,
): PriceSnapshotProduct[] {
  const products = new Map(saved.map((product) => [product.id, product]));
  for (const id of changes.removedProductIds) products.delete(id);
  for (const product of changes.products) products.set(product.id, product);
  return [...products.values()];
}

/**
 * Le pide al navegador que no tire la copia si falta espacio. Solo al crearla:
 * Firefox lo pregunta con un aviso, y no puede salir en cada carga.
 */
async function requestPersistence(): Promise<void> {
  try {
    if (!(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    // Sin esa función, la copia se guarda igual y el navegador decide.
  }
}

/** La copia que esta pantalla puede enseñar, o `null`. */
export async function readPriceSnapshot(): Promise<StoredSnapshot | null> {
  if (isViewAsTab()) return null;
  const { user } = useAuthStore.getState();
  try {
    return user === null ? await store.readLatest() : await store.read(snapshotOwner(user));
  } catch {
    return null;
  }
}

/** La persona dejó la sesión: su copia se va con ella. */
export async function purgePriceSnapshot(owner: string): Promise<void> {
  lastSynced.delete(owner);
  await discard((s) => s.remove(owner));
}

/** Ya no hay sesión en este equipo: no se queda la copia de nadie. */
export async function purgeAllPriceSnapshots(): Promise<void> {
  lastSynced.clear();
  await discard((s) => s.clear());
}

async function discard(work: (store: SnapshotStore) => Promise<void>): Promise<void> {
  try {
    await work(store);
  } catch {
    // Sin almacén no había nada guardado que borrar.
  }
  announceChange();
}

/** Solo para pruebas: cambia dónde se guarda y olvida lo visto. */
export function __setSnapshotStoreForTests(next: SnapshotStore): void {
  store = next;
  lastSynced.clear();
  running = null;
  usePriceSnapshotState.setState({ version: 0, reachable: true });
}
