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
import { createQueryClient } from "../lib/query-client";
import * as reportsApi from "../lib/reports/api";
import { routeTree } from "../routeTree.gen";

vi.mock("../lib/reports/api");

const mocked = vi.mocked(reportsApi);

const BREAD_ID = "3f2b9c1e-8d4a-4b6f-9a1c-2e7d5f0a1b3c";

const buildRow = (
  overrides: Partial<reportsApi.MarginsReportRow> = {},
): reportsApi.MarginsReportRow => ({
  productId: BREAD_ID,
  presentationId: `${overrides.name ?? "pan"}-${overrides.presentation ?? "pieza"}`,
  sku: "PAN-001",
  name: "Pan de caja",
  presentation: "Pieza",
  isDefaultSale: true,
  cost: "12.00",
  price: "10.00",
  profit: "-2.00",
  margin: -20,
  status: "loss",
  ...overrides,
});

const ROWS: reportsApi.MarginsReportRow[] = [
  buildRow(),
  buildRow({
    name: "Queso",
    presentation: "Kilogramo",
    cost: "200.00",
    price: "200.00",
    profit: "0.00",
    margin: 0,
    status: "break-even",
  }),
  buildRow({
    name: "Arroz",
    cost: "95.00",
    price: "100.00",
    profit: "5.00",
    margin: 5,
    status: "low",
  }),
  buildRow({
    name: "Refresco",
    presentation: "Caja",
    isDefaultSale: false,
    cost: "150.00",
    price: "200.00",
    profit: "50.00",
    margin: 25,
    status: "healthy",
  }),
  buildRow({ name: "Misterio", cost: null, profit: null, margin: null, status: "no-cost" }),
  buildRow({ name: "Insumo", price: null, profit: null, margin: null, status: "no-price" }),
];

const demoUser = (permissions: string[]): AuthUser =>
  buildAuthUser({
    email: "gerente@demo.test",
    permissions,
    tenant: buildTenantBlock({ id: "t1", name: "Demo" }),
  });

