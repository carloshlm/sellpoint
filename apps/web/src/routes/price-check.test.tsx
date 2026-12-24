import { readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import { api } from "@/lib/api";
import { getMe, refreshSession } from "@/lib/auth/api";
import { __resetSessionBootstrapForTests } from "@/lib/auth/session-bootstrap";
import { memorySnapshotStore } from "@/lib/offline/memory-snapshot-store";
import { __setSnapshotStoreForTests, purgeAllPriceSnapshots } from "@/lib/offline/price-snapshot";
import {
  snapshotProduct,
  snapshotResponse,
  storedSnapshot,
} from "@/lib/offline/price-snapshot-fixture";
import type { StoredSnapshot } from "@/lib/offline/snapshot-store";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";

vi.mock("@/lib/auth/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/api")>()),
  refreshSession: vi.fn(),
  getMe: vi.fn(),
}));

/**
 * F10-OFFLINE-03 — «Consulta de precios»: lo que se ve cuando no hay red.
 *
 * Abre sin sesión y sin token, porque sin red no hay ninguno de los dos, y lee
 * solo la copia del equipo. No puede vender, cotizar ni agregar al carrito.
 */
const HOUR = 60 * 60_000;

const soap = snapshotProduct({
  id: "jabon",
  sku: "JAB-01",
  name: "Jabón de tocador",
  location: "Pasillo 3",
  presentations: [
    { id: "pieza", name: "Pieza", factor: "1", barcode: "7501055300075", code: null, price: "25" },
    {
      id: "caja",
      name: "Caja 12",
      factor: "12",
      barcode: "7501055300082",
      code: null,
      price: "270.5",
    },
    { id: "bolsa", name: "Bolsa", factor: "3", barcode: null, code: null, price: null },
  ],
});
const candle = snapshotProduct({ id: "vela", sku: "VEL-01", name: "Vela blanca" });
const sack = snapshotProduct({
  id: "costal",
  sku: "COS-01",
  name: "Costal vacío",
  presentations: [],
});

let store: ReturnType<typeof memorySnapshotStore>;

function setOnline(value: boolean) {
  Object.defineProperty(navigator, "onLine", { value, configurable: true });
}

async function openScreen(language: "es" | "en" = "es") {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/price-check"] }),
  });
  await router.load();
  const i18n = createI18n();
  await i18n.changeLanguage(language);
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return router;
}

const saveCopy = (overrides: Partial<StoredSnapshot> = {}) =>
  store.replace(storedSnapshot({ products: [soap, candle, sack], ...overrides }));

const searchField = () => screen.findByRole("textbox", { name: "Buscar producto" });

