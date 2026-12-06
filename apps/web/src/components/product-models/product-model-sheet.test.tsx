import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import type { ApiError } from "@/lib/api";
import * as modelsApi from "@/lib/product-models/api";
import { createQueryClient } from "@/lib/query-client";
import * as warehousesApi from "@/lib/warehouses/api";
import { routeTree } from "@/routeTree.gen";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { buildTenisModel, buildTenisStock, variantsUser } from "@/test/product-model-fixture";
import { buildWarehouse } from "@/test/warehouse-fixture";

/**
 * F10-VARIANT-10 — la ficha del modelo: la tabla de sus ejes por sucursal
 * (talla por color), cada celda enlazada a su variante; agregar o quitar un
 * valor; y el precio y el costo en bloque, para todas o para las elegidas.
 */
vi.mock("@/lib/product-models/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/product-models/api")>()),
  getProductModel: vi.fn(),
  getProductModelStock: vi.fn(),
  addProductModelValue: vi.fn(),
  removeProductModelValue: vi.fn(),
  updateProductModelPrices: vi.fn(),
}));
vi.mock("@/lib/warehouses/api", () => ({ listWarehouses: vi.fn() }));

const mocked = vi.mocked(modelsApi);
const mockedWarehouses = vi.mocked(warehousesApi);
const MANAGE = ["products:read", "products:manage", "warehouses:read"];

function renderSheet(user: AuthUser = variantsUser(MANAGE)) {
  useAuthStore.getState().setAuth("jwt", user);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/catalog/product-models/model-tenis"] }),
  });
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return { router, user: userEvent.setup() };
}

const stockTable = () => screen.findByRole("table", { name: "Existencia por Talla y Color" });

