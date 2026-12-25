import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { buildAuthUser } from "@/test/auth-fixture";
import { giveSeveralBranches } from "@/test/branches";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { findTrail } from "@/test/trail";
import { buildWarehouse } from "@/test/warehouse-fixture";
import { createI18n } from "../i18n";
import * as inventoryApi from "../lib/inventory/api";
import * as kardexApi from "../lib/inventory/kardex-api";
import type { DocumentDetail, DocumentProduct, DocumentRow } from "../lib/inventory/types";
import * as productsApi from "../lib/products/api";
import { createQueryClient } from "../lib/query-client";
import * as rbacApi from "../lib/rbac/api";
import * as warehousesApi from "../lib/warehouses/api";
import { routeTree } from "../routeTree.gen";
import { type AuthUser, useAuthStore } from "../stores/auth.store";

/**
 * F3-DOC-09 — la pantalla del documento.
 *
 * **Una sola pantalla con dos caras.** En `draft` es captura con autoguardado
 * y previa en vivo; en `confirmed` es solo lectura de lo que realmente pasó.
 * Tenerlas separadas obligaría a mantener dos veces la misma tabla y las haría
 * divergir.
 */
vi.mock("../lib/inventory/api", () => ({
  getDocument: vi.fn(),
  updateDocumentHeader: vi.fn(),
  updateDocumentLine: vi.fn(),
  removeDocumentLine: vi.fn(),
  confirmDocument: vi.fn(),
  cancelDocument: vi.fn(),
  printDocumentPdf: vi.fn(),
  downloadDocumentPdf: vi.fn(),
  downloadDocumentSpreadsheet: vi.fn(),
  listDocuments: vi.fn(),
  createDocument: vi.fn(),
  addDocumentLine: vi.fn(),
  importDocumentLines: vi.fn(),
}));
vi.mock("../lib/warehouses/api", () => ({ listWarehouses: vi.fn() }));
vi.mock("../lib/products/api", () => ({ listProducts: vi.fn() }));
vi.mock("../lib/rbac/api", () => ({ listUsers: vi.fn() }));
vi.mock("../lib/inventory/kardex-api", () => ({
  getStock: vi.fn(),
  getKardex: vi.fn(),
  getInTransit: vi.fn(),
  listProductLots: vi.fn(),
}));

const mocked = vi.mocked(inventoryApi);
const mockedWarehouses = vi.mocked(warehousesApi.listWarehouses);
const mockedProducts = vi.mocked(productsApi.listProducts);
const mockedUsers = vi.mocked(rbacApi.listUsers);
const mockedStock = vi.mocked(kardexApi.getStock);
const mockedLots = vi.mocked(kardexApi.listProductLots);

const demoUser = (
  permissions: string[],
  usesLocations = false,
  costTaxMode: "included" | "excluded" = "excluded",
): AuthUser =>
  buildAuthUser({ permissions, tenant: buildTenantBlock({ usesLocations, costTaxMode }) });

const detalle = (overrides: Partial<DocumentDetail> = {}): DocumentDetail => ({
  id: "doc-1",
  folio: "ENT-000042",
  type: "entry",
  status: "draft",
  warehouse: { id: "w1", name: "Central" },
  reasonCode: "adjustment",
  reference: null,
  reasonNote: "Sobrante de conteo",
  authorizedBy: null,
  linkedWarehouseId: null,
  transferId: null,
  source: null,
  lineCount: 1,
  createdAt: "2026-08-18T19:42:00.000Z",
  createdBy: { id: "u1", firstName: "Ana", lastName: "Pérez" },
  confirmedAt: null,
  canceledAt: null,
  rows: [
    {
      id: "line-1",
      lineNo: 1,
      productId: "p1",
      sku: "PAR-500",
      presentationId: null,
      quantityInput: "10",
      quantityBase: "10",
      unitCost: null,
      unitCostNet: null,
      lotCode: null,
      expiresAt: null,
      location: null,
      newLot: false,
      lotPlan: null,
      available: "5",
      stockBefore: "5",
      stockAfter: "15",
      errors: [],
    },
  ],
  products: [
    {
      id: "p1",
      sku: "PAR-500",
      name: "Paracetamol 500mg",
      baseUnit: "unit",
      isComposite: false,
      tracksLots: false,
      location: null,
      availableUnits: null,
      presentations: [],
    },
  ],
  summary: { lines: 1, products: 1, newLots: 0, errors: 0 },
  ...overrides,
});

async function renderDoc(
  permissions: string[] = ["inventory:read", "inventory:movement"],
  usesLocations = false,
  costTaxMode: "included" | "excluded" = "excluded",
) {
  useAuthStore.getState().setAuth("jwt-demo", demoUser(permissions, usesLocations, costTaxMode));
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/movements/documents/doc-1"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return router;
}

beforeEach(() => {
  for (const fn of Object.values(mocked)) {
    if (typeof fn === "function" && "mockReset" in fn) {
      (fn as { mockReset: () => void }).mockReset();
    }
  }
  mockedWarehouses.mockReset();
  mockedWarehouses.mockResolvedValue([buildWarehouse()]);
  mockedProducts.mockReset();
  mockedProducts.mockResolvedValue({ total: 0, page: 1, pageSize: 20, items: [] });
  mockedUsers.mockReset();
  mockedUsers.mockResolvedValue([]);
  mockedStock.mockReset();
  mockedLots.mockReset();
  mockedLots.mockResolvedValue([]);
  mockedStock.mockResolvedValue({
    isComposite: false,
    rows: [],
    total: "0",
    stockMin: "0",
    belowMin: false,
    baseUnit: "unit",
  });
  mocked.getDocument.mockResolvedValue(detalle());
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
});

