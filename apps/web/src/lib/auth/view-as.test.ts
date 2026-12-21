import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import {
  closeViewAs,
  forgetViewAs,
  isViewAsTab,
  startViewAs,
  tabStorage,
  viewAsToken,
} from "./view-as";

describe("la pestaña de «Ver como»", () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    useAuthStore.getState().clearAuth();
  });

  it("una pestaña normal no lo es, y guarda sus borradores en el navegador", () => {
    expect(isViewAsTab()).toBe(false);
    expect(viewAsToken()).toBeNull();
    expect(tabStorage()).toBe(localStorage);
  });

  it("al empezar guarda el token en ESTA pestaña y los borradores van aparte", () => {
    expect(startViewAs("jwt-vista")).toBe(true);

    expect(viewAsToken()).toBe("jwt-vista");
    expect(tabStorage()).toBe(sessionStorage);
    expect(localStorage).toHaveLength(0);
  });

  it("al terminar se borra el token y la sesión, pero la pestaña sigue marcada", () => {
    startViewAs("jwt-vista");
    useAuthStore.getState().setAuth("jwt-vista", buildAuthUser());

    closeViewAs();

    expect(viewAsToken()).toBeNull();
    expect(isViewAsTab()).toBe(true);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain("jwt-vista");
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
  });

  it("olvidarla la vuelve una pestaña normal", () => {
    startViewAs("jwt-vista");
    forgetViewAs();

    expect(isViewAsTab()).toBe(false);
  });

  it("si el navegador no deja guardar, avisa: seguir abriría la cuenta del operador", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("QuotaExceededError");
    });

    expect(startViewAs("jwt-vista")).toBe(false);
    expect(isViewAsTab()).toBe(false);
    setItem.mockRestore();
  });
});
