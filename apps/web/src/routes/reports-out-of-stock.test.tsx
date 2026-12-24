import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/stores/auth.store";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { createI18n } from "../i18n";
import * as catalogApi from "../lib/catalog/api";
import { createQueryClient } from "../lib/query-client";
import * as reportsApi from "../lib/reports/api";
import * as warehousesApi from "../lib/warehouses/api";
import { routeTree } from "../routeTree.gen";

vi.mock("../lib/reports/api");
vi.mock("../lib/catalog/api");
vi.mock("../lib/warehouses/api");

const mocked = vi.mocked(reportsApi);
const mockedCatalog = vi.mocked(catalogApi);
const mockedWarehouses = vi.mocked(warehousesApi);

const NORTH_ID = "0b7f6d1e-5a3c-4e2b-9d8f-1c2b3a4d5e6f";

const buildRow = (
  overrides: Partial<reportsApi.OutOfStockReportRow> = {},
): reportsApi.OutOfStockReportRow => ({
  productId: "p-aceite",
  sku: "ACE-1",
  name: "Aceite",
  baseUnit: "unit",
  lastSaleOn: null,
  soldLast30Days: "0",
  stockMin: "0",
  ...overrides,
});

const ROWS = [
  buildRow(),
  buildRow({
    productId: "p-bujia",
    sku: "BUJ-1",
    name: "Bujía",
    lastSaleOn: "2026-12-20",
    soldLast30Days: "7",
    stockMin: "10",
  }),
  buildRow({
    productId: "p-harina",
    sku: "HAR-1",
    name: "Harina",
    baseUnit: "kg",
    lastSaleOn: "2026-12-23",
    soldLast30Days: "1.25",
  }),
];

const buildPage = (rows: reportsApi.OutOfStockReportRow[], total = rows.length, page = 1) => ({
  rows,
  total,
  page,
  pageSize: 20,
});

const demoUser = (permissions: string[]): AuthUser =>
  buildAuthUser({
    email: "dueno@demo.test",
    permissions,
    tenant: buildTenantBlock({ id: "t1", name: "Demo" }),
  });

async function renderReport({
  language = "es",
  permissions = ["reports:read", "products:read", "products:manage"],
}: {
  language?: "es" | "en";
  permissions?: string[];
} = {}) {
  useAuthStore.getState().setAuth("jwt", { ...demoUser(permissions), locale: language });
  const i18n = createI18n();
  await i18n.changeLanguage(language);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/reports/out-of-stock"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  const report = await screen.findByTestId("out-of-stock-report");
  return { user: userEvent.setup(), report };
}

const cellsOf = (report: HTMLElement, name: string) =>
  within(within(report).getByText(name).closest("tr") as HTMLElement)
    .getAllByRole("cell")
    .map((c) => c.textContent);

/**
 * S7 — «Agotados» (Carlos, 2026-12-24): «Crea un Reporte de Agotados y que
 * pueda desactivar productos del catálogo».
 */