describe("Pantalla del documento (F3-DOC-09)", () => {
  /**
   * La UBICACIÓN la decide el NEGOCIO, no el lote.
   *
   * Carlos (2026-08-31): «hay productos que no tienen lote ni caducidad y sin
   * embargo sí deberían poder tener ubicación si el negocio tiene activo ese
   * parámetro». Antes el campo colgaba de `tracksLots`, así que justo los
   * productos más comunes se quedaban sin dónde escribirla.
   */
  describe("la caducidad sigue al lote (Carlos, 2026-09-01)", () => {
    const detalleConLote = () =>
      detalle({
        products: [
          {
            id: "p1",
            sku: "PAR-500",
            name: "Paracetamol 500mg",
            baseUnit: "unit",
            isComposite: false,
            tracksLots: true,
            location: null,
            availableUnits: null,
            presentations: [],
          },
        ],
      });

    it("cambiar a OTRO lote conocido re-llena su caducidad — no se queda la del anterior", async () => {
      const user = userEvent.setup();
      // Del REGISTRO de lotes (con o sin existencias), no del stock: ST2 está
      // agotado y aun así tiene su fecha (Carlos, 2026-09-11).
      mockedLots.mockResolvedValue([
        {
          id: "lot-1",
          lotCode: "ST1",
          expiresAt: "2026-07-01T00:00:00.000Z",
          totalQuantity: "4",
          byWarehouse: [],
        },
        {
          id: "lot-2",
          lotCode: "ST2",
          expiresAt: "2026-09-30T00:00:00.000Z",
          totalQuantity: "0",
          byWarehouse: [],
        },
      ]);
      mocked.getDocument.mockResolvedValue(detalleConLote());
      await renderDoc();
      await screen.findByText("PAR-500");

      const lote = screen.getByLabelText("Lote");
      await user.click(lote);
      await user.type(lote, "ST1");
      const caducidad = screen.getByLabelText("Caducidad") as HTMLInputElement;
      await waitFor(() => expect(caducidad.value).toBe("2026-07-01"));

      // El bug: al cambiar de lote, la fecha del anterior se quedaba pegada
      // y solo se corregía limpiando el calendario a mano.
      await user.clear(lote);
      await user.type(lote, "ST2");
      await waitFor(() => expect(caducidad.value).toBe("2026-09-30"));
    });
  });

  describe("la ubicación no depende del lote", () => {
    it("la línea nace con la ubicación de la FICHA del producto, editable", async () => {
      mocked.getDocument.mockResolvedValue(
        detalle({
          products: [
            {
              id: "p1",
              sku: "PAR-500",
              name: "Paracetamol 500mg",
              baseUnit: "unit",
              isComposite: false,
              tracksLots: false,
              location: "B-03-07",
              availableUnits: null,
              presentations: [],
            },
          ],
        }),
      );
      await renderDoc(["inventory:read", "inventory:movement"], true);

      await screen.findByText("PAR-500");
      // La ficha dice dónde suele estar: la línea arranca ahí y quien recibe
      // solo corrige si esta vez quedó en otro lado.
      expect(screen.getByLabelText("Ubicación")).toHaveValue("B-03-07");
    });

    it("un producto SIN lote la puede capturar si el negocio usa ubicaciones", async () => {
      await renderDoc(["inventory:read", "inventory:movement"], true);

      await screen.findByText("PAR-500");
      expect(screen.getByLabelText("Ubicación")).toBeInTheDocument();
    });

    it("sin el parámetro del negocio, la columna no aparece", async () => {
      await renderDoc(["inventory:read", "inventory:movement"], false);

      await screen.findByText("PAR-500");
      expect(screen.queryByLabelText("Ubicación")).not.toBeInTheDocument();
    });
  });

  describe("la cara del borrador", () => {
    it("muestra el folio y sus líneas", async () => {
      await renderDoc();

      expect(await screen.findByRole("heading", { name: "ENT-000042" })).toBeInTheDocument();
      expect(screen.getByText("PAR-500")).toBeInTheDocument();
    });

    /**
     * El panel de previa es lo que evita confirmar a ciegas: se ve qué hay y
     * en qué queda, ANTES de tocar el stock.
     */
    it("el panel de previa muestra el stock actual y el resultante", async () => {
      await renderDoc();

      await screen.findByText("PAR-500");
      expect(screen.getByText(/5\s*→\s*15/)).toBeInTheDocument();
    });

    it("editar una cantidad dispara el PATCH con debounce", async () => {
      const user = userEvent.setup();
      mocked.updateDocumentLine.mockResolvedValue({});
      await renderDoc();
      await screen.findByText("PAR-500");

      const input = screen.getByLabelText(/cantidad/i);
      await user.clear(input);
      await user.type(input, "7");

      await waitFor(
        () => {
          expect(mocked.updateDocumentLine).toHaveBeenCalledWith(
            "doc-1",
            expect.any(String),
            expect.objectContaining({ quantity: 7 }),
          );
        },
        { timeout: 2000 },
      );
    });

    it("una línea con error se marca y el confirmar queda deshabilitado", async () => {
      mocked.getDocument.mockResolvedValue(
        detalle({
          rows: [
            {
              // `detalle().rows[0]` es `DocumentRow | undefined` para TS: se
              // estrecha acá en vez de castear en cada uso.
              ...(detalle().rows[0] as DocumentRow),
              errors: [{ field: "quantity", code: "inventory.quantity_must_be_positive" }],
            },
          ],
          summary: { lines: 1, products: 1, newLots: 0, errors: 1 },
        }),
      );

      await renderDoc();

      await screen.findByText("PAR-500");
      expect(screen.getByRole("button", { name: /confirmar/i })).toBeDisabled();
    });

    /**
     * Carlos, 2026-10-22: en la salida, la banda del encabezado no llegaba a
     * la última columna. La fila con error agregaba una celda EXTRA con el
     * mensaje, y el encabezado no la tenía: la tabla quedaba chueca (y un
     * lector de pantalla no sabía de qué columna era el aviso). El aviso va
     * en la última celda, la de «Quitar línea».
     */
    it("con una línea con error, cada fila tiene las mismas celdas que el encabezado", async () => {
      const base = detalle().rows[0] as DocumentRow;
      mocked.getDocument.mockResolvedValue(
        detalle({
          rows: [
            {
              ...base,
              errors: [{ field: "quantity", code: "inventory.quantity_must_be_positive" }],
            },
            { ...base, id: `${base.id}-2`, errors: [] },
          ],
          summary: { lines: 2, products: 1, newLots: 0, errors: 1 },
        }),
      );

      await renderDoc();

      const tabla = (await screen.findAllByText("PAR-500"))[0]?.closest("table") as HTMLElement;
      const [encabezado, ...filas] = within(tabla).getAllByRole("row");
      const columnas = encabezado?.querySelectorAll("th").length;
      // Los dos renglones son del mismo producto: bajo ellos va su resumen
      // (F10-BULK-08), una sola celda que ocupa la tabla entera.
      expect(filas).toHaveLength(3);
      const [primera, segunda, resumen] = filas as [HTMLElement, HTMLElement, HTMLElement];
      for (const fila of [primera, segunda]) {
        expect(fila.querySelectorAll(":scope > td")).toHaveLength(columnas ?? -1);
      }
      expect(resumen.querySelectorAll(":scope > td")).toHaveLength(1);
      expect(resumen.querySelector("td")?.colSpan).toBe(columnas);
      expect(
        within(primera).getByText("La cantidad tiene que ser mayor que cero."),
      ).toBeInTheDocument();
    });

    it("confirmar pide confirmación antes de mover stock", async () => {
      const user = userEvent.setup();
      mocked.confirmDocument.mockResolvedValue({ document: detalle({ status: "confirmed" }) });
      await renderDoc();
      await screen.findByText("PAR-500");

      await user.click(screen.getByRole("button", { name: /confirmar/i }));

      // El diálogo aparece; el API todavía NO se llamó.
      expect(mocked.confirmDocument).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: /^confirmar entrada$/i }));

      await waitFor(() => {
        expect(mocked.confirmDocument).toHaveBeenCalledWith("doc-1");
      });
    });
  });

  /**
   * F9-PURCH-12 — una entrada que nació de una COMPRA. El motivo es un dato
   * DERIVADO, igual que en una recepción de traspaso: el API lo rechaza
   * (`inventory.source_header_locked`) y la pantalla no lo ofrece. Lo que SÍ
   * se edita es el resto —lote, caducidad, ubicación—: la compra transporta y
   * la entrada exige.
   */
  describe("la entrada que nació de una compra (F9-PURCH-12)", () => {
    it("el motivo queda bloqueado y el aviso nombra la compra", async () => {
      mocked.getDocument.mockResolvedValue(
        detalle({
          reasonCode: "invoice",
          reference: "A-4471",
          reasonNote: "COM-000001",
          source: { module: "purchases", ref: "p1" },
        }),
      );
      await renderDoc();

      expect(await screen.findByText(/nació de la compra COM-000001/i)).toBeInTheDocument();
      expect(screen.getByLabelText("Motivo")).toBeDisabled();
      // La referencia sigue siendo del usuario: la factura puede llegar después.
      expect(screen.getByLabelText(/referencia/i)).toBeEnabled();
    });
  });

  /**
   * F9-COSTMODE-07 — la entrada dice en qué base captura el costo (el ajuste
   * del negocio) y, confirmada, muestra el neto que entró al kardex cuando es
   * distinto del capturado.
   */
  describe("la base del costo (F9-COSTMODE-07)", () => {
    const conCosto = (overrides: Partial<DocumentDetail> = {}) =>
      detalle({ reasonCode: "invoice", reference: "F-1", ...overrides });

    it("capturando «con impuesto», el encabezado del costo lo dice; «sin impuesto», también", async () => {
      mocked.getDocument.mockResolvedValue(conCosto());
      await renderDoc(undefined, false, "included");
      await screen.findByText("PAR-500");
      expect(screen.getByText("con impuesto incluido, como lo pagaste")).toBeInTheDocument();
      useAuthStore.getState().clearAuth();

      mocked.getDocument.mockResolvedValue(conCosto());
      await renderDoc(undefined, false, "excluded");
      expect(await screen.findByText("sin impuesto, como en la factura")).toBeInTheDocument();
    });

    it("confirmada con un neto distinto del capturado, la línea dice el costo sin impuesto; igual, no lo repite", async () => {
      const base = conCosto({ status: "confirmed", confirmedAt: "2026-08-18T20:00:00.000Z" });
      const fila = base.rows[0] as DocumentRow;
      mocked.getDocument.mockResolvedValue({
        ...base,
        rows: [{ ...fila, unitCost: "116", unitCostNet: "100" }],
      });
      await renderDoc();
      expect(await screen.findByText(/Costo sin impuesto: \$100\.00/)).toBeInTheDocument();
      useAuthStore.getState().clearAuth();

      mocked.getDocument.mockResolvedValue({
        ...base,
        rows: [{ ...fila, unitCost: "116", unitCostNet: "116" }],
      });
      await renderDoc();
      await screen.findByText("PAR-500");
      expect(screen.queryByText(/Costo sin impuesto/)).not.toBeInTheDocument();
    });
  });

  /**
   * Carlos (2026-10-31): en el detalle de un inventario el menú no resaltaba
   * «Inventario» y uno se pierde. El detalle vive en `/movements/documents/:id`,
   * fuera de las rutas del menú: la sección la decide el TIPO del documento.
   */
  describe("el menú enciende la sección del documento abierto", () => {
    it.each([
      ["physical_count", "Inventario"],
      ["entry", "Entradas"],
      ["exit", "Salidas"],
    ] as const)("un documento %s enciende «%s», y solo ese", async (type, seccion) => {
      mocked.getDocument.mockResolvedValue(detalle({ type }));

      await renderDoc();

      await screen.findByText("PAR-500");
      const menu = within(
        screen.getByRole("navigation", { name: "Navegación principal" }),
      ).getByRole("link", { name: seccion });
      await waitFor(() => expect(menu).toHaveAttribute("aria-current", "page"));
      expect(menu).toHaveClass("active");
      const encendidos = screen
        .getAllByRole("link")
        .filter((link) => link.getAttribute("aria-current") === "page");
      expect(encendidos).toEqual([menu]);
    });
  });

  describe("la barra de arriba dice de qué lista cuelga (F10-TRAIL)", () => {
    it.each([
      [{ type: "physical_count" }, "Inventario", "/movements/counts"],
      [{ type: "entry" }, "Entradas", "/movements/entries"],
      [{ type: "exit" }, "Salidas", "/movements/exits"],
      // Las dos mitades de un traspaso se abren desde Traspasos: ahí regresan.
      [{ type: "exit", reasonCode: "transfer" }, "Traspasos", "/movements/transfers"],
      [{ type: "entry", transferId: "t1" }, "Traspasos", "/movements/transfers"],
    ] as const)("%o cuelga de «%s»", async (documento, lista, to) => {
      mocked.getDocument.mockResolvedValue(detalle(documento));

      await renderDoc();

      expect(await findTrail("ENT-000042")).toEqual({
        parents: [[lista, to]],
        current: "ENT-000042",
      });
    });
  });

  describe("la cara del confirmado", () => {
    it("no renderiza inputs ni el botón de confirmar", async () => {
      mocked.getDocument.mockResolvedValue(
        detalle({ status: "confirmed", confirmedAt: "2026-08-18T20:00:00.000Z" }),
      );

      await renderDoc();

      await screen.findByText("PAR-500");
      expect(screen.queryByLabelText(/cantidad/i)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /confirmar/i })).not.toBeInTheDocument();
    });

    it("un anulado tampoco se edita", async () => {
      mocked.getDocument.mockResolvedValue(detalle({ status: "canceled" }));

      await renderDoc();

      await screen.findByText("PAR-500");
      expect(screen.queryByLabelText(/cantidad/i)).not.toBeInTheDocument();
    });
  });

  describe("el papel", () => {
    /** Carlos (2026-09-02): un borrador no se imprime. El botón ni aparece. */
    it("en borrador NO hay botón de imprimir", async () => {
      await renderDoc();
      await screen.findByText("PAR-500");

      expect(screen.queryByRole("button", { name: /imprimir/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /guardar como pdf/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /descargar excel/i })).not.toBeInTheDocument();
    });

    /**
     * Carlos (2026-09-15): un movimiento confirmado se imprime para archivarlo,
     * como la orden de compra y la compra. Y el botón vive UNA vez: antes había
     * dos «Descargar PDF» iguales, el de la cabecera y el del aviso verde.
     */
    it("confirmado, un SOLO botón manda el papel al cuadro de impresión", async () => {
      const user = userEvent.setup();
      mocked.printDocumentPdf.mockResolvedValue(undefined);
      mocked.getDocument.mockResolvedValue(detalle({ status: "confirmed" }));
      await renderDoc();
      await screen.findByText("PAR-500");

      expect(screen.getAllByRole("button", { name: /imprimir/i })).toHaveLength(1);
      await user.click(screen.getByRole("button", { name: /imprimir/i }));

      await waitFor(() => {
        expect(mocked.printDocumentPdf).toHaveBeenCalledWith("doc-1", "ENT-000042");
      });
    });

    /**
     * Carlos (2026-10-30): además de imprimir, guardar el papel como archivo
     * con el folio por nombre (INV-000002.pdf), sin pasar por el cuadro de
     * impresión.
     */
    it("confirmado, «Guardar como PDF» baja el papel sin imprimirlo", async () => {
      const user = userEvent.setup();
      mocked.downloadDocumentPdf.mockResolvedValue(undefined);
      mocked.getDocument.mockResolvedValue(detalle({ status: "confirmed" }));
      await renderDoc();
      await screen.findByText("PAR-500");

      await user.click(screen.getByRole("button", { name: /guardar como pdf/i }));

      await waitFor(() => {
        expect(mocked.downloadDocumentPdf).toHaveBeenCalledWith("doc-1", "ENT-000042");
      });
      expect(mocked.printDocumentPdf).not.toHaveBeenCalled();
    });

    it("si guardar el PDF falla, lo dice", async () => {
      const user = userEvent.setup();
      mocked.downloadDocumentPdf.mockRejectedValue(new Error("500"));
      mocked.getDocument.mockResolvedValue(detalle({ status: "confirmed" }));
      await renderDoc();
      await screen.findByText("PAR-500");

      await user.click(screen.getByRole("button", { name: /guardar como pdf/i }));

      expect(await screen.findByText(/no se pudo generar el pdf/i)).toBeInTheDocument();
    });

    /**
     * Carlos (2026-10-30): además del PDF, el movimiento baja en Excel, con
     * el folio por nombre: Inventario, Entradas y Salidas.
     */
    it("confirmado, «Descargar Excel» baja el movimiento en Excel", async () => {
      const user = userEvent.setup();
      mocked.downloadDocumentSpreadsheet.mockResolvedValue(undefined);
      mocked.getDocument.mockResolvedValue(detalle({ status: "confirmed" }));
      await renderDoc();
      await screen.findByText("PAR-500");

      await user.click(screen.getByRole("button", { name: /descargar excel/i }));

      await waitFor(() => {
        expect(mocked.downloadDocumentSpreadsheet).toHaveBeenCalledWith("doc-1", "ENT-000042");
      });
      expect(mocked.downloadDocumentPdf).not.toHaveBeenCalled();
    });

    it("si el Excel falla, lo dice nombrando el Excel y no el PDF", async () => {
      const user = userEvent.setup();
      mocked.downloadDocumentSpreadsheet.mockRejectedValue(new Error("500"));
      mocked.getDocument.mockResolvedValue(detalle({ status: "confirmed" }));
      await renderDoc();
      await screen.findByText("PAR-500");

      await user.click(screen.getByRole("button", { name: /descargar excel/i }));

      expect(await screen.findByText(/no se pudo generar el excel/i)).toBeInTheDocument();
      expect(screen.queryByText(/no se pudo generar el pdf/i)).not.toBeInTheDocument();
    });
  });

  describe("permisos", () => {
    it("sin `inventory:movement` se ve pero no se edita ni se confirma", async () => {
      await renderDoc(["inventory:read"]);

      await screen.findByText("PAR-500");
      expect(screen.queryByLabelText(/cantidad/i)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /confirmar/i })).not.toBeInTheDocument();
      // Y en un borrador tampoco hay papel: eso no es un permiso, es el estado.
      expect(screen.queryByRole("button", { name: /imprimir/i })).not.toBeInTheDocument();
    });
  });
});

