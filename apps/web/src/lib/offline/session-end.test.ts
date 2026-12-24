import { getMe, refreshSession } from "@/lib/auth/api";
import {
  __resetSessionBootstrapForTests,
  bootstrapSession,
  useSessionStore,
} from "@/lib/auth/session-bootstrap";
import { startViewAs } from "@/lib/auth/view-as";
import { createQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth.store";
import { memorySnapshotStore } from "./memory-snapshot-store";
import { __setSnapshotStoreForTests } from "./price-snapshot";
import { storedSnapshot } from "./price-snapshot-fixture";

vi.mock("@/lib/auth/api", () => ({ refreshSession: vi.fn(), getMe: vi.fn() }));

const refreshSessionMock = vi.mocked(refreshSession);

/**
 * F10-OFFLINE-02 — qué pasa con la copia de precios al ARRANCAR la app.
 *
 * El arranque sin red es el caso para el que la copia existe: ahí no se puede
 * borrar. El arranque que confirma que la sesión se acabó es el contrario: el
 * equipo ya no es de nadie y la copia tampoco.
 */
describe("la copia de precios al arrancar (F10-OFFLINE-02)", () => {
  let store: ReturnType<typeof memorySnapshotStore>;

  beforeEach(async () => {
    vi.clearAllMocks();
    sessionStorage.clear();
    useAuthStore.getState().clearAuth();
    __resetSessionBootstrapForTests();
    // La misma vigilancia de sesión que la app: es la otra puerta del borrado.
    createQueryClient();
    store = memorySnapshotStore();
    __setSnapshotStoreForTests(store);
    await store.replace(storedSnapshot({ owner: "tenant-1:u1" }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const boot = async () => {
    vi.useFakeTimers();
    const inFlight = bootstrapSession();
    await vi.runAllTimersAsync();
    await inFlight;
  };

  it.each([
    ["sin red", 0],
    ["con el servidor caído", 503],
    ["con el límite de volumen", 429],
  ])("%s queda «no disponible» y la copia sigue ahí", async (_case, statusCode) => {
    refreshSessionMock.mockRejectedValue({ statusCode });

    await boot();

    expect(useSessionStore.getState().status).toBe("unavailable");
    expect(store.owners()).toEqual(["tenant-1:u1"]);
  });

  it("si la red se cae a medio arranque (hubo token, no hubo usuario), también sigue", async () => {
    refreshSessionMock.mockResolvedValue({ accessToken: "jwt", expiresIn: 900 });
    vi.mocked(getMe).mockRejectedValue({ statusCode: 0 });

    await boot();

    expect(useSessionStore.getState().status).toBe("unavailable");
    expect(store.owners()).toEqual(["tenant-1:u1"]);
  });

  it("si la sesión ya no vale, se borra", async () => {
    refreshSessionMock.mockRejectedValue({ statusCode: 401 });

    await boot();

    expect(useSessionStore.getState().status).toBe("anonymous");
    expect(store.owners()).toEqual([]);
  });

  it("una vista de «Ver como» que terminó NO borra la copia de este equipo", async () => {
    // El disco lo comparten todas las pestañas: la copia es de otra sesión.
    startViewAs("ended");

    await boot();

    expect(useSessionStore.getState().status).toBe("anonymous");
    expect(store.owners()).toEqual(["tenant-1:u1"]);
  });
});
