import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import type { AuthUser } from "@/stores/auth.store";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { expectRowActionsColumn } from "@/test/row-actions";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { createI18n } from "../i18n";
import * as catalogApi from "../lib/catalog/api";
import * as catalogsApi from "../lib/catalogs/api";
import * as productsApi from "../lib/products/api";
import { createQueryClient } from "../lib/query-client";
import { routeTree } from "../routeTree.gen";

/**
 * F2-PROD. Borrar un producto se lleva sus presentaciones, sus códigos de
 * barras y su composición — y era la ÚNICA acción destructiva del sistema que
 * no preguntaba nada (lo reportó Carlos con una captura del botón "Quitar").
 */
vi.mock("../lib/products/api", () => ({
  listProducts: vi.fn(),
  getProduct: vi.fn(),
  createProduct: vi.fn(),
  updateProduct: vi.fn(),
  deleteProduct: vi.fn(),
  listPresentations: vi.fn(),
  createPresentation: vi.fn(),
  updatePresentation: vi.fn(),
  deletePresentation: vi.fn(),
  getComposition: vi.fn(),
  replaceComposition: vi.fn(),
  getAvailability: vi.fn(),
  getCostEstimate: vi.fn(),
  lookupBarcode: vi.fn(),
  previewBaseUnitCorrection: vi.fn(),
  correctBaseUnit: vi.fn(),
}));

vi.mock("../lib/catalog/api", () => ({
  listDeactivatedProducts: vi.fn(),
  deactivateProducts: vi.fn(),
}));

vi.mock("../lib/catalogs/api", () => ({
  listCatalogs: vi.fn(),
  listFields: vi.fn(),
  listLookupOptions: vi.fn(),
}));
vi.mock("@/lib/tenant/tax-api", () => ({
  getTaxSettings: vi.fn().mockResolvedValue({
    mode: "included",
    country: "MX",
    region: null,
    needsRegion: false,
    hasSales: false,
    groups: [
      {
        id: "tg-vat",
        code: "VAT16",
        name: "IVA 16%",
        isDefault: true,
        isActive: true,
        sortOrder: 0,
        usageCount: 0,
        rates: [{ code: "VAT", name: "IVA 16%", rate: "16" }],
      },
      {
        id: "tg-ex",
        code: "EXEMPT",
        name: "Exento",
        isDefault: false,
        isActive: true,
        sortOrder: 1,
        usageCount: 0,
        rates: [],
      },
    ],
  }),
  updateTaxSettings: vi.fn(),
  deleteTaxGroup: vi.fn(),
}));

const mockedProducts = vi.mocked(productsApi);
const mockedCatalogs = vi.mocked(catalogsApi);

const demoUser = (
  permissions: string[],
  costTaxMode: "included" | "excluded" = "excluded",
  taxMode: "included" | "excluded" = "included",
): AuthUser => buildAuthUser({ permissions, tenant: buildTenantBlock({ costTaxMode, taxMode }) });

const PRODUCT: productsApi.ProductDetail = {
  id: "prod-1",
  sku: "AZUCAR1GR001",
  name: "Azucar",
  baseUnit: "gr",
  isComposite: false,
  isActive: true,
  attributes: {},
  taxGroupId: null,
  stockMin: "0",
  location: null,
  presentations: [],
};

/** Un producto que ya trae su código de barras guardado en la presentación base. */
const PRODUCT_CON_CODIGO: productsApi.ProductDetail = {
  ...PRODUCT,
  tracksLots: false,
  hasLotStock: false,
  presentations: [
    {
      id: "pres-1",
      productId: "prod-1",
      name: "Pieza",
      factor: "1",
      isPurchasable: true,
      isSellable: true,
      isDefaultSale: true,
      allowFractionalInput: false,
      barcode: "7503010020615",
      price: "10.00",
      cost: null,
      isActive: true,
    },
  ],
};

async function openProduct(
  costTaxMode: "included" | "excluded" = "excluded",
  taxMode: "included" | "excluded" = "included",
) {
  useAuthStore
    .getState()
    .setAuth("jwt", demoUser(["products:read", "products:manage"], costTaxMode, taxMode));
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/catalog/products"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );

  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: /^Ver / }));
  return user;
}

describe("El total del listado de productos", () => {
  async function abrirListado() {
    useAuthStore
      .getState()
      .setAuth("jwt", demoUser(["products:read", "products:manage"], "excluded", "included"));
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/catalog/products"] }),
    });
    await router.load();
    render(
      <I18nextProvider i18n={createI18n()}>
        <QueryClientProvider client={createQueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    return screen.findByTestId("products-total");
  }

  it("dice «1 producto» en singular y «23 productos» en plural", async () => {
    mockedProducts.listProducts.mockResolvedValue({
      total: 1,
      page: 1,
      pageSize: 20,
      items: [{ ...PRODUCT, price: "0.02" }],
    });
    expect(await abrirListado()).toHaveTextContent(/^1 producto$/);
  });

  it("con varios productos el total va en plural", async () => {
    mockedProducts.listProducts.mockResolvedValue({
      total: 23,
      page: 1,
      pageSize: 20,
      items: [{ ...PRODUCT, price: "0.02" }],
    });
    expect(await abrirListado()).toHaveTextContent(/^23 productos$/);
  });

  it("el buscador trae su ✕ para borrar y la casilla de compuestos queda centrada a su lado (Carlos, 2026-12-20)", async () => {
    mockedProducts.listProducts.mockResolvedValue({
      total: 1,
      page: 1,
      pageSize: 20,
      items: [{ ...PRODUCT, price: "0.02" }],
    });
    await abrirListado();

    // Campo de búsqueda: el navegador le pone la ✕, como en los demás buscadores.
    expect(screen.getByRole("searchbox", { name: "Buscar" })).toBeInTheDocument();
    // La casilla mide lo mismo que el campo (h-9), así queda a media altura.
    expect(screen.getByLabelText("Solo compuestos").parentElement).toHaveClass("h-9");
  });
});

describe("Borrar un producto (F2-PROD)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mockedProducts.listProducts.mockResolvedValue({
      total: 1,
      page: 1,
      pageSize: 20,
      items: [{ ...PRODUCT, price: "0.02" }],
    });
    mockedProducts.getProduct.mockResolvedValue(PRODUCT);
    mockedCatalogs.listCatalogs.mockResolvedValue([]);
    mockedCatalogs.listFields.mockResolvedValue([]);
  });

  it("el primer clic en «Quitar» PREGUNTA y nombra el producto", async () => {
    const user = await openProduct();

    await user.click(await screen.findByRole("button", { name: "Eliminar" }));

    expect(await screen.findByTestId("remove-product-dialog")).toHaveTextContent("Azucar");
    expect(mockedProducts.deleteProduct).not.toHaveBeenCalled();
  });

  it("recién al confirmar se borra", async () => {
    mockedProducts.deleteProduct.mockResolvedValue(undefined);
    const user = await openProduct();

    await user.click(await screen.findByRole("button", { name: "Eliminar" }));
    await user.click(await screen.findByRole("button", { name: "Eliminar producto" }));

    await waitFor(() => expect(mockedProducts.deleteProduct).toHaveBeenCalled());
    expect(mockedProducts.deleteProduct.mock.calls[0]?.[0]).toBe("prod-1");
    // De vuelta en la lista, el éxito se VE (Carlos, 2026-09-12): verde y con el foco.
    const aviso = await screen.findByTestId("product-deleted");
    expect(aviso).toHaveTextContent("Se eliminó el producto «Azucar».");
    expect(aviso).toHaveFocus();
  });

  it("cancelar cierra el diálogo y no borra nada", async () => {
    const user = await openProduct();

    await user.click(await screen.findByRole("button", { name: "Eliminar" }));
    // El "Cancelar" DEL DIÁLOGO: el formulario tiene el suyo, y buscar por
    // texto suelto agarraría cualquiera de los dos.
    const dialog = await screen.findByTestId("remove-product-dialog");
    await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));

    expect(screen.queryByTestId("remove-product-dialog")).not.toBeInTheDocument();
    expect(mockedProducts.deleteProduct).not.toHaveBeenCalled();
  });

  it("si el API lo rechaza (es componente de otro), el diálogo se cierra y el motivo se ve", async () => {
    // Insistir con el mismo botón no lo arreglaría: hay que deshacer la
    // composición primero.
    mockedProducts.deleteProduct.mockRejectedValue({
      statusCode: 409,
      message: "No se puede eliminar: este producto es componente de otro.",
      error: "Conflict",
    });
    const user = await openProduct();

    await user.click(await screen.findByRole("button", { name: "Eliminar" }));
    await user.click(await screen.findByRole("button", { name: "Eliminar producto" }));

    await waitFor(() =>
      expect(screen.queryByTestId("remove-product-dialog")).not.toBeInTheDocument(),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("componente de otro");
  });
});

/**
 * F3-LOTS-01 — el opt-in al control de lote y caducidad.
 *
 * Encender siempre se puede; apagar con saldo asignado a lotes, no — dejaría
 * las filas de `stock_lots` huérfanas. La pantalla lo dice ANTES: un checkbox
 * deshabilitado con su explicación es mejor que un 409 después de intentarlo.
 */
/**
 * Desactivar un producto (Carlos, 2026-08-25): el aviso de "no se puede
 * borrar porque tiene movimientos" recomendaba desactivarlo… y la acción no
 * existía en ninguna pantalla. El API siempre la aceptó (isActive en el
 * PATCH); faltaba la puerta.
 */