/**
 * La cabecera de una recepción de traspaso es DERIVADA, no editable.
 *
 * El bug que esto cierra: el `<select>` de motivo no ofrece "Traspaso" —a
 * propósito, para que nadie convierta una entrada común en traspaso sin que
 * exista el traspaso—, así que un `<select>` controlado con `value="transfer"`
 * caía a su primera opción y la recepción se anunciaba como "Factura de
 * compra". Quien intentara corregir lo que veía solo podía elegir otro motivo,
 * y ese PATCH suelta el `linkedWarehouseId`: la recepción quedaba sin traspaso.
 */
/**
 * F10-QTYFMT-01 — Carlos (2026-11-23): «Podrías quitar los decimales y dejarlo
 * entero cuando los decimales sean cero. Si mantenlo en tres decimales como lo
 * tenemos cuando por lo menos tenga un decimal». Las ayudas de la línea
 * pintaban el número crudo («= 0.5 kilogramos»).
 */
describe("las ayudas de la cantidad siguen la regla de los decimales", () => {
  const KILO = {
    id: "pr-kg",
    name: "Kilogramo",
    factor: "1.0000",
    allowFractionalInput: true,
    isPurchasable: true,
    isSellable: true,
  };
  const BOLSA = { ...KILO, id: "pr-bolsa", name: "Bolsa 10Kg", factor: "10.0000" };
  const linea = (id: string, presentationId: string, input: string, base: string): DocumentRow => ({
    ...(detalle().rows[0] as DocumentRow),
    id,
    presentationId,
    quantityInput: input,
    quantityBase: base,
    available: "92.0000",
    stockBefore: "92.0000",
    stockAfter: "91.5000",
  });

  it("diez bolsas son 100 kilogramos y alcanza para 9.200; el kilo suelto no se repite", async () => {
    mocked.getDocument.mockResolvedValue(
      detalle({
        type: "exit",
        folio: "SAL-000007",
        reasonCode: "adjustment",
        rows: [
          linea("l-kg", "pr-kg", "0.5000", "0.5000"),
          linea("l-bolsa", "pr-bolsa", "10.0000", "100.0000"),
        ],
        products: [
          {
            ...(detalle().products[0] as DocumentProduct),
            baseUnit: "kg",
            name: "Queso Oaxaca",
            presentations: [KILO, BOLSA],
          },
        ],
      }),
    );
    await renderDoc();

    expect(await screen.findByText("= 100 kilogramos · alcanza para 9.200")).toBeInTheDocument();
    expect(screen.getAllByText(/=/)).toHaveLength(1);
  });
});

