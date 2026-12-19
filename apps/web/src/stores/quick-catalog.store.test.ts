import { buildAuthUser } from "@/test/auth-fixture";
import { useAuthStore } from "./auth.store";
import { useQuickCatalogStore } from "./quick-catalog.store";

/** Lo que el navegador tiene guardado del borrador, o `null` si no hay nada. */
function guardado(): { state: { owner: string | null; lines: unknown[] } } | null {
  const crudo = localStorage.getItem("sellpoint.quickCatalog");
  return crudo === null ? null : JSON.parse(crudo);
}

/**
 * F10-SEC2-24 — al cerrar sesión, la computadora no guarda ningún borrador.
 *
 * El borrador de la carga rápida se guarda en el navegador para que una
 * recarga no borre media hora de escaneo. El sello de dueño lo descartaba al
 * entrar con OTRA cuenta, pero mientras tanto seguía en `localStorage`, legible
 * para quien usara la computadora después. Ahora se vacía al DEJAR una
 * identidad, con la misma regla que el carrito.
 */
describe("el borrador de la carga rápida muere con la sesión (F10-SEC2-24)", () => {
  beforeEach(() => {
    useAuthStore.getState().clearAuth();
    useQuickCatalogStore.setState({ owner: null, lines: [] });
  });

  function escanearComoAna(): void {
    useAuthStore.getState().setAuth("jwt-a", buildAuthUser({ id: "user-a" }));
    useQuickCatalogStore.getState().claim("tenant-1:user-a");
    useQuickCatalogStore.getState().add("7501055363057");
  }

  it("cerrar sesión vacía el borrador en memoria y en el navegador", () => {
    escanearComoAna();
    expect(guardado()?.state.lines).toHaveLength(1);

    useAuthStore.getState().clearAuth();

    expect(useQuickCatalogStore.getState().lines).toEqual([]);
    expect(guardado()?.state).toEqual({ owner: null, lines: [] });
  });

  it("entrar con otra cuenta sin cerrar sesión también lo vacía", () => {
    escanearComoAna();

    useAuthStore.getState().setAuth("jwt-b", buildAuthUser({ id: "user-b" }));

    expect(useQuickCatalogStore.getState().lines).toEqual([]);
    expect(guardado()?.state.lines).toEqual([]);
  });

  it("renovar el token o cambiar el idioma NO lo vacía: es la misma sesión", () => {
    escanearComoAna();
    const ana = useAuthStore.getState().user;
    if (ana === null) throw new Error("sin sesión");

    useAuthStore.getState().setToken("jwt-a-renovado");
    useAuthStore.getState().setUser({ ...ana, locale: "en" });

    expect(useQuickCatalogStore.getState().lines).toHaveLength(1);
    expect(guardado()?.state.lines).toHaveLength(1);
  });
});