describe("Desactivar y reactivar un producto", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mockedProducts.listProducts.mockResolvedValue({
      total: 1,
      page: 1,
      pageSize: 20,
      items: [{ ...PRODUCT, price: "0.02" }],
    });
    mockedProducts.getProduct.mockResolvedValue(PRODUCT);
    mockedCatalogs.listCatalogs.mockResolvedValue([]);
    mockedCatalogs.listFields.mockResolvedValue([]);
  });

  it("un producto activo ofrece «Desactivar» y el PATCH apaga isActive", async () => {
    mockedProducts.updateProduct.mockResolvedValue({ ...PRODUCT, isActive: false });
    const user = await openProduct();

    await user.click(await screen.findByRole("button", { name: "Desactivar" }));

    await waitFor(() => {
      expect(mockedProducts.updateProduct).toHaveBeenCalledWith("prod-1", { isActive: false });
    });
  });

  it("un producto inactivo ofrece «Reactivar» y el PATCH lo enciende", async () => {
    mockedProducts.getProduct.mockResolvedValue({ ...PRODUCT, isActive: false });
    mockedProducts.updateProduct.mockResolvedValue(PRODUCT);
    const user = await openProduct();

    await user.click(await screen.findByRole("button", { name: "Reactivar" }));

    await waitFor(() => {
      expect(mockedProducts.updateProduct).toHaveBeenCalledWith("prod-1", { isActive: true });
    });
  });

  /**
   * Carlos (2026-08-29): «para poder deshabilitar un producto no debe tener
   * stock en ningún almacén». El server lo rechaza con 409 — y el botón de
   * la FILA no tenía `onError`, así que el clic no habría hecho nada visible
   * y el usuario habría creído que la app se colgó.
   */
  it("si el server rechaza por existencias, la lista dice dónde está el stock", async () => {
    useAuthStore.getState().setAuth("jwt", demoUser(["products:read", "products:manage"]));
    mockedProducts.updateProduct.mockRejectedValue({
      statusCode: 409,
      code: "products.stock_in_warehouses",
      message: "No se puede desactivar: el producto todavía tiene existencias en 2 almacén(es).",
      warehouses: [
        { name: "Almacén Central", quantity: "255.5" },
        { name: "Almacén Sur", quantity: "30" },
      ],
    });
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/catalog/products"] }),
    });
    await router.load();
    render(
      <I18nextProvider i18n={createI18n()}>
        <QueryClientProvider client={createQueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Desactivar" }));

    const aviso = await screen.findByTestId("product-action-error");
    expect(aviso).toHaveTextContent(/todavía tiene existencias/);
    // El DÓNDE y el CUÁNTO: sin eso el usuario no sabe qué salida capturar.
    expect(aviso).toHaveTextContent("Almacén Central: 255.5");
    expect(aviso).toHaveTextContent("Almacén Sur: 30");
  });

  it("el listado marca los inactivos: un producto apagado sin señal parece un bug de stock", async () => {
    mockedProducts.listProducts.mockResolvedValue({
      total: 1,
      page: 1,
      pageSize: 20,
      items: [{ ...PRODUCT, price: "0.02", isActive: false }],
    });
    useAuthStore.getState().setAuth("jwt", demoUser(["products:read", "products:manage"]));
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/catalog/products"] }),
    });
    await router.load();
    render(
      <I18nextProvider i18n={createI18n()}>
        <QueryClientProvider client={createQueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nextProvider>,
    );

    expect(await screen.findByText("Inactivo")).toBeInTheDocument();
  });

  /**
   * S7.5 (Carlos, 2026-12-24): un producto desactivado ya no sale en el
   * catálogo. Sin un filtro para verlo, desactivar sería perderlo.
   */
  describe("el filtro «Solo desactivados»", () => {
    const DEACTIVATED_PRODUCT = {
      ...PRODUCT,
      id: "prod-9",
      sku: "RET-9",
      name: "Retirado",
      price: "5.00",
      isActive: false,
    };

    async function openCatalog() {
      useAuthStore.getState().setAuth("jwt", demoUser(["products:read", "products:manage"]));
      const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: ["/catalog/products"] }),
      });
      await router.load();
      render(
        <I18nextProvider i18n={createI18n()}>
          <QueryClientProvider client={createQueryClient()}>
            <RouterProvider router={router} />
          </QueryClientProvider>
        </I18nextProvider>,
      );
      return userEvent.setup();
    }

    beforeEach(() => {
      vi.mocked(catalogApi.listDeactivatedProducts).mockResolvedValue({
        total: 1,
        page: 1,
        pageSize: 20,
        items: [DEACTIVATED_PRODUCT],
      });
    });

    it("apagado no se piden; encendido trae solo los desactivados y conserva la búsqueda", async () => {
      const user = await openCatalog();
      await screen.findByTestId(`product-${PRODUCT.sku}`);
      expect(catalogApi.listDeactivatedProducts).not.toHaveBeenCalled();

      await user.click(screen.getByRole("checkbox", { name: "Solo desactivados" }));

      expect(await screen.findByTestId("product-RET-9")).toBeInTheDocument();
      expect(screen.queryByTestId(`product-${PRODUCT.sku}`)).not.toBeInTheDocument();
      await user.type(screen.getByLabelText("Buscar"), "ret");
      await waitFor(() =>
        expect(catalogApi.listDeactivatedProducts).toHaveBeenLastCalledWith({
          query: "ret",
          page: 1,
          pageSize: 20,
        }),
      );
    });

    it("desde ahí se reactiva, y la lista dice qué pasó", async () => {
      mockedProducts.updateProduct.mockResolvedValue({ ...PRODUCT, id: "prod-9" });
      const user = await openCatalog();
      await user.click(await screen.findByRole("checkbox", { name: "Solo desactivados" }));
      await screen.findByTestId("product-RET-9");

      await user.click(screen.getByRole("button", { name: "Reactivar" }));

      await waitFor(() =>
        expect(mockedProducts.updateProduct).toHaveBeenCalledWith("prod-9", { isActive: true }),
      );
      expect(await screen.findByTestId("product-status-changed")).toHaveTextContent(
        "«Retirado» está activo otra vez.",
      );
    });

    it("al desactivar uno, dice dónde quedó: ya no sale en la lista", async () => {
      mockedProducts.updateProduct.mockResolvedValue({ ...PRODUCT, isActive: false });
      const user = await openCatalog();
      await screen.findByTestId(`product-${PRODUCT.sku}`);

      await user.click(screen.getByRole("button", { name: "Desactivar" }));

      expect(await screen.findByTestId("product-status-changed")).toHaveTextContent(
        `«${PRODUCT.name}» se desactivó. Para verlo o reactivarlo, marca «Solo desactivados».`,
      );
    });

    it("sin ninguno desactivado lo dice, en vez de «todavía no registraste productos»", async () => {
      vi.mocked(catalogApi.listDeactivatedProducts).mockResolvedValue({
        total: 0,
        page: 1,
        pageSize: 20,
        items: [],
      });
      const user = await openCatalog();
      await user.click(await screen.findByRole("checkbox", { name: "Solo desactivados" }));

      expect(await screen.findByText("No hay productos desactivados.")).toBeInTheDocument();
    });
  });
});

/**
 * F9-COSTMODE-10 — la etiqueta del costo dice en qué base captura el negocio
 * (`tenants.cost_tax_mode`), y lo tecleado viaja tal cual: el web no convierte.
 */
describe("la base del costo en la ficha (F9-COSTMODE-10)", () => {
  it("capturando «con impuesto» la etiqueta lo dice y el número viaja sin convertir", async () => {
    mockedProducts.getProduct.mockResolvedValue({
      ...PRODUCT,
      tracksLots: false,
      hasLotStock: false,
    });
    mockedProducts.updateProduct.mockResolvedValue({ ...PRODUCT });
    const user = await openProduct("included");
    const costo = await screen.findByLabelText("Costo (con impuesto incluido)");
    expect(screen.getByText(/con el impuesto adentro/)).toBeInTheDocument();
    await user.clear(costo);
    await user.type(costo, "116");
    await user.click(screen.getByRole("button", { name: /Guardar/ }));
    await waitFor(() =>
      expect(mockedProducts.updateProduct).toHaveBeenCalledWith(
        "prod-1",
        expect.objectContaining({ cost: 116 }),
      ),
    );
  });

  /**
   * Carlos, 2026-09-12: «aún es confuso poner el costo y el precio». El bloque
   * pone el impuesto ANTES de los dos importes (decide cómo se leen), dice la
   * regla del negocio arriba con enlace a Mi perfil, y debajo del precio
   * muestra lo que verá el cliente en el ticket con el impuesto aplicado.
   */
  it("el impuesto va antes que el costo y el precio; la regla del negocio se lee arriba", async () => {
    mockedProducts.getProduct.mockResolvedValue({
      ...PRODUCT,
      tracksLots: false,
      hasLotStock: false,
    });
    await openProduct();
    const impuesto = await screen.findByLabelText("Impuesto");
    const costo = screen.getByLabelText("Costo (sin impuesto)");
    const precio = screen.getByLabelText("Precio de venta (con impuesto incluido)");
    const antes = (a: Element, b: Element) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(antes(impuesto, costo)).toBe(true);
    expect(antes(costo, precio)).toBe(true);
    const regla = screen.getByTestId("pricing-rule");
    expect(regla).toHaveTextContent("el costo se captura SIN impuesto");
    expect(regla).toHaveTextContent("El precio de venta va CON el impuesto incluido");
    expect(
      within(regla).getByRole("link", { name: "Cambiar en Mi perfil › Impuestos" }),
    ).toHaveAttribute("href", "/profile");
  });

  it("México: el precio muestra en vivo cuánto IVA lleva adentro", async () => {
    mockedProducts.getProduct.mockResolvedValue({
      ...PRODUCT,
      tracksLots: false,
      hasLotStock: false,
    });
    const user = await openProduct();
    const precio = await screen.findByLabelText("Precio de venta (con impuesto incluido)");
    await user.clear(precio);
    await user.type(precio, "23");
    // 23.00 con IVA 16% adentro: 19.83 + 3.17.
    await waitFor(() =>
      expect(screen.getByTestId("price-breakdown")).toHaveTextContent(
        /En el ticket: \$23\.00, que ya incluye \$3\.17 de IVA 16%\./,
      ),
    );
    expect(screen.queryByTestId("cost-breakdown")).not.toBeInTheDocument();
  });

  it("Canadá: precio sin impuesto → el ticket lo suma; costo con impuesto → se muestra el neto", async () => {
    mockedProducts.getProduct.mockResolvedValue({
      ...PRODUCT,
      tracksLots: false,
      hasLotStock: false,
    });
    const user = await openProduct("included", "excluded");
    const precio = await screen.findByLabelText("Precio de venta (sin impuesto)");
    expect(screen.getByTestId("pricing-rule")).toHaveTextContent(
      "El precio de venta va SIN impuesto",
    );
    await user.clear(precio);
    await user.type(precio, "23");
    await waitFor(() =>
      expect(screen.getByTestId("price-breakdown")).toHaveTextContent(
        /En el ticket: \$23\.00 \+ \$3\.68 de IVA 16% = \$26\.68\./,
      ),
    );
    const costo = screen.getByLabelText("Costo (con impuesto incluido)");
    await user.clear(costo);
    await user.type(costo, "116");
    await waitFor(() =>
      expect(screen.getByTestId("cost-breakdown")).toHaveTextContent(/Sin impuesto: \$100\.00\./),
    );
  });

  it("capturando «sin impuesto» (el default) la etiqueta dice sin impuesto", async () => {
    mockedProducts.getProduct.mockResolvedValue({
      ...PRODUCT,
      tracksLots: false,
      hasLotStock: false,
    });
    await openProduct();
    expect(await screen.findByLabelText("Costo (sin impuesto)")).toBeInTheDocument();
    expect(screen.getByText(/antes del impuesto/)).toBeInTheDocument();
  });
});