/**
 * F10-BULK-06 y 08 — el ejemplo de Carlos (2026-11-25): «si tengo 2.500 Kg de
 * queso y en la entrada hice una compra con dos o tres renglones de ese mismo
 * producto por ejemplo: entrada de 2 Bolsas de 1 Kg de queso, 1 Bolsa de 10Kg
 * de Queso, 600 gramos de queso».
 */
describe("el queso en varios renglones (F10-BULK-06 y 08)", () => {
  // El «Kilogramo» es la presentación BASE (nació con el producto); «Bolsa 1
  // Kg» también vale 1, pero el negocio la creó después: es un empaque.
  const KILO = {
    id: "pr-kg",
    name: "Kilogramo",
    factor: "1.0000",
    allowFractionalInput: true,
    isPurchasable: true,
    isSellable: true,
    isBase: true,
  };
  const BOLSA_1 = {
    ...KILO,
    id: "pr-1k",
    name: "Bolsa 1 Kg",
    allowFractionalInput: false,
    isBase: false,
  };
  const BOLSA_10 = {
    ...KILO,
    id: "pr-10k",
    name: "Bolsa 10 Kg",
    factor: "10.0000",
    allowFractionalInput: false,
    isBase: false,
  };
  const QUESO: DocumentProduct = {
    ...(detalle().products[0] as DocumentProduct),
    id: "p-queso",
    sku: "QUESO-OAX",
    name: "Queso Oaxaca",
    baseUnit: "kg",
    presentations: [KILO, BOLSA_1, BOLSA_10],
  };
  const renglon = (overrides: Partial<DocumentRow>): DocumentRow => ({
    ...(detalle().rows[0] as DocumentRow),
    productId: "p-queso",
    sku: "QUESO-OAX",
    ...overrides,
  });
  const GRAMOS = /escribir la cantidad en gramos/i;
  const KILOS = /escribir la cantidad en kilogramos/i;

  beforeEach(() => {
    // El botón recuerda la unidad en el dispositivo: cada prueba arranca sin recuerdo.
    localStorage.clear();
    mocked.updateDocumentLine.mockResolvedValue({});
  });

  const unRenglonEnKilos = (quantityInput: string | null) =>
    detalle({
      rows: [
        renglon({
          id: "line-1",
          presentationId: "pr-kg",
          quantityInput,
          quantityBase: quantityInput,
          stockBefore: "2.5000",
          stockAfter: "3.1000",
        }),
      ],
      products: [QUESO],
    });

  describe("F10-BULK-06: escribir 600 g en el renglón del kilo", () => {
    it("con «g» elegido, 600 se guarda como 0.6 kilogramos", async () => {
      const user = userEvent.setup();
      mocked.getDocument.mockResolvedValue(unRenglonEnKilos(null));
      await renderDoc();
      await screen.findByText("QUESO-OAX");

      await user.click(screen.getByRole("button", { name: GRAMOS }));
      await user.type(screen.getByLabelText(/^cantidad$/i), "600");

      await waitFor(
        () => {
          expect(mocked.updateDocumentLine).toHaveBeenCalledWith("doc-1", "line-1", {
            quantity: 0.6,
          });
        },
        { timeout: 2000 },
      );
      expect(mocked.updateDocumentLine).toHaveBeenCalledTimes(1);
    });

    it("la equivalencia dice «= 0.600 kilogramos» y el campo muestra 600", async () => {
      localStorage.setItem("sellpoint.captureUnit.kg", "gr");
      mocked.getDocument.mockResolvedValue(unRenglonEnKilos("0.6000"));
      await renderDoc();

      expect(await screen.findByText("= 0.600 kilogramos")).toBeInTheDocument();
      expect(screen.getByLabelText(/^cantidad$/i)).toHaveValue(600);
      expect(screen.getByRole("button", { name: GRAMOS })).toHaveAttribute("aria-pressed", "true");
    });

    it("en kilos no hay nada que convertir, y el guardado sigue como antes", async () => {
      const user = userEvent.setup();
      mocked.getDocument.mockResolvedValue(unRenglonEnKilos("0.5000"));
      await renderDoc();

      const input = await screen.findByLabelText(/^cantidad$/i);
      expect(screen.queryByText(/=/)).not.toBeInTheDocument();
      await user.clear(input);
      await user.type(input, "1.5");

      await waitFor(
        () => {
          expect(mocked.updateDocumentLine).toHaveBeenCalledWith("doc-1", "line-1", {
            quantity: 1.5,
          });
        },
        { timeout: 2000 },
      );
    });

    it("cambiar de unidad convierte lo escrito y no guarda nada nuevo", async () => {
      const user = userEvent.setup();
      localStorage.setItem("sellpoint.captureUnit.kg", "gr");
      mocked.getDocument.mockResolvedValue(unRenglonEnKilos("0.6000"));
      await renderDoc();
      const input = await screen.findByLabelText(/^cantidad$/i);
      expect(input).toHaveValue(600);

      await user.click(screen.getByRole("button", { name: KILOS }));

      expect(input).toHaveValue(0.6);
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(mocked.updateDocumentLine).not.toHaveBeenCalled();
    });

    it("lo que no cabe en 4 decimales dice la mínima y no se guarda", async () => {
      const user = userEvent.setup();
      mocked.getDocument.mockResolvedValue(unRenglonEnKilos(null));
      await renderDoc();
      await screen.findByText("QUESO-OAX");

      await user.click(screen.getByRole("button", { name: GRAMOS }));
      await user.type(screen.getByLabelText(/^cantidad$/i), "0.05");

      const filaQueso = screen.getByText("QUESO-OAX").closest("tr") as HTMLElement;
      expect(
        await within(filaQueso).findByText("La cantidad mínima es 0.1 g."),
      ).toBeInTheDocument();
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(mocked.updateDocumentLine).not.toHaveBeenCalled();
    });

    it("en «Bolsa 1 Kg» de factor 1 no hay botón, aunque «g» esté recordado: «2» son 2 bolsas", async () => {
      const user = userEvent.setup();
      localStorage.setItem("sellpoint.captureUnit.kg", "gr");
      mocked.getDocument.mockResolvedValue(
        detalle({
          rows: [
            renglon({ id: "line-1", presentationId: "pr-1k", quantityInput: null }),
            renglon({ id: "line-2", lineNo: 2, presentationId: "pr-kg", quantityInput: null }),
          ],
          products: [QUESO],
        }),
      );
      await renderDoc();
      await screen.findAllByText("QUESO-OAX");

      const [filaBolsa, filaKilo] = screen
        .getAllByText("QUESO-OAX")
        .map((celda) => celda.closest("tr") as HTMLElement);
      expect(within(filaBolsa as HTMLElement).queryByRole("button", { name: GRAMOS })).toBeNull();
      // En el «Kilogramo», que sí es la base, el botón está.
      expect(
        within(filaKilo as HTMLElement).getByRole("button", { name: GRAMOS }),
      ).toBeInTheDocument();

      await user.type(within(filaBolsa as HTMLElement).getByLabelText(/^cantidad$/i), "2");
      await waitFor(
        () => {
          expect(mocked.updateDocumentLine).toHaveBeenCalledWith("doc-1", "line-1", {
            quantity: 2,
          });
        },
        { timeout: 2000 },
      );
    });

    it("lo que no se puede escribir en la otra unidad deja el campo vacío y en gris, y no guarda nada", async () => {
      const user = userEvent.setup();
      const PULGADA = { ...KILO, id: "pr-in", name: "Pulgada" };
      mocked.getDocument.mockResolvedValue(
        detalle({
          rows: [renglon({ id: "line-1", presentationId: "pr-in", quantityInput: "7" })],
          products: [{ ...QUESO, baseUnit: "in", presentations: [PULGADA] }],
        }),
      );
      await renderDoc();
      const input = await screen.findByLabelText(/^cantidad$/i);
      expect(input).toHaveValue(7);

      // 7 in son 0.58333… ft: no hay decimal exacto que escribir.
      await user.click(screen.getByRole("button", { name: /escribir la cantidad en pies/i }));

      expect(input).toHaveValue(null);
      expect(input).toHaveAttribute("placeholder", "7 in");
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(mocked.updateDocumentLine).not.toHaveBeenCalled();
    });

    it("en un empaque (Bolsa 10 Kg) no hay botón: la cantidad son bolsas", async () => {
      mocked.getDocument.mockResolvedValue(
        detalle({
          rows: [
            renglon({
              id: "line-1",
              presentationId: "pr-10k",
              quantityInput: "1",
              quantityBase: "10",
            }),
          ],
          products: [QUESO],
        }),
      );
      await renderDoc();

      await screen.findByText("= 10 kilogramos");
      expect(screen.queryByRole("button", { name: GRAMOS })).toBeNull();
    });

    it("al pasar de la bolsa al kilo, el campo se reescribe en gramos y no guarda 2 g", async () => {
      const user = userEvent.setup();
      localStorage.setItem("sellpoint.captureUnit.kg", "gr");
      const enBolsa = detalle({
        rows: [
          renglon({
            id: "line-1",
            presentationId: "pr-10k",
            quantityInput: "2",
            quantityBase: "20",
          }),
        ],
        products: [QUESO],
      });
      mocked.getDocument.mockResolvedValue(enBolsa);
      await renderDoc();
      const input = await screen.findByLabelText(/^cantidad$/i);
      expect(input).toHaveValue(2);

      // Como el API: la línea conserva su cantidad en la presentación nueva.
      mocked.getDocument.mockResolvedValue(
        detalle({
          rows: [
            renglon({
              id: "line-1",
              presentationId: "pr-kg",
              quantityInput: "2",
              quantityBase: "2",
            }),
          ],
          products: [QUESO],
        }),
      );
      await user.selectOptions(screen.getByLabelText(/presentación/i), "pr-kg");

      await waitFor(() => expect(input).toHaveValue(2000));
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(mocked.updateDocumentLine).toHaveBeenCalledTimes(1);
      expect(mocked.updateDocumentLine).toHaveBeenCalledWith("doc-1", "line-1", {
        presentationId: "pr-kg",
      });
    });
  });

  describe("F10-BULK-08: el total por producto", () => {
    it("bajo el último renglón del queso: «Queso Oaxaca · 3 renglones · +12.600 kilogramos · existencias 2.500 → 15.100 kilogramos»", async () => {
      mocked.getDocument.mockResolvedValue(
        detalle({
          rows: [
            renglon({
              id: "l1",
              lineNo: 1,
              presentationId: "pr-1k",
              quantityInput: "2.0000",
              quantityBase: "2.0000",
              stockBefore: "2.5000",
              stockAfter: "4.5000",
            }),
            // Otro producto en medio: el resumen va bajo el ÚLTIMO renglón del queso.
            {
              ...(detalle().rows[0] as DocumentRow),
              id: "l2",
              lineNo: 2,
            },
            renglon({
              id: "l3",
              lineNo: 3,
              presentationId: "pr-10k",
              quantityInput: "1.0000",
              quantityBase: "10.0000",
              stockBefore: "4.5000",
              stockAfter: "14.5000",
            }),
            renglon({
              id: "l4",
              lineNo: 4,
              presentationId: "pr-kg",
              quantityInput: "0.6000",
              quantityBase: "0.6000",
              stockBefore: "14.5000",
              stockAfter: "15.1000",
            }),
          ],
          products: [detalle().products[0] as DocumentProduct, QUESO],
          summary: { lines: 4, products: 2, newLots: 0, errors: 0 },
        }),
      );
      await renderDoc();

      const resumen = await screen.findByText(
        "Queso Oaxaca · 3 renglones · +12.600 kilogramos · existencias 2.500 → 15.100 kilogramos",
      );
      const filas = within(screen.getByRole("table")).getAllByRole("row");
      const ultimaDelQueso = filas.findIndex((fila) => within(fila).queryByText("4") !== null);
      expect(filas[ultimaDelQueso + 1]).toContainElement(resumen);
      // El Paracetamol tiene un solo renglón: no lleva resumen.
      expect(screen.queryByText(/Paracetamol 500mg · /)).toBeNull();
    });

    it("con un renglón por producto, la tabla se ve igual que hoy", async () => {
      mocked.getDocument.mockResolvedValue(unRenglonEnKilos("0.6000"));
      await renderDoc();
      await screen.findByText("QUESO-OAX");

      // El encabezado y un renglón: ni una fila de más.
      expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(2);
      expect(screen.queryByText(/renglones/)).toBeNull();
    });
  });
});

