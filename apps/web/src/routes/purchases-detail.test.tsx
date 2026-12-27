import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as kardexApi from "@/lib/inventory/kardex-api";
import * as productsApi from "@/lib/products/api";
import * as purchasesApi from "@/lib/purchases/api";
import { createQueryClient } from "@/lib/query-client";
import * as suppliersApi from "@/lib/suppliers/api";
import { routeTree } from "@/routeTree.gen";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { giveSeveralBranches } from "@/test/branches";
import { buildPurchase } from "@/test/purchase-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";

/**
 * F9-PURCH-11 — la ficha de la compra. Lo que esta prueba fija es la decisión
 * de Carlos: **el descuadre avisa y NO bloquea**. Ajustar las líneas para que
 * cuadren con el papel pisaría el costo del catálogo con un número inventado,
 * así que la compra se confirma igual y el aviso queda escrito.
 */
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
// El REGISTRO de lotes del producto: de ahí sale la caducidad de un lote que
// YA existe, tenga o no existencias.
vi.mock("@/lib/inventory/kardex-api", async (original) => ({
  ...(await original<typeof kardexApi>()),
  listProductLots: vi.fn(),
}));
const mockedLots = vi.mocked(kardexApi.listProductLots);
const mocked = vi.mocked(purchasesApi);
const mockedProveedores = vi.mocked(suppliersApi);
const mockedProductos = vi.mocked(productsApi);

