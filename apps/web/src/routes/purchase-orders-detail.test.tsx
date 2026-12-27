import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { costoDeCatalogo } from "@/components/purchase-orders/purchase-order-lines-table";
import { createI18n } from "@/i18n";
import * as productsApi from "@/lib/products/api";
import * as ordersApi from "@/lib/purchase-orders/api";
import * as purchasesApi from "@/lib/purchases/api";
import { createQueryClient } from "@/lib/query-client";
import * as suppliersApi from "@/lib/suppliers/api";
import { routeTree } from "@/routeTree.gen";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { giveSeveralBranches } from "@/test/branches";
import { buildPurchase } from "@/test/purchase-fixture";
import { buildPurchaseOrder } from "@/test/purchase-order-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";

/**
 * F9-PO-12/13 — la ficha de la orden: la cabecera en tarjeta con el
 * autoguardado ACUMULADO (dos campos, un PATCH), emitida deja solo lo que no
 * mueve dinero, «Cerrar orden» dice cuántas líneas quedan cortas, y
 * «Registrar compra de lo recibido» manda las recepciones marcadas y navega
 * a la compra.
 */
vi.mock("@/lib/purchase-orders/api", () => ({
  listPurchaseOrders: vi.fn(),
  getPurchaseOrder: vi.fn(),
  createPurchaseOrder: vi.fn(),
  updatePurchaseOrder: vi.fn(),
  replacePurchaseOrderLines: vi.fn(),
  issuePurchaseOrder: vi.fn(),
  closePurchaseOrder: vi.fn(),
  closePurchaseOrderLineShort: vi.fn(),
  cancelPurchaseOrder: vi.fn(),
  printPurchaseOrder: vi.fn(),
  listPurchaseReceipts: vi.fn(),
  getPurchaseReceipt: vi.fn(),
  createPurchaseReceipt: vi.fn(),
  updatePurchaseReceipt: vi.fn(),
  replacePurchaseReceiptLines: vi.fn(),
  confirmPurchaseReceipt: vi.fn(),
  cancelPurchaseReceipt: vi.fn(),
  createPurchaseFromReceipts: vi.fn(),
}));
vi.mock("@/lib/purchases/api", () => ({
  listPurchases: vi.fn(),
  getPurchase: vi.fn(),
  createPurchase: vi.fn(),
  updatePurchase: vi.fn(),
  updateReception: vi.fn(),
  replacePurchaseLines: vi.fn(),
  replacePurchaseCharges: vi.fn(),
  confirmPurchase: vi.fn(),
  cancelPurchase: vi.fn(),
  createEntryDraft: vi.fn(),
  printPurchase: vi.fn(),
  getLastCost: vi.fn(),
}));
vi.mock("@/lib/suppliers/api", () => ({
  listSuppliers: vi.fn(),
  getSupplier: vi.fn(),
  createSupplier: vi.fn(),
  updateSupplier: vi.fn(),
  removeSupplier: vi.fn(),
}));
vi.mock("@/lib/products/api", async (original) => ({
  ...(await original<typeof productsApi>()),
  listProducts: vi.fn(),
  getProduct: vi.fn(),
}));
const mocked = vi.mocked(ordersApi);
const mockedCompras = vi.mocked(purchasesApi);
const mockedProveedores = vi.mocked(suppliersApi);
const mockedProductos = vi.mocked(productsApi);

const GESTOR = ["purchases:read", "purchases:manage"];
const demoUser = (permissions: string[]): AuthUser =>
  buildAuthUser({
    permissions,
    tenant: buildTenantBlock({ usesPurchaseOrders: true }),
    subscription: { ...SUBSCRIPTION_PLUS, modules: ["purchases"] },
  });

async function renderFicha(permissions: string[], timezone?: string) {
  const usuario = demoUser(permissions);
  useAuthStore
    .getState()
    .setAuth(
      "jwt-demo",
      timezone ? { ...usuario, tenant: { ...usuario.tenant, timezone } } : usuario,
    );
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/purchase-orders/po1"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await screen.findByTestId("purchase-order-detail");
  return router;
}

