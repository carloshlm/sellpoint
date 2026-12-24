import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as posApi from "@/lib/pos/api";
import { useCartStore } from "@/stores/cart.store";
import { CartSearch } from "./cart-search";

vi.mock("@/components/pos/barcode-scanner", () => ({ BarcodeScanner: () => null }));
vi.mock("@/lib/pos/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pos/api")>()),
  lookup: vi.fn(),
}));
const lookupMock = vi.mocked(posApi.lookup);

/**
 * F10-OFFLINE-04 — el servidor no contesta y el equipo dice que hay red.
 *
 * Ahí no sale el aviso de «Sin conexión» (`OfflineBanner` solo mira la red del
 * equipo), y el buscador se quedaba mudo: se escribe y no pasa nada.
 */
async function renderSearch() {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <CartSearch /> }),
    history: createMemoryHistory(),
  });
  await act(() => router.load());
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <I18nextProvider i18n={createI18n()}>
        <RouterProvider router={router as never} />
      </I18nextProvider>
    </QueryClientProvider>,
  );
  return screen.getByRole("textbox");
}

describe("el buscador de la caja con el servidor caído (F10-OFFLINE-04)", () => {
  beforeEach(() => {
    lookupMock.mockReset();
    useCartStore.setState({ lines: [], pendingScans: 0 });
  });

  it.each([0, 502, 503])("con un fallo %i lo dice y ofrece consultar precios", async (code) => {
    lookupMock.mockRejectedValue({ statusCode: code });
    await userEvent.type(await renderSearch(), "jabon");

    expect(await screen.findByRole("alert")).toHaveTextContent("El servidor no responde.");
    expect(screen.getByRole("link", { name: "Consultar precios" })).toHaveAttribute(
      "href",
      "/price-check",
    );
  });

  it("también al escanear: el código vuelve al campo y se ve por qué", async () => {
    lookupMock.mockRejectedValue({ statusCode: 502 });
    const input = await renderSearch();
    await userEvent.type(input, "7501055300075{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent("El servidor no responde.");
    expect(input).toHaveValue("7501055300075");
  });

  it("si el servidor contestó que no, no es un problema de conexión", async () => {
    lookupMock.mockRejectedValue({ statusCode: 409 });
    await userEvent.type(await renderSearch(), "jabon");

    await vi.waitFor(() => expect(lookupMock).toHaveBeenCalled());
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("al borrar el texto el aviso se va", async () => {
    lookupMock.mockRejectedValue({ statusCode: 502 });
    const input = await renderSearch();
    await userEvent.type(input, "jabon");
    await screen.findByRole("alert");

    await userEvent.clear(input);

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