describe("Control por lote de un producto (F3-LOTS-01)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mockedProducts.listProducts.mockResolvedValue({
      total: 1,
      page: 1,
      pageSize: 20,
      items: [{ ...PRODUCT, price: "0.02" }],
    });
    mockedCatalogs.listCatalogs.mockResolvedValue([]);
    mockedCatalogs.listFields.mockResolvedValue([]);
  });

  it("los dos interruptores explican qué pasa al encenderlos (Carlos, 2026-09-05)", async () => {
    mockedProducts.getProduct.mockResolvedValue({
      ...PRODUCT,
      tracksLots: false,
      hasLotStock: false,
    });
    await openProduct();
    expect(await screen.findByText(/Las entradas te pedirán lote y caducidad/)).toBeInTheDocument();
    expect(
      screen.getByText(/se descuentan las existencias de sus componentes/),
    ).toBeInTheDocument();
  });

  it("sin saldo por lote el checkbox se puede tocar y viaja en el PATCH", async () => {
    mockedProducts.getProduct.mockResolvedValue({
      ...PRODUCT,
      tracksLots: false,
      hasLotStock: false,
    });
    mockedProducts.updateProduct.mockResolvedValue(PRODUCT);
    const user = await openProduct();

    const checkbox = await screen.findByLabelText(/controla por lote/i);
    expect(checkbox).toBeEnabled();

    await user.click(checkbox);
    await user.click(screen.getByRole("button", { name: /guardar/i }));

    await waitFor(() => {
      expect(mockedProducts.updateProduct).toHaveBeenCalledWith(
        "prod-1",
        expect.objectContaining({ tracksLots: true }),
      );
    });
  });

  /**
   * El `title` no es decoración: es el ÚNICO lugar donde el usuario se entera
   * de por qué no puede. Un checkbox gris sin explicación se lee como un bug.
   */
  it("con saldo por lote el checkbox va deshabilitado y explica por qué", async () => {
    mockedProducts.getProduct.mockResolvedValue({
      ...PRODUCT,
      tracksLots: true,
      hasLotStock: true,
    });
    await openProduct();

    const checkbox = await screen.findByLabelText(/controla por lote/i);

    expect(checkbox).toBeDisabled();
    expect(checkbox).toHaveAttribute(
      "title",
      expect.stringMatching(/existencias asignadas a lotes/i),
    );
  });

  /** Con saldo pero ya APAGADO no hay nada que proteger: encenderlo se puede. */
  it("con saldo por lote pero el control apagado, se puede encender", async () => {
    mockedProducts.getProduct.mockResolvedValue({
      ...PRODUCT,
      tracksLots: false,
      hasLotStock: true,
    });
    await openProduct();

    expect(await screen.findByLabelText(/controla por lote/i)).toBeEnabled();
  });
});

/**
 * Reportado por Carlos: estando en el Kardex de un producto, hacer clic en
 * "Productos" en el menú no lo devolvía al listado.
 *
 * No era un clic perdido. El producto abierto vivía en un `useState`, así que
 * el listado y el detalle compartían la URL `/catalog/products` — y el menú
 * apuntaba a la URL en la que ya estabas. El router no tenía a dónde ir.
 *
 * Por eso el test navega de VERDAD, con el enlace del menú, en vez de llamar a
 * un `onBack`: lo que estaba roto era la navegación, no el botón de volver.
 */
describe("El menú devuelve al listado (bug de navegación)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mockedProducts.listProducts.mockResolvedValue({
      items: [{ ...PRODUCT, price: "0.02" }],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    mockedProducts.getProduct.mockResolvedValue(PRODUCT);
    mockedProducts.listPresentations.mockResolvedValue([]);
    mockedCatalogs.listCatalogs.mockResolvedValue([]);
    mockedCatalogs.listFields.mockResolvedValue([]);
  });

  it("abrir un producto lo deja en la URL, no escondido en el estado", async () => {
    useAuthStore.getState().setAuth("jwt", demoUser(["products:read"]));
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/catalog/products"] }),
    });
    await router.load();
    render(
      <I18nextProvider i18n={createI18n()}>
        <QueryClientProvider client={createQueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nextProvider>,
    );

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Ver / }));

    // Se lee del ROUTER y no de `window.location`: con `createMemoryHistory`
    // la barra del navegador no se toca, así que mirar ahí daría un falso rojo.
    await waitFor(() => {
      expect(router.state.location.search).toMatchObject({ open: "prod-1" });
    });
  });

  it("desde el detalle, el enlace del menú vuelve al listado", async () => {
    const user = await openProduct();
    await screen.findByRole("button", { name: "Presentaciones" });

    const menu = screen.getByRole("navigation", { name: "Navegación principal" });
    await user.click(within(menu).getByRole("link", { name: "Productos" }));

    // El listado de vuelta: la fila con su botón "Abrir", y sin las pestañas
    // del detalle.
    expect(await screen.findByRole("button", { name: /^Ver / })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Presentaciones" })).not.toBeInTheDocument();
  });

  it("una pestaña inventada en la URL no rompe la pantalla", async () => {
    useAuthStore.getState().setAuth("jwt", demoUser(["products:read"]));
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({
        initialEntries: ["/catalog/products?open=prod-1&tab=inventada"],
      }),
    });
    await router.load();
    render(
      <I18nextProvider i18n={createI18n()}>
        <QueryClientProvider client={createQueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nextProvider>,
    );

    // Cae en "info", que es la pestaña por defecto, en vez de reventar.
    expect(await screen.findByRole("button", { name: "Presentaciones" })).toBeInTheDocument();
  });
});

/**
 * ── LOS DOS CÓDIGOS EN EL ALTA (2026-08-24, decisión de Carlos) ────────────
 *
 * Regla: se exige AL MENOS UNO de los dos códigos.
 *
 * · Producto CON código de barras y sin interno → el interno se completa solo
 *   con el de barras. Adoptar el código mundial como interno es lo que hace
 *   medio comercio, y el interno es obligatorio (identifica en el catálogo).
 * · Producto SIN código de barras → el de barras queda VACÍO, nunca se copia
 *   el interno hacia allá: el código de barras describe una realidad FÍSICA
 *   (lo impreso en el empaque) y rellenarlo inventaría códigos que ningún
 *   escáner va a leer, ensuciando reportes y el índice único del negocio.
 * · El costo vacío viaja como AUSENTE, no como cero: vacío es «sin capturar»
 *   (NULL) y cero es «me cuesta $0» — el promedio ponderado de F5 trataría
 *   ese cero como costo real y envenenaría los márgenes.
 */