beforeEach(() => {
  mocked.getPurchaseOrder.mockResolvedValue(buildPurchaseOrder());
  mocked.updatePurchaseOrder.mockImplementation(async () => buildPurchaseOrder());
  mocked.closePurchaseOrder.mockImplementation(async () =>
    buildPurchaseOrder({ status: "closed" }),
  );
  mocked.replacePurchaseOrderLines.mockImplementation(async () =>
    buildPurchaseOrder({ status: "draft", issuedAt: null }),
  );
  mocked.issuePurchaseOrder.mockImplementation(async () => buildPurchaseOrder());
  mockedProductos.getProduct.mockResolvedValue({
    id: "prod-2",
    sku: "SKU-2",
    name: "Gasas estériles",
    baseUnit: "pieza",
    isComposite: false,
    isActive: true,
    taxGroupId: null,
    attributes: {},
    stockMin: "0",
    location: null,
    presentations: [
      {
        id: "pres-2",
        productId: "prod-2",
        name: "Paquete ×10",
        factor: "10",
        isPurchasable: true,
        isSellable: true,
        isDefaultSale: false,
        allowFractionalInput: false,
        barcode: null,
        price: null,
        cost: "79",
        isActive: true,
      },
    ],
  });
  mocked.createPurchaseFromReceipts.mockResolvedValue(
    buildPurchase({ id: "c9", folio: "COM-000009" }),
  );
  mockedCompras.getPurchase.mockResolvedValue(buildPurchase({ id: "c9", folio: "COM-000009" }));
  mockedCompras.getLastCost.mockResolvedValue(null);
  mockedProveedores.listSuppliers.mockResolvedValue({ rows: [], total: 0, page: 1, pageSize: 20 });
  mockedProductos.listProducts.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
  vi.clearAllMocks();
});