describe("renglones, piezas y granel del documento (Carlos, 2026-12-23)", () => {
  it("una caja cuenta 1 y lo que se pesa va en su propia fila", async () => {
    const doc = detalle();
    const fila = doc.rows[0] as DocumentRow;
    const producto = doc.products[0] as DocumentDetail["products"][number];
    mocked.getDocument.mockResolvedValue({
      ...doc,
      rows: [
        { ...fila, quantityInput: "50.0000", quantityBase: "50.0000" },
        {
          ...fila,
          id: "line-2",
          lineNo: 2,
          presentationId: "caja",
          quantityInput: "3",
          quantityBase: "36",
        },
        {
          ...fila,
          id: "line-3",
          lineNo: 3,
          productId: "p2",
          quantityInput: "0.75",
          quantityBase: "0.75",
        },
      ],
      products: [
        {
          ...producto,
          presentations: [
            { id: "caja", name: "Caja ×12", factor: "12", allowFractionalInput: false },
          ] as unknown as typeof producto.presentations,
        },
        { ...producto, id: "p2", sku: "QUE-1", name: "Queso", baseUnit: "kg" },
      ],
    });
    await renderDoc();
    expect(await screen.findByTestId("line-counts")).toHaveTextContent(
      "Renglones3Piezas53Kilogramos0.750",
    );
  });

  it("sin líneas no hay nada que contar", async () => {
    mocked.getDocument.mockResolvedValue(detalle({ rows: [], lineCount: 0 }));
    await renderDoc();
    await screen.findByRole("heading", { name: "ENT-000042" });
    expect(screen.queryByTestId("line-counts")).not.toBeInTheDocument();
  });
});

