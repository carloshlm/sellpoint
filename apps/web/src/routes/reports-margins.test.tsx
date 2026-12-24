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
import * as productsApi from "../lib/products/api";
import { createQueryClient } from "../lib/query-client";
import * as reportsApi from "../lib/reports/api";
import { routeTree } from "../routeTree.gen";

vi.mock("../lib/reports/api");
vi.mock("../lib/products/api");

const mocked = vi.mocked(reportsApi);
const mockedProducts = vi.mocked(productsApi);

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
  catalogCost: "12.00",
  catalogPrice: "11.60",
  taxRate: "16.0000",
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
    catalogCost: null,
    catalogPrice: "232.00",
    cost: "150.00",
    price: "200.00",
    profit: "50.00",
    margin: 25,
    status: "healthy",
  }),
  buildRow({
    name: "Misterio",
    catalogCost: null,
    cost: null,
    profit: null,
    margin: null,
    status: "no-cost",
  }),
  buildRow({
    name: "Insumo",
    catalogPrice: null,
    price: null,
    profit: null,
    margin: null,
    status: "no-price",
  }),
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

  it("lleva a lo que ya se vendió perdiendo, que este reporte no ve", async () => {
    await renderReport();

    const report = await screen.findByTestId("margins-report");
    expect(
      within(report).getByRole("link", { name: "Ver lo que ya vendiste perdiendo →" }),
    ).toHaveAttribute("href", "/reports/below-cost");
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

  /** Carlos (2026-12-24): «que se pueda editar el costo y el precio de venta» desde aquí. */
  describe("corregir el costo y el precio", () => {
    const MANAGER = ["reports:read", "products:read", "products:manage"];

    async function openEditor(name: string, options: Parameters<typeof renderReport>[0] = {}) {
      await renderReport({ permissions: MANAGER, ...options });
      const user = userEvent.setup();
      const row = (await screen.findByText(name)).closest("tr") as HTMLElement;
      await user.click(
        within(row).getByRole("button", { name: options.language === "en" ? "Edit" : "Editar" }),
      );
      return { user, dialog: await screen.findByRole("dialog") };
    }
    const preview = (dialog: HTMLElement) =>
      within(dialog).getByTestId("margin-preview").textContent;
    const cost = (dialog: HTMLElement) => within(dialog).getByLabelText("Costo (sin impuesto)");
    const price = (dialog: HTMLElement) =>
      within(dialog).getByLabelText("Precio de venta (con impuesto incluido)");
    const save = (dialog: HTMLElement) => within(dialog).getByRole("button", { name: "Guardar" });

    beforeEach(() => {
      mockedProducts.updatePresentation.mockResolvedValue({} as productsApi.Presentation);
    });

    it("sin permiso para editar productos no hay «Editar»", async () => {
      await renderReport();

      await screen.findByText("Pan de caja");
      expect(screen.queryByRole("button", { name: "Editar" })).not.toBeInTheDocument();
      expect(screen.queryByRole("columnheader", { name: "Acciones" })).not.toBeInTheDocument();
    });

    it("abre con lo capturado en la ficha, no con los montos sin impuesto de la tabla", async () => {
      const { dialog } = await openEditor("Pan de caja");

      expect(dialog).toHaveAccessibleName("Costo y precio de «Pan de caja · Pieza»");
      expect(cost(dialog)).toHaveValue("12.00");
      expect(price(dialog)).toHaveValue("11.60");
      expect(preview(dialog)).toContain("Precio sin impuesto$10.00");
      expect(preview(dialog)).toContain("Utilidad-$2.00");
      expect(preview(dialog)).toContain("Margen-20%");
      expect(preview(dialog)).toContain("Pierdes");
      // En una pieza sobra decirlo: ya está en el título.
      expect(dialog).not.toHaveTextContent("Escribe los importes");
      const header = screen.getByRole("columnheader", { name: "Acciones", hidden: true });
      expect(header).toHaveClass("text-right");
    });

    it("el margen cambia mientras escribes, sin guardar nada", async () => {
      const { user, dialog } = await openEditor("Pan de caja");

      await user.clear(price(dialog));
      await user.type(price(dialog), "17.40");

      expect(preview(dialog)).toContain("Precio sin impuesto$15.00");
      expect(preview(dialog)).toContain("Utilidad$3.00");
      expect(preview(dialog)).toContain("Margen20%");
      expect(preview(dialog)).toContain("Bien");
      expect(mockedProducts.updatePresentation).not.toHaveBeenCalled();
    });

    it("guarda solo lo que cambió, vuelve a pedir el reporte y dice cómo quedó el margen", async () => {
      const { user, dialog } = await openEditor("Pan de caja");
      expect(save(dialog)).toBeDisabled();
      await user.clear(price(dialog));
      await user.type(price(dialog), "17.40");
      const reads = mocked.getMarginsReport.mock.calls.length;

      await user.click(save(dialog));

      expect(await screen.findByTestId("margins-saved")).toHaveTextContent(
        "Guardaste «Pan de caja · Pieza». Su margen pasó de -20% a 20%.",
      );
      expect(mockedProducts.updatePresentation).toHaveBeenCalledExactlyOnceWith(
        BREAD_ID,
        "pan-pieza",
        { price: 17.4 },
      );
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      await waitFor(() => expect(mocked.getMarginsReport.mock.calls.length).toBeGreaterThan(reads));
    });

    it("una caja sin costo en su ficha abre vacía y calcula con el promedio de compras", async () => {
      const { user, dialog } = await openEditor("Refresco");

      expect(dialog).toHaveAccessibleName("Costo y precio de «Refresco · Caja»");
      expect(cost(dialog)).toHaveValue("");
      expect(dialog).toHaveTextContent("Escribe los importes de una sola «Caja».");
      expect(dialog).toHaveTextContent(
        "No tiene costo en su ficha: se usa el promedio de tus compras, $150.00 sin impuesto.",
      );
      expect(preview(dialog)).toContain("Margen25%");

      await user.type(cost(dialog), "180");
      expect(preview(dialog)).toContain("Margen10%");
      await user.click(save(dialog));
      await waitFor(() =>
        expect(mockedProducts.updatePresentation).toHaveBeenCalledWith(BREAD_ID, "Refresco-Caja", {
          cost: 180,
        }),
      );
    });

    it("lo que no tenía costo estrena su margen al guardarlo", async () => {
      const { user, dialog } = await openEditor("Misterio");

      expect(preview(dialog)).toContain("Margen—");
      expect(preview(dialog)).toContain("Sin costo");
      await user.type(cost(dialog), "5");
      await user.click(save(dialog));

      expect(await screen.findByTestId("margins-saved")).toHaveTextContent(
        "Guardaste «Misterio · Pieza». Su margen es de 50%.",
      );
    });

    it("si todavía falta un dato, lo dice al guardar en vez de inventar un margen", async () => {
      mocked.getMarginsReport.mockResolvedValue({
        rows: [
          buildRow({
            name: "Nuevo",
            catalogCost: null,
            catalogPrice: null,
            cost: null,
            price: null,
            profit: null,
            margin: null,
            status: "no-price",
          }),
        ],
        summary: { losing: 0, withoutCost: 0, averageMargin: null },
        lowMarginPct: 10,
        total: 1,
        page: 1,
        pageSize: 20,
      });
      const { user, dialog } = await openEditor("Nuevo");

      await user.type(cost(dialog), "5");
      await user.click(save(dialog));

      expect(await screen.findByTestId("margins-saved")).toHaveTextContent(
        /^Guardaste «Nuevo · Pieza»\.$/,
      );
    });

    it("no deja vacío un importe que ya tenía, ni guarda uno mal escrito", async () => {
      const { user, dialog } = await openEditor("Pan de caja");

      await user.clear(cost(dialog));
      expect(within(dialog).getByRole("alert")).toHaveTextContent("Escribe el costo.");
      expect(save(dialog)).toBeDisabled();
      await user.type(cost(dialog), "9");
      await user.clear(price(dialog));
      expect(within(dialog).getByRole("alert")).toHaveTextContent("Escribe el precio de venta.");
      expect(save(dialog)).toBeDisabled();
      await user.type(price(dialog), "12.345");
      expect(save(dialog)).toBeDisabled();
      expect(preview(dialog)).toContain("Margen—");
      expect(mockedProducts.updatePresentation).not.toHaveBeenCalled();
    });

    it("si el API lo rechaza, la ventana sigue abierta con lo escrito y el motivo", async () => {
      mockedProducts.updatePresentation.mockRejectedValue({
        statusCode: 403,
        message: "No tienes permiso.",
      });
      const { user, dialog } = await openEditor("Pan de caja");
      await user.clear(cost(dialog));
      await user.type(cost(dialog), "9");
      await user.click(save(dialog));

      expect(await within(dialog).findByRole("alert")).toHaveTextContent("No tienes permiso.");
      expect(cost(dialog)).toHaveValue("9.00");
      expect(screen.queryByTestId("margins-saved")).not.toBeInTheDocument();
    });

    it("«Cancelar» cierra sin guardar, y al filtrar se quita el aviso de lo guardado", async () => {
      const { user, dialog } = await openEditor("Pan de caja");
      await user.type(cost(dialog), "1");
      await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(mockedProducts.updatePresentation).not.toHaveBeenCalled();

      const row = screen.getByText("Pan de caja").closest("tr") as HTMLElement;
      await user.click(within(row).getByRole("button", { name: "Editar" }));
      const again = await screen.findByRole("dialog");
      // Lo que se canceló no se queda escrito.
      expect(cost(again)).toHaveValue("12.00");
      await user.clear(cost(again));
      await user.type(cost(again), "9");
      await user.click(save(again));
      await screen.findByTestId("margins-saved");
      await user.type(screen.getByLabelText("Buscar producto"), "x");
      expect(screen.queryByTestId("margins-saved")).not.toBeInTheDocument();
    });

    it("si al guardar se vacía la última página, muestra la que queda", async () => {
      const pageOf = (rows: reportsApi.MarginsReportRow[], total: number, page: number) => ({
        rows,
        summary: { losing: 0, withoutCost: 0, averageMargin: 10 },
        lowMarginPct: 10,
        total,
        page,
        pageSize: 20,
      });
      let fixed = false;
      mocked.getMarginsReport.mockImplementation(async ({ page = 1 }) =>
        page === 2
          ? pageOf(fixed ? [] : [buildRow({ name: "Último" })], fixed ? 20 : 21, 2)
          : pageOf([buildRow()], fixed ? 20 : 21, 1),
      );
      mockedProducts.updatePresentation.mockImplementation(async () => {
        fixed = true;
        return {} as productsApi.Presentation;
      });
      await renderReport({ permissions: MANAGER });
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: /siguiente/i }));
      const row = (await screen.findByText("Último")).closest("tr") as HTMLElement;
      await user.click(within(row).getByRole("button", { name: "Editar" }));
      const dialog = await screen.findByRole("dialog");
      await user.clear(cost(dialog));
      await user.type(cost(dialog), "5");
      await user.click(save(dialog));

      await waitFor(() => expect(screen.getByText("Pan de caja")).toBeInTheDocument());
      expect(screen.queryByText("Último")).not.toBeInTheDocument();
      expect(screen.getByTestId("margins-saved")).toHaveTextContent(
        "Su margen pasó de -20% a 50%.",
      );
    });

    it("en inglés va todo en inglés", async () => {
      const { user, dialog } = await openEditor("Pan de caja", { language: "en" });

      expect(dialog).toHaveAccessibleName("Cost and price of “Pan de caja · Pieza”");
      const field = within(dialog).getByLabelText("Cost (before tax)");
      await user.clear(field);
      await user.type(field, "8");
      expect(preview(dialog)).toContain("Margin20%");
      await user.click(within(dialog).getByRole("button", { name: "Save" }));
      expect(await screen.findByTestId("margins-saved")).toHaveTextContent(
        "You saved “Pan de caja · Pieza”. Its margin went from -20% to 20%.",
      );
    });
  });
});