describe("Órdenes de compra — la ficha (F9-PO-12/13)", () => {
  it("la cabecera vive en una tarjeta; emitida, solo la promesa y las anotaciones siguen vivas", async () => {
    await renderFicha(GESTOR);
    expect(screen.getByLabelText("Fecha del pedido").closest('[data-slot="card"]')).not.toBeNull();
    expect(screen.getByLabelText("Fecha del pedido")).toBeDisabled();
    expect(screen.getByLabelText("Los costos acordados")).toBeDisabled();
    expect(screen.getByLabelText("Entrega esperada")).toBeEnabled();
    expect(screen.getByLabelText("Referencia del proveedor")).toBeEnabled();
    expect(screen.getByLabelText("Condiciones de pago")).toBeEnabled();
    expect(screen.getByLabelText("Notas")).toBeEnabled();
    // La fecha esperada es la ÚNICA sin tope: puede ser mañana.
    expect(screen.getByLabelText("Entrega esperada")).not.toHaveAttribute("max");
    expect(screen.getByLabelText("Fecha del pedido")).toHaveAttribute("max");
    expect(screen.getByTestId("purchase-order-total")).toHaveTextContent("$13,920.00");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
  });

  /**
   * F10-MANFIX-05a — mismo bug que en Compras: sin presentación asignada, la
   * fila caía al CÓDIGO crudo de la unidad base («kg») en vez de su nombre.
   */
  it("con varias sucursales, la nombra junto al folio y al emitir (F10-BRANCHTAG)", async () => {
    mocked.getPurchaseOrder.mockResolvedValue(
      buildPurchaseOrder({ status: "draft", issuedAt: null }),
    );
    await renderFicha(GESTOR);
    expect(screen.getByText("Entregar en")).toBeInTheDocument();
    giveSeveralBranches("w2");

    const titulo = screen.getByRole("heading", { level: 1 });
    expect(titulo.parentElement).toContainElement(screen.getByTestId("warehouse-tag"));
    expect(screen.getByTestId("warehouse-tag")).toHaveTextContent("Central · no es tu sucursal");
    expect(screen.queryByText("Entregar en")).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Emitir orden" }));
    const aviso = await screen.findByRole("alertdialog");
    expect(within(aviso).getByTestId("warehouse-tag")).toHaveTextContent("Central");
  });

  it("sin presentación, el selector (borrador) ofrece la unidad base traducida", async () => {
    const base = buildPurchaseOrder();
    mocked.getPurchaseOrder.mockResolvedValue({
      ...base,
      status: "draft",
      issuedAt: null,
      products: [{ ...(base.products[0] as (typeof base.products)[0]), baseUnit: "kg" }],
    });
    await renderFicha(GESTOR);

    const selector = within(screen.getByTestId("purchase-order-line-0")).getByLabelText(
      "Presentación",
    );
    // La opción «sin presentación» es la de `value=""`.
    const opcionVacia = within(selector)
      .getAllByRole("option")
      .find((o) => (o as HTMLOptionElement).value === "");
    expect(opcionVacia).toHaveTextContent("Kilogramo");
    expect(opcionVacia).not.toHaveTextContent("kg");
  });

  it("sin presentación, la línea ya EMITIDA (texto, no selector) también traduce la unidad base", async () => {
    const base = buildPurchaseOrder();
    mocked.getPurchaseOrder.mockResolvedValue({
      ...base,
      lines: [{ ...(base.lines[0] as (typeof base.lines)[0]), presentationId: "" }],
      products: [{ ...(base.products[0] as (typeof base.products)[0]), baseUnit: "kg" }],
    });
    await renderFicha(GESTOR);

    const fila = screen.getByTestId("purchase-order-line-0");
    expect(within(fila).getByText("Kilogramo")).toBeInTheDocument();
    expect(within(fila).queryByText("kg")).not.toBeInTheDocument();
  });

  /**
   * El impuesto del total se llama «IVA 16%»: pegarle «(16%)» decía la tasa
   * dos veces. Solo va entre paréntesis cuando el nombre no la trae.
   */
  // Carlos (2026-09-02): un instante se ve en la hora del NEGOCIO, no en la del
  // navegador (16:00 UTC = 01:00 del 22 en Tokio, UTC+9 sin horario de verano).
  it("la fecha y hora de la anulación salen en la zona del negocio, no en la del navegador", async () => {
    mocked.getPurchaseOrder.mockResolvedValue(
      buildPurchaseOrder({
        status: "canceled",
        canceledAt: "2026-08-21T16:00:00.000Z",
        cancelReason: "duplicada",
      }),
    );
    await renderFicha(["purchases:read"], "Asia/Tokyo");

    expect(await screen.findByTestId("order-canceled")).toHaveTextContent("22/8/26 1:00");
  });

  it("dice cuántos renglones y piezas se piden, también ya emitida (Carlos, 2026-12-23)", async () => {
    await renderFicha(GESTOR);
    expect(screen.getByTestId("line-counts")).toHaveTextContent("Renglones1Piezas100");
  });

  it("el impuesto del total no repite la tasa que su nombre ya dice", async () => {
    await renderFicha(GESTOR);
    const totales = screen.getByTestId("purchase-order-totals");
    expect(within(totales).getByText("IVA 16% · estimado")).toBeInTheDocument();
    expect(totales).not.toHaveTextContent("(16%)");
  });

  it("un impuesto cuyo nombre no dice la tasa la muestra entre paréntesis", async () => {
    mocked.getPurchaseOrder.mockResolvedValue(
      buildPurchaseOrder({
        taxes: [{ code: "LOCAL", name: "IVA", rate: "16", base: "12000", amount: "1920" }],
      }),
    );
    await renderFicha(GESTOR);
    const totales = screen.getByTestId("purchase-order-totals");
    expect(within(totales).getByText("IVA (16%) · estimado")).toBeInTheDocument();
  });

  it("dos campos tecleados seguidos viajan JUNTOS en un solo PATCH (el hook extraído)", async () => {
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Referencia del proveedor"), "COT-77");
    await user.type(screen.getByLabelText("Condiciones de pago"), "30 días");
    await waitFor(() => expect(mocked.updatePurchaseOrder).toHaveBeenCalledTimes(1));
    expect(mocked.updatePurchaseOrder).toHaveBeenCalledWith("po1", {
      supplierReference: "COT-77",
      paymentTerms: "30 días",
    });
  });

  it("si el documento no se pudo abrir, lo dice; antes el botón no hacía nada", async () => {
    mocked.printPurchaseOrder.mockRejectedValue({ statusCode: 503, message: "Request failed" });
    await renderFicha(GESTOR);
    await userEvent.click(screen.getByRole("button", { name: "Imprimir" }));
    expect(
      await screen.findByText("No pudimos abrir el documento. Intenta imprimirlo de nuevo."),
    ).toBeInTheDocument();
  });

  it("«Registrar recepción» solo con pendiente; «Cerrar orden» dice cuántas líneas quedan cortas", async () => {
    await renderFicha(GESTOR);
    expect(screen.getByRole("button", { name: "Registrar recepción" })).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Cerrar orden" }));
    const dialogo = await screen.findByTestId("close-order");
    expect(dialogo).toHaveTextContent("1 línea quedará con faltante.");
    await user.click(within(dialogo).getByRole("button", { name: "Cerrar orden" }));
    await waitFor(() => expect(mocked.closePurchaseOrder).toHaveBeenCalledWith("po1"));
  });

  it("con una recepción en borrador ofrece continuarla, no abrir otra", async () => {
    const conBorrador = buildPurchaseOrder();
    conBorrador.receipts = [
      {
        id: "r9",
        folio: "RCP-000009",
        status: "draft",
        receivedDate: "2026-09-12",
        packingSlip: null,
        purchase: null,
      },
    ];
    mocked.getPurchaseOrder.mockResolvedValue(conBorrador);
    await renderFicha(GESTOR);
    expect(screen.queryByRole("button", { name: "Registrar recepción" })).not.toBeInTheDocument();
    const continuar = screen.getByTestId("continue-receipt");
    expect(continuar).toHaveTextContent("Continuar recepción RCP-000009");
    expect(continuar).toHaveAttribute("href", "/purchase-orders/po1/receipts/r9");
    expect(mocked.createPurchaseReceipt).not.toHaveBeenCalled();
  });

  it("recibida completa, no ofrece «Registrar recepción»", async () => {
    const completa = buildPurchaseOrder({ status: "received" });
    completa.lines = [
      {
        ...(completa.lines[0] as (typeof completa.lines)[number]),
        quantityReceived: "100",
        pending: "0",
      },
    ];
    mocked.getPurchaseOrder.mockResolvedValue(completa);
    await renderFicha(GESTOR);
    expect(screen.queryByRole("button", { name: "Registrar recepción" })).not.toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
  });

  it("«Registrar compra de lo recibido» ofrece solo las confirmadas sin factura, manda las marcadas y navega a la compra", async () => {
    mocked.getPurchaseOrder.mockResolvedValue(
      buildPurchaseOrder({
        status: "partially_received",
        receipts: [
          {
            id: "r1",
            folio: "RCP-000001",
            status: "confirmed",
            receivedDate: "2026-09-11",
            packingSlip: "REM-1",
            purchase: null,
          },
          {
            id: "r2",
            folio: "RCP-000002",
            status: "confirmed",
            receivedDate: "2026-09-12",
            packingSlip: null,
            purchase: null,
          },
          {
            id: "r3",
            folio: "RCP-000003",
            status: "confirmed",
            receivedDate: "2026-09-12",
            packingSlip: null,
            purchase: { id: "c1", folio: "COM-000001", status: "confirmed" },
          },
          {
            id: "r4",
            folio: "RCP-000004",
            status: "draft",
            receivedDate: "2026-09-12",
            packingSlip: null,
            purchase: null,
          },
        ],
      }),
    );
    const router = await renderFicha(GESTOR);
    expect(screen.getByTestId("receipt-r3")).toHaveTextContent("Facturada en COM-000001");
    const user = userEvent.setup();
    await user.click(screen.getByTestId("register-purchase"));
    const dialogo = await screen.findByTestId("register-purchase-dialog");
    // Solo r1 y r2: r3 ya está facturada y r4 es un borrador.
    expect(within(dialogo).getAllByRole("checkbox")).toHaveLength(2);
    await user.click(within(dialogo).getByRole("checkbox", { name: "RCP-000002" }));
    await user.click(within(dialogo).getByRole("button", { name: "Crear la compra" }));
    await waitFor(() =>
      expect(mocked.createPurchaseFromReceipts).toHaveBeenCalledWith("po1", ["r1"]),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe("/purchases/c9"));
  });

  /** Carlos, 2026-09-11: emitir con líneas sin guardar emitía un pedido distinto del que se veía. */
  it("«Emitir orden» guarda las líneas sin guardar ANTES de preguntar, y no pregunta si guardar falla", async () => {
    const borrador = buildPurchaseOrder({ status: "draft", issuedAt: null });
    mocked.getPurchaseOrder.mockResolvedValue(borrador);
    // El servidor devuelve lo GUARDADO: con eso la tabla deja de estar sucia.
    mocked.replacePurchaseOrderLines.mockImplementation(async () => {
      const guardada = {
        ...borrador,
        lines: [
          {
            ...(borrador.lines[0] as (typeof borrador.lines)[number]),
            quantityOrdered: "120",
            pending: "120",
          },
        ],
      };
      // Y un refetch posterior también trae lo guardado (como el servidor real).
      mocked.getPurchaseOrder.mockResolvedValue(guardada);
      return guardada;
    });
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    const cantidad = within(screen.getByTestId("purchase-order-line-0")).getByLabelText("Cantidad");
    await user.clear(cantidad);
    await user.type(cantidad, "120");
    await user.click(screen.getByRole("button", { name: "Emitir orden" }));
    await waitFor(() =>
      expect(mocked.replacePurchaseOrderLines).toHaveBeenCalledWith("po1", [
        expect.objectContaining({ quantity: 120 }),
      ]),
    );
    await screen.findByTestId("issue-order");

    // Sin cambios, no guarda de más.
    mocked.replacePurchaseOrderLines.mockClear();
    await user.click(
      within(screen.getByTestId("issue-order")).getByRole("button", { name: "Cancelar" }),
    );
    await user.click(screen.getByRole("button", { name: "Emitir orden" }));
    await screen.findByTestId("issue-order");
    expect(mocked.replacePurchaseOrderLines).not.toHaveBeenCalled();
  });

  /**
   * Carlos (2026-09-15): «Revisa los datos de la orden de compra.» no decía
   * qué fila tenía la cantidad vacía. Ahora se frena antes de enviar, se marca
   * bajo el campo y el aviso nombra la línea y la columna.
   */
  describe("si falta un campo, el aviso dice la línea", () => {
    const vaciarCantidad = async (user: ReturnType<typeof userEvent.setup>) => {
      const cantidad = within(screen.getByTestId("purchase-order-line-0")).getByLabelText(
        "Cantidad",
      );
      await user.clear(cantidad);
    };

    it("«Guardar líneas» con la cantidad vacía no envía y dice «Línea 1 · Cantidad»", async () => {
      mocked.getPurchaseOrder.mockResolvedValue(
        buildPurchaseOrder({ status: "draft", issuedAt: null }),
      );
      await renderFicha(GESTOR);
      const user = userEvent.setup();
      await vaciarCantidad(user);
      await user.click(screen.getByRole("button", { name: "Guardar líneas" }));

      expect(await screen.findByText("Línea 1 · Cantidad: Falta la cantidad.")).toHaveAttribute(
        "role",
        "alert",
      );
      expect(screen.getByTestId("quantity-error-0")).toHaveTextContent("Falta la cantidad.");
      expect(mocked.replacePurchaseOrderLines).not.toHaveBeenCalled();
    });

    it("«Emitir orden» con la cantidad vacía tampoco abre el diálogo", async () => {
      mocked.getPurchaseOrder.mockResolvedValue(
        buildPurchaseOrder({ status: "draft", issuedAt: null }),
      );
      await renderFicha(GESTOR);
      const user = userEvent.setup();
      await vaciarCantidad(user);
      await user.click(screen.getByRole("button", { name: "Emitir orden" }));

      expect(await screen.findByText("Línea 1 · Cantidad: Falta la cantidad.")).toBeInTheDocument();
      expect(screen.queryByTestId("issue-order")).not.toBeInTheDocument();
      expect(mocked.replacePurchaseOrderLines).not.toHaveBeenCalled();
    });

    it("un 400 del API se lee por línea y columna, no con el mensaje general", async () => {
      mocked.getPurchaseOrder.mockResolvedValue(
        buildPurchaseOrder({ status: "draft", issuedAt: null }),
      );
      mocked.replacePurchaseOrderLines.mockRejectedValue({
        statusCode: 400,
        message: "Revisa los datos de la orden de compra.",
        errors: [{ key: "lines.0.unitCost", message: "Debe ser 0 o más." }],
      });
      await renderFicha(GESTOR);
      const user = userEvent.setup();
      const cantidad = within(screen.getByTestId("purchase-order-line-0")).getByLabelText(
        "Cantidad",
      );
      await user.clear(cantidad);
      await user.type(cantidad, "7");
      await user.click(screen.getByRole("button", { name: "Guardar líneas" }));

      expect(
        await screen.findByText("Línea 1 · Costo acordado: Debe ser 0 o más."),
      ).toBeInTheDocument();
      expect(screen.queryByText("Revisa los datos de la orden de compra.")).not.toBeInTheDocument();
    });
  });

  it("al agregar un producto, el costo del catálogo se precarga (el de la presentación comprable)", async () => {
    mocked.getPurchaseOrder.mockResolvedValue(
      buildPurchaseOrder({ status: "draft", issuedAt: null }),
    );
    mockedProductos.listProducts.mockResolvedValue({
      items: [
        {
          id: "prod-2",
          sku: "SKU-2",
          name: "Gasas estériles",
          baseUnit: "pieza",
          isComposite: false,
          isActive: true,
          taxGroupId: null,
          attributes: {},
          price: null,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 10,
    });
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Buscar producto"), "gas");
    await user.click(await screen.findByTestId("add-product-prod-2"));
    const fila = await screen.findByTestId("purchase-order-line-1");
    expect(within(fila).getByLabelText("Costo acordado")).toHaveValue("79.00");
  });

  /**
   * F10-PRESCODE (Carlos, 2026-11-23): «dar la entrada a por ejemplo la bolsa
   * de 1 Kilo o la Bolsa de 10 Kilos, ya sea por código de barra o código
   * interno». La línea nace con la presentación cuyo código se buscó.
   */
  describe("la presentación encontrada por su código", () => {
    const conDosPresentaciones = (matchedPresentation: { id: string; name: string } | null) => {
      mocked.getPurchaseOrder.mockResolvedValue(
        buildPurchaseOrder({ status: "draft", issuedAt: null }),
      );
      mockedProductos.getProduct.mockResolvedValue({
        id: "prod-2",
        sku: "BISTEC-X",
        name: "Bistec",
        baseUnit: "kg",
        isComposite: false,
        isActive: true,
        taxGroupId: null,
        attributes: {},
        stockMin: "0",
        location: null,
        presentations: [
          {
            id: "pres-1k",
            productId: "prod-2",
            name: "Bolsa 1 Kilo",
            factor: "1",
            isPurchasable: true,
            isSellable: true,
            isDefaultSale: true,
            allowFractionalInput: true,
            barcode: null,
            code: "BOLSA1K",
            price: null,
            cost: "150",
            isActive: true,
          },
          {
            id: "pres-10k",
            productId: "prod-2",
            name: "Bolsa 10 Kilos",
            factor: "10",
            isPurchasable: true,
            isSellable: true,
            isDefaultSale: false,
            allowFractionalInput: false,
            barcode: null,
            code: "BOLSA10K",
            price: null,
            cost: "1400",
            isActive: true,
          },
        ],
      });
      mockedProductos.listProducts.mockResolvedValue({
        items: [
          {
            id: "prod-2",
            sku: "BISTEC-X",
            name: "Bistec",
            baseUnit: "kg",
            isComposite: false,
            isActive: true,
            taxGroupId: null,
            attributes: {},
            price: null,
            matchedPresentation,
          },
        ],
        total: 1,
        page: 1,
        pageSize: 10,
      });
    };

    it("buscar «BOLSA10K» agrega la línea con la bolsa de 10 kg y la nombra en el resultado", async () => {
      conDosPresentaciones({ id: "pres-10k", name: "Bolsa 10 Kilos" });
      await renderFicha(GESTOR);
      const user = userEvent.setup();
      await user.type(screen.getByLabelText("Buscar producto"), "BOLSA10K");
      const resultado = await screen.findByTestId("add-product-prod-2");
      expect(resultado).toHaveTextContent("BISTEC-X · Bolsa 10 Kilos");
      await user.click(resultado);

      const fila = await screen.findByTestId("purchase-order-line-1");
      expect(within(fila).getByLabelText("Presentación")).toHaveValue("pres-10k");
    });

    it("buscar por nombre deja la primera comprable, como antes", async () => {
      conDosPresentaciones(null);
      await renderFicha(GESTOR);
      const user = userEvent.setup();
      await user.type(screen.getByLabelText("Buscar producto"), "bistec");
      await user.click(await screen.findByTestId("add-product-prod-2"));

      const fila = await screen.findByTestId("purchase-order-line-1");
      expect(within(fila).getByLabelText("Presentación")).toHaveValue("pres-1k");
    });
  });

  /** Carlos, 2026-09-12: «el último costo al cual se le compró a ese proveedor». */
  it("al agregar un producto, el último costo con ESTE proveedor gana al del catálogo y se dice de dónde viene", async () => {
    mocked.getPurchaseOrder.mockResolvedValue(
      buildPurchaseOrder({ status: "draft", issuedAt: null }),
    );
    mockedCompras.getLastCost.mockResolvedValue({
      unitCost: "600",
      presentationId: "pres-2",
      presentationName: "Bolsa 10Kg",
      taxMode: "excluded",
      folio: "COM-000004",
      purchaseDate: "2026-09-11",
    });
    mockedProductos.listProducts.mockResolvedValue({
      items: [
        {
          id: "prod-2",
          sku: "SKU-2",
          name: "Gasas estériles",
          baseUnit: "pieza",
          isComposite: false,
          isActive: true,
          taxGroupId: null,
          attributes: {},
          price: null,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 10,
    });
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Buscar producto"), "gas");
    await user.click(await screen.findByTestId("add-product-prod-2"));
    const fila = await screen.findByTestId("purchase-order-line-1");
    expect(mockedCompras.getLastCost).toHaveBeenCalledWith({
      supplierId: expect.any(String),
      productId: "prod-2",
    });
    expect(within(fila).getByLabelText("Costo acordado")).toHaveValue("600.00");
    expect(within(fila).getByTestId("last-cost-1")).toHaveTextContent(
      /Último con este proveedor: \$600\.00 · Bolsa 10Kg · COM-000004/,
    );
  });

  /** Carlos, 2026-09-12: emitir tiene que VERSE, en verde y a la vista. */
  it("emitida, aparece el aviso verde de éxito", async () => {
    mocked.getPurchaseOrder.mockResolvedValue(
      buildPurchaseOrder({ status: "draft", issuedAt: null }),
    );
    mocked.issuePurchaseOrder.mockImplementation(async () => {
      const emitida = buildPurchaseOrder({ status: "open" });
      mocked.getPurchaseOrder.mockResolvedValue(emitida);
      return emitida;
    });
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Emitir orden" }));
    const dialogo = await screen.findByTestId("issue-order");
    await user.click(within(dialogo).getByRole("button", { name: "Emitir orden" }));
    const aviso = await screen.findByTestId("order-issued");
    expect(aviso).toHaveTextContent("Orden emitida");
    expect(aviso).toHaveAttribute("role", "status");
  });

  it("el selector del modo marca la opción que coincide con el ajuste del negocio (F9-COSTMODE-04)", async () => {
    mocked.getPurchaseOrder.mockResolvedValue(
      buildPurchaseOrder({ status: "draft", issuedAt: null }),
    );
    await renderFicha(GESTOR);
    const selector = await screen.findByLabelText("Los costos acordados");
    expect(within(selector).getByRole("option", { name: /ajuste del negocio/ })).toHaveValue(
      "excluded",
    );
    expect(
      within(selector).getByRole("option", { name: /YA incluyen impuesto/ }),
    ).not.toHaveTextContent("ajuste del negocio");
  });

  it("con la orden en la OTRA base que el negocio, agregar un producto no precarga el costo y lo dice (F9-COSTMODE-05)", async () => {
    mocked.getPurchaseOrder.mockResolvedValue(
      buildPurchaseOrder({ status: "draft", issuedAt: null, taxMode: "included" }),
    );
    mockedProductos.listProducts.mockResolvedValue({
      items: [
        {
          id: "prod-2",
          sku: "SKU-2",
          name: "Gasas estériles",
          baseUnit: "pieza",
          isComposite: false,
          isActive: true,
          taxGroupId: null,
          attributes: {},
          price: null,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 10,
    });
    await renderFicha(GESTOR);
    expect(await screen.findByText(/El costo del catálogo está en la otra base/)).toBeVisible();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Buscar producto"), "gas");
    await user.click(await screen.findByTestId("add-product-prod-2"));
    const fila = await screen.findByTestId("purchase-order-line-1");
    expect(within(fila).getByLabelText("Costo acordado")).toHaveValue("");
  });

  it("sin nada confirmado sin factura, el botón de registrar compra no existe; sin `purchases:cancel` no hay anular", async () => {
    await renderFicha(GESTOR);
    expect(screen.queryByTestId("register-purchase")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Anular orden" })).not.toBeInTheDocument();
  });
});

/** F9-COSTMODE-05 — la función pura: solo sugiere cuando el documento y el negocio hablan la misma base. */
describe("costoDeCatalogo con la base del negocio", () => {
  const ficha = { presentations: [{ id: "caja", cost: "79" }] };
  it.each([
    ["excluded", "excluded", "79.00"],
    ["included", "included", "79.00"],
    ["included", "excluded", ""],
    ["excluded", "included", ""],
  ] as const)("documento %s · negocio %s → «%s»", (documento, negocio, esperado) => {
    expect(costoDeCatalogo(ficha, "caja", documento, negocio)).toBe(esperado);
  });
});

/**
 * F10-BULK-12 — pedir en kilos o en gramos: el mismo botón de unidad que la
 * compra, solo en la presentación de la unidad base, y el costo acordado dice
 * de qué unidad es.
 */
describe("Órdenes de compra — pedir en kilos o en gramos (F10-BULK-12)", () => {
  const GRAMOS = "Escribir la cantidad en gramos";

  /** El queso a granel en borrador: base en kilogramos y la «Bolsa 10 Kg». */
  function ordenDeQueso(
    linea: Partial<ordersApi.PurchaseOrder["lines"][number]> = {},
    over: Partial<ordersApi.PurchaseOrder> = {},
  ): ordersApi.PurchaseOrder {
    const base = buildPurchaseOrder({ status: "draft", issuedAt: null });
    return {
      ...base,
      lines: [
        {
          ...(base.lines[0] as ordersApi.PurchaseOrder["lines"][number]),
          productId: "prod-queso",
          productSku: "QSO-1",
          description: "Queso Oaxaca",
          presentationId: null,
          presentationName: null,
          quantityOrdered: "",
          unitCost: "180",
          ...linea,
        },
      ],
      products: [
        {
          id: "prod-queso",
          sku: "QSO-1",
          name: "Queso Oaxaca",
          baseUnit: "kg",
          presentations: [
            {
              id: "pres-bolsa",
              name: "Bolsa 10 Kg",
              factor: "10",
              isPurchasable: true,
              allowFractionalInput: false,
            },
          ],
        },
      ],
      ...over,
    };
  }

  afterEach(() => {
    localStorage.clear();
  });

  it("el costo y el descuento guardados se ven con sus dos decimales (Carlos, 2026-12-27)", async () => {
    mocked.getPurchaseOrder.mockResolvedValue(ordenDeQueso({ unitCost: "180.5", discount: "1" }));
    await renderFicha(GESTOR);
    const fila = within(screen.getByTestId("purchase-order-line-0"));

    expect(fila.getByLabelText("Costo acordado")).toHaveValue("180.50");
    expect(fila.getByLabelText("Descuento")).toHaveValue("1.00");
  });

  it("en kilogramos, «g» y 600 guarda 0.6", async () => {
    mocked.getPurchaseOrder.mockResolvedValue(ordenDeQueso());
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    const fila = screen.getByTestId("purchase-order-line-0");

    await user.click(within(fila).getByRole("button", { name: GRAMOS }));
    await user.type(within(fila).getByLabelText("Cantidad"), "600");
    await user.click(screen.getByRole("button", { name: "Guardar líneas" }));

    await waitFor(() =>
      expect(mocked.replacePurchaseOrderLines).toHaveBeenCalledWith("po1", [
        expect.objectContaining({ presentationId: null, quantity: 0.6 }),
      ]),
    );
  });

  it("el costo acordado dice «Costo por kilogramo»", async () => {
    mocked.getPurchaseOrder.mockResolvedValue(ordenDeQueso());
    await renderFicha(GESTOR);
    const fila = screen.getByTestId("purchase-order-line-0");

    expect(within(fila).getByLabelText("Costo acordado")).toHaveAccessibleDescription(
      /^Costo por kilogramo/,
    );
  });

  it("emitida, el costo sigue diciendo su unidad y no hay botón", async () => {
    localStorage.setItem("sellpoint.captureUnit.kg", "gr");
    mocked.getPurchaseOrder.mockResolvedValue(
      ordenDeQueso(
        { quantityOrdered: "0.6" },
        { status: "open", issuedAt: "2026-09-10T18:05:00Z" },
      ),
    );
    await renderFicha(GESTOR);
    const fila = screen.getByTestId("purchase-order-line-0");

    expect(within(fila).getByTestId("cost-unit-0")).toHaveTextContent("Costo por kilogramo");
    expect(within(fila).queryByRole("button", { name: GRAMOS })).not.toBeInTheDocument();
    expect(fila).toHaveTextContent("0.6");
  });

  it("en un empaque no hay botón y el costo es por bolsa; «Solo enteros» se sigue cumpliendo", async () => {
    localStorage.setItem("sellpoint.captureUnit.kg", "gr");
    mocked.getPurchaseOrder.mockResolvedValue(ordenDeQueso({ presentationId: "pres-bolsa" }));
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    const fila = screen.getByTestId("purchase-order-line-0");

    expect(within(fila).queryByRole("button", { name: GRAMOS })).not.toBeInTheDocument();
    expect(within(fila).getByLabelText("Costo acordado")).toHaveAccessibleDescription(
      /^Costo por Bolsa 10 Kg/,
    );
    const cantidad = within(fila).getByLabelText("Cantidad");
    await user.type(cantidad, "1.5");
    expect(screen.getByTestId("quantity-error-0")).toHaveTextContent(
      "«Bolsa 10 Kg» no se parte: usa una cantidad entera.",
    );
    await user.clear(cantidad);
    await user.type(cantidad, "3");
    await user.click(screen.getByRole("button", { name: "Guardar líneas" }));
    await waitFor(() =>
      expect(mocked.replacePurchaseOrderLines).toHaveBeenCalledWith("po1", [
        expect.objectContaining({ presentationId: "pres-bolsa", quantity: 3 }),
      ]),
    );
  });

  it("en la base se siguen escribiendo decimales: 2.5 kg guarda 2.5", async () => {
    mocked.getPurchaseOrder.mockResolvedValue(ordenDeQueso());
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    const fila = screen.getByTestId("purchase-order-line-0");

    await user.type(within(fila).getByLabelText("Cantidad"), "2.5");
    await user.click(screen.getByRole("button", { name: "Guardar líneas" }));
    await waitFor(() =>
      expect(mocked.replacePurchaseOrderLines).toHaveBeenCalledWith("po1", [
        expect.objectContaining({ quantity: 2.5 }),
      ]),
    );
  });
});