describe("Los dos códigos del alta (F2-PROD)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mockedProducts.listProducts.mockResolvedValue({ total: 0, page: 1, pageSize: 20, items: [] });
    mockedProducts.createProduct.mockResolvedValue(PRODUCT);
    mockedCatalogs.listCatalogs.mockResolvedValue([]);
    mockedCatalogs.listFields.mockResolvedValue([]);
  });

  async function abrirAlta() {
    useAuthStore.getState().setAuth("jwt", demoUser(["products:read", "products:manage"]));
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/catalog/products"] }),
    });
    await router.load();
    render(
      <I18nextProvider i18n={createI18n()}>
        <QueryClientProvider client={createQueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Nuevo producto" }));
    return user;
  }

  /**
   * ── El escáner llena el nombre (Carlos, 2026-09-17) ─────────────────
   *
   * «Al escanear el código de barras quiero que también agregues el nombre del
   * producto y dejes el foco ahí en Nombre.» La insignia dice de dónde salió
   * ese nombre: de tu propio catálogo, del compartido —y en qué idioma— o de
   * ningún lado.
   */
  describe("el escáner en el alta", () => {
    const escanearCodigo = (codigo: string) => {
      const campo = screen.getByLabelText(/código de barras/i) as HTMLInputElement;
      // Como escribe un lector: el valor al DOM y el Enter en el mismo suspiro.
      campo.value = codigo;
      fireEvent.keyDown(campo, { key: "Enter" });
      return campo;
    };

    it("un código que ya es tuyo llena el nombre y lo marca «Ya lo tienes»", async () => {
      mockedProducts.lookupBarcode.mockResolvedValue({
        status: "tenant",
        code: "7501011167650",
        gtin14: "07501011167650",
        tenant: {
          productId: "p9",
          presentationId: "pr9",
          sku: "SAB-110",
          name: "Sabritas 110 G",
          price: "21.50",
        },
        global: null,
        contributable: false,
      });
      await abrirAlta();

      escanearCodigo("7501011167650");

      expect(await screen.findByDisplayValue("Sabritas 110 G")).toBeInTheDocument();
      expect(screen.getByText("Ya lo tienes")).toBeInTheDocument();
      // Y el foco queda en el nombre, listo para seguir editando.
      await waitFor(() => expect(screen.getByLabelText(/^nombre/i)).toHaveFocus());
    });

    it("el Enter del lector NO da de alta el producto a medias", async () => {
      mockedProducts.lookupBarcode.mockResolvedValue({
        status: "unknown",
        code: "7501011167650",
        gtin14: "07501011167650",
        tenant: null,
        global: null,
        contributable: true,
      });
      await abrirAlta();

      escanearCodigo("7501011167650");

      expect(await screen.findByText("Escribe el nombre")).toBeInTheDocument();
      expect(mockedProducts.createProduct).not.toHaveBeenCalled();
    });

    it("una sugerencia en otro idioma lo dice", async () => {
      mockedProducts.lookupBarcode.mockResolvedValue({
        status: "global",
        code: "060383158132",
        gtin14: "00060383158132",
        tenant: null,
        global: {
          name: "California Pistachios",
          lang: "en",
          brand: "PC Blue Menu",
          unitSize: null,
        },
        contributable: true,
      });
      await abrirAlta();

      escanearCodigo("060383158132");

      expect(await screen.findByDisplayValue("California Pistachios")).toBeInTheDocument();
      expect(screen.getByText("Nombre en inglés")).toBeInTheDocument();
    });

    const rafagaSobre = (campo: HTMLInputElement, codigo: string) => {
      let momento = 1_000;
      const tecla = (key: string) => {
        momento += 60;
        const evento = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        Object.defineProperty(evento, "timeStamp", { value: momento });
        campo.dispatchEvent(evento);
      };
      for (const caracter of codigo) {
        tecla(caracter);
        fireEvent.input(campo, { target: { value: campo.value + caracter } });
      }
      tecla("Enter");
    };

    /**
     * Carlos (2026-09-17): «deben ser iguales al momento de escanear».
     *
     * El código interno nace del de barras y se puede editar después. Antes
     * había que teclearlo o dejarlo vacío para que el API lo adoptara al
     * guardar; ahora se ve desde el escaneo, que es cuando se sabe.
     */
    it("el escaneo llena el código interno junto con el de barras", async () => {
      mockedProducts.lookupBarcode.mockResolvedValue({
        status: "global",
        code: "776455320351",
        gtin14: "00776455320351",
        tenant: null,
        global: { name: "Onion Powder", lang: "en", brand: null, unitSize: null },
        contributable: true,
      });
      await abrirAlta();

      escanearCodigo("776455320351");

      expect(await screen.findByDisplayValue("Onion Powder")).toBeInTheDocument();
      expect(screen.getByLabelText(/código de barras/i)).toHaveValue("776455320351");
      expect(screen.getByLabelText(/código interno/i)).toHaveValue("776455320351");
    });

    /**
     * El bug del pantallazo de Carlos: el código interno quedó como
     * «633148100099776455320351», los DOS escaneos pegados. La ráfaga aterrizó
     * en ese campo y la restauración no surtió efecto — asignar `.value` a un
     * input controlado no alcanza, porque React lleva su propio rastreador y
     * ve el `input` posterior como «no cambió nada».
     */
    it("escanear con el cursor en el código interno no encadena los códigos", async () => {
      mockedProducts.lookupBarcode.mockResolvedValue({
        status: "global",
        code: "776455320351",
        gtin14: "00776455320351",
        tenant: null,
        global: { name: "Onion Powder", lang: "en", brand: null, unitSize: null },
        contributable: true,
      });
      const user = await abrirAlta();

      const interno = screen.getByLabelText(/código interno/i) as HTMLInputElement;
      await user.click(interno);
      fireEvent.input(interno, { target: { value: "633148100099" } });

      rafagaSobre(interno, "776455320351");

      expect(await screen.findByDisplayValue("Onion Powder")).toBeInTheDocument();
      expect(interno).toHaveValue("776455320351");
    });

    /**
     * Carlos (2026-09-17), tras cambiarle sin querer el código a un producto
     * que ya vendía: «debemos prohibir la edición del código de barras de los
     * productos ya registrados».
     *
     * Bloquear y no prohibir, porque un código mal capturado en el alta pasa
     * seguido y si no se pudiera corregir la única salida sería duplicar el
     * producto y perder su historia. El candado frena el accidente —la pistola
     * escribiendo en el campo que tenga el cursor— y deja la corrección a un
     * clic.
     */
    it("en la EDICIÓN el código de barras nace bloqueado, y «Cambiar» lo abre", async () => {
      mockedProducts.listProducts.mockResolvedValue({
        total: 1,
        page: 1,
        pageSize: 20,
        items: [{ ...PRODUCT, price: "0.02" }],
      });
      mockedProducts.getProduct.mockResolvedValue(PRODUCT_CON_CODIGO);
      const user = await openProduct();

      const codigo = (await screen.findByLabelText(/código de barras/i)) as HTMLInputElement;
      expect(codigo).toHaveAttribute("readonly");

      await user.click(screen.getByRole("button", { name: "Cambiar" }));

      expect(codigo).not.toHaveAttribute("readonly");
      // Y el botón se va: el candado ya está abierto.
      expect(screen.queryByRole("button", { name: "Cambiar" })).not.toBeInTheDocument();
    });

    /**
     * Carlos (2026-10-30): el nombre del catálogo solo aparecía con Enter; con
     * Tab o con un clic afuera, nada. Salir del campo también sugiere, pero
     * solo en el alta y con «Nombre» vacío, sin mover el cursor y sin pisar
     * lo que se escriba mientras llega la respuesta.
     */
    describe("salir del campo también sugiere el nombre", () => {
      const MAMEY = {
        status: "global" as const,
        code: "7503010020615",
        gtin14: "07503010020615",
        tenant: null,
        global: {
          name: "Aceite de hueso de mamey c/50 ml",
          lang: "es",
          brand: null,
          unitSize: null,
        },
        contributable: false,
      };

      it("con Tab sugiere el nombre y el cursor sigue al siguiente campo", async () => {
        mockedProducts.lookupBarcode.mockResolvedValue(MAMEY);
        const user = await abrirAlta();

        await user.type(screen.getByLabelText(/código de barras/i), "7503010020615");
        await user.tab();

        expect(
          await screen.findByDisplayValue("Aceite de hueso de mamey c/50 ml"),
        ).toBeInTheDocument();
        expect(mockedProducts.lookupBarcode).toHaveBeenCalledWith("7503010020615");
        const interno = screen.getByLabelText(/código interno/i);
        expect(interno).toHaveFocus();
        expect(interno).toHaveValue("7503010020615");
      });

      it("un clic afuera también sugiere", async () => {
        mockedProducts.lookupBarcode.mockResolvedValue(MAMEY);
        const user = await abrirAlta();

        await user.type(screen.getByLabelText(/código de barras/i), "7503010020615");
        await user.click(document.body);

        expect(
          await screen.findByDisplayValue("Aceite de hueso de mamey c/50 ml"),
        ).toBeInTheDocument();
      });

      it("con el nombre ya escrito, salir del campo no consulta ni lo pisa", async () => {
        const user = await abrirAlta();

        await user.type(screen.getByLabelText(/^nombre/i), "Aceite de mamey de la casa");
        await user.type(screen.getByLabelText(/código de barras/i), "7503010020615");
        await user.tab();

        expect(mockedProducts.lookupBarcode).not.toHaveBeenCalled();
        expect(screen.getByLabelText(/^nombre/i)).toHaveValue("Aceite de mamey de la casa");
      });

      it("el Enter consulta UNA vez, aunque después el foco salga del campo", async () => {
        mockedProducts.lookupBarcode.mockResolvedValue({
          status: "unknown",
          code: "7501011167650",
          gtin14: "07501011167650",
          tenant: null,
          global: null,
          contributable: true,
        });
        await abrirAlta();

        escanearCodigo("7501011167650");

        expect(await screen.findByText("Escribe el nombre")).toBeInTheDocument();
        await waitFor(() => expect(screen.getByLabelText(/^nombre/i)).toHaveFocus());
        expect(mockedProducts.lookupBarcode).toHaveBeenCalledTimes(1);
      });

      it("lo que se escribe en el nombre mientras llega la respuesta no se pisa", async () => {
        let responder: (valor: typeof MAMEY) => void = () => {};
        mockedProducts.lookupBarcode.mockReturnValue(
          new Promise((resolve) => {
            responder = resolve;
          }),
        );
        const user = await abrirAlta();

        await user.type(screen.getByLabelText(/código de barras/i), "7503010020615");
        await user.tab();
        await user.type(screen.getByLabelText(/^nombre/i), "Aceite casero");
        responder(MAMEY);

        await waitFor(() => expect(mockedProducts.lookupBarcode).toHaveBeenCalledTimes(1));
        expect(screen.getByLabelText(/^nombre/i)).toHaveValue("Aceite casero");
        expect(screen.queryByText("Nombre sugerido")).not.toBeInTheDocument();
      });

      it("en la EDICIÓN, salir del campo no consulta", async () => {
        mockedProducts.listProducts.mockResolvedValue({
          total: 1,
          page: 1,
          pageSize: 20,
          items: [{ ...PRODUCT, price: "0.02" }],
        });
        mockedProducts.getProduct.mockResolvedValue(PRODUCT_CON_CODIGO);
        const user = await openProduct();

        await user.click(await screen.findByRole("button", { name: "Cambiar" }));
        await user.type(screen.getByLabelText(/código de barras/i), "7503010020615");
        await user.tab();

        expect(mockedProducts.lookupBarcode).not.toHaveBeenCalled();
      });
    });

    it("al editar un producto SIN código de barras el campo nace abierto y sin «Cambiar»", async () => {
      mockedProducts.listProducts.mockResolvedValue({
        total: 1,
        page: 1,
        pageSize: 20,
        items: [{ ...PRODUCT, price: "0.02" }],
      });
      mockedProducts.getProduct.mockResolvedValue({
        ...PRODUCT,
        tracksLots: false,
        hasLotStock: false,
      });
      const user = await openProduct();

      const codigo = (await screen.findByLabelText(/código de barras/i)) as HTMLInputElement;
      expect(codigo).not.toHaveAttribute("readonly");
      expect(screen.queryByRole("button", { name: "Cambiar" })).not.toBeInTheDocument();

      // Y teclear en él no lo vuelve a bloquear a media captura.
      await user.type(codigo, "7503");
      expect(codigo).toHaveValue("7503");
      expect(codigo).not.toHaveAttribute("readonly");
    });

    it("en el ALTA no hay candado que estorbe", async () => {
      await abrirAlta();

      expect(screen.getByLabelText(/código de barras/i)).not.toHaveAttribute("readonly");
      expect(screen.queryByRole("button", { name: "Cambiar" })).not.toBeInTheDocument();
    });

    /**
     * La otra mitad de lo que pidió Carlos: «si el producto ya existe y es
     * edición no debes editar el código interno al cambiar el código de
     * barras». Ese código es el identificador con el que el negocio YA nombra
     * el producto —vive en sus planillas y en sus etiquetas— y cambiar el
     * código de barras no es motivo para pisarlo.
     */
    it("en la EDICIÓN, escanear no toca el código interno", async () => {
      mockedProducts.listProducts.mockResolvedValue({
        total: 1,
        page: 1,
        pageSize: 20,
        items: [{ ...PRODUCT, price: "0.02" }],
      });
      mockedProducts.getProduct.mockResolvedValue({
        ...PRODUCT,
        tracksLots: false,
        hasLotStock: false,
      });
      await openProduct();

      const interno = await screen.findByLabelText(/código interno/i);
      expect(interno).toHaveValue("AZUCAR1GR001");

      const codigo = screen.getByLabelText(/código de barras/i) as HTMLInputElement;
      codigo.value = "776455320351";
      fireEvent.keyDown(codigo, { key: "Enter" });

      await waitFor(() => expect(mockedProducts.lookupBarcode).not.toHaveBeenCalled());
      expect(interno).toHaveValue("AZUCAR1GR001");
    });

    /**
     * Con el cursor en «Nombre», la pistola escribe el código AHÍ. Esos
     * caracteres entran antes de que nadie pueda saber que era un escaneo:
     * deshacerlo es posible, adivinarlo antes de tiempo no.
     */
    it("escanear con el cursor en el nombre no deja el código dentro del nombre", async () => {
      mockedProducts.lookupBarcode.mockResolvedValue({
        status: "global",
        code: "7501011167650",
        gtin14: "07501011167650",
        tenant: null,
        global: { name: "Sabritas 110 G", lang: "es", brand: null, unitSize: null },
        contributable: true,
      });
      const user = await abrirAlta();

      const nombre = screen.getByLabelText(/^nombre/i) as HTMLInputElement;
      await user.click(nombre);

      let momento = 1_000;
      const tecla = (key: string) => {
        momento += 60;
        const evento = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        Object.defineProperty(evento, "timeStamp", { value: momento });
        nombre.dispatchEvent(evento);
      };
      for (const caracter of "7501011167650") {
        tecla(caracter);
        fireEvent.input(nombre, { target: { value: nombre.value + caracter } });
      }
      tecla("Enter");

      expect(await screen.findByDisplayValue("Sabritas 110 G")).toBeInTheDocument();
      expect(screen.getByLabelText(/código de barras/i)).toHaveValue("7501011167650");
    });
  });

  /**
   * Carlos (2026-09-01): la unidad base guarda su CÓDIGO (`unit`, `gr`) y ese
   * código es el que viaja en la plantilla de importación — el desplegable lo
   * enseña entre paréntesis para que nadie tenga que adivinarlo al armar su
   * Excel.
   */
  it("el desplegable de unidad base enseña el código junto al nombre", async () => {
    await abrirAlta();

    const select = screen.getByLabelText(/Unidad base/);
    const etiquetas = Array.from(select.querySelectorAll("option")).map((o) => o.textContent);

    expect(etiquetas).toContain("Pieza (unit)");
    expect(etiquetas).toContain("Gramo (gr)");
    expect(etiquetas).toContain("Mililitro (ml)");
  });

  it("con solo código de barras, el interno se completa solo", async () => {
    const user = await abrirAlta();

    await user.type(screen.getByLabelText(/Código de barras/), "064042603179");
    await user.type(screen.getByLabelText(/Nombre/), "Oatmeal Bars");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => {
      // El segundo argumento es el CONTEXTO que React Query le pasa a la
      // mutación — el gotcha documentado en movements-documents.test.tsx.
      expect(mockedProducts.createProduct).toHaveBeenCalledWith(
        expect.objectContaining({ sku: "064042603179", barcode: "064042603179" }),
        expect.anything(),
      );
    });
  });

  it("con solo código interno, el de barras NO se inventa", async () => {
    const user = await abrirAlta();

    await user.type(screen.getByLabelText(/Código interno/), "GRANEL-01");
    await user.type(screen.getByLabelText(/Nombre/), "Arroz a granel");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => {
      expect(mockedProducts.createProduct).toHaveBeenCalledWith(
        expect.objectContaining({ sku: "GRANEL-01" }),
        expect.anything(),
      );
    });
    const payload = mockedProducts.createProduct.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload.barcode).toBeUndefined();
  });

  it("sin NINGÚN código, Guardar está deshabilitado y la pantalla dice por qué", async () => {
    const user = await abrirAlta();

    await user.type(screen.getByLabelText(/Nombre/), "Sin códigos");

    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
    // Un botón muerto sin explicación se lee como pantalla rota.
    expect(screen.getByText(/al menos uno de los dos códigos/i)).toBeInTheDocument();
  });

  it("el costo vacío viaja AUSENTE, no como cero", async () => {
    const user = await abrirAlta();

    await user.type(screen.getByLabelText(/Código interno/), "SIN-COSTO");
    await user.type(screen.getByLabelText(/Nombre/), "Sin costo");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(mockedProducts.createProduct).toHaveBeenCalled());
    const payload = mockedProducts.createProduct.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload.cost).toBeUndefined();
  });
});

