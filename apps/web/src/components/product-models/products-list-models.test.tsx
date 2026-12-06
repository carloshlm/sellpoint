import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as catalogsApi from "@/lib/catalogs/api";
import * as modelsApi from "@/lib/product-models/api";
import * as productsApi from "@/lib/products/api";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { tenisListItems, variantsUser } from "@/test/product-model-fixture";

/**
 * F10-VARIANT-11 — el listado de Productos sabe de modelos.
 *
 * Con el módulo encendido (el plan lo incluye y «Usar modelos con tallas y
 * colores» está prendido), cada variante dice de qué modelo es y el listado
 * se filtra por modelo. Sin el módulo, el listado no cambia: ni filtro, ni
 * columna, ni «Agregar modelo» (invariante 2).
 */
vi.mock("@/lib/products/api", () => ({
  listProducts: vi.fn(),
  getProduct: vi.fn(),
  createProduct: vi.fn(),
  updateProduct: vi.fn(),
  deleteProduct: vi.fn(),
  getAvailability: vi.fn(),
  lookupBarcode: vi.fn(),
}));
vi.mock("@/lib/product-models/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/product-models/api")>()),
  listProductModels: vi.fn(),
  listModelProducts: vi.fn(),
  getProductModel: vi.fn(),
  getProductModelStock: vi.fn(),
}));
vi.mock("@/lib/catalogs/api", () => ({
  listCatalogs: vi.fn(),
  listFields: vi.fn(),
  listLookupOptions: vi.fn(),
}));

const mockedProducts = vi.mocked(productsApi);
const mockedModels = vi.mocked(modelsApi);
const mockedCatalogs = vi.mocked(catalogsApi);

const AGUA: productsApi.ProductListItem = {
  id: "prod-agua",
  sku: "AGUA-1L",
  name: "Agua natural 1 L",
  baseUnit: "unit",
  isComposite: false,
  isActive: true,
  taxGroupId: null,
  attributes: {},
  price: "15.00",
};
const MANAGE = ["products:read", "products:manage"];

function renderAt(user: AuthUser, path = "/catalog/products") {
  useAuthStore.getState().setAuth("jwt", user);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return router;
}

describe("El listado de productos sabe de modelos (F10-VARIANT-11)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mockedProducts.listProducts.mockResolvedValue({
      total: 7,
      page: 1,
      pageSize: 20,
      items: [{ ...AGUA, model: null } as productsApi.ProductListItem, ...tenisListItems()],
    });
    mockedModels.listModelProducts.mockResolvedValue({
      total: 6,
      page: 1,
      pageSize: 20,
      items: tenisListItems(),
    });
    mockedModels.listProductModels.mockResolvedValue({
      total: 2,
      page: 1,
      pageSize: 100,
      items: [
        {
          id: "model-plb",
          code: "PLB",
          name: "Playera Básica",
          axisNames: ["Talla"],
          variantCount: 2,
          archived: false,
        },
        {
          id: "model-tenis",
          code: "TENRUN",
          name: "Tenis Runner",
          axisNames: ["Talla", "Color"],
          variantCount: 6,
          archived: false,
        },
      ],
    });
    mockedCatalogs.listCatalogs.mockResolvedValue([]);
    mockedCatalogs.listFields.mockResolvedValue([]);
  });

  describe("con el módulo encendido", () => {
    it("cada variante muestra su modelo, enlazado a su ficha; un producto sin modelo, una raya", async () => {
      renderAt(variantsUser(MANAGE));

      const variante = await screen.findByTestId("product-TENRUN-26-NEGRO");
      const tabla = variante.closest("table") as HTMLTableElement;
      expect(within(tabla).getByRole("columnheader", { name: "Modelo" })).toBeInTheDocument();
      expect(within(variante).getByRole("link", { name: "Tenis Runner" })).toHaveAttribute(
        "href",
        "/catalog/product-models/model-tenis",
      );
      const agua = screen.getByTestId("product-AGUA-1L");
      expect(within(agua).queryByRole("link", { name: "Tenis Runner" })).toBeNull();
      expect(within(agua).getByText("—")).toBeInTheDocument();
    });

    it("el filtro por modelo deja sus 6 variantes", async () => {
      const user = userEvent.setup();
      const router = renderAt(variantsUser(MANAGE));
      await screen.findByTestId("product-AGUA-1L");

      const filtro = screen.getByLabelText("Modelo");
      await waitFor(() =>
        expect(within(filtro).getByRole("option", { name: "Tenis Runner" })).toBeInTheDocument(),
      );
      await user.selectOptions(filtro, "Tenis Runner");

      await waitFor(() =>
        expect(mockedModels.listModelProducts).toHaveBeenCalledWith({
          modelId: "model-tenis",
          page: 1,
          pageSize: 20,
        }),
      );
      await waitFor(() => expect(screen.queryByTestId("product-AGUA-1L")).toBeNull());
      expect(screen.getAllByTestId(/^product-TENRUN-/)).toHaveLength(6);
      expect(router.state.location.search).toEqual({ model: "model-tenis" });
    });

    it("el filtro llega por la URL: la ficha del modelo enlaza al listado con sus variantes", async () => {
      renderAt(variantsUser(MANAGE), "/catalog/products?model=model-tenis");

      await waitFor(() => expect(screen.getAllByTestId(/^product-TENRUN-/)).toHaveLength(6));
      expect(mockedModels.listModelProducts).toHaveBeenCalledWith(
        expect.objectContaining({ modelId: "model-tenis" }),
      );
      expect(mockedProducts.listProducts).not.toHaveBeenCalled();
      expect(screen.getByLabelText("Modelo")).toHaveValue("model-tenis");
    });

    it("«Agregar modelo» abre el alta del modelo", async () => {
      const user = userEvent.setup();
      const router = renderAt(variantsUser(MANAGE));

      await user.click(await screen.findByRole("button", { name: "Agregar modelo" }));

      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/catalog/product-models/new"),
      );
    });

    it("sin products:manage, el filtro y la columna sí, pero no «Agregar modelo»", async () => {
      renderAt(variantsUser(["products:read"]));

      await screen.findByTestId("product-TENRUN-26-NEGRO");
      expect(screen.getByLabelText("Modelo")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Agregar modelo" })).toBeNull();
    });
  });

  describe("sin el módulo, el listado no cambia", () => {
    it.each([
      ["el plan no lo incluye", { inPlan: false }],
      ["el interruptor está apagado", { switchedOn: false }],
    ])(
      "%s: ni filtro, ni columna, ni «Agregar modelo», ni consulta de modelos",
      async (_caso, opciones) => {
        renderAt(variantsUser(MANAGE, opciones), "/catalog/products?model=model-tenis");

        const variante = await screen.findByTestId("product-TENRUN-26-NEGRO");
        const tabla = variante.closest("table") as HTMLTableElement;
        expect(within(tabla).queryByRole("columnheader", { name: "Modelo" })).toBeNull();
        expect(within(variante).queryByRole("link", { name: "Tenis Runner" })).toBeNull();
        expect(screen.queryByLabelText("Modelo")).toBeNull();
        expect(screen.queryByRole("button", { name: "Agregar modelo" })).toBeNull();
        // El `?model=` de la URL no filtra nada: se lista todo, como siempre.
        expect(screen.getByTestId("product-AGUA-1L")).toBeInTheDocument();
        expect(mockedProducts.listProducts).toHaveBeenCalled();
        expect(mockedModels.listModelProducts).not.toHaveBeenCalled();
        expect(mockedModels.listProductModels).not.toHaveBeenCalled();
      },
    );
  });
});
