import { localCalendarDate } from "@sellpoint/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/stores/auth.store";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { findTrail } from "@/test/trail";
import { buildWarehouse } from "@/test/warehouse-fixture";
import { createI18n } from "../i18n";
import * as posApi from "../lib/pos/api";
import { createQueryClient } from "../lib/query-client";
import * as rbacApi from "../lib/rbac/api";
import * as reportsApi from "../lib/reports/api";
import * as warehousesApi from "../lib/warehouses/api";
import { routeTree } from "../routeTree.gen";

vi.mock("../lib/reports/api");
vi.mock("../lib/warehouses/api");
vi.mock("../lib/rbac/api");
// F10-CHANNEL-10: Ventas pide los canales del negocio para su columna y filtro.
vi.mock("../lib/pos/api");

const mocked = vi.mocked(reportsApi);

const demoUser = (permissions: string[]): AuthUser =>
  buildAuthUser({
    email: "gerente@demo.test",
    permissions,
    tenant: buildTenantBlock({ id: "t1", name: "Demo" }),
  });

async function renderRuta(
  path: string,
  permissions: string[] = ["reports:read"],
  // F10-MANFIX-02: para simular a la dueña con una sucursal ASIGNADA sin
  // tener que rearmar todo `renderRuta` en cada test.
  userOverrides: Partial<AuthUser> = {},
  // F10-BULK-16: el idioma que la persona LEE, para probar la unidad en inglés.
  language: "es" | "en" = "es",
) {
  useAuthStore
    .getState()
    .setAuth("jwt", { ...demoUser(permissions), locale: language, ...userOverrides });
  const i18n = createI18n();
  await i18n.changeLanguage(language);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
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

const filaStock = (
  overrides: Partial<reportsApi.StockReportRow> = {},
): reportsApi.StockReportRow => ({
  productId: "p1",
  sku: "SKU-1",
  name: "Café",
  baseUnit: "unit",
  warehouseId: "w1",
  warehouseName: "Central",
  quantity: "40",
  stockMin: "100",
  totalQuantity: "60",
  belowMin: true,
  avgCost: "8.00",
  catalogCost: "9.50",
  catalogPrice: "15.00",
  valueAtPrice: "600.00",
  isActive: true,
  ...overrides,
});

const filaVenta = (
  overrides: Partial<reportsApi.SalesReportRow> = {},
): reportsApi.SalesReportRow => ({
  id: "s1",
  folio: "VTA-000001",
  barcode: "202608240001",
  createdAt: "2026-08-24T16:00:00.000Z",
  status: "completed",
  paymentMethod: "cash",
  total: "100.00",
  taxTotal: "0.00",
  warehouseId: "w1",
  warehouse: { id: "w1", name: "Central" },
  seller: { id: "u1", name: "Ana Pérez" },
  ...overrides,
});

const filaLinea = (overrides: Partial<reportsApi.SalesLineRow> = {}): reportsApi.SalesLineRow => ({
  id: "si1",
  saleId: "s1",
  folio: "VTA-000001",
  createdAt: "2026-08-24T16:00:00.000Z",
  warehouseId: "w1",
  warehouse: { id: "w1", name: "Central" },
  seller: { id: "u1", name: "Ana Pérez" },
  code: "AGUA-001",
  barcode: "7501234567890",
  name: "Agua mineral",
  quantity: "1",
  baseUnit: "unit",
  presentation: { name: "Caja ×12", factor: "12", allowFractionalInput: false },
  unitPrice: "130.00",
  taxAmount: "17.93",
  lineTotal: "130.00",
  ...overrides,
});

/** El día del negocio de la dueña de prueba (`buildTenantBlock`: Ciudad de México). */
const hoyDelNegocio = () => localCalendarDate("America/Mexico_City", new Date());

const turno = (overrides: Partial<reportsApi.ShiftRow> = {}): reportsApi.ShiftRow => ({
  id: "cs1",
  folio: "TUR-000007",
  status: "closed",
  warehouse: { id: "w1", name: "Central" },
  openedBy: { id: "u2", name: "Luis Cajero" },
  openedAt: "2026-09-06T14:00:00.000Z",
  closedBy: { id: "u2", name: "Luis Cajero" },
  closedAt: "2026-09-06T22:00:00.000Z",
  salesCount: 2,
  totals: [
    { method: "cash", total: "100.00", count: 1 },
    { method: "card", total: "50.00", count: 1 },
    { method: "transfer", total: "0.00", count: 0 },
  ],
  openingCash: "0",
  cashExpenses: { total: "0", count: 0 },
  calculatedCash: "100.00",
  declaredCash: "90.00",
  cashDifference: "-10.00",
  closingNote: "Faltaron diez pesos",
  ...overrides,
});

/**
 * F5-STK-04 y F5-SALES-03 — las dos pantallas de reporte.
 *
 * Las dos se montan sobre el MISMO componente común (F5-HUB-03), así que lo
 * que se prueba acá no es la tabla —eso ya tiene sus tests— sino el cableado:
 * que los filtros lleguen al API tal como se eligieron y que exportar baje lo
 * MISMO que la pantalla muestra.
 */
describe("Pantallas de reporte (F5-STK-04 / F5-SALES-03)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Sin canales, Ventas es la de siempre (F10-CHANNEL-10).
    vi.mocked(posApi.listSaleChannels).mockResolvedValue([]);
    vi.mocked(warehousesApi.listWarehouses).mockResolvedValue([
      buildWarehouse(),
      buildWarehouse({ id: "w2", code: "ALM-002", name: "Norte" }),
    ]);
    mocked.getStockReport.mockResolvedValue({
      rows: [filaStock()],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    mocked.getSalesReport.mockResolvedValue({
      rows: [filaVenta()],
      totals: [{ paymentMethod: "cash", total: "100.00" }],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    mocked.downloadStockReport.mockResolvedValue(undefined);
    mocked.downloadSalesReport.mockResolvedValue(undefined);
    mocked.getSalesLinesReport.mockImplementation(async (kind) => ({
      rows:
        kind === "product"
          ? [
              filaLinea(),
              filaLinea({
                id: "si2",
                saleId: "s2",
                folio: "VTA-000002",
                code: "LIBRO-001",
                barcode: null,
                name: "Libro de cuentos",
                quantity: "3",
                presentation: { name: "Pieza", factor: "1", allowFractionalInput: false },
                unitPrice: "50.00",
                taxAmount: "0.00",
                lineTotal: "150.00",
              }),
            ]
          : [
              filaLinea({
                code: "ENVIO",
                barcode: null,
                name: "Envío a domicilio",
                quantity: "2",
                baseUnit: null,
                presentation: null,
                unitPrice: "35.00",
                taxAmount: "9.66",
                lineTotal: "70.00",
              }),
            ],
      totals:
        kind === "product" ? { tax: "17.93", total: "130.00" } : { tax: "9.66", total: "70.00" },
      total: kind === "product" ? 2 : 1,
      page: 1,
      pageSize: 20,
    }));
    mocked.downloadSalesLinesReport.mockResolvedValue(undefined);
    mocked.getShiftsReport.mockResolvedValue({ rows: [turno()], total: 1, page: 1, pageSize: 20 });
    mocked.getShiftDetail.mockResolvedValue({
      ...turno(),
      sales: [
        {
          id: "s1",
          folio: "VTA-000001",
          createdAt: "2026-09-06T15:00:00.000Z",
          seller: { id: "u2", name: "Luis Cajero" },
          paymentMethod: "cash",
          status: "completed",
          total: "100.00",
        },
      ],
    });
    mocked.downloadShiftsReport.mockResolvedValue(undefined);
    mocked.getTaxReport.mockResolvedValue({
      rows: [
        { code: "GST", name: "GST 5%", rate: "5", base: "200.00", amount: "10.00", tickets: 2 },
        { code: "PST", name: "PST 7%", rate: "7", base: "200.00", amount: "14.00", tickets: 2 },
      ],
      totals: { gross: "224.00", net: "200.00", tax: "24.00", tickets: 2 },
    });
    mocked.downloadTaxReport.mockResolvedValue(undefined);
    vi.mocked(rbacApi.listUsers).mockResolvedValue([
      {
        id: "u2",
        email: "luis@demo.test",
        firstName: "Luis",
        lastName: "Cajero",
        secondLastName: null,
        status: "active",
        locale: "es",
        defaultWarehouseId: "w1",
        roles: [],
      } as unknown as rbacApi.UserDetail,
    ]);
  });

  describe("stock por sucursal (F5-STK-04)", () => {
    /**
     * Carlos (2026-11-14): el costo promedio se queda; se quita el valor a
     * costo y entran el costo y el precio del catálogo, y al final el valor a
     * precio de venta.
     */
    it("muestra el stock con sus costos, su precio y su valor a precio de venta", async () => {
      await renderRuta("/reports/stock");

      expect(await screen.findByText("Café")).toBeInTheDocument();
      // El código interno va primero (Carlos, 2026-12-20).
      expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
        "Código interno",
        "Producto",
        "Sucursal",
        "Cantidad",
        "Mínimo",
        "Costo promedio",
        "Costo de catálogo",
        "Precio de venta",
        "Valor a precio de venta",
      ]);
      expect(screen.getByText("SKU-1")).toBeInTheDocument();
      // Los importes se pintan como MONEDA: el reporte se lee, no se parsea.
      expect(screen.getByText(/\$8\.00/)).toBeInTheDocument();
      expect(screen.getByText(/\$9\.50/)).toBeInTheDocument();
      expect(screen.getByText(/\$15\.00/)).toBeInTheDocument();
      expect(screen.getByText(/\$600\.00/)).toBeInTheDocument();
    });

    /**
     * F10-BULK-16: «2.5» no decía si eran kilos o piezas. La cantidad y el
     * mínimo van con su unidad, con la regla de `formatQuantityWithUnit`:
     * redondo en piezas, tres decimales en lo que se pesa. Siguen alineadas a
     * la derecha, como toda celda numérica.
     */
    it("la cantidad y el mínimo dicen su unidad: «2.500 kilogramos», «12 piezas»", async () => {
      mocked.getStockReport.mockResolvedValue({
        rows: [
          filaStock({ name: "Queso Oaxaca", baseUnit: "kg", quantity: "2.5", stockMin: "1" }),
          filaStock({
            productId: "p2",
            name: "Refresco",
            baseUnit: "unit",
            quantity: "12",
            stockMin: "0",
          }),
        ],
        total: 2,
        page: 1,
        pageSize: 20,
      });
      await renderRuta("/reports/stock");

      const queso = (await screen.findByText("Queso Oaxaca")).closest("tr") as HTMLElement;
      const celdasQueso = within(queso).getAllByRole("cell");
      // Producto, Sucursal, Cantidad, Mínimo, …
      expect(celdasQueso[3]).toHaveTextContent(/^2\.500 kilogramos$/);
      expect(celdasQueso[4]).toHaveTextContent(/^1 kilogramo$/);
      expect(celdasQueso[3]).toHaveClass("text-right");

      const refresco = screen.getByText("Refresco").closest("tr") as HTMLElement;
      const celdasRefresco = within(refresco).getAllByRole("cell");
      expect(celdasRefresco[3]).toHaveTextContent(/^12 piezas$/);
      expect(celdasRefresco[4]).toHaveTextContent(/^0 piezas$/);
    });

    it("en inglés la unidad va en inglés: «2.500 kilograms»", async () => {
      mocked.getStockReport.mockResolvedValue({
        rows: [filaStock({ name: "Cheese", baseUnit: "kg", quantity: "2.5", stockMin: "1" })],
        total: 1,
        page: 1,
        pageSize: 20,
      });
      await renderRuta("/reports/stock", ["reports:read"], {}, "en");

      const fila = (await screen.findByText("Cheese")).closest("tr") as HTMLElement;
      const celdas = within(fila).getAllByRole("cell");
      expect(celdas[3]).toHaveTextContent(/^2\.500 kilograms$/);
      expect(celdas[4]).toHaveTextContent(/^1 kilogram$/);
    });

    /**
     * S7: un desactivado se oculta porque está en cero. Si su mercancía vuelve
     * (se canceló la venta), el reporte lo trae otra vez, y sin decirlo
     * parecería que nadie lo retiró.
     */
    it("un producto desactivado que tiene existencias lo dice junto a su nombre", async () => {
      mocked.getStockReport.mockResolvedValue({
        rows: [
          filaStock({ sku: "RET-1", name: "Retirado", isActive: false }),
          filaStock({ productId: "p2", sku: "VIG-1", name: "Vigente" }),
        ],
        total: 2,
        page: 1,
        pageSize: 20,
      });
      await renderRuta("/reports/stock");

      const nameCell = (sku: string) =>
        within(screen.getByText(sku).closest("tr") as HTMLElement).getAllByRole("cell")[1];
      await screen.findByText("RET-1");
      expect(nameCell("RET-1")).toHaveTextContent(/^RetiradoDesactivado$/);
      expect(nameCell("VIG-1")).toHaveTextContent(/^Vigente$/);
    });

    /**
     * Carlos (2026-09-01): la flecha de «Producto» no hacía nada — el API
     * siempre ordena por nombre y el toggle asc/desc no viajaba a ningún
     * lado. Un control que no controla es peor que ninguno: se quita.
     */
    it("ninguna columna ofrece ordenar: el orden lo fija el servidor", async () => {
      await renderRuta("/reports/stock");
      await screen.findByText("Café");

      expect(screen.queryByRole("button", { name: /producto/i })).not.toBeInTheDocument();
      expect(screen.queryByText("↑")).not.toBeInTheDocument();
    });

    it("filtrar por sucursal viaja al API", async () => {
      await renderRuta("/reports/stock");
      await screen.findByText("Café");
      const user = userEvent.setup();

      await user.selectOptions(screen.getByLabelText(/sucursal/i), "w2");

      await waitFor(() =>
        expect(mocked.getStockReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ warehouseId: "w2" }),
        ),
      );
    });

    it("«solo bajo mínimo» viaja al API", async () => {
      await renderRuta("/reports/stock");
      await screen.findByText("Café");
      const user = userEvent.setup();

      await user.click(screen.getByLabelText(/bajo.*mínimo/i));

      await waitFor(() =>
        expect(mocked.getStockReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ belowMin: true }),
        ),
      );
    });

    /**
     * F10-OUTSTK (Carlos, 2026-11-24): «que haya otro filtro de checkbox que
     * diga agotados».
     */
    it("«Agotados» viaja al API", async () => {
      await renderRuta("/reports/stock");
      await screen.findByText("Café");
      const user = userEvent.setup();

      await user.click(screen.getByLabelText("Agotados"));

      await waitFor(() =>
        expect(mocked.getStockReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ outOfStock: true }),
        ),
      );
      expect(mocked.getStockReport).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ belowMin: true }),
      );
    });

    it("llegar desde el mosaico con «outOfStock» deja la casilla puesta y la manda", async () => {
      await renderRuta("/reports/stock?outOfStock=true");
      await screen.findByText("Café");

      expect(screen.getByLabelText("Agotados")).toBeChecked();
      expect(screen.getByLabelText(/bajo.*mínimo/i)).not.toBeChecked();
      expect(mocked.getStockReport).toHaveBeenCalledWith(
        expect.objectContaining({ outOfStock: true }),
      );
    });

    /**
     * Carlos (2026-10-30): un buscador por producto. Viaja al API, que busca
     * por nombre o SKU: el reporte pagina en el servidor y filtrar solo la
     * página visible escondería lo que está en las demás.
     */
    it("buscar un producto viaja al API, sin los espacios de los lados", async () => {
      await renderRuta("/reports/stock");
      await screen.findByText("Café");
      const user = userEvent.setup();

      await user.type(screen.getByLabelText(/buscar producto/i), "  café ");

      await waitFor(() =>
        expect(mocked.getStockReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ search: "café", page: 1 }),
        ),
      );
    });

    /** El API rechaza `search` vacío (min 1): sin texto, ni se manda. */
    it("al vaciar la búsqueda deja de mandar `search`", async () => {
      await renderRuta("/reports/stock");
      await screen.findByText("Café");
      const user = userEvent.setup();
      const buscador = screen.getByLabelText(/buscar producto/i);

      await user.type(buscador, "café");
      await waitFor(() =>
        expect(mocked.getStockReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ search: "café" }),
        ),
      );
      await user.clear(buscador);

      await waitFor(() =>
        expect(mocked.getStockReport.mock.lastCall?.[0]).not.toHaveProperty("search"),
      );
    });

    it("exportar lleva la búsqueda vigente", async () => {
      await renderRuta("/reports/stock");
      await screen.findByText("Café");
      const user = userEvent.setup();

      await user.type(screen.getByLabelText(/buscar producto/i), "café");
      await waitFor(() =>
        expect(mocked.getStockReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ search: "café" }),
        ),
      );
      await user.click(screen.getByRole("button", { name: /exportar/i }));

      await waitFor(() =>
        expect(mocked.downloadStockReport).toHaveBeenCalledWith(
          expect.objectContaining({ search: "café" }),
        ),
      );
    });

    it("el detalle por lote cambia las columnas y consulta de nuevo", async () => {
      mocked.getStockReport.mockResolvedValue({
        rows: [
          {
            productId: "p2",
            sku: "SKU-2",
            name: "Con lotes",
            baseUnit: "unit",
            warehouseId: "w1",
            warehouseName: "Central",
            lotCode: "L-1",
            expiresAt: "2027-03-01",
            location: "A-1",
            quantity: "12",
          } as unknown as reportsApi.StockReportRow,
        ],
        total: 1,
        page: 1,
        pageSize: 20,
      });
      await renderRuta("/reports/stock");
      const user = userEvent.setup();

      await user.click(await screen.findByLabelText(/detalle por lote/i));

      await waitFor(() =>
        expect(mocked.getStockReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ detail: "lots" }),
        ),
      );
      // La ubicación es columna solo en el detalle: sin ella el reporte no
      // dice a qué estante ir.
      expect(await screen.findByRole("columnheader", { name: /ubicación/i })).toBeInTheDocument();
      // El código interno va primero también en el detalle (Carlos, 2026-12-20).
      expect(screen.getAllByRole("columnheader")[0]).toHaveTextContent("Código interno");
      expect(screen.getByText("SKU-2")).toBeInTheDocument();
    });

    /**
     * Carlos (2026-10-31): lo que un producto con lote tiene SIN lote llega
     * como su propia fila, con el código vacío. Una celda de lote vacía junto
     * a una cantidad se lee como un dato perdido: dice «Sin lote».
     */
    it("en el detalle, la fila sin lote dice «Sin lote» y deja la caducidad vacía", async () => {
      const fila = (overrides: Partial<reportsApi.StockReportRow>) =>
        ({
          productId: "p2",
          sku: "SKU-2",
          name: "Con lotes",
          baseUnit: "unit",
          warehouseId: "w1",
          warehouseName: "Central",
          location: "",
          ...overrides,
        }) as unknown as reportsApi.StockReportRow;
      mocked.getStockReport.mockResolvedValue({
        rows: [
          fila({ lotCode: "L-4", expiresAt: "2027-05-01", quantity: "4", unlotted: false }),
          fila({ lotCode: "", expiresAt: null, quantity: "9", unlotted: true }),
        ],
        total: 2,
        page: 1,
        pageSize: 20,
      });
      await renderRuta("/reports/stock");
      const user = userEvent.setup();

      await user.click(await screen.findByLabelText(/detalle por lote/i));

      const sinLote = (await screen.findByText("Sin lote")).closest("tr") as HTMLElement;
      const celdas = within(sinLote).getAllByRole("cell");
      // Código interno, Producto, Sucursal, Lote, Caducidad, Ubicación, Cantidad.
      expect(celdas.map((c) => c.textContent)).toEqual([
        "SKU-2",
        "Con lotes",
        "Central",
        "Sin lote",
        "",
        "",
        "9 piezas",
      ]);
      expect(screen.getByText("L-4")).toBeInTheDocument();
    });

    /** F10-BULK-16: el detalle por lote también dice la unidad de la cantidad. */
    it("en el detalle por lote la cantidad dice su unidad: «2.500 kilogramos»", async () => {
      mocked.getStockReport.mockResolvedValue({
        rows: [
          {
            productId: "p3",
            sku: "SKU-3",
            name: "Queso Oaxaca",
            baseUnit: "kg",
            warehouseId: "w1",
            warehouseName: "Central",
            lotCode: "Q-1",
            expiresAt: "2027-03-01",
            location: "A-1",
            quantity: "2.5",
            unlotted: false,
          } as unknown as reportsApi.StockReportRow,
        ],
        total: 1,
        page: 1,
        pageSize: 20,
      });
      await renderRuta("/reports/stock");
      const user = userEvent.setup();

      await user.click(await screen.findByLabelText(/detalle por lote/i));

      const fila = (await screen.findByText("Q-1")).closest("tr") as HTMLElement;
      const cantidad = within(fila).getAllByRole("cell").at(-1);
      expect(cantidad).toHaveTextContent(/^2\.500 kilogramos$/);
      expect(cantidad).toHaveClass("text-right");
    });

    /**
     * ⚠ Exportar baja lo MISMO que se está viendo. Si el export ignorara los
     * filtros, el archivo traería el inventario entero mientras la pantalla
     * muestra tres filas, y nadie lo notaría hasta abrirlo.
     */
    it("exportar usa los filtros vigentes", async () => {
      await renderRuta("/reports/stock");
      await screen.findByText("Café");
      const user = userEvent.setup();

      await user.selectOptions(screen.getByLabelText(/sucursal/i), "w2");
      await user.click(screen.getByRole("button", { name: /exportar/i }));

      await waitFor(() =>
        expect(mocked.downloadStockReport).toHaveBeenCalledWith(
          expect.objectContaining({ warehouseId: "w2" }),
        ),
      );
    });

    /**
     * ⚠ El export NO pagina, y su schema es `.strict()`: mandarle `page` o
     * `pageSize` lo hace responder 400. Se descubrió en producción —los tests
     * con la API mockeada no lo veían, porque el mock acepta cualquier cosa—.
     */
    it("exportar NO manda la paginación de la pantalla", async () => {
      await renderRuta("/reports/stock");
      await screen.findByText("Café");
      const user = userEvent.setup();

      await user.click(screen.getByRole("button", { name: /exportar/i }));

      await waitFor(() => expect(mocked.downloadStockReport).toHaveBeenCalled());
      const enviado = mocked.downloadStockReport.mock.calls[0]?.[0] ?? {};
      expect(enviado).not.toHaveProperty("page");
      expect(enviado).not.toHaveProperty("pageSize");
    });

    it("sin `reports:read` no se entra", async () => {
      await renderRuta("/reports/stock", ["pos:sell"]);

      await waitFor(() => expect(screen.queryByText("Café")).not.toBeInTheDocument());
    });
  });

  describe("ventas por período (F5-SALES-03)", () => {
    it("lista las ventas con su vendedor y su total", async () => {
      await renderRuta("/reports/sales");

      expect(await screen.findByText("VTA-000001")).toBeInTheDocument();
      expect(screen.getByText("Ana Pérez")).toBeInTheDocument();
    });

    // Carlos (2026-09-02): un instante se ve en la hora del NEGOCIO, no en la del
    // navegador (16:00 UTC = 01:00 del 22 en Tokio, UTC+9 sin horario de verano).
    it("la fecha y hora de la venta salen en la zona del negocio, no en la del navegador", async () => {
      await renderRuta("/reports/sales", ["reports:read"], {
        tenant: buildTenantBlock({ id: "t1", name: "Demo", timezone: "Asia/Tokyo" }),
      });

      // La fila de prueba es del 24/8 a las 16:00 UTC.
      expect(await screen.findByText("25/8/26 1:00")).toBeInTheDocument();
    });

    it("el código de barras es columna, como en el historial", async () => {
      await renderRuta("/reports/sales");

      expect(await screen.findByText("202608240001")).toBeInTheDocument();
    });

    it("«Folio o código» busca como en el Historial: viaja al API y al Excel; vacío no se manda (Carlos, 2026-12-20)", async () => {
      await renderRuta("/reports/sales");
      await screen.findByText("VTA-000001");
      const user = userEvent.setup();
      const campo = screen.getByLabelText("Folio o código");

      await user.type(campo, "  20260824 ");
      await waitFor(() =>
        expect(mocked.getSalesReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ folio: "20260824", page: 1 }),
        ),
      );
      await user.click(screen.getByRole("button", { name: /exportar/i }));
      await waitFor(() =>
        expect(mocked.downloadSalesReport).toHaveBeenCalledWith(
          expect.objectContaining({ folio: "20260824" }),
        ),
      );

      await user.clear(campo);
      await waitFor(() =>
        expect(mocked.getSalesReport.mock.lastCall?.[0]).not.toHaveProperty("folio"),
      );
    });

    /**
     * Los totales del período van al PIE y son del período entero, no de la
     * página: un pie que solo sumara lo visible sería un número inútil.
     */
    it("muestra los totales por método de pago", async () => {
      await renderRuta("/reports/sales");

      const pie = await screen.findByTestId("sales-report-totals");
      expect(within(pie).getByText(/100\.00/)).toBeInTheDocument();
    });

    it("el rango de fechas viaja al API", async () => {
      await renderRuta("/reports/sales");
      await screen.findByText("VTA-000001");
      const user = userEvent.setup();

      // «Desde» abre en hoy (Carlos, 2026-11-02): se borra antes de teclear otra fecha.
      await user.clear(screen.getByLabelText(/desde/i));
      await user.type(screen.getByLabelText(/desde/i), "2026-08-01");

      await waitFor(() =>
        expect(mocked.getSalesReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ from: "2026-08-01" }),
        ),
      );
    });

    it("el estado viaja al API", async () => {
      await renderRuta("/reports/sales");
      await screen.findByText("VTA-000001");
      const user = userEvent.setup();

      await user.selectOptions(screen.getByLabelText(/estado/i), "canceled");

      await waitFor(() =>
        expect(mocked.getSalesReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ status: "canceled" }),
        ),
      );
    });

    it("exportar usa los filtros vigentes, pero NO la paginación", async () => {
      await renderRuta("/reports/sales");
      await screen.findByText("VTA-000001");
      const user = userEvent.setup();

      await user.selectOptions(screen.getByLabelText(/estado/i), "canceled");
      await user.click(screen.getByRole("button", { name: /exportar/i }));

      await waitFor(() =>
        expect(mocked.downloadSalesReport).toHaveBeenCalledWith(
          expect.objectContaining({ status: "canceled" }),
        ),
      );
      const enviado = mocked.downloadSalesReport.mock.calls[0]?.[0] ?? {};
      expect(enviado).not.toHaveProperty("page");
      expect(enviado).not.toHaveProperty("pageSize");
    });

    it("sin `reports:read` no se entra", async () => {
      await renderRuta("/reports/sales", ["pos:view"]);

      await waitFor(() => expect(screen.queryByText("VTA-000001")).not.toBeInTheDocument());
    });
  });

  /**
   * «Ventas por producto» y «Ventas por servicio»: la MISMA pantalla con un
   * `kind`. Una línea de ticket por renglón, con los filtros de Ventas.
   */
  describe.each([
    {
      kind: "product" as const,
      path: "/reports/sales-by-product",
      titulo: "Ventas por producto",
      columnas: [
        "Fecha",
        "Folio",
        "Vendió",
        "Sucursal",
        // Sin «Código de barras»: en pantalla no se pinta, el Excel sí lo trae
        // (Carlos, 2026-12-20).
        "Código interno",
        "Producto",
        "Cantidad",
        "Precio unitario",
        "Impuesto",
        "Total",
      ],
      nombre: "Agua mineral",
      codigo: "AGUA-001",
      buscador: "Buscar producto",
      // La cantidad se escribe como en el ticket: la caja y lo que trae.
      cantidad: "1 Caja ×12 (12 piezas)",
    },
    {
      kind: "service" as const,
      path: "/reports/sales-by-service",
      titulo: "Ventas por servicio",
      columnas: [
        "Fecha",
        "Folio",
        "Vendió",
        "Sucursal",
        "Código",
        "Servicio",
        "Cantidad",
        "Precio unitario",
        "Impuesto",
        "Total",
      ],
      nombre: "Envío a domicilio",
      codigo: "ENVIO",
      buscador: "Buscar servicio",
      // Un servicio no tiene unidad: el número a secas, como en el ticket.
      cantidad: "2",
    },
  ])("$titulo", ({ kind, path, titulo, columnas, nombre, codigo, cantidad, buscador }) => {
    it("pide las líneas de su tipo y las pinta con sus columnas, en orden", async () => {
      await renderRuta(path);

      expect(await screen.findByRole("heading", { name: titulo })).toBeInTheDocument();
      await screen.findByText(nombre);
      expect(mocked.getSalesLinesReport).toHaveBeenCalledWith(
        kind,
        expect.objectContaining({ page: 1, pageSize: 20 }),
      );
      expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).toEqual(columnas);

      const fila = screen.getByText(nombre).closest("tr") as HTMLElement;
      expect(within(fila).getByText(codigo)).toBeInTheDocument();
      expect(within(fila).getByText(cantidad)).toBeInTheDocument();
      expect(within(fila).getByText("Ana Pérez")).toBeInTheDocument();
      expect(within(fila).getByText("Central")).toBeInTheDocument();
    });

    it("la fecha y hora de la línea salen en la zona del negocio, no en la del navegador", async () => {
      await renderRuta(path, ["reports:read"], {
        tenant: buildTenantBlock({ id: "t1", name: "Demo", timezone: "Asia/Tokyo" }),
      });

      // La línea de prueba es del 24/8 a las 16:00 UTC; en productos hay dos.
      expect((await screen.findAllByText("25/8/26 1:00")).length).toBeGreaterThan(0);
    });

    it("el dinero va a la derecha y con cifras de ancho fijo; el pie suma Impuesto y Total", async () => {
      await renderRuta(path);
      const fila = (await screen.findByText(nombre)).closest("tr") as HTMLElement;

      const celdas = within(fila).getAllByRole("cell");
      for (const celda of celdas.slice(-3)) {
        expect(celda).toHaveClass("text-right", "tabular-nums");
      }
      const pie = screen.getByTestId("sales-lines-report-totals");
      expect(within(pie).getByText("Impuesto")).toBeInTheDocument();
      expect(within(pie).getByText("Total")).toBeInTheDocument();
      expect(within(pie).getByText(kind === "product" ? /17\.93/ : /9\.66/)).toBeInTheDocument();
    });

    it("«Desde» abre en hoy y la primera consulta lo lleva, sin «Hasta»", async () => {
      await renderRuta(path);
      await screen.findByText(nombre);

      expect(screen.getByLabelText(/desde/i)).toHaveValue(hoyDelNegocio());
      expect(screen.getByLabelText(/hasta/i)).toHaveValue("");
      const primera = mocked.getSalesLinesReport.mock.calls[0]?.[1] ?? {};
      expect(primera).toMatchObject({ from: hoyDelNegocio() });
      expect(primera).not.toHaveProperty("to");
    });

    it("«Limpiar fechas» pide todas las fechas y no vuelve a hoy", async () => {
      await renderRuta(path);
      await screen.findByText(nombre);
      const user = userEvent.setup();

      await user.click(screen.getByRole("button", { name: "Limpiar fechas" }));

      await waitFor(() => {
        const ultima = mocked.getSalesLinesReport.mock.lastCall?.[1] ?? {};
        expect(ultima).not.toHaveProperty("from");
        expect(ultima).not.toHaveProperty("to");
      });
      expect(screen.getByLabelText(/desde/i)).toHaveValue("");
    });

    it("la sucursal viaja al API y abre en Todas", async () => {
      await renderRuta(path);
      await screen.findByText(nombre);
      const user = userEvent.setup();
      expect(mocked.getSalesLinesReport.mock.calls[0]?.[1]).not.toHaveProperty("warehouseId");

      await user.selectOptions(screen.getByLabelText(/sucursal/i), "w2");

      await waitFor(() =>
        expect(mocked.getSalesLinesReport).toHaveBeenLastCalledWith(
          kind,
          expect.objectContaining({ warehouseId: "w2", page: 1 }),
        ),
      );
    });

    it("no ofrece el filtro de Estado ni manda `status`: lista solo lo cobrado", async () => {
      await renderRuta(path);
      await screen.findByText(nombre);
      const user = userEvent.setup();

      expect(screen.queryByLabelText(/estado/i)).not.toBeInTheDocument();
      await user.selectOptions(screen.getByLabelText(/sucursal/i), "w2");
      await user.click(screen.getByRole("button", { name: /exportar/i }));

      await waitFor(() => expect(mocked.downloadSalesLinesReport).toHaveBeenCalled());
      for (const [, consulta] of mocked.getSalesLinesReport.mock.calls) {
        expect(consulta).not.toHaveProperty("status");
      }
      expect(mocked.downloadSalesLinesReport.mock.calls[0]?.[1]).not.toHaveProperty("status");
    });

    it("exportar baja su Excel con los filtros vigentes, pero NO la paginación", async () => {
      await renderRuta(path);
      await screen.findByText(nombre);
      const user = userEvent.setup();

      await user.selectOptions(screen.getByLabelText(/sucursal/i), "w2");
      await user.click(screen.getByRole("button", { name: /exportar/i }));

      await waitFor(() =>
        expect(mocked.downloadSalesLinesReport).toHaveBeenCalledWith(
          kind,
          expect.objectContaining({ warehouseId: "w2", from: hoyDelNegocio() }),
        ),
      );
      const enviado = mocked.downloadSalesLinesReport.mock.calls[0]?.[1] ?? {};
      expect(enviado).not.toHaveProperty("page");
      expect(enviado).not.toHaveProperty("pageSize");
    });

    it("el buscador por nombre o código viaja al API y al Excel; vacío no se manda (Carlos, 2026-12-20)", async () => {
      await renderRuta(path);
      await screen.findByText(nombre);
      const user = userEvent.setup();
      const campo = screen.getByLabelText(buscador);

      await user.type(campo, "  agua ");
      await waitFor(() =>
        expect(mocked.getSalesLinesReport).toHaveBeenLastCalledWith(
          kind,
          expect.objectContaining({ search: "agua", page: 1 }),
        ),
      );
      await user.click(screen.getByRole("button", { name: /exportar/i }));
      await waitFor(() =>
        expect(mocked.downloadSalesLinesReport).toHaveBeenCalledWith(
          kind,
          expect.objectContaining({ search: "agua" }),
        ),
      );

      await user.clear(campo);
      await waitFor(() =>
        expect(mocked.getSalesLinesReport.mock.lastCall?.[1]).not.toHaveProperty("search"),
      );
    });

    it("la Cantidad separa el número de la unidad con un espacio más ancho", async () => {
      await renderRuta(path);
      const fila = (await screen.findByText(nombre)).closest("tr") as HTMLElement;

      // En Plus Jakarta Sans a 14 px el espacio normal mide 2.4 px y «2 piezas»
      // se leía pegado: la celda abre el espacio entre palabras.
      const texto = within(fila).getByText(cantidad);
      expect(texto.tagName).toBe("SPAN");
      expect(texto).toHaveClass("[word-spacing:0.2em]");
    });

    it("sin `reports:read` no se entra", async () => {
      await renderRuta(path, ["pos:view"]);

      await waitFor(() => expect(screen.queryByText(nombre)).not.toBeInTheDocument());
      expect(mocked.getSalesLinesReport).not.toHaveBeenCalled();
    });
  });

  /**
   * Carlos (2026-12-23): la «Bolsa 1 Kg» vale un kilo, igual que la
   * presentación base, pero es un empaque. El reporte la nombra como el ticket.
   */
  it("«Ventas por producto» nombra la bolsa de 1 kg; lo de a granel dice solo sus kilos", async () => {
    const queso = (id: string, quantity: string, name: string, isBase: boolean) =>
      filaLinea({
        id,
        name: "Queso Oaxaca",
        quantity,
        baseUnit: "kg",
        presentation: { name, factor: "1", allowFractionalInput: isBase, isBase },
      });
    mocked.getSalesLinesReport.mockResolvedValue({
      rows: [queso("si1", "5", "Bolsa 1 Kg", false), queso("si2", "2.5", "Kilogramo", true)],
      totals: { tax: "0.00", total: "260.00" },
      total: 2,
      page: 1,
      pageSize: 20,
    });
    await renderRuta("/reports/sales-by-product");

    expect(await screen.findByText("5 Bolsa 1 Kg (5 kilogramos)")).toBeInTheDocument();
    expect(screen.getByText("2.500 kilogramos")).toBeInTheDocument();
  });

  /**
   * F10-RPT-02 — las dos pantallas aceptan `itemId`, `warehouseId`, `from` y
   * `to` en la URL: así llegan ya filtradas desde el aviso «creció» del panel
   * (Carlos, 2026-11-25) y desde los reportes por artículo.
   */
  describe("ventas de un solo artículo por la URL (F10-RPT-02)", () => {
    const AGUA = "3f2b9c1e-8d4a-4b6f-9a1c-2e7d5f0a1b3c";
    const CORTE = "6a0e7d2c-1b3f-4c5d-8e9f-0a1b2c3d4e5f";

    /** La respuesta del API con el artículo filtrado, como la manda con `itemId`. */
    const conArticulo = (item: { id: string; name: string } | null, rows = [filaLinea()]) =>
      mocked.getSalesLinesReport.mockResolvedValue({
        rows,
        totals: rows.length > 0 ? { tax: "17.93", total: "130.00" } : null,
        total: rows.length,
        page: 1,
        pageSize: 20,
        item,
      });

    const filtroDeArticulo = () => screen.queryByTestId("sales-lines-item-filter");

    it("aplica el artículo y las fechas de la URL, y dice qué artículo filtra", async () => {
      conArticulo({ id: AGUA, name: "Agua mineral" });
      await renderRuta(`/reports/sales-by-product?itemId=${AGUA}&from=2026-11-01&to=2026-11-25`);
      await screen.findAllByText("Agua mineral");

      expect(mocked.getSalesLinesReport.mock.calls[0]).toEqual([
        "product",
        expect.objectContaining({
          itemId: AGUA,
          from: "2026-11-01",
          to: "2026-11-25",
          page: 1,
        }),
      ]);
      // Las fechas de la URL ganan sobre el «hoy» con que abre siempre.
      expect(screen.getByLabelText(/desde/i)).toHaveValue("2026-11-01");
      expect(screen.getByLabelText(/hasta/i)).toHaveValue("2026-11-25");
      expect(filtroDeArticulo()).toHaveTextContent("Solo las ventas de Agua mineral");
      expect(screen.getByRole("button", { name: "Quitar filtro" })).toBeInTheDocument();
    });

    it("«Quitar filtro» vuelve a todos los productos, en la página 1 y con las mismas fechas", async () => {
      conArticulo({ id: AGUA, name: "Agua mineral" });
      await renderRuta(`/reports/sales-by-product?itemId=${AGUA}&from=2026-11-01&to=2026-11-25`);
      await screen.findAllByText("Agua mineral");
      const user = userEvent.setup();

      await user.click(screen.getByRole("button", { name: "Quitar filtro" }));

      await waitFor(() => {
        const ultima = mocked.getSalesLinesReport.mock.lastCall?.[1] ?? {};
        expect(ultima).not.toHaveProperty("itemId");
        expect(ultima).toMatchObject({ from: "2026-11-01", to: "2026-11-25", page: 1 });
      });
      expect(filtroDeArticulo()).not.toBeInTheDocument();
    });

    it("el Excel baja solo las ventas del artículo", async () => {
      conArticulo({ id: AGUA, name: "Agua mineral" });
      await renderRuta(`/reports/sales-by-product?itemId=${AGUA}`);
      await screen.findAllByText("Agua mineral");
      const user = userEvent.setup();

      await user.click(screen.getByRole("button", { name: /exportar/i }));

      await waitFor(() =>
        expect(mocked.downloadSalesLinesReport).toHaveBeenCalledWith(
          "product",
          expect.objectContaining({ itemId: AGUA }),
        ),
      );
      expect(mocked.downloadSalesLinesReport.mock.calls[0]?.[1]).not.toHaveProperty("page");
    });

    it("«Ventas por servicio» aplica el servicio y la sucursal de la URL", async () => {
      // Un id de verdad: la ruta descarta lo que no es uuid, como el API.
      const NORTE = "9b8c7d6e-5f4a-4b3c-8d2e-1f0a9b8c7d6e";
      vi.mocked(warehousesApi.listWarehouses).mockResolvedValue([
        buildWarehouse(),
        buildWarehouse({ id: NORTE, code: "ALM-002", name: "Norte" }),
      ]);
      conArticulo({ id: CORTE, name: "Corte de cabello" }, [
        filaLinea({ name: "Corte de cabello", baseUnit: null, presentation: null }),
      ]);
      await renderRuta(`/reports/sales-by-service?itemId=${CORTE}&warehouseId=${NORTE}`);
      await screen.findAllByText("Corte de cabello");

      expect(mocked.getSalesLinesReport.mock.calls[0]).toEqual([
        "service",
        expect.objectContaining({ itemId: CORTE, warehouseId: NORTE }),
      ]);
      await waitFor(() => expect(screen.getByLabelText(/sucursal/i)).toHaveValue(NORTE));
      expect(filtroDeArticulo()).toHaveTextContent("Solo las ventas de Corte de cabello");
    });

    it("sin ventas en esas fechas, o con un artículo que ya no existe, el filtro sigue a la vista", async () => {
      conArticulo({ id: AGUA, name: "Agua mineral" }, []);
      await renderRuta(`/reports/sales-by-product?itemId=${AGUA}&from=2020-01-01&to=2020-01-31`);
      await waitFor(() =>
        expect(filtroDeArticulo()).toHaveTextContent("Solo las ventas de Agua mineral"),
      );

      cleanup();
      conArticulo(null, []);
      await renderRuta(`/reports/sales-by-service?itemId=${CORTE}`);
      await waitFor(() =>
        expect(filtroDeArticulo()).toHaveTextContent("Solo las ventas de un servicio"),
      );
      expect(screen.getByRole("button", { name: "Quitar filtro" })).toBeInTheDocument();
    });

    it("lo inválido de la URL se descarta y la pantalla abre como siempre, en hoy", async () => {
      await renderRuta(
        "/reports/sales-by-product?itemId=no-es-un-id&warehouseId=tampoco&from=2026-13-45&to=ayer",
      );
      await screen.findByText("Agua mineral");

      const primera = mocked.getSalesLinesReport.mock.calls[0]?.[1] ?? {};
      expect(primera).toMatchObject({ from: hoyDelNegocio() });
      expect(primera).not.toHaveProperty("itemId");
      expect(primera).not.toHaveProperty("warehouseId");
      expect(primera).not.toHaveProperty("to");
      expect(filtroDeArticulo()).not.toBeInTheDocument();
    });

    it.each(["/reports/sales-by-product", "/reports/sales-by-service"])(
      "sin parámetros, %s abre como siempre: hoy, todas las sucursales y sin artículo",
      async (path) => {
        await renderRuta(path);
        await waitFor(() => expect(mocked.getSalesLinesReport).toHaveBeenCalled());

        const primera = mocked.getSalesLinesReport.mock.calls[0]?.[1] ?? {};
        expect(primera).toMatchObject({ from: hoyDelNegocio() });
        expect(primera).not.toHaveProperty("itemId");
        expect(primera).not.toHaveProperty("warehouseId");
        expect(filtroDeArticulo()).not.toBeInTheDocument();
      },
    );

    it("Ventas, que comparte los filtros, sigue sin tomar la sucursal ni el artículo de la URL", async () => {
      await renderRuta(`/reports/sales?warehouseId=${CORTE}&itemId=${AGUA}`);
      await screen.findByText("VTA-000001");

      const primera = mocked.getSalesReport.mock.calls[0]?.[0] ?? {};
      expect(primera).toMatchObject({ from: hoyDelNegocio() });
      expect(primera).not.toHaveProperty("warehouseId");
      expect(primera).not.toHaveProperty("itemId");
    });
  });

  describe("ventas por producto: los detalles de la línea", () => {
    it("el folio va solo, sin marca, y el código de barras no se pinta en pantalla", async () => {
      await renderRuta("/reports/sales-by-product");
      const libro = (await screen.findByText("Libro de cuentos")).closest("tr") as HTMLElement;

      const celdas = within(libro).getAllByRole("cell");
      // Segunda columna, el Folio: solo el texto, en una línea. Todas las
      // líneas son de ventas cobradas, así que no hay marca de anulada.
      expect(celdas[1]).toHaveTextContent(/^VTA-000002$/);
      expect(within(libro).getByText("VTA-000002")).toHaveClass("whitespace-nowrap");
      // Quinta columna, el Código interno; la sexta ya es el Producto: el código
      // de barras no se pinta en pantalla, solo en el Excel (Carlos, 2026-12-20).
      expect(celdas[4]).toHaveTextContent("LIBRO-001");
      expect(celdas[5]).toHaveTextContent("Libro de cuentos");
      const agua = screen.getByText("Agua mineral").closest("tr") as HTMLElement;
      expect(within(agua).queryByText("7501234567890")).not.toBeInTheDocument();
    });
  });

  /**
   * Carlos (2026-11-02): Ventas abre con lo de HOY, y «Limpiar fechas» sigue
   * mostrando todas las fechas.
   */
  describe("ventas por período abre en hoy", () => {
    it("«Desde» abre en hoy y la primera consulta lo lleva, sin «Hasta»", async () => {
      await renderRuta("/reports/sales");
      await screen.findByText("VTA-000001");

      expect(screen.getByLabelText(/desde/i)).toHaveValue(hoyDelNegocio());
      expect(screen.getByLabelText(/hasta/i)).toHaveValue("");
      const primera = mocked.getSalesReport.mock.calls[0]?.[0] ?? {};
      expect(primera).toMatchObject({ from: hoyDelNegocio() });
      expect(primera).not.toHaveProperty("to");
    });

    it("«Limpiar fechas» pide todas las fechas y no vuelve a hoy", async () => {
      await renderRuta("/reports/sales");
      await screen.findByText("VTA-000001");
      const user = userEvent.setup();

      await user.click(screen.getByRole("button", { name: "Limpiar fechas" }));

      await waitFor(() => {
        const ultima = mocked.getSalesReport.mock.lastCall?.[0] ?? {};
        expect(ultima).not.toHaveProperty("from");
        expect(ultima).not.toHaveProperty("to");
      });
      expect(screen.getByLabelText(/desde/i)).toHaveValue("");
    });
  });

  /**
   * F10-KPI-12 — «Ventas» con Descuento, Motivo y «Solo con descuento». Es la
   * pantalla a la que llevarán los contadores de descuentos y cancelaciones
   * del panel: dice cuáles, quién y por qué, y se puede llegar ya filtrada.
   */
  describe("ventas con descuento y motivo (F10-KPI-12)", () => {
    const conDescuentos = () =>
      mocked.getSalesReport.mockResolvedValue({
        rows: [
          filaVenta({ discount: "20.00", discountReason: "Cliente frecuente" }),
          filaVenta({
            id: "s2",
            folio: "VTA-000002",
            status: "canceled",
            discount: "5.00",
            discountReason: "Promoción",
            cancelReason: "Se equivocó de producto",
            canceledAt: "2026-08-24T18:00:00.000Z",
            canceledBy: { id: "u2", name: "Luis Cajero" },
          }),
          filaVenta({ id: "s3", folio: "VTA-000003", discount: "0.00", discountReason: null }),
        ],
        totals: [{ paymentMethod: "cash", total: "200.00" }],
        total: 3,
        page: 1,
        pageSize: 20,
        discountTotal: "20.00",
      });

    /** La celda de `folio` bajo el encabezado `columna`. */
    const celda = (folio: string, columna: string) => {
      const encabezados = screen.getAllByRole("columnheader").map((th) => th.textContent);
      const fila = screen.getByText(folio).closest("tr") as HTMLElement;
      return within(fila).getAllByRole("cell")[encabezados.indexOf(columna)];
    };

    it("Descuento y Motivo: el motivo del descuento en una cobrada y el de la cancelación en una cancelada", async () => {
      conDescuentos();
      await renderRuta("/reports/sales");
      await screen.findByText("VTA-000001");

      const encabezados = screen.getAllByRole("columnheader").map((th) => th.textContent);
      // El descuento al lado del total, que ya lo trae restado; el motivo al final.
      expect(encabezados.indexOf("Descuento")).toBe(encabezados.indexOf("Total") - 1);
      expect(encabezados.at(-1)).toBe("Motivo");
      expect(celda("VTA-000001", "Descuento")).toHaveTextContent("$20.00");
      expect(celda("VTA-000001", "Motivo")).toHaveTextContent("Cliente frecuente");
      expect(celda("VTA-000002", "Motivo")).toHaveTextContent("Se equivocó de producto");
      expect(celda("VTA-000002", "Motivo")).not.toHaveTextContent("Promoción");
      // Sin descuento, la celda queda vacía: así resaltan las que sí llevan.
      expect(celda("VTA-000003", "Descuento")).toHaveTextContent(/^$/);
      expect(celda("VTA-000003", "Motivo")).toHaveTextContent(/^$/);
    });

    it("el pie dice cuánto se fue en descuentos en el periodo", async () => {
      conDescuentos();
      await renderRuta("/reports/sales");

      const pie = await screen.findByTestId("sales-report-totals");
      const descuentos = within(pie).getByText("Descuentos").closest("div") as HTMLElement;
      expect(descuentos).toHaveTextContent("$20.00");
    });

    it("con un API anterior, sin los campos nuevos, la pantalla sigue como antes", async () => {
      await renderRuta("/reports/sales");
      await screen.findByText("VTA-000001");

      const pie = screen.getByTestId("sales-report-totals");
      expect(within(pie).queryByText("Descuentos")).not.toBeInTheDocument();
      expect(within(pie).getByText(/100\.00/)).toBeInTheDocument();
      expect(celda("VTA-000001", "Descuento")).toHaveTextContent(/^$/);
    });

    it("«Solo con descuento» viaja al API y al Excel; al quitarla, deja de viajar", async () => {
      await renderRuta("/reports/sales");
      await screen.findByText("VTA-000001");
      const user = userEvent.setup();

      await user.click(screen.getByRole("checkbox", { name: "Solo con descuento" }));
      await waitFor(() =>
        expect(mocked.getSalesReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ discounted: true, page: 1 }),
        ),
      );
      await user.click(screen.getByRole("button", { name: /exportar/i }));
      await waitFor(() =>
        expect(mocked.downloadSalesReport).toHaveBeenCalledWith(
          expect.objectContaining({ discounted: true }),
        ),
      );

      await user.click(screen.getByRole("checkbox", { name: "Solo con descuento" }));
      await waitFor(() =>
        expect(mocked.getSalesReport.mock.lastCall?.[0]).not.toHaveProperty("discounted"),
      );
    });

    it("llegar por URL aplica el estado, «Solo con descuento» y el rango", async () => {
      await renderRuta(
        "/reports/sales?status=canceled&discounted=true&from=2026-08-01&to=2026-08-31",
      );
      await screen.findByText("VTA-000001");

      expect(mocked.getSalesReport.mock.calls[0]?.[0]).toMatchObject({
        status: "canceled",
        discounted: true,
        from: "2026-08-01",
        to: "2026-08-31",
      });
      expect(screen.getByLabelText(/estado/i)).toHaveValue("canceled");
      expect(screen.getByRole("checkbox", { name: "Solo con descuento" })).toBeChecked();
      expect(screen.getByLabelText(/desde/i)).toHaveValue("2026-08-01");
      expect(screen.getByLabelText(/hasta/i)).toHaveValue("2026-08-31");
    });

    it("con solo «Hasta» en la URL, el rango es el de la URL: no asume hoy", async () => {
      await renderRuta("/reports/sales?to=2026-08-31");
      await screen.findByText("VTA-000001");

      const primera = mocked.getSalesReport.mock.calls[0]?.[0] ?? {};
      expect(primera).toMatchObject({ to: "2026-08-31" });
      expect(primera).not.toHaveProperty("from");
    });

    it("lo inválido de la URL se descarta y la pantalla abre como siempre", async () => {
      await renderRuta("/reports/sales?status=robada&discounted=quizas&from=2026-13-45&to=ayer");
      await screen.findByText("VTA-000001");

      const primera = mocked.getSalesReport.mock.calls[0]?.[0] ?? {};
      expect(primera).toMatchObject({ from: hoyDelNegocio() });
      expect(primera).not.toHaveProperty("status");
      expect(primera).not.toHaveProperty("discounted");
      expect(primera).not.toHaveProperty("to");
      expect(screen.getByRole("checkbox", { name: "Solo con descuento" })).not.toBeChecked();
    });

    it("ventas por producto no ofrece «Solo con descuento» ni lo manda", async () => {
      await renderRuta("/reports/sales-by-product?discounted=true");
      await screen.findByText("Agua mineral");

      expect(
        screen.queryByRole("checkbox", { name: "Solo con descuento" }),
      ).not.toBeInTheDocument();
      expect(mocked.getSalesLinesReport.mock.lastCall?.[1]).not.toHaveProperty("discounted");
    });
  });

  /**
   * F5-SHIFT-04 — los cierres de turno: lo que cada cajero registró al cerrar
   * («Efectivo contado en caja» y la nota) junto a lo que el sistema calculó.
   * La diferencia se pinta en color y «Ver» despliega las ventas del turno.
   */
  /**
   * F10-CHANNEL-10 — «Ventas» muestra el canal: la columna, el filtro y lo
   * cobrado por canal junto al pie de formas de pago. SOLO si el negocio tiene
   * canales; sin ellos, la pantalla es la de siempre. Los reportes de líneas
   * no filtran por canal (su API responde 400).
   */
  describe("ventas por canal (F10-CHANNEL-10)", () => {
    const UBER: posApi.SaleChannel = {
      id: "c-uber",
      name: "Uber Eats",
      kind: "delivery_app",
      defaultPaymentMethod: "transfer",
      isDefault: false,
      isActive: true,
      sortOrder: 10,
    };
    const conCanales = () => {
      vi.mocked(posApi.listSaleChannels).mockResolvedValue([UBER]);
      mocked.getSalesReport.mockResolvedValue({
        rows: [
          filaVenta({
            channel: { id: "c-uber", name: "Uber Eats", kind: "delivery_app" },
            channelRef: "4F2A",
          }),
          filaVenta({ id: "s2", folio: "VTA-000002", channel: null, channelRef: null }),
        ],
        totals: [{ paymentMethod: "cash", total: "200.00" }],
        total: 2,
        page: 1,
        pageSize: 20,
        channelTotals: [
          { channel: { id: "c-uber", name: "Uber Eats", kind: "delivery_app" }, total: "150.00" },
          { channel: null, total: "50.00" },
        ],
      });
    };

    it("sin canales, ni la columna, ni el filtro, ni el pie por canal", async () => {
      await renderRuta("/reports/sales");
      await screen.findByText("VTA-000001");
      await waitFor(() => expect(posApi.listSaleChannels).toHaveBeenCalled());

      expect(screen.queryByRole("columnheader", { name: "Canal" })).toBeNull();
      expect(screen.queryByLabelText("Canal")).toBeNull();
      expect(screen.queryByTestId("sales-report-channel-totals")).toBeNull();
      expect(mocked.getSalesReport.mock.lastCall?.[0]).not.toHaveProperty("channelId");
    });

    it("con canales, cada venta dice su canal y su número de pedido", async () => {
      conCanales();
      await renderRuta("/reports/sales");

      expect(await screen.findByRole("columnheader", { name: "Canal" })).toBeInTheDocument();
      const fila = screen.getByText("VTA-000001").closest("tr") as HTMLElement;
      expect(within(fila).getByText("Uber Eats · 4F2A")).toBeInTheDocument();
    });

    it("una venta sin canal dice «—» en su celda, como el historial (Carlos, 2026-11-28)", async () => {
      conCanales();
      await renderRuta("/reports/sales");

      await screen.findByRole("columnheader", { name: "Canal" });
      const columna = screen
        .getAllByRole("columnheader")
        .findIndex((th) => th.textContent?.trim().startsWith("Canal"));
      const sinCanal = screen.getByText("VTA-000002").closest("tr") as HTMLElement;
      expect(within(sinCanal).getAllByRole("cell")[columna]).toHaveTextContent(/^—$/);
    });

    it("el filtro «Canal» manda `channelId`", async () => {
      conCanales();
      await renderRuta("/reports/sales");
      const user = userEvent.setup();

      await user.selectOptions(await screen.findByLabelText("Canal"), "c-uber");

      await waitFor(() =>
        expect(mocked.getSalesReport.mock.lastCall?.[0]).toMatchObject({
          channelId: "c-uber",
          page: 1,
        }),
      );
      await user.selectOptions(screen.getByLabelText("Canal"), "none");
      await waitFor(() =>
        expect(mocked.getSalesReport.mock.lastCall?.[0]).toMatchObject({ channelId: "none" }),
      );
    });

    it("lo cobrado por canal se pinta junto al pie, con «Sin canal» al final", async () => {
      conCanales();
      await renderRuta("/reports/sales");

      const pie = await screen.findByTestId("sales-report-channel-totals");
      const montos = within(pie)
        .getAllByRole("definition")
        .map((dd) => dd.textContent);
      const nombres = within(pie)
        .getAllByRole("term")
        .map((dt) => dt.textContent);
      expect(nombres).toEqual(["Uber Eats", "Sin canal"]);
      expect(montos).toEqual(["$150.00", "$50.00"]);
    });

    it("«Ventas por producto» no ofrece el filtro de canal aunque el negocio tenga canales", async () => {
      conCanales();
      await renderRuta("/reports/sales-by-product");
      await waitFor(() => expect(mocked.getSalesLinesReport).toHaveBeenCalled());

      expect(screen.queryByLabelText("Canal")).toBeNull();
      expect(mocked.getSalesLinesReport.mock.lastCall?.[1]).not.toHaveProperty("channelId");
    });
  });

  describe("cierres de turno (F5-SHIFT-04)", () => {
    it("lista cada turno con su sucursal, quién cerró, lo contado, la diferencia y la nota", async () => {
      await renderRuta("/reports/shifts");

      expect(await screen.findByText("Faltaron diez pesos")).toBeInTheDocument();
      expect(screen.getByText("Luis Cajero")).toBeInTheDocument();
      // «Central» también es opción del selector de sucursal: se mira la celda.
      expect(screen.getByRole("cell", { name: "Central" })).toBeInTheDocument();
      expect(screen.getByText(/\$90\.00/)).toBeInTheDocument();
    });

    /**
     * Carlos (2026-11-19): «en la tabla puedes colocar la columna de Apertura
     * para que no haya necesidad de descargar el pdf». La apertura va antes
     * del cierre; un turno abierto todavía no tiene cierre.
     */
    it("la tabla dice cuándo abrió y cuándo cerró cada turno", async () => {
      await renderRuta("/reports/shifts");
      await screen.findByText("Faltaron diez pesos");

      const encabezados = screen.getAllByRole("columnheader").map((h) => h.textContent);
      expect(encabezados.slice(0, 3)).toEqual(["Folio", "Apertura", "Cierre"]);
      const fila = screen.getByText("Faltaron diez pesos").closest("tr") as HTMLElement;
      const celdas = within(fila).getAllByRole("cell");
      // 14:00 y 22:00 UTC son las 8:00 y las 16:00 en la Ciudad de México.
      expect(celdas[1]).toHaveTextContent(/8:00/);
      expect(celdas[2]).toHaveTextContent(/16:00/);
    });

    it("un turno abierto dice su apertura y deja el cierre en «—»", async () => {
      mocked.getShiftsReport.mockResolvedValue({
        rows: [turno({ closedAt: null, closedBy: null, closingNote: "En curso" })],
        total: 1,
        page: 1,
        pageSize: 20,
      });
      await renderRuta("/reports/shifts");

      const fila = (await screen.findByText("En curso")).closest("tr") as HTMLElement;
      const celdas = within(fila).getAllByRole("cell");
      expect(celdas[1]).toHaveTextContent(/8:00/);
      expect(celdas[2]).toHaveTextContent(/^—$/);
    });

    it("una diferencia negativa se marca como faltante; cuadrar se dice con palabras", async () => {
      mocked.getShiftsReport.mockResolvedValue({
        rows: [
          turno(),
          turno({ id: "cs2", declaredCash: "100.00", cashDifference: "0.00", closingNote: null }),
        ],
        total: 2,
        page: 1,
        pageSize: 20,
      });
      await renderRuta("/reports/shifts");

      const faltante = await screen.findByText(/-\$10\.00/);
      expect(faltante).toHaveClass("text-destructive");
      // En la celda: «Cuadró» también es opción del filtro «Diferencia» (F10-KPI-13).
      expect(screen.getByText("Cuadró", { selector: "td span" })).toBeInTheDocument();
    });

    /** F9-EXP-10 — los gastos que salieron del cajón, con signo, antes de lo calculado. */
    it("muestra los gastos en efectivo del turno con signo, y «—» cuando no hubo", async () => {
      mocked.getShiftsReport.mockResolvedValue({
        rows: [
          turno({
            cashExpenses: { total: "20.00", count: 1 },
            calculatedCash: "80.00",
            cashDifference: "10.00",
          }),
          turno({ id: "cs2" }),
        ],
        total: 2,
        page: 1,
        pageSize: 20,
      });
      await renderRuta("/reports/shifts");

      expect(
        await screen.findByRole("columnheader", { name: "Gastos en efectivo" }),
      ).toBeInTheDocument();
      // El signo no se separa del importe al angostarse la tabla: un «−» solo
      // en un renglón se confunde con el «—» de la celda vacía.
      expect(screen.getByText("−$20.00")).toHaveClass("whitespace-nowrap");
      expect(screen.getAllByText("—").length).toBeGreaterThan(0);
    });

    /**
     * F10-MANFIX-10 — el fondo con que abrió cada turno, antes de los gastos
     * y de lo calculado, que ya lo suma. Sin fondo, «—», como los gastos.
     */
    it("muestra el fondo inicial de cada turno antes de los gastos, y «—» sin fondo", async () => {
      mocked.getShiftsReport.mockResolvedValue({
        rows: [
          turno({ openingCash: "500.00", calculatedCash: "600.00", cashDifference: "-510.00" }),
          turno({ id: "cs2" }),
        ],
        total: 2,
        page: 1,
        pageSize: 20,
      });
      await renderRuta("/reports/shifts");

      const encabezado = await screen.findByRole("columnheader", { name: "Fondo inicial" });
      const encabezados = screen.getAllByRole("columnheader").map((th) => th.textContent);
      expect(encabezados.indexOf("Fondo inicial")).toBe(
        encabezados.indexOf("Gastos en efectivo") - 1,
      );
      expect(encabezado).toBeInTheDocument();
      const filas = screen.getAllByRole("row").slice(1);
      const columna = encabezados.indexOf("Fondo inicial");
      expect(within(filas[0] as HTMLElement).getAllByRole("cell")[columna]).toHaveTextContent(
        "$500.00",
      );
      expect(within(filas[1] as HTMLElement).getAllByRole("cell")[columna]).toHaveTextContent("—");
    });

    it("abre con el día actual del negocio y solo los cerrados", async () => {
      await renderRuta("/reports/shifts");
      await screen.findByText("Faltaron diez pesos");

      expect(mocked.getShiftsReport).toHaveBeenLastCalledWith(
        expect.objectContaining({
          status: "closed",
          from: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
          to: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        }),
      );
    });

    it("sin cierres con los filtros, avisa que un turno abierto está en «Abiertos» y el botón los muestra", async () => {
      mocked.getShiftsReport.mockResolvedValue({ rows: [], total: 0, page: 1, pageSize: 20 });
      await renderRuta("/reports/shifts");
      const user = userEvent.setup();

      expect(
        await screen.findByText(
          "No hay cierres con estos filtros. Si un turno sigue abierto, míralo en «Abiertos».",
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText("No hay datos que mostrar con estos filtros.")).toBeNull();

      await user.click(screen.getByRole("button", { name: "Ver turnos abiertos" }));

      await waitFor(() =>
        expect(mocked.getShiftsReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ status: "open" }),
        ),
      );
      expect(screen.getByLabelText(/turnos/i)).toHaveValue("open");
    });

    it("con «Abiertos» y nada que mostrar, dice el aviso de siempre y no ofrece el botón", async () => {
      mocked.getShiftsReport.mockResolvedValue({ rows: [], total: 0, page: 1, pageSize: 20 });
      await renderRuta("/reports/shifts");
      const user = userEvent.setup();

      await user.selectOptions(await screen.findByLabelText(/turnos/i), "open");

      expect(
        await screen.findByText("No hay datos que mostrar con estos filtros."),
      ).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Ver turnos abiertos" })).toBeNull();
    });

    it("el empleado y el estado viajan al API", async () => {
      await renderRuta("/reports/shifts", ["reports:read", "users:read"]);
      await screen.findByText("Faltaron diez pesos");
      const user = userEvent.setup();

      await user.selectOptions(await screen.findByLabelText(/empleado/i), "u2");
      await waitFor(() =>
        expect(mocked.getShiftsReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ userId: "u2" }),
        ),
      );

      await user.selectOptions(screen.getByLabelText(/turnos/i), "open");
      await waitFor(() =>
        expect(mocked.getShiftsReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ status: "open" }),
        ),
      );
    });

    it("sin `users:read` no se ofrece filtrar por empleado ni se pide la lista", async () => {
      await renderRuta("/reports/shifts");
      await screen.findByText("Faltaron diez pesos");

      expect(screen.queryByLabelText(/empleado/i)).not.toBeInTheDocument();
      expect(rbacApi.listUsers).not.toHaveBeenCalled();
    });

    it("«Ver» despliega las ventas del turno debajo", async () => {
      await renderRuta("/reports/shifts");
      await screen.findByText("Faltaron diez pesos");
      const user = userEvent.setup();

      await user.click(screen.getByRole("button", { name: /ver turno/i }));

      const detalle = await screen.findByTestId("shift-detail");
      expect(await within(detalle).findByText("VTA-000001")).toBeInTheDocument();
      expect(mocked.getShiftDetail).toHaveBeenCalledWith("cs1");
    });

    /**
     * Carlos (2026-11-16): «un folio de cierre de turno para encontrarlo más
     * fácilmente en los reportes», y al lado de «Ver» el PDF del cierre.
     */
    it("cada turno lleva su folio, y «PDF» baja el cierre de ese turno", async () => {
      await renderRuta("/reports/shifts");
      expect(await screen.findByRole("cell", { name: "TUR-000007" })).toBeInTheDocument();
      const user = userEvent.setup();

      await user.click(screen.getByRole("button", { name: /PDF del turno TUR-000007/ }));

      await waitFor(() =>
        expect(mocked.downloadShiftPdf).toHaveBeenCalledWith("cs1", "TUR-000007"),
      );
    });

    it("buscar por folio busca en todas las fechas y turnos", async () => {
      await renderRuta("/reports/shifts");
      await screen.findByText("Faltaron diez pesos");
      const user = userEvent.setup();

      await user.type(screen.getByLabelText(/buscar folio/i), "TUR-000042");

      await waitFor(() =>
        expect(mocked.getShiftsReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ search: "TUR-000042" }),
        ),
      );
      const enviado = mocked.getShiftsReport.mock.lastCall?.[0] ?? {};
      expect(enviado).not.toHaveProperty("from");
      expect(enviado).not.toHaveProperty("to");
      expect(enviado).not.toHaveProperty("status");
    });

    it("exportar usa los filtros vigentes, pero NO la paginación", async () => {
      await renderRuta("/reports/shifts");
      await screen.findByText("Faltaron diez pesos");
      const user = userEvent.setup();

      await user.click(screen.getByRole("button", { name: /exportar/i }));

      await waitFor(() =>
        expect(mocked.downloadShiftsReport).toHaveBeenCalledWith(
          expect.objectContaining({ status: "closed" }),
        ),
      );
      const enviado = mocked.downloadShiftsReport.mock.calls[0]?.[0] ?? {};
      expect(enviado).not.toHaveProperty("page");
      expect(enviado).not.toHaveProperty("pageSize");
    });

    it("sin `reports:read` no se entra", async () => {
      await renderRuta("/reports/shifts", ["pos:view"]);

      await waitFor(() =>
        expect(screen.queryByText("Faltaron diez pesos")).not.toBeInTheDocument(),
      );
    });
  });

  /**
   * F10-CASHMOV-07 — «Cierres de turno» dice el efectivo que entró y salió
   * del cajón sin una venta. Es la pantalla a la que lleva el contador de
   * faltantes de «Control»: el dueño tiene que ver quién sacó qué, cuándo y
   * por qué, y sobre todo si un retiro pasó sin código. Con un API anterior,
   * que no manda `cashIn`, `cashOut` ni `movements`, todo se ve como antes.
   */
  describe("cierres de turno con entradas y retiros (F10-CASHMOV-07)", () => {
    /** Un movimiento como lo manda el API (contrato L5 de F10-CASHMOV). */
    const movimiento = (
      overrides: Partial<NonNullable<reportsApi.ShiftDetail["movements"]>[number]> = {},
    ): NonNullable<reportsApi.ShiftDetail["movements"]>[number] => ({
      id: "m1",
      type: "out",
      reason: "safe",
      amount: "500.00",
      note: null,
      authorized: true,
      status: "active",
      createdAt: "2026-09-06T17:30:00.000Z",
      createdBy: { id: "u2", name: "Luis Cajero" },
      canceledAt: null,
      canceledBy: null,
      cancelReason: null,
      ...overrides,
    });

    /** Las celdas de una columna, por su encabezado, en las filas de la tabla principal. */
    const columna = (encabezado: string) => {
      const encabezados = screen.getAllByRole("columnheader").map((th) => th.textContent);
      const indice = encabezados.indexOf(encabezado);
      return screen
        .getAllByRole("row")
        .slice(1)
        .map((fila) => within(fila).getAllByRole("cell")[indice] as HTMLElement);
    };

    it("la tabla gana «Entradas» y «Retiros» junto a los gastos, antes de lo calculado", async () => {
      mocked.getShiftsReport.mockResolvedValue({
        rows: [
          turno({ cashIn: "200.00", cashOut: "500.00", calculatedCash: "-200.00" }),
          turno({ id: "cs2", folio: "TUR-000008", cashIn: "0", cashOut: "0" }),
        ],
        total: 2,
        page: 1,
        pageSize: 20,
      });
      await renderRuta("/reports/shifts");
      await screen.findByRole("cell", { name: "TUR-000008" });

      const encabezados = screen.getAllByRole("columnheader").map((th) => th.textContent);
      const gastos = encabezados.indexOf("Gastos en efectivo");
      expect(encabezados.slice(gastos - 1, gastos + 4)).toEqual([
        "Fondo inicial",
        "Gastos en efectivo",
        "Entradas",
        "Retiros",
        "Calculado",
      ]);
      const [entradaConMovimiento, entradaSinMovimiento] = columna("Entradas");
      const [retiroConMovimiento, retiroSinMovimiento] = columna("Retiros");
      // Con signo, como los gastos; en cero, «—», como el fondo y los gastos.
      expect(entradaConMovimiento).toHaveTextContent(/^\+\$200\.00$/);
      expect(retiroConMovimiento).toHaveTextContent(/^−\$500\.00$/);
      expect(entradaSinMovimiento).toHaveTextContent(/^—$/);
      expect(retiroSinMovimiento).toHaveTextContent(/^—$/);
      // Dinero a la derecha, con cifras que no bailan.
      expect(retiroConMovimiento).toHaveClass("text-right", "tabular-nums");
      // El signo va pegado a su importe: a 1280 px el «−» se iba solo a un
      // renglón y parecía el «—» de una celda vacía.
      expect(within(entradaConMovimiento as HTMLElement).getByText("+$200.00")).toHaveClass(
        "whitespace-nowrap",
      );
      expect(within(retiroConMovimiento as HTMLElement).getByText("−$500.00")).toHaveClass(
        "whitespace-nowrap",
      );
    });

    it("con un API anterior, sin los dos campos, dicen «—» y lo demás queda como hoy", async () => {
      await renderRuta("/reports/shifts");
      await screen.findByText("Faltaron diez pesos");

      expect(columna("Entradas")[0]).toHaveTextContent(/^—$/);
      expect(columna("Retiros")[0]).toHaveTextContent(/^—$/);
      expect(columna("Calculado")[0]).toHaveTextContent("$100.00");
      expect(columna("Contado")[0]).toHaveTextContent("$90.00");
      expect(columna("Diferencia")[0]).toHaveTextContent("-$10.00");
    });

    it("el detalle lista los movimientos: hora, tipo, motivo, importe, nota y quién", async () => {
      mocked.getShiftDetail.mockResolvedValue({
        ...turno({ cashIn: "200.00", cashOut: "500.00" }),
        sales: [],
        movements: [
          // Una entrada nunca pide código: aunque diga `authorized: false`, no se marca.
          movimiento({
            id: "m1",
            type: "in",
            reason: "change_fund",
            amount: "200.00",
            authorized: false,
            createdAt: "2026-09-06T16:05:00.000Z",
          }),
          movimiento({ id: "m2", authorized: false, note: "Bolsa 14" }),
          movimiento({
            id: "m3",
            reason: "bank_deposit",
            amount: "300.00",
            status: "canceled",
            canceledAt: "2026-09-06T18:00:00.000Z",
            canceledBy: { id: "u1", name: "Ana Pérez" },
            cancelReason: "Se registró dos veces",
          }),
        ],
      });
      await renderRuta("/reports/shifts");
      await screen.findByText("Faltaron diez pesos");
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: /ver turno/i }));

      const detalle = await screen.findByTestId("shift-detail");
      // Sin ventas lo sigue diciendo, y los movimientos van igual.
      expect(await within(detalle).findByText("Este turno no tuvo ventas.")).toBeInTheDocument();
      const tabla = within(detalle).getByRole("table", { name: "Entradas y retiros de efectivo" });
      expect(
        within(tabla)
          .getAllByRole("columnheader")
          .map((th) => th.textContent),
      ).toEqual(["Hora", "Tipo", "Motivo", "Nota", "Registró", "Importe"]);
      const [entrada, retiro, anulado] = within(tabla).getAllByRole("row").slice(1) as [
        HTMLElement,
        HTMLElement,
        HTMLElement,
      ];

      // 16:05 UTC son las 10:05 en la Ciudad de México.
      expect(entrada).toHaveTextContent("10:05");
      expect(entrada).toHaveTextContent("Entrada");
      expect(entrada).toHaveTextContent("Fondo para cambio");
      expect(entrada).toHaveTextContent("+$200.00");
      expect(entrada).toHaveTextContent("Luis Cajero");
      expect(entrada).not.toHaveTextContent("Sin código");

      expect(retiro).toHaveTextContent("Retiro");
      expect(retiro).toHaveTextContent("A la caja fuerte");
      expect(retiro).toHaveTextContent("Bolsa 14");
      expect(retiro).toHaveTextContent("−$500.00");
      expect(within(retiro).getByText("Sin código")).toBeInTheDocument();

      // El anulado: tachado, con quién lo anuló y por qué, que sí se lee.
      expect(within(anulado).getByText("−$300.00")).toHaveClass("line-through");
      expect(within(anulado).getByText("Depósito al banco")).toHaveClass("line-through");
      expect(anulado).toHaveTextContent("Anulado");
      const motivo = within(anulado).getByText("Anuló Ana Pérez: Se registró dos veces");
      expect(motivo).not.toHaveClass("line-through");
      expect(within(anulado).queryByText("Sin código")).not.toBeInTheDocument();
    });

    it("una entrada del catálogo dice su categoría en lugar de «Otro» (F10-CASHREASON-07)", async () => {
      mocked.getShiftDetail.mockResolvedValue({
        ...turno({ cashIn: "200.00", cashOut: "0" }),
        sales: [],
        movements: [
          movimiento({
            type: "in",
            reason: "other",
            amount: "200.00",
            category: { id: "k3", name: "Abono de un cliente" },
          }),
        ],
      });
      await renderRuta("/reports/shifts");
      await screen.findByText("Faltaron diez pesos");
      await userEvent.setup().click(screen.getByRole("button", { name: /ver turno/i }));

      const detalle = await screen.findByTestId("shift-detail");
      const tabla = await within(detalle).findByRole("table", {
        name: "Entradas y retiros de efectivo",
      });
      const [entrada] = within(tabla).getAllByRole("row").slice(1) as [HTMLElement];
      expect(entrada).toHaveTextContent("Abono de un cliente");
      expect(entrada).not.toHaveTextContent("Otro");
    });

    it("una entrada de la caja fuerte dice «De la caja fuerte»; un retiro, «A la caja fuerte» (F10-CASHREASON-09)", async () => {
      mocked.getShiftDetail.mockResolvedValue({
        ...turno({ cashIn: "1000.00", cashOut: "500.00" }),
        sales: [],
        movements: [
          movimiento({ id: "m1", type: "in", reason: "safe", amount: "1000.00" }),
          movimiento({ id: "m2", type: "in", reason: "owner", amount: "300.00" }),
          movimiento({ id: "m3" }),
        ],
      });
      await renderRuta("/reports/shifts");
      await screen.findByText("Faltaron diez pesos");
      await userEvent.setup().click(screen.getByRole("button", { name: /ver turno/i }));

      const detalle = await screen.findByTestId("shift-detail");
      const tabla = await within(detalle).findByRole("table", {
        name: "Entradas y retiros de efectivo",
      });
      const [deLaCaja, aportacion, aLaCaja] = within(tabla).getAllByRole("row").slice(1);
      expect(deLaCaja).toHaveTextContent("De la caja fuerte");
      expect(aportacion).toHaveTextContent("Aportación del dueño");
      expect(aLaCaja).toHaveTextContent("A la caja fuerte");
    });

    // 2026-12-17: una venta cancelada DESPUÉS del cierre sigue en los totales
    // del turno, así que no se tacha y lo dice; una cancelada antes, sí se
    // tacha. Su efectivo salió del turno abierto como «Devolución de venta».
    it("una venta cancelada después del cierre no se tacha y lo dice; su devolución dice «Devolución de venta»", async () => {
      mocked.getShiftDetail.mockResolvedValue({
        ...turno(),
        sales: [
          {
            id: "s1",
            folio: "VTA-000001",
            createdAt: "2026-09-06T15:00:00.000Z",
            seller: { id: "u2", name: "Luis Cajero" },
            paymentMethod: "cash",
            status: "canceled",
            total: "100.00",
            canceledAfterClose: true,
          },
          {
            id: "s2",
            folio: "VTA-000002",
            createdAt: "2026-09-06T15:30:00.000Z",
            seller: { id: "u2", name: "Luis Cajero" },
            paymentMethod: "cash",
            status: "canceled",
            total: "50.00",
            canceledAfterClose: false,
          },
        ],
        movements: [
          movimiento({
            id: "m1",
            reason: "sale_refund",
            amount: "14.00",
            note: "VTA-000483",
            authorized: false,
          }),
        ],
      });

      const detalle = await abrirDetalle();

      const despues = within(detalle).getByText("VTA-000001").closest("tr");
      expect(despues).not.toHaveClass("line-through");
      expect(despues).toHaveTextContent("Cancelada después del cierre");
      const antes = within(detalle).getByText("VTA-000002").closest("tr");
      expect(antes).toHaveClass("line-through");
      expect(antes).not.toHaveTextContent("Cancelada después del cierre");
      const tabla = within(detalle).getByRole("table", { name: "Entradas y retiros de efectivo" });
      const [devolucion] = within(tabla).getAllByRole("row").slice(1);
      expect(devolucion).toHaveTextContent("Devolución de venta");
      expect(devolucion).toHaveTextContent("VTA-000483");
      // No la eligió el cajero: viene de una cancelación, que pide su permiso.
      expect(devolucion).not.toHaveTextContent("Sin código");
    });

    /** Abre el detalle del único turno de la lista y lo devuelve ya cargado. */
    async function abrirDetalle() {
      await renderRuta("/reports/shifts");
      await screen.findByText("Faltaron diez pesos");
      await userEvent.setup().click(screen.getByRole("button", { name: /ver turno/i }));
      const detalle = await screen.findByTestId("shift-detail");
      await within(detalle).findByText("VTA-000001");
      return detalle;
    }

    it("con un API anterior, sin `movements`, el detalle solo trae las ventas, como hoy", async () => {
      const detalle = await abrirDetalle();

      expect(within(detalle).getAllByRole("table")).toHaveLength(1);
      expect(within(detalle).queryByText("Entradas y retiros de efectivo")).not.toBeInTheDocument();
    });

    it("un turno sin movimientos tampoco agrega nada al detalle", async () => {
      mocked.getShiftDetail.mockResolvedValue({
        ...turno({ cashIn: "0", cashOut: "0" }),
        sales: [
          {
            id: "s1",
            folio: "VTA-000001",
            createdAt: "2026-09-06T15:00:00.000Z",
            seller: { id: "u2", name: "Luis Cajero" },
            paymentMethod: "cash",
            status: "completed",
            total: "100.00",
          },
        ],
        movements: [],
      });
      const detalle = await abrirDetalle();

      expect(within(detalle).getAllByRole("table")).toHaveLength(1);
      expect(within(detalle).queryByText("Entradas y retiros de efectivo")).not.toBeInTheDocument();
    });
  });

  /**
   * F10-KPI-13 — «Cierres de turno» filtra por diferencia y la totaliza: los
   * turnos con faltante se encuentran sin recorrer la lista, y el pie dice
   * cuánto faltó y cuánto sobró, cada uno por su lado.
   */
  describe("cierres de turno por diferencia (F10-KPI-13)", () => {
    it("«Diferencia» viaja al API y al Excel; «Todas» la quita", async () => {
      await renderRuta("/reports/shifts");
      await screen.findByText("Faltaron diez pesos");
      const user = userEvent.setup();
      const selector = screen.getByLabelText("Diferencia");

      expect(
        within(selector)
          .getAllByRole("option")
          .map((o) => o.textContent),
      ).toEqual(["Todas", "Con faltante", "Con sobrante", "Cuadró"]);
      await user.selectOptions(selector, "shortage");
      await waitFor(() =>
        expect(mocked.getShiftsReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ status: "closed", difference: "shortage", page: 1 }),
        ),
      );
      await user.click(screen.getByRole("button", { name: /exportar/i }));
      await waitFor(() =>
        expect(mocked.downloadShiftsReport).toHaveBeenCalledWith(
          expect.objectContaining({ difference: "shortage" }),
        ),
      );

      await user.selectOptions(selector, "");
      await waitFor(() =>
        expect(mocked.getShiftsReport.mock.lastCall?.[0]).not.toHaveProperty("difference"),
      );
    });

    it("el pie dice cuánto faltó y cuánto sobró, por separado", async () => {
      mocked.getShiftsReport.mockResolvedValue({
        rows: [turno()],
        total: 1,
        page: 1,
        pageSize: 20,
        differenceTotals: { shortage: "10.00", overage: "5.50" },
      });
      await renderRuta("/reports/shifts");

      expect(await screen.findByTestId("shifts-report-totals")).toHaveTextContent(
        "Faltó $10.00 · Sobró $5.50",
      );
    });

    it("con un API anterior, sin el pie de diferencias, la pantalla sigue como antes", async () => {
      await renderRuta("/reports/shifts");
      await screen.findByText("Faltaron diez pesos");

      expect(screen.queryByTestId("shifts-report-totals")).not.toBeInTheDocument();
    });

    it("con «Abiertos» la diferencia no aplica: el selector se apaga, no viaja y no hay pie", async () => {
      mocked.getShiftsReport.mockResolvedValue({
        rows: [turno()],
        total: 1,
        page: 1,
        pageSize: 20,
        differenceTotals: { shortage: "10.00", overage: "0.00" },
      });
      await renderRuta("/reports/shifts?difference=shortage");
      await screen.findByText("Faltaron diez pesos");
      expect(screen.getByTestId("shifts-report-totals")).toBeInTheDocument();
      const user = userEvent.setup();

      await user.selectOptions(screen.getByLabelText(/turnos/i), "open");

      await waitFor(() =>
        expect(mocked.getShiftsReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ status: "open" }),
        ),
      );
      expect(mocked.getShiftsReport.mock.lastCall?.[0]).not.toHaveProperty("difference");
      expect(screen.getByLabelText("Diferencia")).toBeDisabled();
      // Un turno abierto no tiene arqueo: no hay faltantes ni sobrantes que sumar.
      expect(screen.queryByTestId("shifts-report-totals")).not.toBeInTheDocument();
    });

    it("llegar por URL aplica la diferencia y el rango", async () => {
      await renderRuta("/reports/shifts?difference=shortage&from=2026-09-01&to=2026-09-30");
      await screen.findByText("Faltaron diez pesos");

      expect(mocked.getShiftsReport.mock.calls[0]?.[0]).toMatchObject({
        status: "closed",
        difference: "shortage",
        from: "2026-09-01",
        to: "2026-09-30",
      });
      expect(screen.getByLabelText("Diferencia")).toHaveValue("shortage");
      expect(screen.getByLabelText(/desde/i)).toHaveValue("2026-09-01");
    });

    it("lo inválido de la URL se descarta y la pantalla abre como siempre", async () => {
      await renderRuta("/reports/shifts?difference=mucha&from=ayer&to=2026-02-30");
      await screen.findByText("Faltaron diez pesos");

      const primera = mocked.getShiftsReport.mock.calls[0]?.[0] ?? {};
      expect(primera).toMatchObject({
        status: "closed",
        from: hoyDelNegocio(),
        to: hoyDelNegocio(),
      });
      expect(primera).not.toHaveProperty("difference");
      expect(screen.getByLabelText("Diferencia")).toHaveValue("");
    });
  });

  /**
   * F4-TAX-21 — los impuestos cobrados: un renglón por componente y tasa, con
   * el pie que el contador necesita (bruto, neto, impuesto). Abre con el mes
   * en curso del negocio: es lo que se declara.
   */
  describe("impuestos cobrados (F4-TAX-21)", () => {
    it("lista un renglón por componente y tasa, y el pie con bruto, neto e impuesto", async () => {
      await renderRuta("/reports/taxes");

      expect(await screen.findByRole("cell", { name: "GST 5%" })).toBeInTheDocument();
      expect(screen.getByRole("cell", { name: "PST 7%" })).toBeInTheDocument();
      expect(screen.getByRole("cell", { name: "$10.00" })).toBeInTheDocument();
      expect(screen.getAllByRole("cell", { name: "$200.00" })).toHaveLength(2);
      const pie = screen.getByTestId("tax-report-totals");
      expect(pie).toHaveTextContent("$224.00");
      expect(pie).toHaveTextContent("$200.00");
      expect(pie).toHaveTextContent("$24.00");
    });

    it("abre con el mes en curso del negocio y exporta con los filtros puestos", async () => {
      const user = userEvent.setup();
      await renderRuta("/reports/taxes");
      await screen.findByRole("cell", { name: "GST 5%" });

      expect(mocked.getTaxReport).toHaveBeenLastCalledWith(
        expect.objectContaining({
          from: expect.stringMatching(/^\d{4}-\d{2}-01$/),
          to: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        }),
      );

      await user.click(screen.getByRole("button", { name: "Exportar Excel" }));
      await waitFor(() =>
        expect(mocked.downloadTaxReport).toHaveBeenCalledWith(
          expect.objectContaining({ from: expect.stringMatching(/^\d{4}-\d{2}-01$/) }),
        ),
      );
    });

    it("sin `reports:read` no se entra", async () => {
      await renderRuta("/reports/taxes", ["pos:view"]);

      await waitFor(() => expect(screen.queryByTestId("tax-report")).not.toBeInTheDocument());
    });
  });

  /**
   * F10-MANFIX-02 (decidido por Carlos el 2026-09-24) — el bug real: el
   * `WarehouseSelect` se auto-elegía la sucursal ASIGNADA del usuario
   * (F3-HOME-04) y el reporte mandaba ese `warehouseId`, así que una dueña
   * con Centro asignada nunca veía el negocio completo. El API sin
   * `warehouseId` ya junta el alcance (`scope.warehouseIds`), así que
   * alcanza con que el WEB deje de mandarlo por default.
   */
  describe("F10-MANFIX-02 — los cuatro reportes abren en Todas las sucursales", () => {
    const casos = [
      {
        path: "/reports/stock",
        mockFn: mocked.getStockReport,
        esperar: () => screen.findByText("Café"),
      },
      {
        path: "/reports/sales",
        mockFn: mocked.getSalesReport,
        esperar: () => screen.findByText("VTA-000001"),
      },
      {
        path: "/reports/shifts",
        mockFn: mocked.getShiftsReport,
        esperar: () => screen.findByText("Faltaron diez pesos"),
      },
      {
        path: "/reports/taxes",
        mockFn: mocked.getTaxReport,
        esperar: () => screen.findByRole("cell", { name: "GST 5%" }),
      },
    ] as const;

    it.each(casos)("$path abre sin mandar warehouseId (dueña, alcance completo)", async (caso) => {
      await renderRuta(caso.path);
      await caso.esperar();

      const enviado = caso.mockFn.mock.calls[0]?.[0] ?? {};
      expect(enviado).not.toHaveProperty("warehouseId");
      expect(screen.getByLabelText(/sucursal/i)).toHaveValue("");
    });

    it.each(casos)(
      "$path: un usuario limitado a UNA sucursal asignada tampoco la auto-selecciona",
      async (caso) => {
        // Alcance de una sola sucursal —lo que trae `scoped: true`— Y esa
        // misma sucursal como asignada (F3-HOME-04): el caso exacto del bug.
        vi.mocked(warehousesApi.listWarehouses).mockImplementation(async (options = {}) =>
          options.scoped
            ? [buildWarehouse()]
            : [buildWarehouse(), buildWarehouse({ id: "w2", code: "ALM-002", name: "Norte" })],
        );

        await renderRuta(caso.path, ["reports:read"], { defaultWarehouseId: "w1" });
        await caso.esperar();

        const enviado = caso.mockFn.mock.calls[0]?.[0] ?? {};
        expect(enviado).not.toHaveProperty("warehouseId");
        expect(screen.getByLabelText(/sucursal/i)).toHaveValue("");
      },
    );
  });

  /**
   * Carlos (2026-11-02): «agrega un link para regresar a la pantalla donde
   * están todos los reportes». Desde F10-TRAIL va en la barra de arriba, y ya
   * no hay un botón junto al título (Carlos, 2026-12-25).
   */
  describe("cada reporte regresa a Reportes", () => {
    it.each([
      { path: "/reports/stock", titulo: "Stock por sucursal" },
      { path: "/reports/sales", titulo: "Ventas" },
      { path: "/reports/sales-by-product", titulo: "Ventas por producto" },
      { path: "/reports/sales-by-service", titulo: "Ventas por servicio" },
      { path: "/reports/shifts", titulo: "Cierres de turno" },
      { path: "/reports/taxes", titulo: "Impuestos cobrados" },
    ])("$titulo cuelga de Reportes en la barra, sin botón de volver", async ({ path, titulo }) => {
      await renderRuta(path);

      await screen.findByRole("heading", { level: 1, name: titulo });
      expect(await findTrail(titulo)).toEqual({
        parents: [["Reportes", "/reports"]],
        current: titulo,
      });
      expect(screen.queryByRole("link", { name: /volver/i })).not.toBeInTheDocument();
    });
  });

  /**
   * El hub deja de descargar y pasa a enlazar: las pantallas ya existen.
   * Es la otra mitad del cambio — si las tarjetas siguieran descargando,
   * estas pantallas serían inalcanzables desde Reportes.
   */
  describe("el hub ahora enlaza a las pantallas", () => {
    it("stock y ventas son enlaces", async () => {
      await renderRuta("/reports");

      expect(await screen.findByRole("link", { name: /stock por sucursal/i })).toHaveAttribute(
        "href",
        "/reports/stock",
      );
      expect(screen.getByRole("link", { name: /^ventas$/i })).toHaveAttribute(
        "href",
        "/reports/sales",
      );
    });
  });

  /**
   * F10-SPLITPAY — una venta pagada con varios métodos se rotula «Varios
   * métodos» en el reporte de ventas y en el detalle del turno.
   */
  describe("ventas con varios métodos (F10-SPLITPAY)", () => {
    const pagosMixtos = [
      { method: "cash", amount: "300" },
      { method: "card", amount: "200" },
    ] as const;

    it("el reporte de ventas dice «Varios métodos» en la columna del método", async () => {
      mocked.getSalesReport.mockResolvedValue({
        rows: [filaVenta({ paymentMethod: null, total: "500.00", payments: [...pagosMixtos] })],
        totals: [
          { paymentMethod: "cash", total: "300.00" },
          { paymentMethod: "card", total: "200.00" },
        ],
        total: 1,
        page: 1,
        pageSize: 20,
      });
      await renderRuta("/reports/sales");

      const fila = (await screen.findByText("VTA-000001")).closest("tr") as HTMLElement;
      expect(fila).toHaveTextContent("Varios métodos");
    });

    it("el detalle del turno dice «Varios métodos» en la venta", async () => {
      mocked.getShiftDetail.mockResolvedValue({
        ...turno(),
        sales: [
          {
            id: "s1",
            folio: "VTA-000001",
            createdAt: "2026-09-06T15:00:00.000Z",
            seller: { id: "u2", name: "Luis Cajero" },
            paymentMethod: null,
            status: "completed",
            total: "500.00",
            payments: [...pagosMixtos],
          },
        ],
      });
      await renderRuta("/reports/shifts");
      await screen.findByText("Faltaron diez pesos");
      await userEvent.setup().click(screen.getByRole("button", { name: /ver turno/i }));
      const detalle = await screen.findByTestId("shift-detail");

      const fila = (await within(detalle).findByText("VTA-000001")).closest("tr") as HTMLElement;
      expect(fila).toHaveTextContent("Varios métodos");
    });
  });
});