async function renderReport({
  language = "es",
  permissions = ["reports:read", "products:read"],
}: {
  language?: "es" | "en";
  permissions?: string[];
} = {}) {
  useAuthStore.getState().setAuth("jwt", { ...demoUser(permissions), locale: language });
  const i18n = createI18n();
  await i18n.changeLanguage(language);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/reports/margins"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

const cellsOf = (report: HTMLElement, name: string) =>
  within(within(report).getByText(name).closest("tr") as HTMLElement)
    .getAllByRole("cell")
    .map((c) => c.textContent);

/** S6 — «Costo contra precio» (Carlos, 2026-12-24). */
describe("Reporte de costo contra precio (S6)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.getMarginsReport.mockResolvedValue({
      rows: ROWS,
      summary: { losing: 1, withoutCost: 1, averageMargin: 10.4 },
      lowMarginPct: 10,
      total: 6,
      page: 1,
      pageSize: 20,
    });
    mocked.downloadMarginsReport.mockResolvedValue(undefined);
  });

  it("abre ordenado por margen, de menor a mayor, y regresa a Reportes", async () => {
    await renderReport();

    const heading = await screen.findByRole("heading", { level: 1, name: "Costo contra precio" });
    expect(
      within(heading.closest("header") as HTMLElement).getByRole("link", {
        name: "Volver a Reportes",
      }),
    ).toHaveAttribute("href", "/reports");
    await waitFor(() =>
      expect(mocked.getMarginsReport).toHaveBeenCalledWith({
        sortBy: "margin",
        sortDir: "asc",
        page: 1,
        pageSize: 20,
      }),
    );
  });

  it("dice con qué costo compara, en una frase corta", async () => {
    await renderReport();

    expect(await screen.findByRole("note")).toHaveTextContent(
      "Compara el precio y el costo de hoy, sin impuesto, de una pieza o un empaque. El costo es el mismo que guarda cada venta: el de la ficha del producto o, si no lo tiene, el promedio de tus compras.",
    );
  });

  it("cada presentación dice su costo, su precio, su utilidad, su margen y su estado", async () => {
    await renderReport();
    const report = await screen.findByTestId("margins-report");
    await within(report).findByText("Pan de caja");

    expect(
      within(report)
        .getAllByRole("columnheader")
        .map((c) => c.textContent),
    ).toEqual([
      "Código interno",
      "Producto",
      "Presentación",
      "Costo",
      "Precio sin impuesto",
      "Utilidad",
      "Margen",
      "Estado",
    ]);
    expect(cellsOf(report, "Pan de caja")).toEqual([
      "PAN-001",
      "Pan de caja",
      "Pieza",
      "$12.00",
      "$10.00",
      "-$2.00",
      "-20%",
      "Pierdes",
    ]);
    expect(within(report).getByText("-$2.00")).toHaveClass("text-destructive");
    expect(cellsOf(report, "Queso").slice(5)).toEqual(["$0.00", "0%", "Sin ganancia"]);
    expect(cellsOf(report, "Arroz").slice(5)).toEqual(["$5.00", "5%", "Margen bajo"]);
    expect(cellsOf(report, "Refresco").slice(5)).toEqual(["$50.00", "25%", "Bien"]);
  });

  it("sin costo o sin precio lo dice, y nunca pinta un 0%", async () => {
    await renderReport();
    const report = await screen.findByTestId("margins-report");
    await within(report).findByText("Misterio");

    expect(cellsOf(report, "Misterio").slice(3)).toEqual(["—", "$10.00", "—", "—", "Sin costo"]);
    expect(cellsOf(report, "Insumo").slice(3)).toEqual(["$12.00", "—", "—", "—", "Sin precio"]);
  });

  it("el resumen de lo filtrado: cuántas pierden, cuántas sin costo y el margen promedio", async () => {
    await renderReport();

    const summary = await screen.findByTestId("margins-report-summary");
    expect(summary).toHaveAccessibleName("Resumen de lo filtrado");
    expect(within(summary).getByText("Pierdes").nextElementSibling).toHaveTextContent("1");
    expect(within(summary).getByText("Sin costo").nextElementSibling).toHaveTextContent("1");
    expect(within(summary).getByText("Margen promedio").nextElementSibling).toHaveTextContent(
      "10.4%",
    );
    expect(within(summary).getByText("Como si vendieras una de cada una.")).toBeInTheDocument();
  });

  it("ordena por margen, utilidad y nombre, y vuelve a la página 1", async () => {
    await renderReport();
    await screen.findByText("Pan de caja");
    const user = userEvent.setup();

    const expectLastQuery = (sortBy: string, sortDir: string) =>
      waitFor(() =>
        expect(mocked.getMarginsReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ sortBy, sortDir, page: 1 }),
        ),
      );
    await user.click(screen.getByRole("button", { name: "Margen" }));
    await expectLastQuery("margin", "desc");
    await user.click(screen.getByRole("button", { name: "Utilidad" }));
    await expectLastQuery("profit", "asc");
    await user.click(screen.getByRole("button", { name: "Producto" }));
    await expectLastQuery("name", "asc");
    // Lo que el API no sabe ordenar no ofrece ordenarse.
    expect(screen.queryByRole("button", { name: "Costo" })).not.toBeInTheDocument();
  });

  it("filtra por texto, por estado y por «margen menor que», y el Excel baja lo mismo", async () => {
    await renderReport();
    await screen.findByText("Pan de caja");
    const user = userEvent.setup();

    expect(
      within(screen.getByLabelText("Estado"))
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual([
      "Todos",
      "Pierdes",
      "Sin ganancia",
      "Margen bajo (menos de 10%)",
      "Bien",
      "Sin costo",
      "Sin precio",
    ]);
    await user.selectOptions(screen.getByLabelText("Estado"), "Pierdes");
    await user.type(screen.getByLabelText("Margen menor que (%)"), "15.5");
    await user.type(screen.getByLabelText("Buscar producto"), "pan");

    await waitFor(() =>
      expect(mocked.getMarginsReport).toHaveBeenLastCalledWith({
        search: "pan",
        status: "loss",
        maxMargin: "15.5",
        sortBy: "margin",
        sortDir: "asc",
        page: 1,
        pageSize: 20,
      }),
    );

    await user.click(screen.getByRole("button", { name: "Exportar Excel" }));
    // Sin `page`: el endpoint de export no pagina y responde 400 si llega.
    expect(mocked.downloadMarginsReport).toHaveBeenCalledWith({
      search: "pan",
      status: "loss",
      maxMargin: "15.5",
      sortBy: "margin",
      sortDir: "asc",
    });
  });

  it("un «margen menor que» que el API no acepta no se manda", async () => {
    await renderReport();
    await screen.findByText("Pan de caja");
    const user = userEvent.setup();

    await user.type(screen.getByLabelText("Margen menor que (%)"), "-5");
    await waitFor(() =>
      expect(mocked.getMarginsReport).toHaveBeenLastCalledWith(
        expect.objectContaining({ maxMargin: "-5" }),
      ),
    );
    await user.clear(screen.getByLabelText("Margen menor que (%)"));
    await user.type(screen.getByLabelText("Margen menor que (%)"), "1.23456");
    await waitFor(() =>
      expect(mocked.getMarginsReport.mock.lastCall?.[0]).not.toHaveProperty("maxMargin"),
    );
  });

  it("el nombre abre la ficha del producto, donde están su costo y su precio", async () => {
    await renderReport();

    expect(await screen.findByRole("link", { name: "Pan de caja" })).toHaveAttribute(
      "href",
      `/catalog/products?open=${BREAD_ID}&tab=info`,
    );
  });

  it("en otra presentación, el nombre abre Presentaciones: su precio no está en la ficha", async () => {
    await renderReport();

    expect(await screen.findByRole("link", { name: "Refresco" })).toHaveAttribute(
      "href",
      `/catalog/products?open=${BREAD_ID}&tab=presentations`,
    );
  });

  it("sin permiso para ver productos, el nombre se lee sin enlace", async () => {
    await renderReport({ permissions: ["reports:read"] });

    expect(await screen.findByText("Pan de caja")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Pan de caja" })).not.toBeInTheDocument();
  });

  it("en inglés va todo en inglés", async () => {
    await renderReport({ language: "en" });

    expect(
      await screen.findByRole("heading", { level: 1, name: "Cost vs. price" }),
    ).toBeInTheDocument();
    expect(await screen.findByRole("columnheader", { name: "Price before tax" })).toBeVisible();
    const report = screen.getByTestId("margins-report");
    expect(cellsOf(report, "Pan de caja").at(-1)).toBe("Losing money");
    expect(cellsOf(report, "Misterio").at(-1)).toBe("No cost");
    expect(screen.getByLabelText("Margin below (%)")).toBeInTheDocument();
  });
});