/**
 * Carlos (2026-11-14): «cuando pongo un código de barras erróneo está bien que
 * no guarde el producto pero me debe salir cuál es el error». El API ya decía
 * qué estaba mal, campo por campo, pero el formulario solo pintaba los errores
 * de los campos personalizados: Guardar no hacía nada visible.
 */
describe("el alta dice qué campo está mal y por qué", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mockedProducts.listProducts.mockResolvedValue({ total: 0, page: 1, pageSize: 20, items: [] });
    mockedProducts.createProduct.mockResolvedValue(PRODUCT);
    mockedProducts.getProduct.mockResolvedValue(PRODUCT);
    mockedProducts.lookupBarcode.mockResolvedValue({
      status: "unknown",
      code: "",
      gtin14: null,
      tenant: null,
      global: null,
      contributable: false,
    } as unknown as Awaited<ReturnType<typeof productsApi.lookupBarcode>>);
    mockedCatalogs.listCatalogs.mockResolvedValue([]);
    mockedCatalogs.listFields.mockResolvedValue([]);
  });

  async function abrirAlta() {
    useAuthStore.getState().setAuth("jwt", demoUser(["products:read", "products:manage"]));
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/catalog/products"] }),
    });
    await router.load();
    render(
      <I18nextProvider i18n={createI18n()}>
        <QueryClientProvider client={createQueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Nuevo producto" }));
    return user;
  }

  const campoCodigo = () => screen.getByLabelText(/código de barras/i);

  it("un código de barras con letras no se manda: el campo dice por qué y se queda con el cursor", async () => {
    const user = await abrirAlta();

    await user.type(campoCodigo(), "ghjsda54637");
    await user.type(screen.getByLabelText(/^nombre/i), "test01");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    expect(campoCodigo()).toHaveAccessibleDescription(/entre 6 y 14 dígitos/);
    expect(campoCodigo()).toHaveAttribute("aria-invalid", "true");
    await waitFor(() => expect(campoCodigo()).toHaveFocus());
    expect(mockedProducts.createProduct).not.toHaveBeenCalled();
  });

  it("al salir del campo ya avisa, y al corregirlo el aviso se va", async () => {
    const user = await abrirAlta();

    await user.type(campoCodigo(), "ABC123");
    await user.tab();
    expect(campoCodigo()).toHaveAccessibleDescription(/entre 6 y 14 dígitos/);

    await user.clear(campoCodigo());
    await user.type(campoCodigo(), "7501011167650");
    expect(campoCodigo()).not.toHaveAttribute("aria-invalid");
  });

  it("un dígito verificador que no cuadra es otro error, con su propio texto", async () => {
    const user = await abrirAlta();

    // El bueno termina en 0: es un dedazo en el último dígito.
    await user.type(campoCodigo(), "7501011167651");
    await user.type(screen.getByLabelText(/^nombre/i), "Agua");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    expect(campoCodigo()).toHaveAccessibleDescription(/último dígito no coincide/);
    expect(mockedProducts.createProduct).not.toHaveBeenCalled();
  });

  it("un stock mínimo negativo tampoco se manda", async () => {
    const user = await abrirAlta();

    await user.type(screen.getByLabelText(/código interno/i), "AGUA-1L");
    await user.type(screen.getByLabelText(/^nombre/i), "Agua");
    const minimo = screen.getByLabelText(/stock mínimo/i);
    await user.clear(minimo);
    await user.type(minimo, "-3");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    expect(minimo).toHaveAccessibleDescription(/de 0 en adelante/);
    expect(mockedProducts.createProduct).not.toHaveBeenCalled();
  });

  it("el error de un campo que manda el API se pinta debajo de ese campo", async () => {
    mockedProducts.createProduct.mockRejectedValue({
      statusCode: 400,
      code: "products.invalid_body",
      message: "Los datos enviados no son válidos.",
      errors: [{ key: "name", message: "Máximo 120 caracteres." }],
    });
    const user = await abrirAlta();

    await user.type(screen.getByLabelText(/código interno/i), "AGUA-1L");
    await user.type(screen.getByLabelText(/^nombre/i), "Agua");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    const nombre = screen.getByLabelText(/^nombre/i);
    await waitFor(() =>
      expect(nombre).toHaveAccessibleDescription("Máximo 120 caracteres. 4 de 120 caracteres"),
    );
    await waitFor(() => expect(nombre).toHaveFocus());
  });

  it("un código interno repetido se marca en «Código interno»", async () => {
    mockedProducts.createProduct.mockRejectedValue({
      statusCode: 409,
      code: "products.sku_taken",
      message: "Ya tienes un producto con ese código.",
    });
    const user = await abrirAlta();

    await user.type(screen.getByLabelText(/código interno/i), "AGUA-1L");
    await user.type(screen.getByLabelText(/^nombre/i), "Agua");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(screen.getByLabelText(/código interno/i)).toHaveAccessibleDescription(
        "Ya tienes un producto con ese código.",
      ),
    );
  });

  it("un error de un dato que la pantalla no muestra va arriba, nunca se pierde", async () => {
    mockedProducts.createProduct.mockRejectedValue({
      statusCode: 400,
      code: "products.invalid_body",
      message: "Los datos enviados no son válidos.",
      errors: [{ key: "taxGroupId", message: "El valor no es válido." }],
    });
    const user = await abrirAlta();

    await user.type(screen.getByLabelText(/código interno/i), "AGUA-1L");
    await user.type(screen.getByLabelText(/^nombre/i), "Agua");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    expect(await screen.findByTestId("product-form-error")).toHaveTextContent(
      "El valor no es válido.",
    );
  });

  it("al editar, un código viejo que nadie tocó no frena el guardado", async () => {
    // Hay códigos de antes de la regla («AJOLOCARAMELO»): el API solo los
    // revisa si cambian, y la pantalla tiene que hacer lo mismo.
    mockedProducts.listProducts.mockResolvedValue({
      total: 1,
      page: 1,
      pageSize: 20,
      items: [{ ...PRODUCT, price: "10.00" }],
    });
    mockedProducts.getProduct.mockResolvedValue({
      ...PRODUCT,
      presentations: [
        {
          id: "pres-1",
          productId: "prod-1",
          name: "Pieza",
          factor: "1",
          isPurchasable: true,
          isSellable: true,
          isDefaultSale: true,
          allowFractionalInput: false,
          barcode: "AJOLOCARAMELO",
          price: "10.00",
          cost: null,
          isActive: true,
        },
      ],
    });
    mockedProducts.updateProduct.mockResolvedValue(PRODUCT);
    const user = await openProduct();

    await user.click(await screen.findByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(mockedProducts.updateProduct).toHaveBeenCalled());
  });
});

