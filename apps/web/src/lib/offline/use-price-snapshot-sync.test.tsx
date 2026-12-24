import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render } from "@testing-library/react";
import { api } from "@/lib/api";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { memorySnapshotStore } from "./memory-snapshot-store";
import { __setSnapshotStoreForTests } from "./price-snapshot";
import { snapshotProduct, snapshotResponse } from "./price-snapshot-fixture";
import { usePriceSnapshotSync } from "./use-price-snapshot-sync";
import { warmShell } from "./warm-shell";

vi.mock("./warm-shell", () => ({
  warmShell: vi.fn(() => Promise.resolve()),
  cacheLoadedAssets: vi.fn(() => Promise.resolve()),
  forgetCachedAssets: vi.fn(),
}));

/** F10-OFFLINE-02 — cuándo se pone al día la copia. Qué guarda lo cubre `price-snapshot.test.ts`. */
const MINUTE = 60_000;

const get = vi.spyOn(api, "get");
let store: ReturnType<typeof memorySnapshotStore>;

function setVisibility(value: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { value, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

function setOnline(value: boolean) {
  Object.defineProperty(navigator, "onLine", { value, configurable: true });
  window.dispatchEvent(new Event(value ? "online" : "offline"));
}

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

async function mount() {
  function Probe() {
    usePriceSnapshotSync();
    return null;
  }
  const router = createRouter({
    routeTree: createRootRoute({ component: Probe }),
    history: createMemoryHistory(),
  });
  await act(() => router.load());
  const view = render(<RouterProvider router={router as never} />);
  await wait(0);
  return view;
}

function signIn(permissions = ["pos:sell"]) {
  useAuthStore.setState({ accessToken: "jwt", user: buildAuthUser({ permissions }) });
}

describe("usePriceSnapshotSync (F10-OFFLINE-02)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-12-22T16:30:00.000Z");
    store = memorySnapshotStore();
    __setSnapshotStoreForTests(store);
    get.mockReset();
    get.mockImplementation(async (_url, config) => ({
      data: snapshotResponse({
        full: config?.params === undefined,
        generatedAt: new Date().toISOString(),
        products: [snapshotProduct({ id: "a" })],
      }),
    }));
    vi.mocked(warmShell).mockClear();
    useAuthStore.setState({ accessToken: null, user: null });
  });

  afterEach(() => {
    setVisibility("visible");
    setOnline(true);
    vi.useRealTimers();
  });

  it("al entrar baja todo y prepara lo que hace falta para abrir sin red", async () => {
    await mount();
    expect(get).not.toHaveBeenCalled();

    act(() => signIn());
    await wait(0);

    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0]?.[1]).not.toHaveProperty("params");
    expect(store.owners()).toHaveLength(1);
    expect(warmShell).toHaveBeenCalledTimes(1);
  });

  it("cada 15 minutos pide solo lo que cambió", async () => {
    signIn();
    await mount();

    await wait(14 * MINUTE);
    expect(get).toHaveBeenCalledTimes(1);
    await wait(2 * MINUTE);

    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls[1]?.[1]).toMatchObject({
      params: { since: "2026-12-22T16:30:00.000Z" },
    });
  });

  it("al volver la red y al volver a la pestaña, si la copia ya tiene unos minutos", async () => {
    signIn();
    await mount();

    // Cambiar de pestaña a cada rato no puede ser una consulta cada vez.
    await wait(2 * MINUTE);
    act(() => setVisibility("visible"));
    await wait(0);
    expect(get).toHaveBeenCalledTimes(1);

    await wait(4 * MINUTE);
    act(() => setVisibility("visible"));
    await wait(0);
    expect(get).toHaveBeenCalledTimes(2);

    act(() => setOnline(false));
    await wait(6 * MINUTE);
    expect(get).toHaveBeenCalledTimes(2);
    act(() => setOnline(true));
    await wait(0);
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("con la pestaña escondida no pide nada", async () => {
    signIn();
    await mount();
    act(() => setVisibility("hidden"));

    await wait(60 * MINUTE);

    expect(get).toHaveBeenCalledTimes(1);
  });

  it("con el servidor caído reintenta al minuto, sin esperar otros quince", async () => {
    signIn();
    get.mockRejectedValueOnce({ statusCode: 502 });
    await mount();
    expect(warmShell).not.toHaveBeenCalled();

    await wait(MINUTE);

    expect(get).toHaveBeenCalledTimes(2);
    expect(warmShell).toHaveBeenCalledTimes(1);
  });

  it("quien no vende en caja no baja nada", async () => {
    signIn(["products:read"]);
    await mount();
    await wait(60 * MINUTE);
    expect(get).not.toHaveBeenCalled();
  });

  it("al salir deja de pedir", async () => {
    signIn();
    await mount();
    act(() => useAuthStore.setState({ accessToken: null, user: null }));
    await wait(60 * MINUTE);
    expect(get).toHaveBeenCalledTimes(1);
  });
});