describe("Cabecera de una recepción de traspaso", () => {
  const recepcion = () =>
    detalle({
      folio: "ENT-000002",
      type: "entry",
      transferId: "tr-1",
      reasonCode: "transfer",
      linkedWarehouseId: "w2",
      warehouse: { id: "w1", name: "Almacén Sur" },
    });

  it("el motivo se MUESTRA como traspaso y no se puede cambiar", async () => {
    mocked.getDocument.mockResolvedValue(recepcion());
    await renderDoc();

    expect(await screen.findByTestId("transfer-reason")).toHaveTextContent("Traspaso");
    expect(screen.queryByLabelText(/motivo/i)).not.toBeInTheDocument();
  });

  it("la otra sucursal se llama ORIGEN, porque es de donde vino la mercancía", async () => {
    mocked.getDocument.mockResolvedValue(recepcion());
    await renderDoc();

    expect(await screen.findByText("Sucursal origen")).toBeInTheDocument();
    expect(screen.queryByText("Sucursal destino")).not.toBeInTheDocument();
  });

  it("no se ofrece el selector de sucursal: el traspaso ya lo fijó", async () => {
    mocked.getDocument.mockResolvedValue(recepcion());
    await renderDoc();

    await screen.findByTestId("transfer-reason");
    expect(document.getElementById("document-linked-warehouse")).toBeNull();
  });

  it("una entrada COMÚN sigue con su cabecera editable", async () => {
    mocked.getDocument.mockResolvedValue(detalle({ transferId: null }));
    await renderDoc();

    expect(await screen.findByLabelText(/motivo/i)).toBeInTheDocument();
    expect(screen.queryByTestId("transfer-reason")).not.toBeInTheDocument();
  });
});

/**
 * F10-MANFIX-01 — antes la Nota no se pintaba en la recepción de un traspaso:
 * el API ya exigía `reasonNote` cuando lo recibido es menos que lo enviado
 * (`transfers.service.ts`, `receive()`), pero `CabeceraDeTraspaso` no
 * ofrecía dónde escribirla — mismo patrón que el lote del 2026-08-19. El
 * faltante solo lo sabe el servidor AL CONFIRMAR (compara contra lo que el
 * traspaso dice haber enviado, algo que el borrador no trae), así que no hay
 * un «obligatorio» local: el campo se muestra siempre y, si el confirmar
 * rebota por la nota, el error aterriza justo ahí.
 */