describe("La ficha del modelo (F10-VARIANT-10)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mocked.getProductModel.mockResolvedValue(buildTenisModel());
    mocked.getProductModelStock.mockResolvedValue(buildTenisStock());
    mockedWarehouses.listWarehouses.mockResolvedValue([
      buildWarehouse({ id: "wh-centro", name: "Centro" }),
      buildWarehouse({ id: "wh-norte", name: "Norte" }),
    ]);
  });

  describe("la tabla de existencia", () => {
    it("pinta lo que manda el API: una talla por renglón, un color por columna y cada celda enlaza a su variante", async () => {
      renderSheet();

      expect(
        await screen.findByRole("heading", { level: 1, name: "Tenis Runner" }),
      ).toBeInTheDocument();
      const tabla = await stockTable();
      const encabezados = within(tabla)
        .getAllByRole("columnheader")
        .map((th) => th.textContent);
      expect(encabezados).toEqual(["Talla \\ Color", "Negro", "Blanco"]);
      expect(
        within(tabla)
          .getAllByRole("rowheader")
          .map((th) => th.textContent),
      ).toEqual(["26", "27", "28"]);
      const celda = within(tabla).getByRole("link", { name: "TENRUN-26-NEGRO: 4 en existencia" });
      expect(celda).toHaveTextContent("4");
      expect(celda).toHaveAttribute("href", "/catalog/products?open=var-26-negro");
    });

    it("una celda en 0 se distingue", async () => {
      renderSheet();
      const tabla = await stockTable();

      const agotada = within(tabla).getByRole("link", { name: "TENRUN-28-BLANCO: sin existencia" });
      expect(agotada).toHaveTextContent("0");
      expect(agotada).toHaveClass("text-destructive");
      const conExistencia = within(tabla).getByRole("link", {
        name: "TENRUN-28-NEGRO: 4 en existencia",
      });
      expect(conExistencia).not.toHaveClass("text-destructive");
    });

    it("al elegir una sucursal pide la existencia de esa sucursal", async () => {
      const { user } = renderSheet();
      await stockTable();
      expect(mocked.getProductModelStock).toHaveBeenCalledWith("model-tenis", null);

      const sucursal = screen.getByLabelText("Sucursal");
      await waitFor(() =>
        expect(within(sucursal).getByRole("option", { name: "Norte" })).toBeInTheDocument(),
      );
      await user.selectOptions(sucursal, "Norte");

      await waitFor(() =>
        expect(mocked.getProductModelStock).toHaveBeenCalledWith("model-tenis", "wh-norte"),
      );
    });

    it("con un solo eje, la tabla lleva una sola columna de existencia", async () => {
      mocked.getProductModel.mockResolvedValue(
        buildTenisModel({
          axes: [{ name: "Medida", values: ["1/4", "3/8"] }],
          variants: [],
        }),
      );
      mocked.getProductModelStock.mockResolvedValue({
        ...buildTenisStock(),
        axes: [{ name: "Medida", values: ["1/4", "3/8"] }],
        variants: [
          { id: "v-14", sku: "TOR-1/4", values: ["1/4"], quantity: "12" },
          { id: "v-38", sku: "TOR-3/8", values: ["3/8"], quantity: "0" },
        ],
      });
      renderSheet();

      const tabla = await screen.findByRole("table", { name: "Existencia por Medida" });
      expect(
        within(tabla)
          .getAllByRole("columnheader")
          .map((th) => th.textContent),
      ).toEqual(["Medida", "Existencia"]);
      expect(within(tabla).getByRole("link", { name: "TOR-1/4: 12 en existencia" })).toBeVisible();
      expect(within(tabla).getByRole("link", { name: "TOR-3/8: sin existencia" })).toHaveClass(
        "text-destructive",
      );
    });
  });

  describe("agregar o quitar un valor", () => {
    it("agrega una talla al eje que se eligió", async () => {
      mocked.addProductModelValue.mockResolvedValue(buildTenisModel());
      const { user } = renderSheet();
      await stockTable();

      await user.type(screen.getByLabelText("Nuevo valor de «Talla»"), "29");
      await user.click(screen.getByRole("button", { name: "Agregar a «Talla»" }));

      await waitFor(() =>
        expect(mocked.addProductModelValue).toHaveBeenCalledWith("model-tenis", {
          axis: 1,
          value: "29",
        }),
      );
    });

    it("quitar una talla con existencia muestra el 409 con sus SKU", async () => {
      const conflicto: ApiError & { variants: { id: string; sku: string; quantity: string }[] } = {
        statusCode: 409,
        error: "Conflict",
        code: "products.model_value_in_stock",
        message:
          "No se puede quitar: estas variantes todavía tienen existencias: TENRUN-28-NEGRO. Sácalas o ajústalas a cero primero.",
        variants: [{ id: "var-28-negro", sku: "TENRUN-28-NEGRO", quantity: "4" }],
      };
      mocked.removeProductModelValue.mockRejectedValue(conflicto);
      const { user } = renderSheet();
      await stockTable();

      await user.click(screen.getByRole("button", { name: "Quitar 28" }));

      await waitFor(() =>
        expect(mocked.removeProductModelValue).toHaveBeenCalledWith("model-tenis", {
          axis: 1,
          value: "28",
        }),
      );
      const aviso = await screen.findByTestId("model-values-error");
      expect(aviso).toHaveTextContent("TENRUN-28-NEGRO");
      expect(within(aviso).getByText("TENRUN-28-NEGRO: 4")).toBeInTheDocument();
    });

    it("quien solo puede leer ve los valores pero no los cambia", async () => {
      renderSheet(variantsUser(["products:read"]));
      await stockTable();

      expect(screen.queryByRole("button", { name: "Quitar 28" })).toBeNull();
      expect(screen.queryByLabelText("Nuevo valor de «Talla»")).toBeNull();
      expect(screen.queryByRole("heading", { name: "Precio y costo en bloque" })).toBeNull();
    });
  });

  describe("el precio y el costo en bloque", () => {
    it("sin elegir variantes, el precio va a todas", async () => {
      mocked.updateProductModelPrices.mockResolvedValue(buildTenisModel());
      const { user } = renderSheet();
      await stockTable();
      const bloque = screen
        .getByRole("heading", { name: "Precio y costo en bloque" })
        .closest('[data-slot="card"]') as HTMLElement;

      expect(within(bloque).getByText("Se aplica a las 6 variantes del modelo.")).toBeVisible();
      await user.type(
        within(bloque).getByLabelText("Precio de venta (con impuesto incluido)"),
        "999",
      );
      await user.click(within(bloque).getByRole("button", { name: "Guardar" }));

      await waitFor(() =>
        expect(mocked.updateProductModelPrices).toHaveBeenCalledWith("model-tenis", {
          price: 999,
        }),
      );
      expect(await within(bloque).findByRole("status")).toHaveTextContent(
        "Listo: 6 variantes con el precio o el costo nuevo.",
      );
    });

    it("con variantes elegidas, el precio y el costo van solo a esas", async () => {
      mocked.updateProductModelPrices.mockResolvedValue(buildTenisModel());
      const { user } = renderSheet();
      await stockTable();
      const bloque = screen
        .getByRole("heading", { name: "Precio y costo en bloque" })
        .closest('[data-slot="card"]') as HTMLElement;

      await user.click(
        within(bloque).getByRole("checkbox", { name: "Elegir Tenis Runner · 28 · Negro" }),
      );
      await user.click(
        within(bloque).getByRole("checkbox", { name: "Elegir Tenis Runner · 28 · Blanco" }),
      );
      expect(within(bloque).getByText("Se aplica solo a las 2 variantes elegidas.")).toBeVisible();
      await user.type(
        within(bloque).getByLabelText("Precio de venta (con impuesto incluido)"),
        "1049",
      );
      await user.type(within(bloque).getByLabelText("Costo (sin impuesto)"), "520");
      await user.click(within(bloque).getByRole("button", { name: "Guardar" }));

      await waitFor(() =>
        expect(mocked.updateProductModelPrices).toHaveBeenCalledWith("model-tenis", {
          price: 1049,
          cost: 520,
          variantIds: ["var-28-negro", "var-28-blanco"],
        }),
      );
    });

    it("sin precio ni costo, Guardar dice qué falta y no manda nada", async () => {
      const { user } = renderSheet();
      await stockTable();
      const bloque = screen
        .getByRole("heading", { name: "Precio y costo en bloque" })
        .closest('[data-slot="card"]') as HTMLElement;

      await user.click(within(bloque).getByRole("button", { name: "Guardar" }));

      expect(within(bloque).getByRole("alert")).toHaveTextContent(
        "Escribe el precio, el costo o los dos.",
      );
      expect(mocked.updateProductModelPrices).not.toHaveBeenCalled();
    });
  });

  it("sin el módulo, la ficha no se abre ni pide nada", async () => {
    renderSheet(variantsUser(MANAGE, { inPlan: false }));

    expect(await screen.findByTestId("variants-gate")).toBeInTheDocument();
    expect(mocked.getProductModel).not.toHaveBeenCalled();
  });
});
