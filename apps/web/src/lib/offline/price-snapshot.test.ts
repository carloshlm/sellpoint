import type { PriceSnapshotResponse } from "@sellpoint/shared";
import { api } from "@/lib/api";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { memorySnapshotStore } from "./memory-snapshot-store";
import {
  __setSnapshotStoreForTests,
  purgeAllPriceSnapshots,
  purgePriceSnapshot,
  readPriceSnapshot,
  snapshotOwner,
  syncPriceSnapshot,
  usePriceSnapshotState,
} from "./price-snapshot";
import { snapshotProduct, snapshotResponse, storedSnapshot } from "./price-snapshot-fixture";

/**
 * F10-OFFLINE-02 — la copia de precios que el equipo guarda.
 *
 * Dos cosas pueden salir mal y las dos cuestan: que se borre cuando se cae la
 * red (justo cuando hace falta) y que se quede cuando la persona ya no está.
 */
const MIN = 60_000;
const HOUR = 60 * MIN;

const cashier = buildAuthUser({ id: "u-ana", permissions: ["pos:sell"] });
const OWNER = snapshotOwner(cashier);

const get = vi.spyOn(api, "get");
let store: ReturnType<typeof memorySnapshotStore>;

const respond = (overrides: Partial<PriceSnapshotResponse> = {}) =>
  get.mockResolvedValueOnce({ data: snapshotResponse(overrides) });

const sentSince = () =>
  get.mock.calls.map(([, config]) => (config?.params as { since?: string } | undefined)?.since);

const savedPrices = async () =>
  Object.fromEntries(
    ((await store.read(OWNER))?.products ?? []).map((p) => [p.id, p.presentations[0]?.price]),
  );

const withPrice = (id: string, price: string) =>
  snapshotProduct({
    id,
    presentations: [
      { id: `pres-${id}`, name: "Pieza", factor: "1", barcode: null, code: null, price },
    ],
  });