/**
 * Fix crítico (2026-08-26): con TRES catálogos de sistema, `find(isSystem)`
 * agarraba el PRIMERO — "Catálogo de Almacenes" por orden alfabético — y el
 * form de producto bindeaba los campos del catálogo equivocado. El form debe
 * resolver por `systemKey === "products"`.
 */
describe("el form de producto usa el catálogo de PRODUCTOS (2026-08-26)", () => {
  it("con los tres catálogos de sistema pide los campos de products", async () => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mockedProducts.listProducts.mockResolvedValue({
      total: 1,
      page: 1,
      pageSize: 20,
      items: [{ ...PRODUCT, price: "0.02" }],
    });
    mockedProducts.getProduct.mockResolvedValue(PRODUCT);
    // El de Almacenes va PRIMERO, como lo ordena el API (isSystem desc, name asc).
    mockedCatalogs.listCatalogs.mockResolvedValue([
      {
        id: "cat-wh",
        name: "Catálogo de Almacenes",
        systemKey: "warehouses",
        isSystem: true,
        isActive: true,
      },
      {
        id: "cat-prod",
        name: "Catálogo de Productos",
        systemKey: "products",
        isSystem: true,
        isActive: true,
      },
      {
        id: "cat-svc",
        name: "Catálogo de Servicios",
        systemKey: "services",
        isSystem: true,
        isActive: true,
      },
    ] as catalogsApi.CatalogSummary[]);
    mockedCatalogs.listFields.mockResolvedValue([]);

    useAuthStore.getState().setAuth("jwt", demoUser(["products:read", "products:manage"]));
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/catalog/products"] }),
    });
    await router.load();
    render(
      <I18nextProvider i18n={createI18n()}>
        <QueryClientProvider client={createQueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Nuevo producto" }));

    await waitFor(() => {
      expect(mockedCatalogs.listFields).toHaveBeenCalledWith("cat-prod");
    });
    expect(mockedCatalogs.listFields).not.toHaveBeenCalledWith("cat-wh");
  });
});

describe("Solo-lectura del free tier (F7-WEB-08)", () => {
  it("con el permiso del ROL pero sin plan de escritura, el botón Nuevo producto NO existe", async () => {
    const usuario = demoUser(["products:read", "products:manage"]);
    usuario.subscription = { ...SUBSCRIPTION_PLUS, status: "free", writeAccess: false };
    useAuthStore.getState().setAuth("jwt", usuario);
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/catalog/products"] }),
    });
    await router.load();
    render(
      <I18nextProvider i18n={createI18n()}>
        <QueryClientProvider client={createQueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nextProvider>,
    );

    expect(await screen.findByRole("heading", { name: "Productos" })).toBeInTheDocument();
    // El permiso dice que el ROL puede; el PLAN dice que no — y el plan manda
    // en la UI igual que el 402 manda en el API.
    expect(screen.queryByRole("button", { name: "Nuevo producto" })).not.toBeInTheDocument();
  });
});

/**
 * Carlos (2026-09-02): al dar «Ver», la página se desplazaba hasta el primer
 * campo del formulario y las pestañas (Información, Presentaciones, Stock,
 * Kardex) quedaban fuera de la vista. Lo que entra a la vista es el PANEL,
 * con las pestañas arriba; el cursor puede caer en el primer campo, pero sin
 * mover la vista.
 */
describe("abrir un producto deja las pestañas a la vista", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mockedProducts.listProducts.mockResolvedValue({
      total: 1,
      page: 1,
      pageSize: 20,
      items: [{ ...PRODUCT, price: "0.02" }],
    });
    mockedProducts.getProduct.mockResolvedValue(PRODUCT);
    mockedCatalogs.listCatalogs.mockResolvedValue([]);
    mockedCatalogs.listFields.mockResolvedValue([]);
  });

  it("el scroll va al panel (con las pestañas), no al formulario", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    await openProduct();
    const pestañas = await screen.findByRole("navigation", { name: /secciones del producto/i });

    await waitFor(() => expect(scroll).toHaveBeenCalled());
    // El ÚLTIMO desplazamiento es el que manda, y tiene que envolver a las
    // pestañas: un scroll al formulario las deja arriba, fuera de la vista.
    const ultimo = scroll.mock.instances.at(-1) as unknown as Element;
    expect(ultimo.contains(pestañas)).toBe(true);
    expect(scroll.mock.calls.at(-1)?.[0]).toMatchObject({ block: "start" });
  });
});

/**
 * Carlos (2026-09-02): el nombre del producto también abre la ficha, igual
 * que «Ver», con la mano del cursor — y sin cambiarle el estilo al texto.
 * Desde el 2026-12-24 se subraya al pasar el cursor, como en los reportes; en
 * reposo sigue siendo texto normal.
 */
describe("el nombre del producto abre la ficha", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mockedProducts.listProducts.mockResolvedValue({
      total: 1,
      page: 1,
      pageSize: 20,
      items: [{ ...PRODUCT, price: "0.02" }],
    });
    mockedProducts.getProduct.mockResolvedValue(PRODUCT);
    mockedCatalogs.listCatalogs.mockResolvedValue([]);
    mockedCatalogs.listFields.mockResolvedValue([]);
  });

  it("clic en el nombre = clic en «Ver», con cursor de mano y subrayado solo al pasar el cursor", async () => {
    useAuthStore.getState().setAuth("jwt", demoUser(["products:read", "products:manage"]));
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/catalog/products"] }),
    });
    await router.load();
    render(
      <I18nextProvider i18n={createI18n()}>
        <QueryClientProvider client={createQueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    const user = userEvent.setup();
    const nombre = await screen.findByRole("button", { name: "Azucar" });
    expect(nombre).toHaveClass("cursor-pointer");
    expect(nombre).toHaveClass("hover:underline");
    expect(nombre).not.toHaveClass("underline");
    expect(nombre.className).not.toMatch(/text-primary|font-/);

    await user.click(nombre);

    await waitFor(() => {
      expect((router.state.location.search as { open?: string }).open).toBe("prod-1");
    });
    expect(
      await screen.findByRole("navigation", { name: /secciones del producto/i }),
    ).toBeInTheDocument();
  });
});

