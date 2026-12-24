import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import { refreshSession } from "@/lib/auth/api";
import { __resetSessionBootstrapForTests } from "@/lib/auth/session-bootstrap";
import { memorySnapshotStore } from "@/lib/offline/memory-snapshot-store";
import { __setSnapshotStoreForTests } from "@/lib/offline/price-snapshot";
import { snapshotProduct, storedSnapshot } from "@/lib/offline/price-snapshot-fixture";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";
import { useAuthStore } from "@/stores/auth.store";

vi.mock("@/lib/auth/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/api")>()),
  refreshSession: vi.fn(),
}));

/**
 * F10-OFFLINE-04 — recargar la caja sin red, o con el servidor caído.
 *
 * Con el arranque DE VERDAD y no con el estado puesto a mano: lo que se cuida
 * es que un fallo temporal llegue a una pantalla con salida, y no al login.
 */
describe("ProtectedRoute sin poder confirmar la sesión (F10-OFFLINE-04)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    __resetSessionBootstrapForTests();
    sessionStorage.clear();
    useAuthStore.setState({ accessToken: null, user: null });
  });

  afterEach(() => vi.useRealTimers());

  async function openRegister() {
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/pos"] }),
    });
    await router.load();
    render(
      <I18nextProvider i18n={createI18n()}>
        <QueryClientProvider client={createQueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    // Los reintentos del arranque.
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    return router;
  }

  it.each([
    ["sin red", 0],
    ["con el servidor caído", 502],
  ])("%s se llega a los precios guardados, sin pasar por el login", async (_case, statusCode) => {
    vi.mocked(refreshSession).mockRejectedValue({ statusCode });
    const store = memorySnapshotStore();
    __setSnapshotStoreForTests(store);
    await store.replace(
      storedSnapshot({ products: [snapshotProduct({ id: "a", name: "Jabón de tocador" })] }),
    );

    const router = await openRegister();
    await userEvent.click(await screen.findByRole("link", { name: "Consultar precios" }));

    expect(router.state.location.pathname).toBe("/price-check");
    expect(await screen.findByTestId("price-check-status")).toHaveTextContent("Sin conexión");
    await userEvent.type(screen.getByRole("textbox"), "jabon");
    expect(await screen.findByText("$25.00")).toBeInTheDocument();
  });

  it("en «Ver como» solo ofrece reintentar", async () => {
    sessionStorage.setItem("sellpoint.viewAs", "token");
    vi.mocked(refreshSession).mockRejectedValue({ statusCode: 0 });
    await openRegister();

    expect(await screen.findByTestId("session-unavailable")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Consultar precios" })).not.toBeInTheDocument();
  });
});
