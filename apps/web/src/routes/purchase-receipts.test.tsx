import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as kardexApi from "@/lib/inventory/kardex-api";
import * as ordersApi from "@/lib/purchase-orders/api";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { giveSeveralBranches } from "@/test/branches";
import { buildPurchaseOrder, buildPurchaseReceipt } from "@/test/purchase-order-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";

/**
 * F9-PO-13 — la recepción: nace con lo pendiente, el lote se captura con las
 * MISMAS celdas que la compra (mayúsculas, caducidad del registro), el 422
 * del API se ve junto a la tabla, y una facturada no se anula.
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
vi.mock("@/lib/inventory/kardex-api", async (original) => ({
  ...(await original<typeof kardexApi>()),
  listProductLots: vi.fn(),
}));
const mocked = vi.mocked(ordersApi);
const mockedLots = vi.mocked(kardexApi.listProductLots);

const demoUser = (permissions: string[]): AuthUser =>
  buildAuthUser({
    permissions,
    tenant: buildTenantBlock({ usesPurchaseOrders: true }),
    subscription: { ...SUBSCRIPTION_PLUS, modules: ["purchases"] },
  });

async function renderRecepcion(permissions: string[], timezone?: string) {
  const usuario = demoUser(permissions);
  useAuthStore
    .getState()
    .setAuth(
      "jwt-demo",
      timezone ? { ...usuario, tenant: { ...usuario.tenant, timezone } } : usuario,
    );
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/purchase-orders/po1/receipts/rcp1"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await screen.findByTestId("purchase-receipt-detail");
  return router;
}

const GESTOR = ["purchases:read", "purchases:manage", "purchases:cancel"];

beforeEach(() => {
  mocked.getPurchaseReceipt.mockResolvedValue(buildPurchaseReceipt());
  // F10-BULK-12: de la orden sale la unidad base y la presentación de cada línea.
  mocked.getPurchaseOrder.mockResolvedValue(buildPurchaseOrder());
  mocked.replacePurchaseReceiptLines.mockImplementation(async () => buildPurchaseReceipt());
  mockedLots.mockResolvedValue([
    {
      id: "lot-1",
      lotCode: "HIST-01",
      expiresAt: "2028-05-31T00:00:00.000Z",
      totalQuantity: "0",
      byWarehouse: [],
    },
  ]);
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
  vi.clearAllMocks();
});

describe("Recepción de una orden (F9-PO-13)", () => {
  it("nace con lo pendiente, y el lote se captura como en la compra: mayúsculas y caducidad del registro", async () => {
    await renderRecepcion(GESTOR);
    const fila = screen.getByTestId("receipt-line-0");
    expect(within(fila).getByLabelText("Llegó")).toHaveValue("100");
    expect(fila).toHaveTextContent("100");
    const user = userEvent.setup();
    const lote = within(fila).getByLabelText("Lote");
    await user.type(lote, "hist-01");
    expect(lote).toHaveValue("HIST-01");
    await waitFor(() => expect(within(fila).getByLabelText("Caducidad")).toHaveValue("2028-05-31"));
  });

  it("con varias sucursales, dice en cuál se recibe: arriba y al confirmar (F10-BRANCHTAG)", async () => {
    mocked.getPurchaseReceipt.mockResolvedValue(
      buildPurchaseReceipt({
        lines: buildPurchaseReceipt().lines.map((l) => ({ ...l, tracksLots: false })),
      }),
    );
    await renderRecepcion(GESTOR);
    giveSeveralBranches();

    // La recepción no la trae: sale de su orden.
    const etiqueta = await screen.findByTestId("warehouse-tag");
    expect(etiqueta).toHaveTextContent("Central");
    expect(screen.getByRole("heading", { level: 1 }).parentElement).toContainElement(etiqueta);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Confirmar recepción" }));
    const aviso = await screen.findByRole("alertdialog");
    expect(within(aviso).getByTestId("warehouse-tag")).toHaveTextContent("Central");
  });

  it("dice cuántos renglones y piezas llegaron, con lo que se va tecleando (Carlos, 2026-12-23)", async () => {
    await renderRecepcion(GESTOR);
    const conteo = await screen.findByTestId("line-counts");
    expect(conteo).toHaveTextContent("Renglones1Piezas100");
    const user = userEvent.setup();
    const llego = within(screen.getByTestId("receipt-line-0")).getByLabelText("Llegó");
    await user.clear(llego);
    await user.type(llego, "40");
    expect(conteo).toHaveTextContent("Renglones1Piezas40");
  });

  it("autoguardar la remisión NO pisa la cantidad tecleada en la tabla (lo cazó el navegador)", async () => {
    mocked.updatePurchaseReceipt.mockImplementation(async () =>
      buildPurchaseReceipt({ packingSlip: "REM-889" }),
    );
    await renderRecepcion(GESTOR);
    const user = userEvent.setup();
    const cantidad = within(screen.getByTestId("receipt-line-0")).getByLabelText("Llegó");
    await user.clear(cantidad);
    await user.type(cantidad, "6");
    const remision = screen.getByLabelText("Remisión o packing slip");
    // Carlos, 2026-09-12: el usuario debe saber qué papel es.
    expect(remision).toHaveAccessibleDescription(/viaja con la mercancía/);
    await user.type(remision, "REM-889");
    await waitFor(() => expect(mocked.updatePurchaseReceipt).toHaveBeenCalled());
    // La recepción volvió del API con la remisión: la tabla conserva el 6.
    expect(cantidad).toHaveValue("6");
    await user.click(screen.getByRole("button", { name: "Guardar líneas" }));
    await waitFor(() =>
      expect(mocked.replacePurchaseReceiptLines).toHaveBeenCalledWith("po1", "rcp1", [
        expect.objectContaining({ quantity: 6 }),
      ]),
    );
  });

  /** Carlos (2026-09-15): si falta la cantidad, el aviso dice la línea y la columna. */
  it("«Guardar líneas» con «Llegó» vacío no envía y dice «Línea 1 · Llegó»", async () => {
    await renderRecepcion(GESTOR);
    const user = userEvent.setup();
    await user.clear(within(screen.getByTestId("receipt-line-0")).getByLabelText("Llegó"));
    await user.click(screen.getByRole("button", { name: "Guardar líneas" }));

    expect(await screen.findByText("Línea 1 · Llegó: Falta la cantidad.")).toBeInTheDocument();
    expect(mocked.replacePurchaseReceiptLines).not.toHaveBeenCalled();
  });

  it("el rebote del API por recibir de más se ve junto a la tabla", async () => {
    mocked.replacePurchaseReceiptLines.mockRejectedValue({
      message:
        "Línea 1: llega más de lo pendiente (100). Recibe hasta lo pendiente y anota el resto en las notas.",
    });
    await renderRecepcion(GESTOR);
    const user = userEvent.setup();
    const cantidad = within(screen.getByTestId("receipt-line-0")).getByLabelText("Llegó");
    await user.clear(cantidad);
    await user.type(cantidad, "170");
    await user.click(screen.getByRole("button", { name: "Guardar líneas" }));
    // `findByText` y no `findByRole("alert")`: la fila con control por lote ya
    // trae sus dos avisos de obligatorio, también con role=alert.
    expect(await screen.findByText(/^Línea 1: llega más de lo pendiente/)).toHaveAttribute(
      "role",
      "alert",
    );
  });

  /**
   * Carlos, 2026-09-12: el lote tecleado sin «Guardar líneas» se perdía al
   * confirmar y la compra nacía sin él. Confirmar guarda primero lo sucio y
   * después pregunta; y al confirmar, el aviso verde aparece a la vista.
   */
  it("confirmar guarda las líneas sucias ANTES de preguntar, y confirmada muestra el aviso verde", async () => {
    mocked.replacePurchaseReceiptLines.mockImplementation(async (_orderId, _receiptId, lines) => {
      const guardada = buildPurchaseReceipt({
        lines: buildPurchaseReceipt().lines.map((l) => ({
          ...l,
          quantity: String(lines[0]?.quantity ?? l.quantity),
          lotCode: lines[0]?.lotCode ?? l.lotCode,
        })),
      });
      mocked.getPurchaseReceipt.mockResolvedValue(guardada);
      return guardada;
    });
    mocked.confirmPurchaseReceipt.mockImplementation(async () => {
      const confirmada = buildPurchaseReceipt({
        status: "confirmed",
        confirmedAt: "2026-09-12T01:00:00.000Z",
      });
      mocked.getPurchaseReceipt.mockResolvedValue(confirmada);
      return confirmada;
    });
    await renderRecepcion(GESTOR);
    const user = userEvent.setup();
    const fila = screen.getByTestId("receipt-line-0");
    // HIST-01 es un lote conocido: su caducidad se pone sola y la línea queda
    // completa; sin caducidad, confirmar ni se ofrece (ver la prueba de abajo).
    await user.type(within(fila).getByLabelText("Lote"), "hist-01");
    await waitFor(() => expect(within(fila).getByLabelText("Caducidad")).toHaveValue("2028-05-31"));
    await user.click(screen.getByRole("button", { name: "Confirmar recepción" }));
    await waitFor(() =>
      expect(mocked.replacePurchaseReceiptLines).toHaveBeenCalledWith("po1", "rcp1", [
        expect.objectContaining({ lotCode: "HIST-01", expiresAt: "2028-05-31" }),
      ]),
    );
    const dialogo = await screen.findByTestId("confirm-receipt");
    await user.click(within(dialogo).getByRole("button", { name: "Confirmar recepción" }));
    await waitFor(() => expect(mocked.confirmPurchaseReceipt).toHaveBeenCalledWith("po1", "rcp1"));
    const aviso = await screen.findByTestId("receipt-confirmed");
    expect(aviso).toHaveTextContent("Recepción confirmada");
    expect(aviso).toHaveAttribute("role", "status");
  });

  /**
   * Carlos (2026-09-15): un producto controlado por lote no se confirma sin su
   * lote y su caducidad. Se dice bajo cada campo y el botón se apaga.
   */
  it("con control por lote y sin lote ni caducidad, «Confirmar recepción» está apagado y cada campo dice que falta", async () => {
    await renderRecepcion(GESTOR);
    const user = userEvent.setup();
    const fila = screen.getByTestId("receipt-line-0");
    const confirmar = screen.getByRole("button", { name: "Confirmar recepción" });

    expect(confirmar).toBeDisabled();
    expect(within(fila).getByText("Obligatorio: se controla por lote")).toBeInTheDocument();
    expect(within(fila).getByText("Obligatoria: caducidad del lote")).toBeInTheDocument();

    await user.type(within(fila).getByLabelText("Lote"), "hist-01");
    await waitFor(() => expect(within(fila).getByLabelText("Caducidad")).toHaveValue("2028-05-31"));
    expect(confirmar).toBeEnabled();
    expect(within(fila).queryByText(/^Obligatori/)).not.toBeInTheDocument();
  });

  it("un producto SIN control por lote no pide nada: confirmar está disponible desde que nace", async () => {
    mocked.getPurchaseReceipt.mockResolvedValue(
      buildPurchaseReceipt({
        lines: buildPurchaseReceipt().lines.map((l) => ({ ...l, tracksLots: false })),
      }),
    );
    await renderRecepcion(GESTOR);
    expect(screen.getByRole("button", { name: "Confirmar recepción" })).toBeEnabled();
    expect(screen.queryByText(/^Obligatori/)).not.toBeInTheDocument();
  });

  it("confirmar pide confirmación; una facturada no ofrece anular", async () => {
    mocked.getPurchaseReceipt.mockResolvedValue(
      buildPurchaseReceipt({
        lines: buildPurchaseReceipt().lines.map((l) => ({
          ...l,
          lotCode: "HIST-01",
          expiresAt: "2028-05-31",
        })),
      }),
    );
    await renderRecepcion(GESTOR);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Confirmar recepción" }));
    const dialogo = await screen.findByTestId("confirm-receipt");
    expect(dialogo).toHaveTextContent("La mercancía entra al inventario");
    await user.click(within(dialogo).getByRole("button", { name: "Confirmar recepción" }));
    await waitFor(() => expect(mocked.confirmPurchaseReceipt).toHaveBeenCalledWith("po1", "rcp1"));
    useAuthStore.getState().clearAuth();
  });

  // Carlos (2026-09-02): un instante se ve en la hora del NEGOCIO, no en la del
  // navegador (16:00 UTC = 01:00 del 22 en Tokio, UTC+9 sin horario de verano).
  it("la fecha y hora de la anulación salen en la zona del negocio, no en la del navegador", async () => {
    mocked.getPurchaseReceipt.mockResolvedValue(
      buildPurchaseReceipt({
        status: "canceled",
        canceledAt: "2026-08-21T16:00:00.000Z",
        cancelReason: "duplicada",
      }),
    );
    await renderRecepcion(GESTOR, "Asia/Tokyo");

    expect(await screen.findByTestId("receipt-canceled")).toHaveTextContent("22/8/26 1:00");
  });

  it("facturada: sin «Anular» y con el aviso de en qué compra", async () => {
    mocked.getPurchaseReceipt.mockResolvedValue(
      buildPurchaseReceipt({
        status: "confirmed",
        confirmedAt: "2026-09-11T19:00:00.000Z",
        purchase: { id: "c1", folio: "COM-000001", status: "confirmed" },
      }),
    );
    await renderRecepcion(GESTOR);
    expect(screen.queryByRole("button", { name: "Anular recepción" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("COM-000001");
    expect(screen.queryByLabelText("Llegó")).not.toBeInTheDocument();
  });
});

/**
 * F10-BULK-12 — recibir en kilos o en gramos. La presentación de la recepción
 * se hereda de la orden: el botón de unidad aparece cuando esa línea va en la
 * unidad base, y lo que llegó en gramos viaja convertido a kilogramos.
 */
describe("Recepción — recibir en kilos o en gramos (F10-BULK-12)", () => {
  const GRAMOS = "Escribir la cantidad en gramos";

  /** La orden con el queso en kilogramos (sin presentación) y los guantes en caja. */
  function ordenConQueso(): ordersApi.PurchaseOrder {
    const base = buildPurchaseOrder();
    return {
      ...base,
      lines: [
        ...base.lines,
        {
          ...(base.lines[0] as ordersApi.PurchaseOrder["lines"][number]),
          id: "pol-queso",
          lineNo: 2,
          productId: "prod-queso",
          productSku: "QSO-1",
          description: "Queso Oaxaca",
          presentationId: null,
          presentationName: null,
          quantityOrdered: "5",
          pending: "5",
        },
      ],
      products: [
        ...base.products,
        { id: "prod-queso", sku: "QSO-1", name: "Queso Oaxaca", baseUnit: "kg", presentations: [] },
      ],
    };
  }

  function recepcionConQueso(): ordersApi.PurchaseReceipt {
    const base = buildPurchaseReceipt();
    const caja = {
      ...(base.lines[0] as ordersApi.PurchaseReceipt["lines"][number]),
      tracksLots: false,
    };
    return {
      ...base,
      lines: [
        caja,
        {
          ...caja,
          id: "rl-queso",
          lineNo: 2,
          purchaseOrderLineId: "pol-queso",
          orderLineNo: 2,
          productId: "prod-queso",
          productSku: "QSO-1",
          description: "Queso Oaxaca",
          presentationName: null,
          allowFractionalInput: true,
          quantityOrdered: "5",
          pending: "5",
          quantity: "5",
        },
      ],
    };
  }

  afterEach(() => {
    localStorage.clear();
  });

  it("en kilogramos, «g» y 600 guarda 0.6; la caja no ofrece el botón", async () => {
    mocked.getPurchaseOrder.mockResolvedValue(ordenConQueso());
    mocked.getPurchaseReceipt.mockResolvedValue(recepcionConQueso());
    await renderRecepcion(GESTOR);
    const user = userEvent.setup();
    const caja = screen.getByTestId("receipt-line-0");
    const queso = screen.getByTestId("receipt-line-1");

    expect(within(caja).queryByRole("button", { name: GRAMOS })).not.toBeInTheDocument();
    await user.click(await within(queso).findByRole("button", { name: GRAMOS }));
    const llego = within(queso).getByLabelText("Llegó");
    await user.clear(llego);
    await user.type(llego, "600");
    await user.click(screen.getByRole("button", { name: "Guardar líneas" }));

    await waitFor(() =>
      expect(mocked.replacePurchaseReceiptLines).toHaveBeenCalledWith("po1", "rcp1", [
        expect.objectContaining({ purchaseOrderLineId: "pol1", quantity: 100 }),
        expect.objectContaining({ purchaseOrderLineId: "pol-queso", quantity: 0.6 }),
      ]),
    );
  });

  it("con los gramos recordados, los 5 kg pendientes se ven como 5000 g y se guardan igual", async () => {
    localStorage.setItem("sellpoint.captureUnit.kg", "gr");
    mocked.getPurchaseOrder.mockResolvedValue(ordenConQueso());
    mocked.getPurchaseReceipt.mockResolvedValue(recepcionConQueso());
    await renderRecepcion(GESTOR);
    const user = userEvent.setup();
    const queso = screen.getByTestId("receipt-line-1");

    // La orden llega después de la recepción: hasta entonces, sin botón y en la base.
    await waitFor(() => expect(within(queso).getByLabelText("Llegó")).toHaveValue("5000"));
    expect(within(queso).getByRole("button", { name: GRAMOS })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(screen.getByRole("button", { name: "Guardar líneas" }));
    await waitFor(() =>
      expect(mocked.replacePurchaseReceiptLines).toHaveBeenCalledWith("po1", "rcp1", [
        expect.objectContaining({ purchaseOrderLineId: "pol1", quantity: 100 }),
        expect.objectContaining({ purchaseOrderLineId: "pol-queso", quantity: 5 }),
      ]),
    );
  });

  it("en la caja «Solo enteros» se sigue cumpliendo", async () => {
    mocked.getPurchaseOrder.mockResolvedValue(ordenConQueso());
    mocked.getPurchaseReceipt.mockResolvedValue(recepcionConQueso());
    await renderRecepcion(GESTOR);
    const user = userEvent.setup();
    const llego = within(screen.getByTestId("receipt-line-0")).getByLabelText("Llegó");

    await user.clear(llego);
    await user.type(llego, "1.5");
    expect(screen.getByTestId("quantity-error-0")).toHaveTextContent(
      "«Caja ×12» no se parte: usa una cantidad entera.",
    );
  });
});