describe("La nota del faltante en la recepción (F10-MANFIX-01)", () => {
  const recepcion = (overrides: Partial<DocumentDetail> = {}) =>
    detalle({
      folio: "ENT-000002",
      type: "entry",
      transferId: "tr-1",
      reasonCode: "transfer",
      linkedWarehouseId: "w2",
      warehouse: { id: "w1", name: "Almacén Sur" },
      reasonNote: null,
      ...overrides,
    });

  it("sin faltante: el campo está vacío y no bloquea el confirmar", async () => {
    mocked.getDocument.mockResolvedValue(recepcion());
    await renderDoc();
    await screen.findByTestId("transfer-reason");

    expect(screen.getByLabelText("Nota")).toHaveValue("");
    expect(
      screen.queryByText(
        "Recibiste menos de lo que se envió: escribe en la nota qué pasó con la diferencia.",
      ),
    ).not.toBeInTheDocument();
    // El faltante solo lo sabe el servidor al confirmar (compara contra lo
    // enviado): no hay «required» local que trabe el botón de antemano.
    expect(screen.getByRole("button", { name: /^confirmar$/i })).toBeEnabled();
  });

  it("con faltante: el 400 de confirmar apunta a la Nota, y escribirla la destraba", async () => {
    const user = userEvent.setup();
    mocked.getDocument.mockResolvedValue(recepcion());
    mocked.updateDocumentHeader.mockResolvedValue(recepcion());
    // Lo que manda el API (F10-MANFIX): su propia clave, traducida.
    mocked.confirmDocument.mockRejectedValue({
      statusCode: 400,
      code: "inventory.shortage_note_required",
      message: "Recibiste menos de lo que se envió: escribe en la nota qué pasó con la diferencia.",
      errors: [
        {
          key: "reasonNote",
          code: "inventory.shortage_note_required",
          message:
            "Recibiste menos de lo que se envió: escribe en la nota qué pasó con la diferencia.",
        },
      ],
    });
    await renderDoc();
    await screen.findByTestId("transfer-reason");

    await user.click(screen.getByRole("button", { name: /^confirmar$/i }));
    await user.click(screen.getByRole("button", { name: /^confirmar entrada$/i }));

    expect(
      await screen.findByText(
        "Recibiste menos de lo que se envió: escribe en la nota qué pasó con la diferencia.",
      ),
    ).toBeInTheDocument();
    // Y NO el mensaje general: el error ya tiene dónde aterrizar.
    expect(screen.queryByText("Revisa el traspaso antes de confirmar.")).not.toBeInTheDocument();

    // Escribir la nota la autoguarda; el refetch la trae puesta y el aviso se apaga.
    mocked.getDocument.mockResolvedValue(recepcion({ reasonNote: "Se rompieron 4 botellas" }));
    await user.type(screen.getByLabelText("Nota"), "Se rompieron 4 botellas");

    await waitFor(
      () => {
        expect(mocked.updateDocumentHeader).toHaveBeenCalledWith(
          "doc-1",
          expect.objectContaining({ reasonNote: "Se rompieron 4 botellas" }),
        );
      },
      { timeout: 2000 },
    );
    await waitFor(() => {
      expect(
        screen.queryByText(
          "Recibiste menos de lo que se envió: escribe en la nota qué pasó con la diferencia.",
        ),
      ).not.toBeInTheDocument();
    });
  });
});

/**
 * Carlos (2026-09-02): la cabecera del documento dice cuándo se abrió y
 * cuándo se asentó o canceló, con hora, en la zona del negocio. No decía
 * ninguna fecha.
 */
describe("la cabecera dice las fechas del documento", () => {
  it("un borrador solo tiene apertura", async () => {
    await renderDoc();
    await screen.findByText("PAR-500");

    expect(screen.getByText(/Abierto 18\/08\/26/)).toBeInTheDocument();
    expect(screen.queryByText(/Confirmado/)).not.toBeInTheDocument();
  });

  it("un confirmado dice apertura y confirmación", async () => {
    mocked.getDocument.mockResolvedValue(
      detalle({ status: "confirmed", confirmedAt: "2026-08-20T16:00:00.000Z" }),
    );
    await renderDoc();
    await screen.findByText("PAR-500");

    expect(screen.getByText(/Abierto 18\/08\/26.*Confirmado 20\/08\/26/)).toBeInTheDocument();
  });

  it("un cancelado dice apertura y cancelación", async () => {
    mocked.getDocument.mockResolvedValue(
      detalle({ status: "canceled", canceledAt: "2026-08-21T16:00:00.000Z" }),
    );
    await renderDoc();
    await screen.findByText("PAR-500");

    expect(screen.getByText(/Abierto 18\/08\/26.*Cancelado 21\/08\/26/)).toBeInTheDocument();
  });

  /**
   * F10-MANFIX-19 — la hora venía de un `localeTag` calculado a mano
   * (`es-MX`/`en-US`) y salía «8:45 a.m.»: el mismo formato de 12 horas que
   * la 16 ya había sacado de la barra del turno y el panel del vendedor.
   */
  it("la hora sale sin «a.m.» — 19:42 UTC son las 13:42 en CDMX", async () => {
    await renderDoc();
    await screen.findByText("PAR-500");

    expect(screen.getByText(/13:42/)).toBeInTheDocument();
    expect(screen.queryByText(/a\.\s?m\.|p\.\s?m\./i)).not.toBeInTheDocument();
  });
});

/**
 * Carlos (2026-09-02): «asentar» es jerga contable de un solo país. El
 * diálogo dice «registrar», y concuerda en número: una línea o varias.
 */
describe("el diálogo de confirmar habla en plural o singular", () => {
  it("con una línea: «Se registrará 1 línea»", async () => {
    const user = userEvent.setup();
    await renderDoc();
    await screen.findByText("PAR-500");

    await user.click(screen.getByRole("button", { name: /^confirmar$/i }));

    expect(screen.getByText(/^Se registrará 1 línea y el stock/)).toBeInTheDocument();
    expect(screen.queryByText(/asentar/i)).not.toBeInTheDocument();
  });

  it("con dos líneas: «Se registrarán 2 líneas»", async () => {
    const user = userEvent.setup();
    const base = detalle();
    const segunda = { ...(base.rows[0] as (typeof base.rows)[number]), id: "line-2", lineNo: 2 };
    mocked.getDocument.mockResolvedValue(detalle({ rows: [...base.rows, segunda] }));
    await renderDoc();
    await screen.findAllByText("PAR-500");

    await user.click(screen.getByRole("button", { name: /^confirmar$/i }));

    expect(screen.getByText(/^Se registrarán 2 líneas y el stock/)).toBeInTheDocument();
  });
});

/**
 * Carlos, 2026-09-15: al anular un borrador el diálogo mostraba «Cancelar» al
 * lado de «Cancelar» — uno anulaba el folio y el otro cerraba el diálogo, y
 * había que adivinar cuál. Los botones nombran lo que pasa, con el folio.
 */
describe("el diálogo de anular nombra sus dos salidas", () => {
  it("«Sí, anular <folio>» y «Conservar el borrador», nunca dos «Cancelar»", async () => {
    const user = userEvent.setup();
    await renderDoc();
    await screen.findByText("PAR-500");

    await user.click(screen.getByRole("button", { name: /^anular$/i }));

    const dialogo = screen.getByRole("alertdialog", { name: /^Anular / });
    expect(
      within(dialogo).getByRole("button", { name: /^Sí, anular [A-Z]+-\d+$/ }),
    ).toBeInTheDocument();
    expect(
      within(dialogo).getByRole("button", { name: "Conservar el borrador" }),
    ).toBeInTheDocument();
    expect(within(dialogo).queryByRole("button", { name: /^cancelar$/i })).not.toBeInTheDocument();

    await user.click(within(dialogo).getByRole("button", { name: "Conservar el borrador" }));
    expect(screen.queryByRole("alertdialog", { name: /^Anular / })).not.toBeInTheDocument();
    expect(mocked.cancelDocument).not.toHaveBeenCalled();
  });
});

/**
 * Carlos, 2026-09-08: «en las entradas por factura dale formato al Costo
 * unitario como a los demás inputs de moneda». Es el único importe de la
 * pantalla y el que alimenta el costo del inventario, así que va con la
 * moneda del negocio a la vista y a dos decimales.
 *
 * Lo delicado es que esta línea se AUTOGUARDA con debounce: el campo formatea
 * al salir, y un formateo NO es un cambio de importe. Si lo fuera, abrir un
 * documento guardaría solo — y tras cada guardado el API devuelve «6», el
 * campo mostraría «6.00», y el ciclo no pararía nunca.
 */