describe("Reporte de agotados (S7)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.getOutOfStockReport.mockResolvedValue(buildPage(ROWS));
    mocked.downloadOutOfStockReport.mockResolvedValue(undefined);
    mockedCatalog.deactivateProducts.mockResolvedValue({ deactivated: [], rejected: [] });
    mockedWarehouses.listWarehouses.mockResolvedValue([
      { id: "w-central", code: "WH-1", name: "Central", isActive: true },
      { id: NORTH_ID, code: "WH-2", name: "Norte", isActive: true },
    ] as Awaited<ReturnType<typeof warehousesApi.listWarehouses>>);
  });

  it("cada producto dice su código, su última venta, lo vendido en 30 días y su mínimo", async () => {
    const { report } = await renderReport({ permissions: ["reports:read", "products:read"] });
    await within(report).findByText("Aceite");

    expect(screen.getByRole("heading", { level: 1, name: "Agotados" })).toBeInTheDocument();
    expect(
      within(report)
        .getAllByRole("columnheader")
        .map((c) => c.textContent),
    ).toEqual(["Código interno", "Producto", "Última venta", "Vendido en 30 días", "Mínimo"]);
    // Lo que nunca se vendió lo dice; un mínimo en cero es «no llevo control».
    expect(cellsOf(report, "Aceite")).toEqual(["ACE-1", "Aceite", "Nunca", "0 piezas", "—"]);
    expect(cellsOf(report, "Bujía")).toEqual([
      "BUJ-1",
      "Bujía",
      "20 dic 2026",
      "7 piezas",
      "10 piezas",
    ]);
    expect(cellsOf(report, "Harina")[3]).toBe("1.250 kilogramos");
    expect(within(report).getByRole("link", { name: "Bujía" })).toHaveAttribute(
      "href",
      expect.stringContaining("p-bujia"),
    );
  });

  it("filtra por texto y por sucursal, y el Excel lleva los mismos filtros", async () => {
    const { user, report } = await renderReport();
    await within(report).findByText("Aceite");
    expect(mocked.getOutOfStockReport).toHaveBeenCalledWith({ page: 1, pageSize: 20 });

    await user.type(within(report).getByLabelText("Buscar producto"), "buj");
    await user.selectOptions(await within(report).findByLabelText("Sucursal"), NORTH_ID);

    await waitFor(() =>
      expect(mocked.getOutOfStockReport).toHaveBeenLastCalledWith({
        search: "buj",
        warehouseId: NORTH_ID,
        page: 1,
        pageSize: 20,
      }),
    );
    await user.click(within(report).getByRole("button", { name: "Exportar Excel" }));
    expect(mocked.downloadOutOfStockReport).toHaveBeenCalledWith({
      search: "buj",
      warehouseId: NORTH_ID,
    });
  });

  it("sin permiso de editar productos solo se lee: ni casillas ni botón", async () => {
    const { report } = await renderReport({ permissions: ["reports:read", "products:read"] });
    await within(report).findByText("Aceite");

    expect(within(report).queryByRole("checkbox")).not.toBeInTheDocument();
    expect(within(report).queryByRole("button", { name: /Desactivar/ })).not.toBeInTheDocument();
  });

  it("desactiva uno: pide confirmar con su nombre y dice que salió bien", async () => {
    mockedCatalog.deactivateProducts.mockResolvedValue({
      deactivated: [{ id: "p-bujia", sku: "BUJ-1", name: "Bujía" }],
      rejected: [],
    });
    const { user, report } = await renderReport();
    await within(report).findByText("Bujía");
    const button = within(report).getByRole("button", { name: "Desactivar" });
    expect(button).toBeDisabled();

    await user.click(within(report).getByRole("checkbox", { name: "Seleccionar Bujía" }));
    await user.click(within(report).getByRole("button", { name: "Desactivar (1)" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Vas a desactivar «Bujía».");
    expect(dialog).toHaveTextContent("puedes reactivarlo");
    // Preguntar no es hacer.
    expect(mockedCatalog.deactivateProducts).not.toHaveBeenCalled();
    const callsBefore = mocked.getOutOfStockReport.mock.calls.length;
    await user.click(within(dialog).getByRole("button", { name: "Desactivar" }));

    await waitFor(() => expect(mockedCatalog.deactivateProducts).toHaveBeenCalledWith(["p-bujia"]));
    expect(await screen.findByTestId("out-of-stock-done")).toHaveTextContent(
      "Se desactivó 1 producto.",
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    // La lista se vuelve a pedir y la selección queda limpia.
    await waitFor(() =>
      expect(mocked.getOutOfStockReport.mock.calls.length).toBeGreaterThan(callsBefore),
    );
    expect(within(report).getByRole("button", { name: "Desactivar" })).toBeDisabled();
  });

  it("varios a la vez: los que no se pueden se dicen por nombre, con dónde queda existencia", async () => {
    mockedCatalog.deactivateProducts.mockResolvedValue({
      deactivated: [
        { id: "p-aceite", sku: "ACE-1", name: "Aceite" },
        { id: "p-harina", sku: "HAR-1", name: "Harina" },
      ],
      rejected: [
        {
          id: "p-bujia",
          sku: "BUJ-1",
          name: "Bujía",
          code: "products.stock_in_warehouses",
          message: "No se puede desactivar: el producto todavía tiene existencias.",
          warehouses: [{ name: "Norte", quantity: "4" }],
        },
      ],
    });
    const { user, report } = await renderReport();
    await within(report).findByText("Bujía");

    await user.click(within(report).getByRole("checkbox", { name: "Seleccionar toda la página" }));
    await user.click(within(report).getByRole("button", { name: "Desactivar (3)" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Vas a desactivar 3 productos: Aceite, Bujía y Harina.");
    await user.click(within(dialog).getByRole("button", { name: "Desactivar" }));

    expect(mockedCatalog.deactivateProducts).toHaveBeenCalledWith([
      "p-aceite",
      "p-bujia",
      "p-harina",
    ]);
    expect(await screen.findByTestId("out-of-stock-done")).toHaveTextContent(
      "Se desactivaron 2 productos.",
    );
    const rejection = screen.getByTestId("out-of-stock-rejected");
    expect(rejection).toHaveTextContent("Bujía");
    expect(rejection).toHaveTextContent("todavía tiene existencias");
    expect(rejection).toHaveTextContent("Norte: 4");
    expect(rejection).not.toHaveTextContent("Aceite");
  });

  it("cancelar no desactiva nada, y si falla el servidor el motivo sale en el diálogo", async () => {
    mockedCatalog.deactivateProducts.mockRejectedValue({
      statusCode: 500,
      code: "common.internal",
      message: "Algo salió mal.",
    });
    const { user, report } = await renderReport();
    await within(report).findByText("Aceite");
    await user.click(within(report).getByRole("checkbox", { name: "Seleccionar Aceite" }));
    await user.click(within(report).getByRole("button", { name: "Desactivar (1)" }));
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancelar" }),
    );
    expect(mockedCatalog.deactivateProducts).not.toHaveBeenCalled();

    await user.click(within(report).getByRole("button", { name: "Desactivar (1)" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Desactivar" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Algo salió mal.");
    expect(screen.queryByTestId("out-of-stock-done")).not.toBeInTheDocument();
  });

  it("cambiar de página o de filtro suelta la selección: solo se desactiva lo que se ve", async () => {
    mocked.getOutOfStockReport.mockImplementation(async ({ page = 1 }) =>
      page === 1
        ? buildPage(ROWS, 21)
        : buildPage([buildRow({ productId: "p-zapato", name: "Zapato" })], 21, 2),
    );
    const { user, report } = await renderReport();
    await within(report).findByText("Aceite");
    await user.click(within(report).getByRole("checkbox", { name: "Seleccionar Aceite" }));

    await user.click(within(report).getByRole("button", { name: "Siguiente" }));
    await within(report).findByText("Zapato");

    expect(within(report).getByRole("button", { name: "Desactivar" })).toBeDisabled();
  });

  it("si se vacía la última página, regresa a la anterior", async () => {
    let isDeactivated = false;
    mocked.getOutOfStockReport.mockImplementation(async ({ page = 1 }) =>
      page === 1
        ? buildPage(ROWS, isDeactivated ? 20 : 21)
        : buildPage(
            isDeactivated ? [] : [buildRow({ productId: "p-zapato", name: "Zapato" })],
            isDeactivated ? 20 : 21,
            2,
          ),
    );
    mockedCatalog.deactivateProducts.mockImplementation(async () => {
      isDeactivated = true;
      return { deactivated: [{ id: "p-zapato", sku: "Z", name: "Zapato" }], rejected: [] };
    });
    const { user, report } = await renderReport();
    await within(report).findByText("Aceite");
    await user.click(within(report).getByRole("button", { name: "Siguiente" }));
    await user.click(await within(report).findByRole("checkbox", { name: "Seleccionar Zapato" }));
    await user.click(within(report).getByRole("button", { name: "Desactivar (1)" }));
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Desactivar" }),
    );

    expect(await within(report).findByText("Aceite")).toBeInTheDocument();
  });

  it("sin agotados lo dice, y en inglés todo sale en inglés", async () => {
    mocked.getOutOfStockReport.mockResolvedValue(buildPage([]));
    const { report } = await renderReport({ language: "en" });

    expect(await within(report).findByText("Nothing is out of stock.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Out of stock" })).toBeInTheDocument();
    expect(within(report).getByRole("note")).toHaveTextContent("Active products with no stock");
  });
});