/**
 * F4-TAX-15 — el selector «Impuesto» del alta de producto: se llena del API
 * y ofrece el predeterminado con su nombre; guardar sin tocarlo manda
 * `taxGroupId: null` (el default del negocio); elegir «Exento» manda su id.
 */
describe("el selector «Impuesto» del producto (F4-TAX-15)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mockedProducts.listProducts.mockResolvedValue({ total: 0, page: 1, pageSize: 20, items: [] });
    mockedProducts.createProduct.mockResolvedValue(PRODUCT);
    mockedCatalogs.listCatalogs.mockResolvedValue([]);
    mockedCatalogs.listFields.mockResolvedValue([]);
  });

  it("sin tocarlo manda null; con «Exento» manda su id", async () => {
    useAuthStore.getState().setAuth("jwt", demoUser(["products:read", "products:manage"]));
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/catalog/products"] }),
    });
    await router.load();
    render(
      <I18nextProvider i18n={createI18n()}>
        <QueryClientProvider client={createQueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Nuevo producto" }));
    const select = await screen.findByLabelText("Impuesto");
    await waitFor(() =>
      expect(Array.from(select.querySelectorAll("option")).map((o) => o.textContent)).toEqual([
        "Predeterminado del negocio (IVA 16%)",
        "IVA 16%",
        "Exento",
      ]),
    );
    await user.type(screen.getByLabelText(/Nombre/), "Paracetamol");
    await user.type(screen.getByLabelText(/Código interno|SKU/i), "PAR-1");
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(mockedProducts.createProduct).toHaveBeenCalledWith(
        expect.objectContaining({ taxGroupId: null }),
        expect.anything(),
      ),
    );

    mockedProducts.createProduct.mockClear();
    await user.click(await screen.findByRole("button", { name: "Nuevo producto" }));
    await user.selectOptions(await screen.findByLabelText("Impuesto"), "tg-ex");
    await user.type(screen.getByLabelText(/Nombre/), "Medicina");
    await user.type(screen.getByLabelText(/Código interno|SKU/i), "MED-1");
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(mockedProducts.createProduct).toHaveBeenCalledWith(
        expect.objectContaining({ taxGroupId: "tg-ex" }),
        expect.anything(),
      ),
    );

    // Volver a «Predeterminado» pasa por el selector y tiene que mandar null,
    // no el id del default: el artículo hereda, no se congela.
    mockedProducts.createProduct.mockClear();
    await user.click(await screen.findByRole("button", { name: "Nuevo producto" }));
    const otroSelect = await screen.findByLabelText("Impuesto");
    await user.selectOptions(otroSelect, "tg-ex");
    await user.selectOptions(otroSelect, "");
    await user.type(screen.getByLabelText(/Nombre/), "Jarabe");
    await user.type(screen.getByLabelText(/Código interno|SKU/i), "JAR-1");
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(mockedProducts.createProduct).toHaveBeenCalledWith(
        expect.objectContaining({ taxGroupId: null }),
        expect.anything(),
      ),
    );
  });
});

/**
 * Carlos (2026-12-30): el nombre lleva hasta 120 caracteres y el campo dice
 * cuántos van. Se avisa en lugar de cortar: un nombre pegado que se trunca
 * solo se guarda mal sin que nadie lo note.
 */
describe("el tope del nombre del producto", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mockedCatalogs.listCatalogs.mockResolvedValue([]);
    mockedCatalogs.listFields.mockResolvedValue([]);
    mockedProducts.updateProduct.mockResolvedValue(PRODUCT);
  });

  const abrirAlta = async () => {
    mockedProducts.listProducts.mockResolvedValue({
      items: [{ ...PRODUCT, price: "0.02" }],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    await openProduct();
    const user = userEvent.setup();
    return user;
  };

  it("al cambiarlo cuenta los caracteres, avisa cuántos sobran y no guarda", async () => {
    const user = await abrirAlta();
    const nombre = await screen.findByLabelText("Nombre");
    // Sin tocarlo no hay contador: no estorba a quien viene por el precio.
    expect(screen.queryByText(/de 120 caracteres/)).not.toBeInTheDocument();

    await user.clear(nombre);
    await user.click(nombre);
    await user.paste("a".repeat(120));
    expect(screen.getByText("120 de 120 caracteres")).not.toHaveClass("text-destructive");
    expect(nombre).toHaveAccessibleDescription("120 de 120 caracteres");

    await user.paste("bcd");
    // No se cortó: están los 123.
    expect(nombre).toHaveValue(`${"a".repeat(120)}bcd`);
    expect(screen.getByText("123 de 120 caracteres")).toHaveClass("text-destructive");

    await user.click(screen.getByRole("button", { name: "Guardar" }));
    expect(
      await screen.findByText("El nombre lleva hasta 120 caracteres: te sobran 3."),
    ).toBeInTheDocument();
    expect(mockedProducts.updateProduct).not.toHaveBeenCalled();
  });

  it("una variante conserva su tope de 200: su nombre lleva también la talla y el color", async () => {
    mockedProducts.getProduct.mockResolvedValue({ ...PRODUCT, modelId: "model-1" });
    const user = await abrirAlta();
    const nombre = await screen.findByLabelText("Nombre");
    await user.clear(nombre);
    await user.click(nombre);
    await user.paste("a".repeat(150));
    expect(screen.getByText("150 de 200 caracteres")).not.toHaveClass("text-destructive");

    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(mockedProducts.updateProduct).toHaveBeenCalled());
  });

  it("un nombre más largo que ya estaba guardado no impide editar lo demás", async () => {
    const largo = `Jarabe ${"x".repeat(150)}`;
    mockedProducts.getProduct.mockResolvedValue({ ...PRODUCT, name: largo });
    const user = await abrirAlta();
    expect(await screen.findByLabelText("Nombre")).toHaveValue(largo);

    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(mockedProducts.updateProduct).toHaveBeenCalledWith(
        "prod-1",
        expect.objectContaining({ name: largo }),
      ),
    );
  });
});

/**
 * F9-PLANLIST-03/04 (Carlos, 2026-09-15) — lo que el plan no incluye no se
 * ofrece: un Basic no arma compuestos (el interruptor se ve apagado y dice
 * por qué) y no tiene stock ni kardex (vende sin inventario).
 */
