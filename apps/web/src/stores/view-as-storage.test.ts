/**
 * «Ver como» (2026-12-20): el navegador del operador ya guarda SU carrito y SU
 * borrador de carga rápida. La pestaña de la vista no los lee ni los pisa.
 */
const OPERADOR = {
  "sellpoint.cart": JSON.stringify({ state: { owner: "operador", lines: [] }, version: 1 }),
  "sellpoint.quickCatalog": JSON.stringify({ state: { owner: "operador", lines: [] }, version: 1 }),
};

describe("los borradores en la pestaña de «Ver como»", () => {
  beforeEach(() => {
    vi.resetModules();
    sessionStorage.clear();
    localStorage.clear();
    for (const [clave, valor] of Object.entries(OPERADOR)) localStorage.setItem(clave, valor);
  });
  afterEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });

  it("ni el carrito ni la carga rápida tocan lo que guardó el operador", async () => {
    (await import("@/lib/auth/view-as")).startViewAs("jwt-vista");
    const { useCartStore } = await import("./cart.store");
    const { useQuickCatalogStore } = await import("./quick-catalog.store");

    expect(useCartStore.getState().owner).toBeNull();
    expect(useQuickCatalogStore.getState().owner).toBeNull();
    useCartStore.setState({ owner: "vista" });
    useQuickCatalogStore.setState({ owner: "vista" });

    expect({ ...localStorage }).toEqual(OPERADOR);
    expect(sessionStorage.getItem("sellpoint.cart")).toContain("vista");
    expect(sessionStorage.getItem("sellpoint.quickCatalog")).toContain("vista");
  });

  it("una pestaña normal los sigue guardando en el navegador", async () => {
    const { useCartStore } = await import("./cart.store");

    expect(useCartStore.getState().owner).toBe("operador");
    useCartStore.setState({ owner: "otro" });

    expect(localStorage.getItem("sellpoint.cart")).toContain("otro");
  });
});
