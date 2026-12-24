import { renderHook } from "@testing-library/react";
import { getMe, logout, refreshSession } from "@/lib/auth/api";
import { hasPendingLogout, markPendingLogout } from "@/lib/auth/pending-logout";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import {
  __resetSessionBootstrapForTests,
  bootstrapSession,
  useSessionBootstrap,
  useSessionStore,
} from "./session-bootstrap";
import { closeViewAs, isViewAsTab, startViewAs, viewAsToken } from "./view-as";

vi.mock("@/lib/auth/api", () => ({
  refreshSession: vi.fn(),
  getMe: vi.fn(),
  logout: vi.fn(),
}));

const refreshSessionMock = vi.mocked(refreshSession);
const getMeMock = vi.mocked(getMe);

const demoUser = buildAuthUser({ locale: "es" as const, permissions: ["products:read"] });

describe("bootstrapSession (bootstrap de sesión tras reload)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    __resetSessionBootstrapForTests();
  });

  it("cookie viva: refresh → GET /me → sesión completa y status authenticated", async () => {
    refreshSessionMock.mockResolvedValue({ accessToken: "jwt-revivido", expiresIn: 900 });
    getMeMock.mockResolvedValue(demoUser);

    await bootstrapSession();

    expect(useAuthStore.getState().accessToken).toBe("jwt-revivido");
    expect(useAuthStore.getState().user).toEqual(demoUser);
    expect(useSessionStore.getState().status).toBe("authenticated");
  });

  it("refresh falla (sin cookie o familia revocada): sesión limpia y status anonymous", async () => {
    refreshSessionMock.mockRejectedValue({ statusCode: 401 });

    await bootstrapSession();

    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useSessionStore.getState().status).toBe("anonymous");
    expect(getMeMock).not.toHaveBeenCalled();
  });

  it("GET /me falla tras el refresh: no deja sesión a medias (token sin user)", async () => {
    vi.useFakeTimers();
    refreshSessionMock.mockResolvedValue({ accessToken: "jwt-revivido", expiresIn: 900 });
    getMeMock.mockRejectedValue({ statusCode: 500 });

    const enCurso = bootstrapSession();
    await vi.runAllTimersAsync();
    await enCurso;

    // Lo que este test SIEMPRE protegió: nunca un token sin usuario —
    // ProtectedRoute renderizaría la app sin saber quién es.
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
    // ⚠ El estado cambió (2026-08-31): un 500 es un fallo TEMPORAL del
    // backend, no una sesión muerta. Antes mandaba al login; ahora deja
    // "no disponible" y la cookie intacta para reintentar.
    expect(useSessionStore.getState().status).toBe("unavailable");
    vi.useRealTimers();
  });

  it("single-flight: llamadas concurrentes (StrictMode monta efectos 2 veces) comparten UN refresh", async () => {
    refreshSessionMock.mockResolvedValue({ accessToken: "jwt-revivido", expiresIn: 900 });
    getMeMock.mockResolvedValue(demoUser);

    await Promise.all([bootstrapSession(), bootstrapSession(), bootstrapSession()]);

    expect(refreshSessionMock).toHaveBeenCalledTimes(1);
    expect(getMeMock).toHaveBeenCalledTimes(1);
  });

  it("token ya en memoria (navegación en caliente, no reload): no toca la red", async () => {
    useAuthStore.getState().setAuth("jwt-vivo", demoUser);

    await bootstrapSession();

    expect(refreshSessionMock).not.toHaveBeenCalled();
    expect(getMeMock).not.toHaveBeenCalled();
    expect(useSessionStore.getState().status).toBe("authenticated");
    expect(useAuthStore.getState().accessToken).toBe("jwt-vivo");
  });

  /**
   * ── UN 429 NO ES UNA SESIÓN MUERTA (Carlos, 2026-08-31) ──────────────
   *
   * Carlos, CON la sesión iniciada, recargó unas quince veces en quince
   * segundos y acabó en el login con «Demasiados intentos». Su cookie de
   * refresh seguía viva: lo que pasó es que el `catch` de este bootstrap era
   * CIEGO y trataba igual «tu sesión murió» (401) que «vas muy rápido»
   * (429) o «el backend no responde» (5xx).
   *
   * Borrar la sesión por un límite temporal es desproporcionado: además de
   * expulsarlo, le hace perder lo que estuviera haciendo. Solo un 401
   * significa que la sesión se acabó.
   */
  it("un 429 NO borra la sesión: reintenta y, si insiste, queda «no disponible»", async () => {
    vi.useFakeTimers();
    refreshSessionMock.mockRejectedValue({ statusCode: 429, message: "Demasiados intentos" });

    const enCurso = bootstrapSession();
    await vi.runAllTimersAsync();
    await enCurso;

    expect(useSessionStore.getState().status).toBe("unavailable");
    // Y sobre todo: NO se declara anónimo, que es lo que mandaba a /login.
    expect(useSessionStore.getState().status).not.toBe("anonymous");
    // Reintentó antes de rendirse: un 429 del límite global dura segundos.
    expect(refreshSessionMock.mock.calls.length).toBeGreaterThan(1);
    vi.useRealTimers();
  });

  it("si el reintento funciona, la sesión se recupera sola", async () => {
    vi.useFakeTimers();
    refreshSessionMock
      .mockRejectedValueOnce({ statusCode: 429, message: "Demasiados intentos" })
      .mockResolvedValueOnce({ accessToken: "token-nuevo", expiresIn: 900 });
    getMeMock.mockResolvedValue(demoUser);

    const enCurso = bootstrapSession();
    await vi.runAllTimersAsync();
    await enCurso;

    expect(useSessionStore.getState().status).toBe("authenticated");
    expect(useAuthStore.getState().accessToken).toBe("token-nuevo");
    vi.useRealTimers();
  });

  it("un 401 SÍ es sesión muerta: anónimo y a login, como siempre", async () => {
    refreshSessionMock.mockRejectedValue({ statusCode: 401, message: "auth.invalid_token" });

    await bootstrapSession();

    expect(useSessionStore.getState().status).toBe("anonymous");
    expect(useAuthStore.getState().accessToken).toBeNull();
    // Sin reintentos: insistir con una sesión muerta no la revive.
    expect(refreshSessionMock).toHaveBeenCalledTimes(1);
  });

  it("una sesión muerta al recargar borra el borrador de la carga rápida (F10-SEC2-24)", async () => {
    localStorage.setItem("sellpoint.quickCatalog", "{}");
    refreshSessionMock.mockRejectedValue({ statusCode: 401, message: "auth.invalid_token" });

    await bootstrapSession();

    expect(localStorage.getItem("sellpoint.quickCatalog")).toBeNull();
  });

  it("un fallo temporal NO borra el borrador: la sesión puede seguir viva", async () => {
    vi.useFakeTimers();
    localStorage.setItem("sellpoint.quickCatalog", "{}");
    refreshSessionMock.mockRejectedValue({ statusCode: 0, message: "Network Error" });

    const enCurso = bootstrapSession();
    await vi.runAllTimersAsync();
    await enCurso;

    expect(localStorage.getItem("sellpoint.quickCatalog")).toBe("{}");
    localStorage.removeItem("sellpoint.quickCatalog");
    vi.useRealTimers();
  });

  it("un fallo de RED tampoco borra la sesión", async () => {
    vi.useFakeTimers();
    refreshSessionMock.mockRejectedValue({ statusCode: 0, message: "Network Error" });

    const enCurso = bootstrapSession();
    await vi.runAllTimersAsync();
    await enCurso;

    expect(useSessionStore.getState().status).toBe("unavailable");
    vi.useRealTimers();
  });

  describe("en la pestaña de «Ver como»", () => {
    const visto = { ...demoUser, viewAs: { expiresAt: "2026-12-20T12:30:00.000Z" } };

    beforeEach(() => {
      sessionStorage.clear();
      startViewAs("jwt-vista");
    });
    afterEach(() => sessionStorage.clear());

    it("entra con el token de la vista y NUNCA usa la cookie del operador", async () => {
      getMeMock.mockResolvedValue(visto);

      await bootstrapSession();

      expect(refreshSessionMock).not.toHaveBeenCalled();
      expect(useAuthStore.getState().accessToken).toBe("jwt-vista");
      expect(useAuthStore.getState().user).toEqual(visto);
      expect(useSessionStore.getState().status).toBe("authenticated");
    });

    it("si la vista venció, termina: no cae a la cuenta del operador", async () => {
      getMeMock.mockRejectedValue({ statusCode: 401 });

      await bootstrapSession();

      expect(refreshSessionMock).not.toHaveBeenCalled();
      expect(useAuthStore.getState().accessToken).toBeNull();
      expect(viewAsToken()).toBeNull();
      expect(isViewAsTab()).toBe(true);
      expect(useSessionStore.getState().status).toBe("anonymous");
    });

    it("recargar una vista terminada no toca la red", async () => {
      closeViewAs();

      await bootstrapSession();

      expect(refreshSessionMock).not.toHaveBeenCalled();
      expect(getMeMock).not.toHaveBeenCalled();
      expect(useSessionStore.getState().status).toBe("anonymous");
    });

    it("un enlace con un token que no es de «Ver como» no abre una sesión", async () => {
      getMeMock.mockResolvedValue(demoUser);

      await bootstrapSession();

      expect(useAuthStore.getState().accessToken).toBeNull();
      expect(useAuthStore.getState().user).toBeNull();
      expect(viewAsToken()).toBeNull();
    });

    it("no borra el borrador de la carga rápida que el operador tiene en su pestaña", async () => {
      localStorage.setItem("sellpoint.quickCatalog", "borrador del operador");
      getMeMock.mockRejectedValue({ statusCode: 401 });

      await bootstrapSession();

      expect(localStorage.getItem("sellpoint.quickCatalog")).toBe("borrador del operador");
      localStorage.clear();
    });
  });

  /**
   * F10-OFFLINE (2026-12-24). La app se abrió sin red y quedó en «no
   * disponible». Al volver la red seguía así hasta que alguien recargara, y la
   * consulta de precios decía «Sin conexión» con la red ya de vuelta.
   */
  describe("una sesión que no se pudo confirmar se recupera sola", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    async function openWithoutNetwork() {
      refreshSessionMock.mockRejectedValue(new Error("Network Error"));
      const { unmount } = renderHook(() => useSessionBootstrap());
      await vi.advanceTimersByTimeAsync(5_000);
      expect(useSessionStore.getState().status).toBe("unavailable");
      return unmount;
    }
    const networkIsBack = () => {
      refreshSessionMock.mockResolvedValue({ accessToken: "jwt-revivido", expiresIn: 900 });
      getMeMock.mockResolvedValue(demoUser);
    };

    it("en cuanto el equipo avisa que volvió la red", async () => {
      const unmount = await openWithoutNetwork();
      networkIsBack();

      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(0);

      expect(useSessionStore.getState().status).toBe("authenticated");
      expect(useAuthStore.getState().user).toEqual(demoUser);
      unmount();
    });

    it("cada 30 segundos, porque con el módem encendido y sin internet nadie avisa", async () => {
      const unmount = await openWithoutNetwork();
      networkIsBack();

      await vi.advanceTimersByTimeAsync(30_000);

      expect(useSessionStore.getState().status).toBe("authenticated");
      unmount();
    });

    it("mientras reintenta y falla, sigue «no disponible»: la pantalla no parpadea", async () => {
      const unmount = await openWithoutNetwork();
      const seen = new Set<string>();
      const stop = useSessionStore.subscribe((s) => seen.add(s.status));

      await vi.advanceTimersByTimeAsync(60_000);

      expect([...seen].filter((status) => status !== "unavailable")).toEqual([]);
      expect(useSessionStore.getState().status).toBe("unavailable");
      stop();
      unmount();
    });

    it("con la sesión confirmada no vuelve a preguntar", async () => {
      networkIsBack();
      const { unmount } = renderHook(() => useSessionBootstrap());
      await vi.advanceTimersByTimeAsync(0);

      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(120_000);

      expect(refreshSessionMock).toHaveBeenCalledTimes(1);
      unmount();
    });

    it("si alguien entró mientras reintentaba, no le quita su sesión", async () => {
      const unmount = await openWithoutNetwork();
      window.dispatchEvent(new Event("online"));
      useAuthStore.getState().setAuth("jwt-de-quien-entró", demoUser);

      await vi.advanceTimersByTimeAsync(10_000);

      expect(useAuthStore.getState().accessToken).toBe("jwt-de-quien-entró");
      expect(useSessionStore.getState().status).toBe("authenticated");
      unmount();
    });
  });

  /**
   * Cerró su sesión sin red: la cookie sigue ahí, porque solo el servidor puede
   * borrarla. Sin esto, el siguiente que abriera la app entraría a su cuenta.
   */
  describe("una sesión que se cerró sin red", () => {
    const logoutMock = vi.mocked(logout);
    beforeEach(() => markPendingLogout());
    afterEach(() => localStorage.clear());

    it("se termina de cerrar al abrir la app con red, y no revive", async () => {
      logoutMock.mockResolvedValue(undefined);

      await bootstrapSession();

      expect(logoutMock).toHaveBeenCalledTimes(1);
      expect(refreshSessionMock).not.toHaveBeenCalled();
      expect(useSessionStore.getState().status).toBe("anonymous");
      expect(hasPendingLogout()).toBe(false);
    });

    it("si todavía no hay red tampoco revive, y se cierra en cuanto vuelve", async () => {
      logoutMock.mockRejectedValue(new Error("Network Error"));
      const { unmount } = renderHook(() => useSessionBootstrap());
      await vi.waitFor(() => expect(useSessionStore.getState().status).toBe("anonymous"));
      expect(refreshSessionMock).not.toHaveBeenCalled();
      expect(hasPendingLogout()).toBe(true);

      logoutMock.mockResolvedValue(undefined);
      window.dispatchEvent(new Event("online"));

      await vi.waitFor(() => expect(hasPendingLogout()).toBe(false));
      unmount();
    });

    it("la pestaña de «Ver como» no deja anotado un cierre que le tocaría al operador", () => {
      localStorage.clear();
      startViewAs("jwt-vista");

      markPendingLogout();

      closeViewAs();
      sessionStorage.clear();
      expect(hasPendingLogout()).toBe(false);
    });

    it("la pestaña de «Ver como» no cierra la sesión del operador", async () => {
      startViewAs("jwt-vista");
      getMeMock.mockResolvedValue({ ...demoUser, viewAs: { by: "Soporte" } } as never);

      await bootstrapSession();

      expect(logoutMock).not.toHaveBeenCalled();
      expect(useSessionStore.getState().status).toBe("authenticated");
      sessionStorage.clear();
    });
  });

  it("en la puerta de la vista (/view-as) no se renueva la sesión del operador", async () => {
    window.history.replaceState(null, "", "/view-as#token=jwt-vista");

    await bootstrapSession();

    expect(refreshSessionMock).not.toHaveBeenCalled();
    expect(useSessionStore.getState().status).toBe("pending");
    window.history.replaceState(null, "", "/");
  });
});