describe("el plan decide qué se ofrece del producto", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mockedProducts.listProducts.mockResolvedValue({
      items: [{ ...PRODUCT, price: "0.02" }],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    mockedProducts.getProduct.mockResolvedValue(PRODUCT);
    mockedProducts.listPresentations.mockResolvedValue([]);
    mockedCatalogs.listCatalogs.mockResolvedValue([]);
    mockedCatalogs.listFields.mockResolvedValue([]);
  });

  async function abrirComo(
    features: Partial<typeof SUBSCRIPTION_PLUS.features>,
    ruta = "/catalog/products?open=prod-1",
  ) {
    useAuthStore.getState().setAuth(
      "jwt",
      buildAuthUser({
        permissions: ["products:read", "products:manage", "inventory:read"],
        subscription: {
          ...SUBSCRIPTION_PLUS,
          features: { ...SUBSCRIPTION_PLUS.features, ...features },
        },
      }),
    );
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: [ruta] }),
    });
    await router.load();
    render(
      <I18nextProvider i18n={createI18n()}>
        <QueryClientProvider client={createQueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
  }

  it("sin `compositions`: el interruptor de compuesto está deshabilitado y dice que es de otro plan", async () => {
    await abrirComo({ compositions: false });

    const casilla = await screen.findByRole("checkbox", {
      name: "Se arma a partir de otros productos del catálogo",
    });
    expect(casilla).toBeDisabled();
    expect(
      screen.getByText("Los productos compuestos son de un plan superior."),
    ).toBeInTheDocument();
  });

  it("con `compositions`: el interruptor se puede encender y no hay aviso", async () => {
    await abrirComo({ compositions: true });

    expect(
      await screen.findByRole("checkbox", {
        name: "Se arma a partir de otros productos del catálogo",
      }),
    ).toBeEnabled();
    expect(screen.queryByText(/de un plan superior/)).not.toBeInTheDocument();
  });

  /**
   * F10-MANFIX-06 — la casilla de lotes, como el interruptor de compuestos:
   * sin el flag se ve apagada y dice por qué. Pero lo que ya lleva lote (de
   * cuando el negocio era Plus) lo conserva, y apagarlo se permite.
   */
  const CASILLA_LOTES = "Este producto se controla por lote y caducidad";

  it("sin `lots`: la casilla de lotes está apagada, deshabilitada y dice que es de otro plan", async () => {
    await abrirComo({ lots: false });

    const casilla = await screen.findByRole("checkbox", { name: CASILLA_LOTES });
    expect(casilla).not.toBeChecked();
    expect(casilla).toBeDisabled();
    expect(
      screen.getByText("El control por lote y caducidad es de un plan superior."),
    ).toBeInTheDocument();
  });

  it("sin `lots`: en el alta la casilla nace apagada y deshabilitada, con su aviso", async () => {
    await abrirComo({ lots: false }, "/catalog/products");
    await userEvent.click(await screen.findByRole("button", { name: "Nuevo producto" }));

    const casilla = await screen.findByRole("checkbox", { name: CASILLA_LOTES });
    expect(casilla).not.toBeChecked();
    expect(casilla).toBeDisabled();
    expect(
      screen.getByText("El control por lote y caducidad es de un plan superior."),
    ).toBeInTheDocument();
  });

  it("sin `lots`: un producto que YA lleva lote la muestra encendida y deja apagarla", async () => {
    mockedProducts.getProduct.mockResolvedValue({
      ...PRODUCT,
      tracksLots: true,
      hasLotStock: false,
    });
    mockedProducts.updateProduct.mockResolvedValue(PRODUCT);
    await abrirComo({ lots: false });
    const user = userEvent.setup();

    const casilla = await screen.findByRole("checkbox", { name: CASILLA_LOTES });
    expect(casilla).toBeChecked();
    expect(casilla).toBeEnabled();
    // El aviso dice lo que cuesta apagarla: volver a encenderla ya es de otro plan.
    expect(
      screen.getByText(
        "Este producto conserva su control por lote. Si lo apagas, volver a encenderlo es de un plan superior.",
      ),
    ).toBeInTheDocument();

    await user.click(casilla);
    await user.click(screen.getByRole("button", { name: /guardar/i }));

    await waitFor(() => {
      expect(mockedProducts.updateProduct).toHaveBeenCalledWith(
        "prod-1",
        expect.objectContaining({ tracksLots: false }),
      );
    });
  });

  it("con `lots`: la casilla de lotes se puede encender y no hay aviso de plan", async () => {
    await abrirComo({ lots: true });

    expect(await screen.findByRole("checkbox", { name: CASILLA_LOTES })).toBeEnabled();
    expect(screen.queryByText(/control por lote.*plan superior/)).not.toBeInTheDocument();
  });

  it("sin `movements`: las pestañas de stock y kardex no existen aunque tenga inventory:read", async () => {
    await abrirComo({ movements: false });

    await screen.findByRole("button", { name: "Información" });
    expect(screen.queryByRole("button", { name: "Stock por sucursal" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Kardex" })).not.toBeInTheDocument();
  });

  it("con `movements`: las dos pestañas están", async () => {
    await abrirComo({ movements: true });

    expect(await screen.findByRole("button", { name: "Stock por sucursal" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Kardex" })).toBeInTheDocument();
  });
});

/**
 * Carlos (2026-11-01): en el celular, Ver / Desactivar se apilaban uno debajo
 * del otro y la última columna no tenía título. Ahora la columna se titula
 * «Acciones» y sus botones van en una sola línea, como en Categorías de gasto.
 */
describe("Productos: la columna de acciones (2026-11-01)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mockedProducts.listProducts.mockResolvedValue({
      items: [{ ...PRODUCT, price: "0.02" }],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    mockedCatalogs.listCatalogs.mockResolvedValue([]);
    mockedCatalogs.listFields.mockResolvedValue([]);
  });

  async function renderList() {
    useAuthStore.getState().setAuth("jwt", demoUser(["products:read", "products:manage"]));
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/catalog/products"] }),
    });
    await router.load();
    render(
      <I18nextProvider i18n={createI18n()}>
        <QueryClientProvider client={createQueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
  }

  it("la última columna se titula «Acciones» y Ver / Desactivar van en una línea", async () => {
    await renderList();

    const ver = await screen.findByRole("button", { name: /^Ver / });
    expectRowActionsColumn(ver);
    const fila = ver.closest("tr") as HTMLElement;
    expect(within(fila).getByRole("button", { name: "Desactivar" })).toBeInTheDocument();
  });

  it("los tres botones del encabezado bajan de línea si no caben", async () => {
    await renderList();

    const nuevo = await screen.findByRole("button", { name: "Nuevo producto" });
    expect(nuevo.parentElement).toHaveClass("flex-wrap");
  });
});

/**
 * F10-UNITFIX — corregir la unidad base de un producto con historial. La
 * ficha dice de entrada por qué la unidad está fija (`baseUnitLock`), y al
 * dueño le ofrece corregirla: un diálogo que enseña con sus propios números
 * lo que va a cambiar antes de confirmar. No se convierte ninguna cantidad.
 */
describe("corregir la unidad base (F10-UNITFIX)", () => {
  const DUENO = ["products:read", "products:manage", "inventory:manage"];
  const ENCARGADO = ["products:read", "products:manage"];

  const LITROS_CON_HISTORIAL: productsApi.ProductDetail = {
    ...PRODUCT,
    name: "Loffymix duo ovulo",
    baseUnit: "l",
    tracksLots: false,
    hasLotStock: false,
    baseUnitLock: "products.base_unit_locked_by_movements",
  };

  async function abrirFicha(permisos: string[]) {
    useAuthStore.getState().setAuth("jwt", demoUser(permisos));
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/catalog/products"] }),
    });
    await router.load();
    render(
      <I18nextProvider i18n={createI18n()}>
        <QueryClientProvider client={createQueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Ver / }));
    return user;
  }

  beforeEach(() => {
    mockedProducts.listProducts.mockResolvedValue({
      items: [{ ...LITROS_CON_HISTORIAL, price: null }],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    mockedCatalogs.listCatalogs.mockResolvedValue([]);
    mockedCatalogs.listFields.mockResolvedValue([]);
    mockedProducts.previewBaseUnitCorrection.mockClear();
    mockedProducts.correctBaseUnit.mockClear();
  });

  it("con movimientos, la unidad se ve fija, dice por qué y al dueño le ofrece corregirla", async () => {
    mockedProducts.getProduct.mockResolvedValue(LITROS_CON_HISTORIAL);
    await abrirFicha(DUENO);

    const unidad = await screen.findByLabelText("Unidad base");
    expect(unidad).toBeDisabled();
    expect(unidad).toHaveValue("l");
    expect(
      screen.getByText(
        "Fija: ya hay movimientos registrados en esta unidad. Si la elegiste mal al dar de alta el producto, toca «Corregir unidad».",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Corregir unidad" })).toBeInTheDocument();
  });

  it("al Encargado (sin inventory:manage) le dice que la corrige el dueño, sin botón", async () => {
    mockedProducts.getProduct.mockResolvedValue(LITROS_CON_HISTORIAL);
    await abrirFicha(ENCARGADO);

    expect(await screen.findByLabelText("Unidad base")).toBeDisabled();
    expect(
      screen.getByText(
        "Fija: ya hay movimientos registrados en esta unidad. Si se eligió mal al dar de alta el producto, el dueño puede corregirla.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Corregir unidad" })).not.toBeInTheDocument();
  });

  it("si es componente de otro producto, sigue fija y no ofrece corregirla", async () => {
    mockedProducts.getProduct.mockResolvedValue({
      ...LITROS_CON_HISTORIAL,
      baseUnitLock: "products.base_unit_locked_by_composition",
    });
    await abrirFicha(DUENO);

    expect(await screen.findByLabelText("Unidad base")).toBeDisabled();
    expect(screen.getByText("Fija: este producto es componente de otro.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Corregir unidad" })).not.toBeInTheDocument();
  });

  it("sin historial, la unidad se elige como siempre", async () => {
    mockedProducts.getProduct.mockResolvedValue({ ...LITROS_CON_HISTORIAL, baseUnitLock: null });
    await abrirFicha(DUENO);

    const unidad = await screen.findByLabelText("Unidad base");
    expect(unidad).toBeEnabled();
    expect(
      screen.getByText(
        "Elige la unidad en la que pones el precio. El queso va en kilogramos: los gramos los escribes al vender o al dar entrada.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Corregir unidad" })).not.toBeInTheDocument();
  });

  it("el diálogo enseña lo que cambia con sus números y corrige al confirmar", async () => {
    mockedProducts.getProduct.mockResolvedValue(LITROS_CON_HISTORIAL);
    mockedProducts.previewBaseUnitCorrection.mockResolvedValue({
      from: "l",
      to: "unit",
      movements: 7,
      stock: "3",
    });
    mockedProducts.correctBaseUnit.mockResolvedValue({ ...LITROS_CON_HISTORIAL, baseUnit: "unit" });
    const user = await abrirFicha(DUENO);

    await user.click(await screen.findByRole("button", { name: "Corregir unidad" }));
    const dialogo = await screen.findByRole("dialog", { name: "Corregir la unidad base" });
    // Propone Pieza: es el error de alta más común (contar en una unidad de medida).
    expect(within(dialogo).getByLabelText("Unidad correcta")).toHaveValue("unit");
    expect(await within(dialogo).findByRole("status")).toHaveTextContent(
      "Tus 7 movimientos y tu existencia de 3 se van a leer como piezas. No se convierte ninguna cantidad.",
    );
    expect(mockedProducts.previewBaseUnitCorrection).toHaveBeenCalledWith("prod-1", "unit");

    await user.click(within(dialogo).getByRole("button", { name: "Corregir unidad" }));

    await waitFor(() =>
      expect(mockedProducts.correctBaseUnit).toHaveBeenCalledWith("prod-1", "unit"),
    );
    expect(await screen.findByText("Listo: la unidad base ahora es Pieza.")).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Corregir la unidad base" }),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText("Unidad base")).toHaveValue("unit");
    // Al corregir no se vuelve a pedir la vista previa: el producto ya está en
    // la unidad nueva y el API respondería 400 («ya está en esa unidad»).
    expect(mockedProducts.previewBaseUnitCorrection).toHaveBeenCalledTimes(1);
  });

  it("si el API la rechaza (decimales), el diálogo dice por qué y no deja confirmar", async () => {
    mockedProducts.getProduct.mockResolvedValue(LITROS_CON_HISTORIAL);
    mockedProducts.previewBaseUnitCorrection.mockRejectedValue({
      statusCode: 409,
      code: "products.base_unit_correction_has_fractions",
      message:
        "No se puede corregir a esa unidad: solo admite enteros y este producto tiene cantidades con decimales registradas (como 0.5). Eso indica que sí se medía en la unidad actual.",
    });
    const user = await abrirFicha(DUENO);

    await user.click(await screen.findByRole("button", { name: "Corregir unidad" }));
    const dialogo = await screen.findByRole("dialog", { name: "Corregir la unidad base" });

    expect(await within(dialogo).findByRole("alert")).toHaveTextContent(
      "No se puede corregir a esa unidad: solo admite enteros",
    );
    expect(within(dialogo).getByRole("button", { name: "Corregir unidad" })).toBeDisabled();
    expect(mockedProducts.correctBaseUnit).not.toHaveBeenCalled();
  });
});