describe("syncPriceSnapshot (F10-OFFLINE-02)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-22T16:30:00.000Z"));
    get.mockReset();
    sessionStorage.clear();
    store = memorySnapshotStore();
    __setSnapshotStoreForTests(store);
    useAuthStore.setState({ accessToken: "jwt", user: cashier });
  });

  afterEach(() => {
    vi.useRealTimers();
    useAuthStore.setState({ accessToken: null, user: null });
  });

  it("al entrar baja el catálogo entero y lo guarda a nombre del negocio y la persona", async () => {
    respond({ products: [withPrice("a", "10")] });

    expect(await syncPriceSnapshot()).toBe(true);

    expect(get).toHaveBeenCalledWith("/pos/price-snapshot", expect.anything());
    expect(sentSince()).toEqual([undefined]);
    expect(store.owners()).toEqual(["tenant-1:u-ana"]);
    expect(await savedPrices()).toEqual({ a: "10" });
  });

  it("un precio cambiado llega en la siguiente vuelta y el desactivado se quita", async () => {
    respond({
      generatedAt: "2026-12-22T16:29:59.000Z",
      products: [withPrice("a", "10"), withPrice("b", "20"), withPrice("c", "30")],
    });
    await syncPriceSnapshot();

    vi.advanceTimersByTime(15 * MIN);
    respond({ full: false, products: [withPrice("a", "12")], removedProductIds: ["b"] });
    await syncPriceSnapshot();

    // Pide desde la hora del SERVIDOR que traía la copia, no la del equipo.
    expect(sentSince()).toEqual([undefined, "2026-12-22T16:29:59.000Z"]);
    expect(await savedPrices()).toEqual({ a: "12", c: "30" });
  });

  it("si el API contesta la copia entera, reemplaza todo aunque se pidiera solo lo nuevo", async () => {
    respond({ products: [withPrice("a", "10"), withPrice("borrado", "5")] });
    await syncPriceSnapshot();

    vi.advanceTimersByTime(15 * MIN);
    respond({ full: true, taxMode: "excluded", products: [withPrice("a", "11.6")] });
    await syncPriceSnapshot();

    expect(await savedPrices()).toEqual({ a: "11.6" });
    expect((await store.read(OWNER))?.taxMode).toBe("excluded");
  });

  it("una vez al día la baja entera: lo que se BORRA no avisa", async () => {
    respond();
    await syncPriceSnapshot();
    for (let round = 0; round < 3; round += 1) {
      vi.advanceTimersByTime(8 * HOUR);
      respond({ full: round === 2 });
      await syncPriceSnapshot();
    }

    expect(sentSince().map((since) => since === undefined)).toEqual([true, false, false, true]);
  });

  it("si la copia es reciente no vuelve a pedir", async () => {
    respond();
    await syncPriceSnapshot();
    vi.advanceTimersByTime(4 * MIN);

    expect(await syncPriceSnapshot(5 * MIN)).toBe(true);

    expect(get).toHaveBeenCalledTimes(1);
  });

  it("dos vueltas a la vez son UNA petición", async () => {
    respond();
    await Promise.all([syncPriceSnapshot(), syncPriceSnapshot()]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["la red se cayó", 0],
    ["el servidor no responde", 503],
    ["pidió demasiado", 429],
  ])("si %s, la copia se queda como estaba", async (_case, statusCode) => {
    respond({ products: [withPrice("a", "10")] });
    await syncPriceSnapshot();
    vi.advanceTimersByTime(HOUR);

    get.mockRejectedValueOnce({ statusCode });
    expect(await syncPriceSnapshot()).toBe(true);

    expect(await savedPrices()).toEqual({ a: "10" });
    // Y sigue diciendo de cuándo es: un intento fallido no la rejuvenece.
    expect((await store.read(OWNER))?.syncedAt).toBe(Date.now() - HOUR);
  });

  it("recuerda si el servidor contestó: `navigator.onLine` no ve un servidor caído", async () => {
    get.mockRejectedValueOnce({ statusCode: 0 });
    await syncPriceSnapshot();
    expect(usePriceSnapshotState.getState().reachable).toBe(false);

    respond();
    await syncPriceSnapshot();
    expect(usePriceSnapshotState.getState().reachable).toBe(true);
  });

  describe("cuándo NO se guarda", () => {
    it("en la pestaña de «Ver como» no se baja ni se lee", async () => {
      await store.replace(storedSnapshot({ owner: OWNER }));
      sessionStorage.setItem("sellpoint.viewAs", "token-de-la-vista");

      expect(await syncPriceSnapshot()).toBe(false);

      expect(get).not.toHaveBeenCalled();
      expect(await readPriceSnapshot()).toBeNull();
    });

    it("tampoco si la sesión viene marcada como «Ver como»", async () => {
      useAuthStore.setState({
        user: { ...cashier, viewAs: { expiresAt: "2026-12-22T17:00:00.000Z" } },
      });
      expect(await syncPriceSnapshot()).toBe(false);
      expect(get).not.toHaveBeenCalled();
    });

    it("sin «Vender en caja» no se pide, y si quedaba una copia suya se quita", async () => {
      await store.replace(storedSnapshot({ owner: OWNER }));
      useAuthStore.setState({ user: { ...cashier, permissions: ["products:read"] } });

      expect(await syncPriceSnapshot()).toBe(false);

      expect(get).not.toHaveBeenCalled();
      expect(store.owners()).toEqual([]);
    });

    it("si la persona cerró sesión mientras bajaba, no se guarda", async () => {
      let answer: (value: { data: PriceSnapshotResponse }) => void = () => undefined;
      get.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      const inFlight = syncPriceSnapshot();
      await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(1));

      useAuthStore.getState().clearAuth();
      await purgePriceSnapshot(OWNER);
      answer({ data: snapshotResponse({ products: [withPrice("a", "10")] }) });
      await inFlight;

      expect(store.owners()).toEqual([]);
    });

    it("si otra pestaña cerró la sesión y la borró, esta no la vuelve a crear", async () => {
      respond();
      await syncPriceSnapshot();
      // Lo que hace la otra pestaña: aquí el usuario sigue en memoria.
      await store.clear();
      vi.advanceTimersByTime(HOUR);

      expect(await syncPriceSnapshot()).toBe(false);

      expect(get).toHaveBeenCalledTimes(1);
      expect(store.owners()).toEqual([]);
    });

    it("sin dónde guardar no gasta la petición", async () => {
      __setSnapshotStoreForTests({
        ...store,
        read: () => Promise.reject(new Error("modo privado")),
      });
      expect(await syncPriceSnapshot()).toBe(false);
      expect(get).not.toHaveBeenCalled();
    });
  });

  it("la persona que entra después no espera a la copia de la anterior", async () => {
    get.mockReturnValueOnce(new Promise(() => undefined));
    void syncPriceSnapshot();
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(1));

    const beto = buildAuthUser({
      id: "u-beto",
      permissions: ["pos:sell"],
      tenant: buildTenantBlock({ id: "tenant-2" }),
    });
    useAuthStore.setState({ user: beto });
    respond({ products: [withPrice("de-beto", "7")] });
    await syncPriceSnapshot();

    expect(store.owners()).toEqual(["tenant-2:u-beto"]);
  });
});

describe("readPriceSnapshot: de quién es la copia que se enseña", () => {
  beforeEach(() => {
    sessionStorage.clear();
    store = memorySnapshotStore();
    __setSnapshotStoreForTests(store);
    useAuthStore.setState({ accessToken: null, user: null });
  });

  it("sin sesión (se abrió sin red) enseña la que hay en el equipo", async () => {
    await store.replace(storedSnapshot({ owner: "tenant-9:u-9" }));
    expect((await readPriceSnapshot())?.owner).toBe("tenant-9:u-9");
  });

  it("con sesión, solo la suya", async () => {
    await store.replace(storedSnapshot({ owner: "tenant-9:u-9" }));
    useAuthStore.setState({ accessToken: "jwt", user: cashier });
    expect(await readPriceSnapshot()).toBeNull();
  });

  it("borrar todas deja el equipo sin copia y avisa a quien la esté mostrando", async () => {
    await store.replace(storedSnapshot());
    const before = usePriceSnapshotState.getState().version;

    await purgeAllPriceSnapshots();

    expect(await readPriceSnapshot()).toBeNull();
    expect(usePriceSnapshotState.getState().version).toBeGreaterThan(before);
  });

  it("si el almacén falla, es como no tener copia", async () => {
    __setSnapshotStoreForTests({ ...store, readLatest: () => Promise.reject(new Error("x")) });
    expect(await readPriceSnapshot()).toBeNull();
  });
});