const demoUser = (permissions: string[]): AuthUser =>
  buildAuthUser({
    permissions,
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
    history: createMemoryHistory({ initialEntries: ["/purchases/p1"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await screen.findByTestId("purchase-detail");
  return router;
}

const GESTOR = ["purchases:read", "purchases:manage"];

beforeEach(() => {
  mocked.getPurchase.mockResolvedValue(buildPurchase({ status: "draft", confirmedAt: null }));
  mocked.confirmPurchase.mockImplementation(async () => buildPurchase());
  mocked.getLastCost.mockResolvedValue(null);
  mocked.replacePurchaseLines.mockImplementation(async () =>
    buildPurchase({ status: "draft", confirmedAt: null }),
  );
  mocked.updatePurchase.mockImplementation(async () =>
    buildPurchase({ status: "draft", confirmedAt: null }),
  );
  mocked.cancelPurchase.mockImplementation(async () =>
    buildPurchase({ status: "canceled", canceledAt: "2026-09-11T19:00:00.000Z" }),
  );
  mockedProveedores.listSuppliers.mockResolvedValue({ rows: [], total: 0, page: 1, pageSize: 20 });
  mockedProductos.listProducts.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
  mockedLots.mockResolvedValue([
    // Agotado (cero existencias) y aun así con SU fecha: es del lote.
    {
      id: "lot-1",
      lotCode: "STM01",
      expiresAt: "2027-03-31T00:00:00.000Z",
      totalQuantity: "0",
      byWarehouse: [],
    },
  ]);
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
  vi.clearAllMocks();
});

describe("Compras — la ficha (F9-PURCH-11)", () => {
  it("la cabecera vive en una tarjeta y muestra los totales del papel", async () => {
    await renderFicha(GESTOR);
    // Skill `sellpoint-forms`: la captura va dentro de una <Card>.
    expect(
      screen.getByLabelText("Fecha de la factura").closest('[data-slot="card"]'),
    ).not.toBeNull();
    expect(screen.getByTestId("purchase-total")).toHaveTextContent("$1,160.00");
    expect(screen.queryByTestId("purchase-mismatch")).not.toBeInTheDocument();
    // Ni la factura ni la recepción son de mañana: el calendario tope en hoy.
    const hoy = /^\d{4}-\d{2}-\d{2}$/;
    expect(screen.getByLabelText("Fecha de la factura").getAttribute("max")).toMatch(hoy);
    expect(screen.getByLabelText("Fecha de recepción").getAttribute("max")).toMatch(hoy);
  });

  /**
   * Carlos (2026-12-23): los dos números al pie de la factura del proveedor,
   * con lo que se está tecleando y sin esperar a «Guardar líneas».
   */
  it("con varias sucursales, la nombra junto al folio y al confirmar (F10-BRANCHTAG)", async () => {
    await renderFicha(GESTOR);
    expect(screen.getByText("Entra a")).toBeInTheDocument();
    giveSeveralBranches("w2");

    const titulo = screen.getByRole("heading", { level: 1 });
    expect(titulo.parentElement).toContainElement(screen.getByTestId("warehouse-tag"));
    expect(screen.getByTestId("warehouse-tag")).toHaveTextContent("Central · no es tu sucursal");
    // Dicha una vez: el campo «Entra a» de la tarjeta sobra.
    expect(screen.queryByText("Entra a")).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Confirmar compra" }));
    const aviso = await screen.findByRole("alertdialog");
    expect(within(aviso).getByTestId("warehouse-tag")).toHaveTextContent("Central");
  });

  it("dice cuántos renglones y piezas lleva, al momento de teclear", async () => {
    const base = buildPurchase({ status: "draft", confirmedAt: null });
    const linea = base.lines[0] as (typeof base.lines)[number];
    mocked.getPurchase.mockResolvedValue({
      ...base,
      lines: [linea, { ...linea, id: "l2", lineNo: 2, quantity: null }],
    });
    await renderFicha(GESTOR);
    const conteo = screen.getByTestId("line-counts");
    // Dos cajas ×12 son dos; el renglón sin cantidad todavía no suma.
    expect(conteo).toHaveTextContent("Renglones2Piezas2");

    const user = userEvent.setup();
    const segunda = screen.getByTestId("purchase-line-1");
    await user.type(within(segunda).getByLabelText("Cantidad"), "10");
    expect(conteo).toHaveTextContent("Renglones2Piezas12");
    expect(mocked.replacePurchaseLines).not.toHaveBeenCalled();

    await user.click(within(segunda).getByRole("button", { name: "Quitar" }));
    expect(conteo).toHaveTextContent("Renglones1Piezas2");
  });

  /** Igual que en la orden: «IVA 16%» ya dice su tasa y no se repite. */
  it("el impuesto del total no repite la tasa que su nombre ya dice", async () => {
    await renderFicha(GESTOR);
    const totales = screen.getByTestId("purchase-totals");
    expect(within(totales).getByText("IVA 16%")).toBeInTheDocument();
    expect(totales).not.toHaveTextContent("(16%)");
  });

  it("un impuesto cuyo nombre no dice la tasa la muestra entre paréntesis", async () => {
    mocked.getPurchase.mockResolvedValue(
      buildPurchase({
        status: "draft",
        confirmedAt: null,
        taxes: [{ code: "LOCAL", name: "IVA", rate: "16", base: "1000", amount: "160" }],
      }),
    );
    await renderFicha(GESTOR);
    const totales = screen.getByTestId("purchase-totals");
    expect(within(totales).getByText("IVA (16%)")).toBeInTheDocument();
  });

  it("un total declarado distinto avisa y NO deshabilita «Confirmar compra»", async () => {
    mocked.getPurchase.mockResolvedValue(
      buildPurchase({
        status: "draft",
        confirmedAt: null,
        declaredTotal: "1200",
        mismatch: true,
        difference: "40",
      }),
    );
    await renderFicha(GESTOR);

    const aviso = screen.getByTestId("purchase-mismatch");
    expect(aviso).toHaveAttribute("role", "alert");
    expect(aviso).toHaveTextContent("$40.00");
    const confirmar = screen.getByRole("button", { name: "Confirmar compra" });
    expect(confirmar).toBeEnabled();

    const user = userEvent.setup();
    await user.click(confirmar);
    const dialogo = await screen.findByTestId("confirm-purchase");
    await user.click(within(dialogo).getByRole("button", { name: "Confirmar compra" }));
    await waitFor(() => expect(mocked.confirmPurchase).toHaveBeenCalledWith("p1"));
  });

  it("dos campos tecleados seguidos viajan JUNTOS: ninguno se pierde", async () => {
    await renderFicha(GESTOR);
    const user = userEvent.setup();

    // Lo cazó el navegador: con un `input` suelto por campo, el segundo cambio
    // pisaba el temporizador del primero y el total declarado se perdía.
    const declarado = screen.getByLabelText("Total que dice la factura");
    const factura = screen.getByLabelText("Factura del proveedor");
    await user.clear(declarado);
    await user.type(declarado, "1200");
    await user.clear(factura);
    await user.type(factura, "A-4472");

    await waitFor(() => expect(mocked.updatePurchase).toHaveBeenCalledTimes(1));
    expect(mocked.updatePurchase).toHaveBeenCalledWith("p1", {
      declaredTotal: 1200,
      supplierInvoice: "A-4472",
    });
  });

  it("si el documento no se pudo abrir, lo dice; antes el botón no hacía nada", async () => {
    mocked.getPurchase.mockResolvedValue(buildPurchase());
    mocked.printPurchase.mockRejectedValue({ statusCode: 503, message: "Request failed" });
    await renderFicha(GESTOR);
    await userEvent.click(screen.getByRole("button", { name: "Imprimir" }));
    expect(
      await screen.findByText("No pudimos abrir el documento. Intenta imprimirlo de nuevo."),
    ).toBeInTheDocument();
  });

  it("una compra confirmada solo deja anotar recepción, factura y notas", async () => {
    mocked.getPurchase.mockResolvedValue(buildPurchase());
    await renderFicha(GESTOR);

    expect(screen.getByLabelText("Fecha de la factura")).toBeDisabled();
    expect(screen.getByLabelText("Total que dice la factura")).toBeDisabled();
    expect(screen.getByLabelText("Fecha de recepción")).toBeEnabled();
    expect(screen.getByLabelText("Factura del proveedor")).toBeEnabled();
    expect(screen.getByLabelText("Notas")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Confirmar compra" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Imprimir" })).toBeInTheDocument();
  });

  /**
   * Carlos (2026-09-15): antes el lote era un aviso y la compra se confirmaba
   * igual; la entrada que nacía de ella rebotaba después. Ahora lote y
   * caducidad se marcan obligatorios desde que la línea nace, y confirmar sin
   * ellos no pregunta: dice la línea y la columna de lo que falta.
   */
  it("un producto por lote sin lote NO se confirma: marca los dos campos y dice la línea", async () => {
    const base = buildPurchase({ status: "draft", confirmedAt: null });
    mocked.getPurchase.mockResolvedValue({
      ...base,
      products: [{ ...(base.products[0] as (typeof base.products)[0]), tracksLots: true }],
    });
    await renderFicha(GESTOR);
    const user = userEvent.setup();

    expect(screen.getByText("Obligatorio: se controla por lote")).toBeInTheDocument();
    expect(screen.getByText("Obligatoria: caducidad del lote")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Confirmar compra" }));
    expect(await screen.findByText(/^Línea 1 · Lote: Falta el lote\./)).toHaveAttribute(
      "role",
      "alert",
    );
    expect(screen.getByText(/Línea 1 · Caducidad: Falta la caducidad\./)).toBeInTheDocument();
    expect(screen.queryByTestId("confirm-purchase")).not.toBeInTheDocument();
    expect(mocked.replacePurchaseLines).not.toHaveBeenCalled();

    // Mismas reglas que Entradas (Carlos, 2026-09-11): el lote se normaliza a
    // MAYÚSCULAS al teclear, y si ya existe, su caducidad se pone sola.
    const lote = screen.getByLabelText("Lote");
    await user.type(lote, "st m 01");
    expect(lote).toHaveValue("STM01");
    await waitFor(() => expect(screen.getByLabelText("Caducidad")).toHaveValue("2027-03-31"));
    await waitFor(() => expect(mockedLots).toHaveBeenCalledWith("prod-1"));
    expect(screen.queryByText(/^Obligatori/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Confirmar compra" }));
    await screen.findByTestId("confirm-purchase");
  });

  it("confirmar con la cantidad vacía dice «Línea 1 · Cantidad» y no pregunta", async () => {
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    await user.clear(within(screen.getByTestId("purchase-line-0")).getByLabelText("Cantidad"));
    await user.click(screen.getByRole("button", { name: "Confirmar compra" }));

    expect(await screen.findByText("Línea 1 · Cantidad: Falta la cantidad.")).toBeInTheDocument();
    expect(screen.getByTestId("quantity-error-0")).toHaveTextContent("Falta la cantidad.");
    expect(screen.queryByTestId("confirm-purchase")).not.toBeInTheDocument();
    expect(mocked.replacePurchaseLines).not.toHaveBeenCalled();
  });

  /**
   * F10-MANFIX-05a — sin presentación elegida, la fila caía al CÓDIGO crudo
   * de la unidad base («unit») en vez de su nombre («Pieza»): se veía en la
   * opción del selector y, con una cantidad que esa unidad no admite, en el
   * aviso (inline Y en el resumen de «Confirmar compra», que arma SU PROPIO
   * mensaje y tenía el mismo bug por separado).
   */
  it("sin presentación, la unidad base se ve traducida en el selector y en los avisos", async () => {
    const base = buildPurchase({ status: "draft", confirmedAt: null });
    mocked.getPurchase.mockResolvedValue({
      ...base,
      lines: [
        { ...(base.lines[0] as (typeof base.lines)[0]), presentationId: "", quantity: "1.5" },
      ],
      products: [{ ...(base.products[0] as (typeof base.products)[0]), baseUnit: "unit" }],
    });
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    const fila = screen.getByTestId("purchase-line-0");

    const selector = within(fila).getByLabelText("Presentación") as HTMLSelectElement;
    // La opción «sin presentación» es la de `value=""` — el fixture YA tiene
    // una presentación de verdad llamada «Pieza», así que hay que distinguir
    // por valor y no por nombre (ambiguo con `getByRole`).
    const opcionVacia = within(selector)
      .getAllByRole("option")
      .find((o) => (o as HTMLOptionElement).value === "");
    expect(opcionVacia).toHaveTextContent("Pieza");

    expect(screen.getByTestId("quantity-error-0")).toHaveTextContent(
      "«Pieza» no se parte: usa una cantidad entera.",
    );

    await user.click(screen.getByRole("button", { name: "Confirmar compra" }));
    expect(
      await screen.findByText("Línea 1 · Cantidad: «Pieza» no se parte: usa una cantidad entera."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/«unit»/)).not.toBeInTheDocument();
  });

  it("un producto que NO se controla por lote no ofrece lote ni caducidad", async () => {
    // El fixture nace con `tracksLots: false`. Pedir el lote ahí es pedir
    // algo que la entrada de inventario va a rechazar al confirmar.
    await renderFicha(GESTOR);
    expect(screen.queryByLabelText("Lote")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Caducidad")).not.toBeInTheDocument();
    expect(screen.queryByText(/se controla por lote/i)).not.toBeInTheDocument();
    expect(mockedLots).not.toHaveBeenCalled();
  });

  /** F9-PO-13 — nacida de una orden: el origen se ve, la variación de precio se ve, y Confirmar sigue habilitado. */
  it("nacida de una orden muestra el origen y la variación de precio SIN deshabilitar Confirmar", async () => {
    const deOrden = buildPurchase({
      status: "draft",
      confirmedAt: null,
      order: { id: "po1", folio: "OCO-000007", orderDate: "2026-09-01" },
      receipts: [{ id: "r1", folio: "RCP-000003", receivedDate: "2026-09-05" }],
      quantityVariance: true,
    });
    deOrden.lines = [
      {
        ...(deOrden.lines[0] as (typeof deOrden.lines)[number]),
        unitCost: "125",
        purchaseOrderLineId: "pol1",
        orderedUnitCost: "120",
        priceVariance: "5",
      },
    ];
    mocked.getPurchase.mockResolvedValue(deOrden);
    await renderFicha(GESTOR);
    expect(screen.getByTestId("purchase-origin")).toHaveTextContent("OCO-000007");
    expect(screen.getByTestId("purchase-origin")).toHaveTextContent("RCP-000003");
    expect(screen.getByTestId("agreed-cost-0")).toHaveTextContent("Acordado: $120.00 · +$5.00");
    expect(screen.getByTestId("purchase-quantity-variance")).toHaveAttribute("role", "alert");
    expect(screen.getByRole("button", { name: "Confirmar compra" })).toBeEnabled();
  });

  it("autoguardar la cabecera NO pisa la cantidad tecleada en las líneas", async () => {
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    const cantidad = within(screen.getByTestId("purchase-line-0")).getByLabelText("Cantidad");
    await user.clear(cantidad);
    await user.type(cantidad, "7");
    await user.type(screen.getByLabelText("Notas"), "llegó tarde");
    await waitFor(() => expect(mocked.updatePurchase).toHaveBeenCalled());
    expect(cantidad).toHaveValue("7");
  });

  /**
   * Carlos (2026-12-27): «al ingresar un monto me autocompleta los decimales
   * pero cuando le doy en guardar líneas los quita». El API devuelve el
   * decimal sin ceros de relleno («15») y la tabla se rehace con eso.
   */
  describe("los importes guardan sus dos decimales", () => {
    /** Como contesta el API: sin ceros de relleno. */
    const compraConImportes = () => {
      const base = buildPurchase({ status: "draft", confirmedAt: null, declaredTotal: "1200.5" });
      const linea = base.lines[0] as (typeof base.lines)[number];
      return {
        ...base,
        lines: [{ ...linea, unitCost: "15", discount: "1" }],
        charges: [{ id: "c1", lineNo: 1, description: "Flete", amount: "50", lineTotal: "50" }],
      } as typeof base;
    };

    it("al abrir la compra, en el costo, el descuento, los cargos y el total declarado", async () => {
      mocked.getPurchase.mockResolvedValue(compraConImportes());
      await renderFicha(GESTOR);
      const fila = within(screen.getByTestId("purchase-line-0"));

      expect(fila.getByLabelText("Costo unitario")).toHaveValue("15.00");
      expect(fila.getByLabelText("Descuento")).toHaveValue("1.00");
      expect(screen.getByLabelText("Importe 1")).toHaveValue("50.00");
      expect(screen.getByLabelText(/^Total que dice la factura/)).toHaveValue("1200.50");
    });

    it("después de «Guardar líneas»", async () => {
      mocked.replacePurchaseLines.mockImplementation(async () => compraConImportes());
      await renderFicha(GESTOR);
      const user = userEvent.setup();
      const campo = (nombre: string) =>
        within(screen.getByTestId("purchase-line-0")).getByLabelText(nombre);
      await user.clear(campo("Costo unitario"));
      await user.type(campo("Costo unitario"), "15");
      await user.type(campo("Descuento"), "1");
      mocked.getPurchase.mockResolvedValue(compraConImportes());
      await user.click(screen.getByRole("button", { name: "Guardar líneas" }));

      await waitFor(() =>
        expect(mocked.replacePurchaseLines).toHaveBeenCalledWith("p1", [
          expect.objectContaining({ unitCost: 15, discount: 1 }),
        ]),
      );
      // El cargo llegó con la respuesta: la tabla ya se rehízo con lo guardado.
      await screen.findByLabelText("Importe 1");
      expect(campo("Costo unitario")).toHaveValue("15.00");
      expect(campo("Descuento")).toHaveValue("1.00");
    });

    it("pasar por un importe sin cambiarlo no cuenta como cambio sin guardar", async () => {
      mocked.getPurchase.mockResolvedValue(compraConImportes());
      await renderFicha(GESTOR);
      const user = userEvent.setup();
      const fila = within(screen.getByTestId("purchase-line-0"));
      await user.click(fila.getByLabelText("Costo unitario"));
      await user.click(fila.getByLabelText("Descuento"));
      await user.click(screen.getByLabelText("Importe 1"));
      await user.click(screen.getByRole("button", { name: "Confirmar compra" }));

      await screen.findByTestId("confirm-purchase");
      expect(mocked.replacePurchaseLines).not.toHaveBeenCalled();
      expect(mocked.replacePurchaseCharges).not.toHaveBeenCalled();
    });
  });

  it("«Confirmar compra» guarda las líneas sin guardar ANTES de preguntar", async () => {
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    const cantidad = within(screen.getByTestId("purchase-line-0")).getByLabelText("Cantidad");
    await user.clear(cantidad);
    await user.type(cantidad, "3");
    await user.click(screen.getByRole("button", { name: "Confirmar compra" }));
    await waitFor(() =>
      expect(mocked.replacePurchaseLines).toHaveBeenCalledWith("p1", [
        expect.objectContaining({ quantity: 3 }),
      ]),
    );
    await screen.findByTestId("confirm-purchase");
  });

  it("el selector del modo marca la opción que coincide con el ajuste del negocio (F9-COSTMODE-04)", async () => {
    await renderFicha(["purchases:read", "purchases:manage"]);
    const selector = await screen.findByLabelText("Los costos de la factura");
    expect(within(selector).getByRole("option", { name: /ajuste del negocio/ })).toHaveValue(
      "excluded",
    );
  });

  /** Carlos, 2026-09-12: confirmar y anular tienen que VERSE — verde y rojo, a la vista. */
  it("confirmada, aparece el aviso verde; anulada, el rojo que se enfoca solo", async () => {
    mocked.confirmPurchase.mockImplementation(async () => {
      const sellada = buildPurchase();
      mocked.getPurchase.mockResolvedValue(sellada);
      return sellada;
    });
    await renderFicha(["purchases:read", "purchases:manage"]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Confirmar compra" }));
    const dialogo = await screen.findByTestId("confirm-purchase");
    await user.click(within(dialogo).getByRole("button", { name: "Confirmar compra" }));
    const aviso = await screen.findByTestId("purchase-confirmed");
    expect(aviso).toHaveTextContent("Compra confirmada");
    expect(aviso).toHaveAttribute("role", "status");
    useAuthStore.getState().clearAuth();

    mocked.getPurchase.mockResolvedValue(
      buildPurchase({
        status: "canceled",
        canceledAt: "2026-09-12T01:00:00.000Z",
        cancelReason: "duplicada",
      }),
    );
    await renderFicha(["purchases:read"]);
    const anulada = await screen.findByTestId("purchase-canceled");
    expect(anulada).toHaveTextContent("duplicada");
    expect(anulada).toHaveFocus();
  });

  // Carlos (2026-09-02): un instante se ve en la hora del NEGOCIO, no en la del
  // navegador (16:00 UTC = 01:00 del 22 en Tokio, UTC+9 sin horario de verano).
  it("la fecha y hora de la anulación salen en la zona del negocio, no en la del navegador", async () => {
    mocked.getPurchase.mockResolvedValue(
      buildPurchase({
        status: "canceled",
        canceledAt: "2026-08-21T16:00:00.000Z",
        cancelReason: "duplicada",
      }),
    );
    await renderFicha(["purchases:read"], "Asia/Tokyo");

    expect(await screen.findByTestId("purchase-canceled")).toHaveTextContent("22/8/26 1:00");
  });

  it("anular pide el motivo antes de dejar anular", async () => {
    await renderFicha([...GESTOR, "purchases:cancel"]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Anular compra" }));

    const dialogo = await screen.findByTestId("cancel-purchase");
    const anular = within(dialogo).getByRole("button", { name: "Anular compra" });
    // El motivo es obligatorio en el API (mínimo 3): se dice ANTES del clic.
    expect(anular).toBeDisabled();

    await user.type(screen.getByLabelText(/motivo/i), "pedido duplicado");
    expect(anular).toBeEnabled();
    await user.click(anular);
    await waitFor(() =>
      expect(mocked.cancelPurchase).toHaveBeenCalledWith("p1", "pedido duplicado"),
    );
  });
});

/**
 * F10-BULK-12 — comprar en kilos o en gramos. Carlos: «normalemnte se compra
 * en Kilos pero no descartes que también puede comprarse en gramos». El botón
 * de unidad va junto a la cantidad SOLO en la presentación de la unidad base;
 * lo tecleado en gramos viaja convertido a kilogramos, y el costo dice de qué
 * unidad es, para que 600 g con costo por kilo no se confundan.
 */
describe("Compras — comprar en kilos o en gramos (F10-BULK-12)", () => {
  const GRAMOS = "Escribir la cantidad en gramos";
  const KILOS = "Escribir la cantidad en kilogramos";

  /**
   * El queso a granel: base en kilogramos, su «Kilogramo» (la presentación
   * base), la «Bolsa 1 Kg» que el negocio creó después con factor 1, y la
   * «Bolsa 10 Kg».
   */
  function compraDeQueso(
    linea: Partial<purchasesApi.Purchase["lines"][number]> = {},
  ): purchasesApi.Purchase {
    const base = buildPurchase({ status: "draft", confirmedAt: null });
    return {
      ...base,
      lines: [
        {
          ...(base.lines[0] as purchasesApi.Purchase["lines"][number]),
          productId: "prod-queso",
          productSku: "QSO-1",
          description: "Queso Oaxaca",
          presentationId: "pres-kg",
          presentationName: "Kilogramo",
          quantity: "",
          unitCost: "185",
          ...linea,
        },
      ],
      products: [
        {
          id: "prod-queso",
          sku: "QSO-1",
          name: "Queso Oaxaca",
          baseUnit: "kg",
          tracksLots: false,
          presentations: [
            {
              id: "pres-kg",
              name: "Kilogramo",
              factor: "1",
              isPurchasable: true,
              allowFractionalInput: true,
              isBase: true,
            },
            {
              id: "pres-bolsa-1",
              name: "Bolsa 1 Kg",
              factor: "1",
              isPurchasable: true,
              allowFractionalInput: true,
              isBase: false,
            },
            {
              id: "pres-bolsa",
              name: "Bolsa 10 Kg",
              factor: "10",
              isPurchasable: true,
              allowFractionalInput: false,
              isBase: false,
            },
          ],
        },
      ],
    };
  }

  afterEach(() => {
    localStorage.clear();
  });

  it("en kilogramos, «g» y 600 guarda 0.6", async () => {
    mocked.getPurchase.mockResolvedValue(compraDeQueso());
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    const fila = screen.getByTestId("purchase-line-0");

    expect(within(fila).getByRole("button", { name: KILOS })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(within(fila).getByRole("button", { name: GRAMOS }));
    await user.type(within(fila).getByLabelText("Cantidad"), "600");
    expect(within(fila).getByLabelText("Cantidad")).toHaveValue("600");
    await user.click(screen.getByRole("button", { name: "Guardar líneas" }));

    await waitFor(() =>
      expect(mocked.replacePurchaseLines).toHaveBeenCalledWith("p1", [
        expect.objectContaining({ presentationId: "pres-kg", quantity: 0.6 }),
      ]),
    );
  });

  it("en «Bolsa 1 Kg» de factor 1 no hay botón, aunque «g» esté recordado: «2» son 2 bolsas", async () => {
    localStorage.setItem("sellpoint.captureUnit.kg", "gr");
    mocked.getPurchase.mockResolvedValue(compraDeQueso({ presentationId: "pres-bolsa-1" }));
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    const fila = screen.getByTestId("purchase-line-0");

    expect(within(fila).queryByRole("button", { name: GRAMOS })).not.toBeInTheDocument();
    expect(within(fila).getByLabelText("Costo unitario")).toHaveAccessibleDescription(
      /^Costo por Bolsa 1 Kg/,
    );
    await user.type(within(fila).getByLabelText("Cantidad"), "2");
    await user.click(screen.getByRole("button", { name: "Guardar líneas" }));
    await waitFor(() =>
      expect(mocked.replacePurchaseLines).toHaveBeenCalledWith("p1", [
        expect.objectContaining({ presentationId: "pres-bolsa-1", quantity: 2 }),
      ]),
    );

    // En el «Kilogramo», que sí es la base, el botón está.
    await user.selectOptions(within(fila).getByLabelText("Presentación"), "pres-kg");
    expect(within(fila).getByRole("button", { name: GRAMOS })).toBeInTheDocument();
  });

  it("cambiar de unidad no cambia lo guardado: «5» kg → «g» dice 5000 y se guardan 5 kg", async () => {
    mocked.getPurchase.mockResolvedValue(compraDeQueso({ quantity: "5" }));
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    const fila = screen.getByTestId("purchase-line-0");
    expect(within(fila).getByLabelText("Cantidad")).toHaveValue("5");

    await user.click(within(fila).getByRole("button", { name: GRAMOS }));

    expect(within(fila).getByLabelText("Cantidad")).toHaveValue("5000");
    await user.click(screen.getByRole("button", { name: "Guardar líneas" }));
    await waitFor(() =>
      expect(mocked.replacePurchaseLines).toHaveBeenCalledWith("p1", [
        expect.objectContaining({ presentationId: "pres-kg", quantity: 5 }),
      ]),
    );
  });

  it("lo que no se puede escribir en la otra unidad deja el campo vacío y en gris, y se guarda lo de antes", async () => {
    const compra = compraDeQueso({ quantity: "7", presentationId: "pres-in" });
    mocked.getPurchase.mockResolvedValue({
      ...compra,
      products: [
        {
          ...(compra.products[0] as purchasesApi.PurchaseProduct),
          baseUnit: "in",
          presentations: [
            {
              id: "pres-in",
              name: "Pulgada",
              factor: "1",
              isPurchasable: true,
              allowFractionalInput: true,
              isBase: true,
            },
          ],
        },
      ],
    });
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    const fila = screen.getByTestId("purchase-line-0");

    // 7 in son 0.58333… ft: no hay decimal exacto que escribir.
    await user.click(within(fila).getByRole("button", { name: "Escribir la cantidad en pies" }));

    const cantidad = within(fila).getByLabelText("Cantidad");
    expect(cantidad).toHaveValue("");
    expect(cantidad).toHaveAttribute("placeholder", "7 in");
    await user.click(screen.getByRole("button", { name: "Guardar líneas" }));
    await waitFor(() =>
      expect(mocked.replacePurchaseLines).toHaveBeenCalledWith("p1", [
        expect.objectContaining({ presentationId: "pres-in", quantity: 7 }),
      ]),
    );
  });

  it("una línea guardada en 0.6 kg se ve como 600 g si los gramos son la unidad recordada, y se guarda igual", async () => {
    localStorage.setItem("sellpoint.captureUnit.kg", "gr");
    mocked.getPurchase.mockResolvedValue(compraDeQueso({ quantity: "0.6000" }));
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    const fila = screen.getByTestId("purchase-line-0");

    expect(within(fila).getByRole("button", { name: GRAMOS })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(fila).getByLabelText("Cantidad")).toHaveValue("600");

    // Cambiar el costo NO mueve la cantidad guardada.
    const costo = within(fila).getByLabelText("Costo unitario");
    await user.clear(costo);
    await user.type(costo, "190");
    await user.click(screen.getByRole("button", { name: "Guardar líneas" }));
    await waitFor(() =>
      expect(mocked.replacePurchaseLines).toHaveBeenCalledWith("p1", [
        expect.objectContaining({ quantity: 0.6, unitCost: 190 }),
      ]),
    );
  });

  it("lo que no cabe en 4 decimales da «La cantidad mínima es 0.1 g.» y no se envía", async () => {
    mocked.getPurchase.mockResolvedValue(compraDeQueso());
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    const fila = screen.getByTestId("purchase-line-0");

    await user.click(within(fila).getByRole("button", { name: GRAMOS }));
    await user.type(within(fila).getByLabelText("Cantidad"), "0.05");

    expect(screen.getByTestId("quantity-error-0")).toHaveTextContent(
      "La cantidad mínima es 0.1 g.",
    );
    await user.click(screen.getByRole("button", { name: "Guardar líneas" }));
    expect(
      await screen.findByText("Línea 1 · Cantidad: La cantidad mínima es 0.1 g."),
    ).toBeInTheDocument();
    expect(mocked.replacePurchaseLines).not.toHaveBeenCalled();
  });

  it("la etiqueta del costo dice «Costo por kilogramo», y en un empaque, el nombre del empaque", async () => {
    mocked.getPurchase.mockResolvedValue(compraDeQueso());
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    const fila = screen.getByTestId("purchase-line-0");

    expect(within(fila).getByLabelText("Costo unitario")).toHaveAccessibleDescription(
      /^Costo por kilogramo/,
    );
    await user.selectOptions(within(fila).getByLabelText("Presentación"), "pres-bolsa");
    expect(within(fila).getByLabelText("Costo unitario")).toHaveAccessibleDescription(
      /^Costo por Bolsa 10 Kg/,
    );
  });

  it("en un empaque no hay botón: la cantidad son bolsas, y «Solo enteros» se sigue cumpliendo", async () => {
    localStorage.setItem("sellpoint.captureUnit.kg", "gr");
    mocked.getPurchase.mockResolvedValue(compraDeQueso({ presentationId: "pres-bolsa" }));
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    const fila = screen.getByTestId("purchase-line-0");

    expect(within(fila).queryByRole("button", { name: GRAMOS })).not.toBeInTheDocument();
    expect(within(fila).queryByRole("button", { name: KILOS })).not.toBeInTheDocument();

    const cantidad = within(fila).getByLabelText("Cantidad");
    await user.type(cantidad, "1.5");
    expect(screen.getByTestId("quantity-error-0")).toHaveTextContent(
      "«Bolsa 10 Kg» no se parte: usa una cantidad entera.",
    );
    await user.clear(cantidad);
    await user.type(cantidad, "2");
    await user.click(screen.getByRole("button", { name: "Guardar líneas" }));
    await waitFor(() =>
      expect(mocked.replacePurchaseLines).toHaveBeenCalledWith("p1", [
        expect.objectContaining({ presentationId: "pres-bolsa", quantity: 2 }),
      ]),
    );
  });

  it("en la base se siguen escribiendo decimales: 2.5 kg guarda 2.5", async () => {
    mocked.getPurchase.mockResolvedValue(compraDeQueso());
    await renderFicha(GESTOR);
    const user = userEvent.setup();
    const fila = screen.getByTestId("purchase-line-0");

    await user.type(within(fila).getByLabelText("Cantidad"), "2.5");
    expect(screen.queryByTestId("quantity-error-0")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Guardar líneas" }));
    await waitFor(() =>
      expect(mocked.replacePurchaseLines).toHaveBeenCalledWith("p1", [
        expect.objectContaining({ presentationId: "pres-kg", quantity: 2.5 }),
      ]),
    );
  });

  it("una compra confirmada no ofrece el botón y muestra la cantidad en la base", async () => {
    localStorage.setItem("sellpoint.captureUnit.kg", "gr");
    mocked.getPurchase.mockResolvedValue({
      ...compraDeQueso({ quantity: "0.6000" }),
      status: "confirmed",
      confirmedAt: "2026-09-11T18:05:00.000Z",
    });
    await renderFicha(GESTOR);
    const fila = screen.getByTestId("purchase-line-0");

    expect(within(fila).queryByRole("button", { name: GRAMOS })).not.toBeInTheDocument();
    // La presentación, como texto: un selector deshabilitado no se abre, y en
    // un monitor chico «Caja con 24» y «Caja con 240» se leían igual.
    expect(within(fila).queryByRole("combobox")).not.toBeInTheDocument();
    expect(within(fila).getByText("Kilogramo")).toBeInTheDocument();
    expect(within(fila).getByLabelText("Cantidad")).toHaveValue("0.6000");
    expect(within(fila).getByLabelText("Costo unitario")).toHaveAccessibleDescription(
      /^Costo por kilogramo/,
    );
  });
});