describe("/price-check (F10-OFFLINE-03)", () => {
  beforeEach(() => {
    __resetSessionBootstrapForTests();
    sessionStorage.clear();
    useAuthStore.setState({ accessToken: null, user: null });
    store = memorySnapshotStore();
    __setSnapshotStoreForTests(store);
    // Sin red: el arranque no puede confirmar la sesión.
    vi.mocked(refreshSession).mockRejectedValue({ statusCode: 0 });
    vi.mocked(getMe).mockRejectedValue({ statusCode: 0 });
    setOnline(false);
  });

  afterEach(() => {
    setOnline(true);
    vi.restoreAllMocks();
  });

  it("sin red ni sesión abre, y dice de cuándo son los precios y que no se cobra", async () => {
    // 16:30 UTC son las 10:30 en Ciudad de México, la zona del negocio.
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-22T18:00:00.000Z"));
    await saveCopy({ syncedAt: Date.parse("2026-12-22T16:30:00.000Z") });

    await openScreen();

    expect(await screen.findByRole("heading", { name: "Consulta de precios" })).toBeInTheDocument();
    expect(await screen.findByTestId("price-check-status")).toHaveTextContent(
      "Sin conexión · precios del 22 dic, 10:30 · no se puede cobrar",
    );
  });

  it("en inglés dice lo mismo", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-22T18:00:00.000Z"));
    await saveCopy({ syncedAt: Date.parse("2026-12-22T16:30:00.000Z") });

    await openScreen("en");

    expect(await screen.findByTestId("price-check-status")).toHaveTextContent(
      /^Offline · prices as of Dec 22, 10:30\sAM · you can't charge$/,
    );
  });

  it("busca por nombre y enseña cada presentación con su precio, y la ubicación", async () => {
    await saveCopy();
    await openScreen();

    await userEvent.type(await searchField(), "jabon");

    const card = await screen.findByRole("listitem", { name: "Jabón de tocador" });
    expect(card).toHaveTextContent("JAB-01");
    expect(card).toHaveTextContent("Ubicación: Pasillo 3");
    const rows = within(card).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "Pieza$25.00",
      "Caja 12$270.50",
      "BolsaSin precio",
    ]);
    expect(screen.queryByText("Vela blanca")).not.toBeInTheDocument();
  });

  it("lo que no se vende sale con su nombre y dice que no tiene precio", async () => {
    await saveCopy();
    await openScreen();

    await userEvent.type(await searchField(), "costal");

    const card = await screen.findByRole("listitem", { name: "Costal vacío" });
    expect(card).toHaveTextContent("Sin precio");
    // Sin ubicación capturada no se pinta el renglón vacío.
    expect(card).not.toHaveTextContent("Ubicación");
  });

  it("la talla y el color salen junto al SKU solo si el nombre no los dice ya", async () => {
    const variant = { model: { code: "RUN", name: "Runner" }, variantValues: ["26", "Negro"] };
    await saveCopy({
      products: [
        snapshotProduct({ id: "a", sku: "RUN-1", name: "Runner · 26 · Negro", ...variant }),
        snapshotProduct({ id: "b", sku: "RUN-2", name: "Tenis de correr", ...variant }),
      ],
    });
    await openScreen();
    await userEvent.type(await searchField(), "runner");

    expect(await screen.findByText("RUN-1")).toBeInTheDocument();
    expect(screen.getByText("RUN-2 · 26 · Negro")).toBeInTheDocument();
  });

  it("el lector: el Enter lee el campo, aunque React no se haya enterado del código", async () => {
    await saveCopy();
    await openScreen();
    const input = (await searchField()) as HTMLInputElement;

    // Escribir en el DOM sin evento es lo que ve React cuando el lector va más rápido.
    input.value = "7501055300082";
    fireEvent.keyDown(input, { key: "Enter" });

    const card = await screen.findByRole("listitem", { name: "Jabón de tocador" });
    // Se escaneó la caja: su precio va primero.
    expect(within(card).getAllByRole("listitem")[0]).toHaveTextContent("Caja 12$270.50");
    // Queda seleccionado: el siguiente escaneo lo reemplaza en vez de pegarse.
    await waitFor(() => {
      expect(input.value).toBe("7501055300082");
      expect([input.selectionStart, input.selectionEnd]).toEqual([0, 13]);
    });
  });

  it("lo que no está lo dice con lo que se buscó", async () => {
    await saveCopy();
    await openScreen();
    await userEvent.type(await searchField(), "tornillo");
    expect(
      await screen.findByText("Ningún producto guardado coincide con «tornillo»."),
    ).toBeInTheDocument();
  });

  it("sin copia explica cómo se llena, y no ofrece buscar", async () => {
    await openScreen();
    expect(
      await screen.findByText("Este equipo todavía no tiene precios guardados"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  describe("una copia vieja", () => {
    it("a las 24 horas lo dice en rojo, con los precios todavía a la vista", async () => {
      await saveCopy({ syncedAt: Date.now() - 25 * HOUR });
      await openScreen();

      const status = await screen.findByTestId("price-check-status");
      expect(status).toHaveTextContent("Tienen más de un día y pueden haber cambiado.");
      expect(status).toHaveClass("bg-destructive");

      await userEvent.type(await searchField(), "jabon");
      expect(await screen.findByText("$25.00")).toBeInTheDocument();
    });

    it("a los 7 días ya no enseña precios; el nombre y la ubicación sí", async () => {
      await saveCopy({ syncedAt: Date.now() - 7 * 24 * HOUR });
      await openScreen();

      expect(await screen.findByTestId("price-check-status")).toHaveTextContent(
        "Tienen más de una semana: conéctate a internet para volver a verlos.",
      );
      await userEvent.type(await searchField(), "jabon");

      const card = await screen.findByRole("listitem", { name: "Jabón de tocador" });
      expect(card).toHaveTextContent("Ubicación: Pasillo 3");
      expect(document.body).not.toHaveTextContent("$");
      expect(card).not.toHaveTextContent("Sin precio");
    });

    it("reciente, el aviso no va en rojo", async () => {
      await saveCopy();
      await openScreen();
      expect(await screen.findByTestId("price-check-status")).not.toHaveClass("bg-destructive");
    });
  });

  it("si el negocio guarda sus precios sin impuesto, aclara que aquí ya lo traen", async () => {
    await saveCopy({ taxMode: "excluded" });
    await openScreen();
    expect(await screen.findByText("Los precios ya incluyen impuestos.")).toBeInTheDocument();
  });

  it("si la sesión resulta estar cerrada, la copia desaparece de la pantalla", async () => {
    await saveCopy();
    await openScreen();
    await userEvent.type(await searchField(), "jabon");
    expect(await screen.findByText("$25.00")).toBeInTheDocument();

    await act(() => purgeAllPriceSnapshots());

    expect(await screen.findByText("Este equipo todavía no tiene precios guardados")).toBeVisible();
    expect(screen.queryByText("$25.00")).not.toBeInTheDocument();
  });

  it("en la pestaña de «Ver como» no enseña la copia de la otra sesión", async () => {
    await saveCopy();
    sessionStorage.setItem("sellpoint.viewAs", "ended");
    await openScreen();
    expect(
      await screen.findByText("Este equipo todavía no tiene precios guardados"),
    ).toBeInTheDocument();
  });

  describe("con la sesión abierta", () => {
    beforeEach(() => {
      setOnline(true);
      useAuthStore.setState({
        accessToken: "jwt",
        user: buildAuthUser({ permissions: ["pos:sell"] }),
      });
    });

    it("con red la pone al día al abrir, no dice «Sin conexión» y ofrece volver a la caja", async () => {
      await saveCopy({ syncedAt: Date.now() - HOUR });
      const get = vi.spyOn(api, "get").mockResolvedValue({
        data: snapshotResponse({
          full: false,
          products: [{ ...candle, name: "Vela roja" }],
        }),
      });

      await openScreen();
      await userEvent.type(await searchField(), "vela");

      expect(await screen.findByText("Vela roja")).toBeInTheDocument();
      expect(get).toHaveBeenCalledWith("/pos/price-snapshot", expect.anything());
      expect(screen.getByTestId("price-check-status")).not.toHaveTextContent("Sin conexión");
      expect(screen.getByRole("link", { name: "Volver a la caja" })).toHaveAttribute(
        "href",
        "/pos",
      );
    });

    it("con el servidor caído dice «Sin conexión» aunque el equipo crea que hay red", async () => {
      await saveCopy({ syncedAt: Date.now() - HOUR });
      vi.spyOn(api, "get").mockRejectedValue({ statusCode: 502 });

      await openScreen();

      await waitFor(() =>
        expect(screen.getByTestId("price-check-status")).toHaveTextContent(/^Sin conexión · /),
      );
    });
  });

  /**
   * La pantalla solo CONSULTA. Se lee el código a propósito: que hoy no haya
   * un botón de vender no impide que alguien lo agregue mañana.
   */
  it("ni la ruta ni sus componentes conocen el carrito, la venta o la cotización", () => {
    for (const file of [
      "price-check.tsx",
      "../components/offline/price-check-screen.tsx",
      "../components/offline/price-check-result.tsx",
    ]) {
      const source = readFileSync(join(__dirname, file), "utf8");
      expect(source).not.toMatch(/cart\.store|lib\/pos\/|components\/pos\/|ProtectedRoute/);
    }
  });
});