describe("Costo unitario de una entrada por factura (2026-09-08)", () => {
  const conFactura = (unitCost: string | null) =>
    detalle({
      reasonCode: "invoice",
      reference: "F001",
      reasonNote: null,
      rows: detalle().rows.map((fila) => ({ ...fila, unitCost })),
    });

  const campoCosto = () => screen.getByLabelText(/costo unitario/i);

  it("muestra el símbolo y el código de la moneda del negocio", async () => {
    mocked.getDocument.mockResolvedValue(conFactura("6"));
    await renderDoc();
    await screen.findByText("PAR-500");

    const caja = campoCosto().parentElement as HTMLElement;
    expect(within(caja).getByText("$")).toBeInTheDocument();
    expect(within(caja).getByText("MXN")).toBeInTheDocument();
  });

  it("abre a dos decimales lo que el API devuelve sin ceros («6» → «6.00»)", async () => {
    mocked.getDocument.mockResolvedValue(conFactura("6"));
    await renderDoc();
    await screen.findByText("PAR-500");

    expect(campoCosto()).toHaveValue("6.00");
  });

  /**
   * ⚠ EL QUE MÁS IMPORTA. Formatear no es editar: «6» y «6.00» son el mismo
   * costo, y guardar por esa diferencia dispararía un PATCH al abrir cada
   * documento y otro tras cada respuesta del API.
   */
  it("entrar y salir del campo sin cambiar el importe NO guarda nada", async () => {
    const user = userEvent.setup();
    mocked.getDocument.mockResolvedValue(conFactura("6"));
    mocked.updateDocumentLine.mockResolvedValue({});
    await renderDoc();
    await screen.findByText("PAR-500");

    await user.click(campoCosto());
    await user.tab();
    // Y tampoco escribiendo el MISMO importe con otro texto.
    await user.clear(campoCosto());
    await user.type(campoCosto(), "6.00");

    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(mocked.updateDocumentLine).not.toHaveBeenCalled();
  });

  it("cambiar el costo sí guarda, con el número", async () => {
    const user = userEvent.setup();
    mocked.getDocument.mockResolvedValue(conFactura("6"));
    mocked.updateDocumentLine.mockResolvedValue({});
    await renderDoc();
    await screen.findByText("PAR-500");

    await user.clear(campoCosto());
    await user.type(campoCosto(), "7.5");

    await waitFor(
      () => {
        expect(mocked.updateDocumentLine).toHaveBeenCalledWith(
          "doc-1",
          expect.any(String),
          expect.objectContaining({ unitCost: 7.5 }),
        );
      },
      { timeout: 2000 },
    );
  });

  /**
   * El campo pasó de `type="number"` a texto: ahora SÍ se pueden teclear
   * letras o una coma. Guardarlas como `null` borraría el costo por una tecla
   * mal puesta, en silencio. No se guarda nada y el campo queda marcado.
   */
  it("un texto que no es un importe no borra el costo: no llama al API y se marca", async () => {
    const user = userEvent.setup();
    mocked.getDocument.mockResolvedValue(conFactura("6"));
    mocked.updateDocumentLine.mockResolvedValue({});
    await renderDoc();
    await screen.findByText("PAR-500");

    await user.clear(campoCosto());
    await user.type(campoCosto(), "6,50");

    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(mocked.updateDocumentLine).not.toHaveBeenCalled();
    expect(campoCosto()).toHaveAttribute("aria-invalid", "true");
    // Y lo dice EN la línea: en un documento de cuarenta, un aviso suelto
    // arriba no señala a ninguna.
    expect(screen.getByText(/punto decimal/)).toBeInTheDocument();
  });

  it("la línea sin costo se marca con el error que manda el servidor", async () => {
    mocked.getDocument.mockResolvedValue({
      ...conFactura(null),
      summary: { ...conFactura(null).summary, errors: 1 },
      rows: conFactura(null).rows.map((fila) => ({
        ...fila,
        errors: [{ field: "unitCost", code: "inventory.unit_cost_required", args: { lineNo: 1 } }],
      })),
    });
    await renderDoc();
    await screen.findByText("PAR-500");

    const fila = screen.getByText("PAR-500").closest("tr") as HTMLElement;
    expect(within(fila).getByText(/Falta el costo unitario/)).toBeInTheDocument();
  });

  it("confirmado, el costo se LEE formateado: la columna no vuelve al decimal crudo", async () => {
    mocked.getDocument.mockResolvedValue({ ...conFactura("6"), status: "confirmed" });
    await renderDoc();
    await screen.findByText("PAR-500");

    expect(screen.queryByLabelText(/costo unitario/i)).not.toBeInTheDocument();
    expect(screen.getByText("$6.00")).toBeInTheDocument();
  });

  it("vaciar el costo SÍ lo borra: vacío es «sin capturar», y eso es un cambio real", async () => {
    const user = userEvent.setup();
    mocked.getDocument.mockResolvedValue(conFactura("6"));
    mocked.updateDocumentLine.mockResolvedValue({});
    await renderDoc();
    await screen.findByText("PAR-500");

    await user.clear(campoCosto());

    await waitFor(
      () => {
        expect(mocked.updateDocumentLine).toHaveBeenCalledWith(
          "doc-1",
          expect.any(String),
          expect.objectContaining({ unitCost: null }),
        );
      },
      { timeout: 2000 },
    );
  });
});

/**
 * F10-BRANCHTAG (Carlos, 2026-12-25) — con varias sucursales, el documento dice
 * en cuál se está moviendo mercancía: junto al folio y al confirmar, que es lo
 * último que se lee antes de que ya no se pueda corregir.
 */
describe("la sucursal del documento, a la vista (F10-BRANCHTAG)", () => {
  const cabecera = () => {
    const nodo = screen.getByRole("heading", { level: 1 }).closest("header");
    if (nodo === null) throw new Error("el folio no está en la cabecera");
    return within(nodo);
  };

  it("va en una etiqueta junto al folio, y el renglón de abajo ya no la repite", async () => {
    await renderDoc();
    await screen.findByRole("heading", { name: "ENT-000042" });
    giveSeveralBranches();

    expect(cabecera().getByTestId("warehouse-tag")).toHaveTextContent("Central");
    expect(cabecera().getByText("Entrada · Borrador")).toBeInTheDocument();
  });

  it("en otra sucursal, avisa que no es la suya", async () => {
    await renderDoc();
    await screen.findByRole("heading", { name: "ENT-000042" });
    giveSeveralBranches("w2");

    expect(cabecera().getByTestId("warehouse-tag")).toHaveTextContent(
      "Central · no es tu sucursal",
    );
  });

  it("al confirmar, el aviso nombra la sucursal cuyo stock cambia", async () => {
    const user = userEvent.setup();
    await renderDoc();
    await screen.findByRole("heading", { name: "ENT-000042" });
    giveSeveralBranches();

    await user.click(screen.getByRole("button", { name: "Confirmar" }));

    const aviso = screen.getByRole("alertdialog", { name: "Confirmar Entrada" });
    expect(aviso).toHaveTextContent(/Se registrará 1 línea y se actualizará el stock de:/);
    expect(within(aviso).getByTestId("warehouse-tag")).toHaveTextContent("Central");
    expect(aviso).toHaveTextContent(/Una vez confirmado, el movimiento no podrá editarse/);
    expect(aviso).not.toHaveTextContent("el stock de la sucursal");
  });

  it("con una sola sucursal, todo queda como siempre", async () => {
    const user = userEvent.setup();
    await renderDoc();
    await screen.findByRole("heading", { name: "ENT-000042" });

    expect(cabecera().getByText("Entrada · Central · Borrador")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(screen.getByRole("alertdialog", { name: "Confirmar Entrada" })).toHaveTextContent(
      /el stock de la sucursal se actualizará/,
    );
    expect(screen.queryByTestId("warehouse-tag")).not.toBeInTheDocument();
  });
});
