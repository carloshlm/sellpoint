import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { buildAuthUser } from "@/test/auth-fixture";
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
 * F3-ENTRY-02 — la cara de ENTRADA de la pantalla del documento.
 *
 * Lo que esta tarea agrega sobre F3-DOC-09: el motivo se elige, y elegirlo
 * cambia qué campos pide el formulario. Esa reactividad no es cosmética —
 * sale de `REASON_RULES`, la misma tabla que valida el API, y es lo que evita
 * que el usuario descubra un requisito recién en el 400.
 */
vi.mock("../lib/inventory/api", () => ({
  getDocument: vi.fn(),
  updateDocumentHeader: vi.fn(),
  updateDocumentLine: vi.fn(),
  removeDocumentLine: vi.fn(),
  confirmDocument: vi.fn(),
  cancelDocument: vi.fn(),
  printDocumentPdf: vi.fn(),
  listDocuments: vi.fn(),
  createDocument: vi.fn(),
  addDocumentLine: vi.fn(),
  importDocumentLines: vi.fn(),
}));
vi.mock("../lib/warehouses/api", () => ({ listWarehouses: vi.fn() }));
vi.mock("../lib/inventory/kardex-api", () => ({
  getStock: vi.fn(),
  getKardex: vi.fn(),
  getInTransit: vi.fn(),
  listProductLots: vi.fn(),
  updateLot: vi.fn(),
}));
vi.mock("../lib/products/api", () => ({ listProducts: vi.fn() }));
vi.mock("../lib/rbac/api", () => ({ listUsers: vi.fn() }));

const mocked = vi.mocked(inventoryApi);
const mockedKardex = vi.mocked(kardexApi);
const mockedWarehouses = vi.mocked(warehousesApi.listWarehouses);
const mockedProducts = vi.mocked(productsApi.listProducts);
const mockedUsers = vi.mocked(rbacApi.listUsers);

const demoUser = (permissions: string[]): AuthUser => buildAuthUser({ permissions });

const CAJA = {
  id: "pres-caja",
  name: "Caja",
  factor: "12",
  allowFractionalInput: false,
  isPurchasable: true,
  isSellable: true,
};

const fila = (overrides: Partial<DocumentRow> = {}): DocumentRow => ({
  id: "line-1",
  lineNo: 1,
  productId: "p1",
  sku: "PAR-500",
  presentationId: null,
  quantityInput: "3",
  quantityBase: "3",
  unitCost: null,
  unitCostNet: null,
  lotCode: null,
  expiresAt: null,
  location: null,
  newLot: false,
  lotPlan: null,
  available: "5",
  stockBefore: "5",
  stockAfter: "8",
  errors: [],
  ...overrides,
});

const detalle = (overrides: Partial<DocumentDetail> = {}): DocumentDetail => ({
  id: "doc-1",
  folio: "ENT-000042",
  type: "entry",
  status: "draft",
  warehouse: { id: "w1", name: "Central" },
  reasonCode: null,
  reference: null,
  reasonNote: null,
  authorizedBy: null,
  linkedWarehouseId: null,
  transferId: null,
  source: null,
  lineCount: 1,
  createdAt: "2026-08-18T19:42:00.000Z",
  createdBy: { id: "u1", firstName: "Ana", lastName: "Pérez" },
  confirmedAt: null,
  canceledAt: null,
  rows: [fila()],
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
      presentations: [CAJA],
    },
  ],
  summary: { lines: 1, products: 1, newLots: 0, errors: 0 },
  ...overrides,
});

async function renderDoc(permissions: string[] = ["inventory:read", "inventory:movement"]) {
  useAuthStore.getState().setAuth("jwt-demo", demoUser(permissions));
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
  mockedUsers.mockResolvedValue([
    {
      id: "u9",
      email: "jefe@acme.mx",
      firstName: "Beto",
      lastName: "Ruiz",
      secondLastName: null,
      status: "active",
      locale: "es",
      defaultWarehouseId: null,
      passkeyCount: 0,
      passkeyRequired: false,
      maxPasskeys: 5,
      isSupport: false,
      trustedDeviceRequired: false,
      roles: [],
    },
  ]);
  mocked.getDocument.mockResolvedValue(detalle());
  mocked.updateDocumentHeader.mockResolvedValue(detalle());
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
});

describe("La cara de entrada del documento (F3-ENTRY-02)", () => {
  describe("el motivo manda", () => {
    it("ofrece solo los motivos elegibles de una entrada", async () => {
      await renderDoc();

      const select = await screen.findByLabelText(/motivo/i);
      const opciones = within(select)
        .getAllByRole("option")
        .map((o) => o.textContent);

      expect(opciones).toEqual(
        expect.arrayContaining(["Factura de compra", "Ajuste", "Devolución de cliente"]),
      );
      // El traspaso en ENTRADA no se elige a mano: lo precarga la recepción.
      expect(opciones).not.toContain("Traspaso");
      // Ni los que emite el sistema.
      expect(opciones).not.toContain("Venta");
    });

    it("elegir factura muestra Referencia y la columna de costo, y oculta Autoriza", async () => {
      const user = userEvent.setup();
      await renderDoc();
      await screen.findByLabelText(/motivo/i);

      mocked.getDocument.mockResolvedValue(detalle({ reasonCode: "invoice" }));
      await user.selectOptions(screen.getByLabelText(/motivo/i), "invoice");

      await waitFor(() => {
        expect(mocked.updateDocumentHeader).toHaveBeenCalledWith(
          "doc-1",
          expect.objectContaining({ reasonCode: "invoice" }),
        );
      });

      expect(await screen.findByLabelText(/referencia/i)).toBeInTheDocument();
      expect(screen.getByRole("columnheader", { name: /costo/i })).toBeInTheDocument();
      expect(screen.queryByLabelText(/autoriza/i)).not.toBeInTheDocument();
    });

    it("elegir ajuste exige Nota, ofrece Autoriza y esconde el costo", async () => {
      mocked.getDocument.mockResolvedValue(detalle({ reasonCode: "adjustment" }));
      await renderDoc();

      expect(await screen.findByLabelText(/nota/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/autoriza/i)).toBeInTheDocument();
      expect(screen.queryByRole("columnheader", { name: /costo/i })).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/referencia/i)).not.toBeInTheDocument();
    });

    /**
     * La regla sale de `REASON_RULES`, así que el formulario bloquea ANTES de
     * mandar: enterarse de que faltaba la nota por un 400 sería descubrir un
     * requisito que la pantalla nunca mostró.
     */
    it("un ajuste sin nota no deja confirmar y lo dice sobre el campo", async () => {
      mocked.getDocument.mockResolvedValue(detalle({ reasonCode: "adjustment" }));
      await renderDoc();

      await screen.findByLabelText(/nota/i);

      expect(screen.getByRole("button", { name: /^confirmar$/i })).toBeDisabled();
      expect(screen.getByText(/Falta la explicación/i)).toBeInTheDocument();
    });

    it("con la nota puesta, el confirmar se habilita", async () => {
      mocked.getDocument.mockResolvedValue(
        detalle({ reasonCode: "adjustment", reasonNote: "Sobrante de conteo" }),
      );
      await renderDoc();

      await screen.findByLabelText(/nota/i);

      expect(screen.getByRole("button", { name: /^confirmar$/i })).toBeEnabled();
    });

    /**
     * Sin motivo elegido no hay documento que confirmar — pero tampoco hay que
     * gritarle a quien recién abrió la pantalla.
     */
    it("sin motivo elegido no se confirma, y no se marca nada en rojo", async () => {
      await renderDoc();

      await screen.findByLabelText(/motivo/i);

      expect(screen.getByRole("button", { name: /^confirmar$/i })).toBeDisabled();
      expect(screen.queryByText(/es obligatoria/i)).not.toBeInTheDocument();
    });
  });

  describe("la equivalencia por línea", () => {
    it("con presentación elegida dice cuánto es en unidad base", async () => {
      mocked.getDocument.mockResolvedValue(
        detalle({ rows: [fila({ presentationId: "pres-caja", quantityBase: "36" })] }),
      );
      await renderDoc();

      // En una entrada no hay «alcanza para»: lo que hay no limita lo que llega.
      expect(await screen.findByText("= 36 piezas")).toBeInTheDocument();
    });

    /** «Bolsa 1 Kg» también vale 1, pero no es el kilo suelto. */
    it("un empaque que vale un kilo sí dice cuánto es; uno que vale una pieza no", async () => {
      const empaque = (id: string, name: string) => ({
        ...CAJA,
        id,
        name,
        factor: "1",
        isBase: false,
      });
      const d = detalle({
        rows: [
          fila({ presentationId: "pres-bolsa", quantityInput: "5", quantityBase: "5" }),
          fila({ id: "line-2", lineNo: 2, productId: "p2", presentationId: "pres-paquete" }),
        ],
      });
      const producto = d.products[0] as DocumentProduct;
      d.products = [
        { ...producto, baseUnit: "kg", presentations: [empaque("pres-bolsa", "Bolsa 1 Kg")] },
        { ...producto, id: "p2", presentations: [empaque("pres-paquete", "Paquete")] },
      ];
      mocked.getDocument.mockResolvedValue(d);
      await renderDoc();

      expect(await screen.findByText("= 5 kilogramos")).toBeInTheDocument();
      expect(screen.getAllByText(/=/)).toHaveLength(1);
    });

    /** Una línea que no se resolvió (p. ej. su lote no existe) llega con base 0: no es una equivalencia. */
    it("una línea con errores no dice «12 Pieza = 0 piezas»", async () => {
      const PIEZA = { ...CAJA, id: "pres-pieza", name: "Pieza", factor: "1" };
      const d = detalle({
        rows: [
          fila({
            presentationId: "pres-pieza",
            quantityInput: "12",
            quantityBase: "0",
            errors: [{ field: "lotCode", code: "inventory.errors.lotMissing" }],
          }),
        ],
      });
      (d.products[0] as DocumentProduct).presentations = [PIEZA];
      mocked.getDocument.mockResolvedValue(d);
      await renderDoc();
      await screen.findByText("PAR-500");

      expect(screen.queryByText(/=/)).not.toBeInTheDocument();
      expect(screen.queryByText(/0\s*piezas/i)).not.toBeInTheDocument();
    });

    /** Las líneas de una recepción de traspaso van sin presentación: la base se llama «Pieza», no «Unidad base». */
    it("la línea sin presentación nombra la unidad del producto, no «Unidad base»", async () => {
      mocked.getDocument.mockResolvedValue(detalle());
      await renderDoc();
      await screen.findByText("PAR-500");

      const opciones = Array.from(
        screen.getByLabelText(/presentación/i).querySelectorAll("option"),
      ).map((o) => o.textContent);
      expect(opciones).toContain("Pieza");
      expect(opciones).not.toContain("Unidad base");
    });

    it("confirmada, la línea sin presentación dice «Pieza» y no «Unidad base»", async () => {
      mocked.getDocument.mockResolvedValue(detalle({ status: "confirmed" }));
      await renderDoc();
      await screen.findByText("PAR-500");

      expect(screen.getByText("Pieza")).toBeInTheDocument();
      expect(screen.queryByText("Unidad base")).not.toBeInTheDocument();
    });

    /** `expires_at` es una fecha de calendario: se ve como 05/01/2027, no como 2027-01-05. */
    it("la caducidad de una línea confirmada sale con formato de fecha, no en ISO", async () => {
      const d = detalle({
        status: "confirmed",
        rows: [fila({ lotCode: "L-1", expiresAt: "2027-01-05T00:00:00.000Z" })],
      });
      (d.products[0] as DocumentProduct).tracksLots = true;
      mocked.getDocument.mockResolvedValue(d);
      await renderDoc();
      await screen.findByText("PAR-500");

      expect(screen.getByText("05/01/2027")).toBeInTheDocument();
      expect(screen.queryByText("2027-01-05")).not.toBeInTheDocument();
    });

    it("cambiar la presentación manda el PATCH de esa línea", async () => {
      const user = userEvent.setup();
      mocked.updateDocumentLine.mockResolvedValue({});
      await renderDoc();
      await screen.findByText("PAR-500");

      await user.selectOptions(screen.getByLabelText(/presentación/i), "pres-caja");

      await waitFor(() => {
        // El ID de la línea, no su NÚMERO: la ruta del PATCH pide un uuid, y
        // mandarle el `lineNo` daba 500 en cada autoguardado. Este test
        // afirmaba el bug — lo destapó el e2e de la recepción de traspaso.
        expect(mocked.updateDocumentLine).toHaveBeenCalledWith(
          "doc-1",
          "line-1",
          expect.objectContaining({ presentationId: "pres-caja" }),
        );
      });
    });

    /** Sin presentación la cantidad YA está en unidad base: repetirlo sería ruido. */
    it("sin presentación no pinta equivalencia", async () => {
      await renderDoc();

      await screen.findByText("PAR-500");
      expect(screen.queryByText(/=/)).not.toBeInTheDocument();
    });

    /**
     * Hallazgo de la revisión manual de Carlos (2026-08-19): el alta de
     * producto crea sola la presentación "Unidad" (factor 1), y el selector
     * ofrecía ADEMÁS la opción sintética "Unidad base" — dos nombres para la
     * misma cosa. Peor que la confusión: la sintética no pasa por
     * `allowFractionalInput`, así que elegirla era un bypass de "solo
     * enteros" (0.9999 tabletas aceptadas).
     */
    it("con una presentación de factor 1, la opción sintética de unidad base desaparece", async () => {
      const UNIDAD = { ...CAJA, id: "pres-unidad", name: "Unidad", factor: "1" };
      const producto = detalle();
      (producto.products[0] as DocumentProduct).presentations = [UNIDAD, CAJA];
      producto.rows = [fila({ presentationId: "pres-unidad", quantityBase: "3" })];
      mocked.getDocument.mockResolvedValue(producto);
      await renderDoc();
      await screen.findByText("PAR-500");

      const opciones = Array.from(
        screen.getByLabelText(/presentación/i).querySelectorAll("option"),
      ).map((o) => o.textContent);
      expect(opciones).toEqual(["Unidad", "Caja"]);
    });

    /**
     * La transición: una línea vieja guardada SIN presentación (null) sigue
     * mostrando su estado real aunque el producto ya tenga la de factor 1 —
     * esconderle la opción activa mentiría sobre lo que hay guardado.
     */
    it("pero una línea que sigue en unidad base no pierde su opción", async () => {
      const UNIDAD = { ...CAJA, id: "pres-unidad", name: "Unidad", factor: "1" };
      const producto = detalle();
      (producto.products[0] as DocumentProduct).presentations = [UNIDAD, CAJA];
      mocked.getDocument.mockResolvedValue(producto);
      await renderDoc();
      await screen.findByText("PAR-500");

      const opciones = Array.from(
        screen.getByLabelText(/presentación/i).querySelectorAll("option"),
      ).map((o) => o.textContent);
      // La opción de siempre, ahora con el nombre de la unidad del producto.
      expect(opciones[0]).toBe("Pieza");
    });
  });

  /**
   * Hallazgo de la misma revisión: el API exige `lotCode` en un producto con
   * `tracksLots` (`inventory.lot_required`) pero la cara de entrada NUNCA
   * pintaba los inputs — el error pedía algo que la pantalla no dejaba dar.
   */
  /**
   * Revisión manual de Carlos: "la ENT-000002 no se puede guardar" — el
   * confirm fallaba y el diálogo se cerraba SIN MOSTRAR NADA, porque el
   * mutate no tenía onError. Un fallo silencioso es indebuggeable hasta
   * para quien lo reporta.
   */
  describe("el confirm que falla LO DICE", () => {
    it("un 409 del confirmar aparece como error visible, no se traga", async () => {
      const user = userEvent.setup();
      mocked.confirmDocument.mockRejectedValue(
        Object.assign(new Error("Ya fue confirmado por alguien más."), { statusCode: 409 }),
      );
      const d = detalle();
      d.reasonCode = "invoice";
      d.reference = "F-001";
      mocked.getDocument.mockResolvedValue(d);
      await renderDoc();
      await screen.findByText("PAR-500");

      await user.click(screen.getByRole("button", { name: "Confirmar" }));
      await user.click(await screen.findByRole("button", { name: /confirmar entrada/i }));

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Ya fue confirmado por alguien más.",
      );
      // Y sigue siendo borrador a la vista: no se fingió el éxito.
      expect(screen.getByText(/borrador/i)).toBeInTheDocument();
    });
  });

  describe("la captura de lote en la entrada (F3-LOTS)", () => {
    function detalleConLotes() {
      const d = detalle();
      (d.products[0] as DocumentProduct).tracksLots = true;
      return d;
    }

    it("un producto con lotes pinta lote y caducidad en su fila", async () => {
      mocked.getDocument.mockResolvedValue(detalleConLotes());
      await renderDoc();
      await screen.findByText("PAR-500");

      expect(screen.getByLabelText(/^lote/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/caducidad/i)).toBeInTheDocument();
    });

    /**
     * Revisión manual en celular (2026-08-19): los inputs incrustados en la
     * celda del producto reventaban el ancho. Lote y Caducidad son COLUMNAS,
     * con su encabezado — y solo existen cuando algún producto del documento
     * controla lotes, para no gastar ancho en documentos que no los usan.
     */
    it("lote y caducidad son columnas con encabezado propio", async () => {
      mocked.getDocument.mockResolvedValue(detalleConLotes());
      await renderDoc();
      await screen.findByText("PAR-500");

      const encabezados = screen.getAllByRole("columnheader").map((th) => th.textContent);
      expect(encabezados).toContain("Lote");
      expect(encabezados).toContain("Caducidad");
    });

    it("sin productos con lote, esas columnas no existen", async () => {
      await renderDoc();
      await screen.findByText("PAR-500");

      const encabezados = screen.getAllByRole("columnheader").map((th) => th.textContent);
      expect(encabezados).not.toContain("Lote");
    });

    /**
     * ── AUTOCOMPLETAR LA CADUCIDAD (2026-08-24, pedido de Carlos) ────────
     *
     * Si el lote tecleado YA existe para ese producto, su caducidad es un
     * dato conocido — obligar a re-teclearla invita a capturarla distinta y
     * partir el lote en dos (el conflicto que el 409 de ayer explica). El
     * stock del producto se consulta PEREZOSO: recién al enfocar el campo de
     * lote, para no disparar una consulta por fila en documentos largos.
     */
    it("teclear un lote que ya existe autocompleta su caducidad", async () => {
      mocked.getDocument.mockResolvedValue(detalleConLotes());
      // Del REGISTRO de lotes (con o sin existencias), no del stock.
      mockedKardex.listProductLots.mockResolvedValue([
        {
          id: "l-st4",
          lotCode: "ST4",
          expiresAt: "2027-03-05",
          totalQuantity: "92",
          byWarehouse: [],
        },
      ]);
      await renderDoc();
      await screen.findByText("PAR-500");
      const user = userEvent.setup();

      await user.click(screen.getByLabelText(/^lote/i));
      await user.type(screen.getByLabelText(/^lote/i), "st4");

      await waitFor(() => {
        expect(screen.getByLabelText(/caducidad/i)).toHaveValue("2027-03-05");
      });
    });

    it("la caducidad SIGUE al lote: elegir un lote conocido pone la SUYA (Carlos, 2026-09-01)", async () => {
      const d = detalleConLotes();
      (d.rows[0] as DocumentRow).expiresAt = "2026-12-31";
      mocked.getDocument.mockResolvedValue(d);
      // Del REGISTRO de lotes (con o sin existencias), no del stock.
      mockedKardex.listProductLots.mockResolvedValue([
        {
          id: "l-st4",
          lotCode: "ST4",
          expiresAt: "2027-03-05",
          totalQuantity: "92",
          byWarehouse: [],
        },
      ]);
      await renderDoc();
      await screen.findByText("PAR-500");
      const user = userEvent.setup();

      await user.click(screen.getByLabelText(/^lote/i));
      await user.type(screen.getByLabelText(/^lote/i), "st4");
      // La regla vieja («lo tecleado no se pisa») dejaba pegada una fecha
      // que no era de ese lote — el bug del pantallazo de Carlos. La fecha
      // pertenece al LOTE: elegirlo la trae, siempre.
      await waitFor(() => {
        expect(screen.getByLabelText(/caducidad/i)).toHaveValue("2027-03-05");
      });

      // Lo que SÍ sigue siendo del usuario: corregir la fecha del MISMO lote
      // sin que el autocompletado se la pelee de vuelta.
      const caducidad = screen.getByLabelText(/caducidad/i);
      fireEvent.change(caducidad, { target: { value: "2027-04-01" } });
      await new Promise((r) => setTimeout(r, 300));
      expect(caducidad).toHaveValue("2027-04-01");
    });

    /**
     * ── EL FOCO SIGUE AL ALTA (2026-08-24, pedido de Carlos) ─────────────
     *
     * Agregar un producto desde el buscador deja el cursor en la CANTIDAD de
     * la línea nueva — el primer campo editable que no es un desplegable.
     * Quien captura 80 líneas agrega y teclea, agrega y teclea: obligarlo a
     * clickear la celda en cada vuelta es un viaje de ratón por línea.
     */
    it("agregar un producto desde el buscador enfoca la cantidad de la línea nueva", async () => {
      mocked.getDocument.mockResolvedValue(detalle());
      mockedProducts.mockResolvedValue({
        total: 1,
        page: 1,
        pageSize: 10,
        items: [
          {
            id: "p2",
            sku: "IBU-400",
            name: "Ibuprofeno 400mg",
            baseUnit: "unit",
            isComposite: false,
            isActive: true,
            attributes: {},
            price: null,
            taxGroupId: null,
          },
        ],
      });
      mocked.addDocumentLine.mockResolvedValue({ id: "line-2" });
      await renderDoc();
      await screen.findByText("PAR-500");
      const user = userEvent.setup();

      await user.type(screen.getByLabelText(/buscar producto/i), "ibu");
      // El refetch tras agregar trae la línea nueva.
      mocked.getDocument.mockResolvedValue(
        detalle({
          rows: [fila(), fila({ id: "line-2", lineNo: 2, productId: "p2", sku: "IBU-400" })],
          lineCount: 2,
        }),
      );
      await user.click(await screen.findByRole("button", { name: /IBU-400/ }));

      await waitFor(() => {
        expect(screen.getByLabelText(/cantidad/i, { selector: "#line-2-quantity" })).toHaveFocus();
      });
    });

    /** El margen no se revienta: la tabla scrollea dentro de su contenedor. */
    it("la tabla vive en un contenedor con scroll horizontal", async () => {
      mocked.getDocument.mockResolvedValue(detalleConLotes());
      await renderDoc();
      await screen.findByText("PAR-500");

      const tabla = screen.getAllByRole("table")[0] as HTMLElement;
      expect(tabla.parentElement?.className).toContain("overflow-x-auto");
    });

    it("uno sin lotes no pinta nada de eso", async () => {
      await renderDoc();
      await screen.findByText("PAR-500");

      expect(screen.queryByLabelText(/^lote/i)).not.toBeInTheDocument();
    });

    it("escribir el lote manda el PATCH de esa línea", async () => {
      const user = userEvent.setup();
      mocked.updateDocumentLine.mockResolvedValue({});
      mocked.getDocument.mockResolvedValue(detalleConLotes());
      await renderDoc();
      await screen.findByText("PAR-500");

      await user.type(screen.getByLabelText(/^lote/i), "L-2026-01");

      await waitFor(() => {
        expect(mocked.updateDocumentLine).toHaveBeenCalledWith(
          "doc-1",
          "line-1",
          expect.objectContaining({ lotCode: "L-2026-01" }),
        );
      });
    });

    it("la caducidad viaja como fecha, y vaciarla manda null", async () => {
      const user = userEvent.setup();
      mocked.updateDocumentLine.mockResolvedValue({});
      const d = detalleConLotes();
      d.rows = [fila({ lotCode: "L-1", expiresAt: "2027-01-15" })];
      mocked.getDocument.mockResolvedValue(d);
      await renderDoc();
      await screen.findByText("PAR-500");

      const fecha = screen.getByLabelText(/caducidad/i);
      expect(fecha).toHaveValue("2027-01-15");
      await user.clear(fecha);

      await waitFor(() => {
        expect(mocked.updateDocumentLine).toHaveBeenCalledWith(
          "doc-1",
          "line-1",
          expect.objectContaining({ expiresAt: null }),
        );
      });
    });

    /**
     * Pedido de la revisión manual: quitar una línea del borrador. El DELETE
     * existía en el API desde F3-DOC (204, mismo `row.id` que el PATCH) y la
     * clave i18n también — solo faltaba el botón.
     */
    it("quitar una línea del borrador manda el DELETE y refresca", async () => {
      const user = userEvent.setup();
      mocked.removeDocumentLine.mockResolvedValue(undefined);
      await renderDoc();
      await screen.findByText("PAR-500");

      await user.click(screen.getByRole("button", { name: "Quitar línea" }));

      await waitFor(() => {
        expect(mocked.removeDocumentLine).toHaveBeenCalledWith("doc-1", "line-1");
      });
    });

    it("un confirmado no ofrece quitar líneas", async () => {
      const d = detalle();
      d.status = "confirmed";
      mocked.getDocument.mockResolvedValue(d);
      await renderDoc();
      await screen.findByText("PAR-500");

      expect(screen.queryByRole("button", { name: "Quitar línea" })).not.toBeInTheDocument();
    });

    /** En el conteo las líneas vienen de la planilla: no se quitan una a una. */
    it("un conteo tampoco", async () => {
      const d = detalle();
      d.type = "physical_count";
      mocked.getDocument.mockResolvedValue(d);
      await renderDoc();
      await screen.findByText("PAR-500");

      expect(screen.queryByRole("button", { name: "Quitar línea" })).not.toBeInTheDocument();
    });

    /** En una salida el lote lo elige FEFO — la captura es solo de entrada. */
    it("una salida no pinta la captura aunque el producto controle lotes", async () => {
      const d = detalleConLotes();
      d.type = "exit";
      mocked.getDocument.mockResolvedValue(d);
      await renderDoc();
      await screen.findByText("PAR-500");

      expect(screen.queryByLabelText(/^lote/i)).not.toBeInTheDocument();
    });
  });

  describe("los errores del servidor caen sobre su fila", () => {
    it("el 422 de solo-enteros se pinta en la línea que lo provocó", async () => {
      mocked.getDocument.mockResolvedValue(
        detalle({
          rows: [
            fila({
              presentationId: "pres-caja",
              quantityInput: "1.5",
              errors: [
                {
                  field: "quantity",
                  code: "inventory.integer_only_presentation",
                  args: { presentationName: "Caja" },
                },
              ],
            }),
          ],
          summary: { lines: 1, products: 1, newLots: 0, errors: 1 },
        }),
      );
      await renderDoc();

      const fila1 = (await screen.findByText("PAR-500")).closest("tr") as HTMLElement;

      expect(within(fila1).getByText(/Caja.*solo acepta cantidades enteras/i)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^confirmar$/i })).toBeDisabled();
    });
  });

  describe("agregar líneas con el buscador", () => {
    it("busca productos y agrega el elegido como línea nueva", async () => {
      const user = userEvent.setup();
      mockedProducts.mockResolvedValue({
        total: 1,
        page: 1,
        pageSize: 20,
        items: [
          {
            id: "p2",
            sku: "IBU-400",
            name: "Ibuprofeno 400mg",
            baseUnit: "unit",
            isComposite: false,
            isActive: true,
            attributes: {},
            price: null,
            taxGroupId: null,
          },
        ],
      });
      mocked.addDocumentLine.mockResolvedValue({});
      await renderDoc();
      await screen.findByText("PAR-500");

      await user.type(screen.getByLabelText(/buscar producto/i), "ibu");

      const resultado = await screen.findByRole("button", { name: /IBU-400/ });
      await user.click(resultado);

      await waitFor(() => {
        expect(mocked.addDocumentLine).toHaveBeenCalledWith(
          "doc-1",
          expect.objectContaining({ productId: "p2" }),
        );
      });
    });

    /**
     * Teclea `texto` y un Enter sobre `campo`, con una pausa CONTROLADA entre
     * teclas. El reloj se pone en el `timeStamp` de cada evento, que es lo que
     * mide la detección del lector.
     */
    function teclearComo(campo: HTMLInputElement, texto: string, pausaMs: number) {
      let momento = 1_000;
      const tecla = (key: string) => {
        momento += pausaMs;
        const evento = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        Object.defineProperty(evento, "timeStamp", { value: momento });
        campo.dispatchEvent(evento);
      };
      for (const caracter of texto) {
        tecla(caracter);
        fireEvent.input(campo, { target: { value: campo.value + caracter } });
      }
      tecla("Enter");
    }

    const soloIbuprofeno = () => {
      mockedProducts.mockResolvedValue({
        total: 1,
        page: 1,
        pageSize: 20,
        items: [
          {
            id: "p2",
            sku: "IBU-400",
            name: "Ibuprofeno 400mg",
            baseUnit: "unit",
            isComposite: false,
            isActive: true,
            attributes: {},
            price: null,
            taxGroupId: null,
          },
        ],
      });
    };

    /**
     * Carlos (2026-09-17): con la pistola, el único camino era hacer clic en el
     * resultado, así que escanear dejaba el producto colgado en el buscador.
     */
    it("el Enter agrega el producto cuando el código resuelve a uno solo", async () => {
      const user = userEvent.setup();
      soloIbuprofeno();
      mocked.addDocumentLine.mockResolvedValue({ id: "line-2" });
      await renderDoc();
      await screen.findByText("PAR-500");

      const campo = screen.getByLabelText(/buscar producto/i) as HTMLInputElement;
      await user.click(campo);
      fireEvent.input(campo, { target: { value: "7501055300013" } });
      fireEvent.submit(campo.form as HTMLFormElement);

      await waitFor(() => {
        expect(mocked.addDocumentLine).toHaveBeenCalledWith(
          "doc-1",
          expect.objectContaining({ productId: "p2" }),
        );
      });
    });

    it("el botón Agregar hace lo mismo que el Enter", async () => {
      const user = userEvent.setup();
      soloIbuprofeno();
      mocked.addDocumentLine.mockResolvedValue({ id: "line-2" });
      await renderDoc();
      await screen.findByText("PAR-500");

      await user.type(screen.getByLabelText(/buscar producto/i), "ibu");
      await user.click(screen.getByRole("button", { name: "Agregar" }));

      await waitFor(() => {
        expect(mocked.addDocumentLine).toHaveBeenCalledWith(
          "doc-1",
          expect.objectContaining({ productId: "p2" }),
        );
      });
    });

    /**
     * F10-PRESCODE (Carlos, 2026-11-23): «dar la entrada a por ejemplo la bolsa
     * de 1 Kilo o la Bolsa de 10 Kilos, ya sea por código de barra o código
     * interno». Antes la línea entraba siempre en la presentación de factor 1:
     * escanear la bolsa y escribir «1» registraba un kilo, no diez.
     */
    describe("el código de una presentación la elige", () => {
      const bolsaDeDiez = () => {
        mockedProducts.mockResolvedValue({
          total: 1,
          page: 1,
          pageSize: 20,
          items: [
            {
              id: "p-bistec",
              sku: "BISTEC-X",
              name: "Bistec",
              baseUnit: "kg",
              isComposite: false,
              isActive: true,
              attributes: {},
              price: null,
              taxGroupId: null,
              matchedPresentation: { id: "pres-10k", name: "Bolsa 10 Kilos" },
            },
          ],
        });
      };

      it("el Enter con el código de la bolsa agrega la línea con ESA presentación", async () => {
        const user = userEvent.setup();
        bolsaDeDiez();
        mocked.addDocumentLine.mockResolvedValue({ id: "line-2" });
        await renderDoc();
        await screen.findByText("PAR-500");

        const campo = screen.getByLabelText(/buscar producto/i) as HTMLInputElement;
        await user.click(campo);
        fireEvent.input(campo, { target: { value: "BOLSA10K" } });
        fireEvent.submit(campo.form as HTMLFormElement);

        await waitFor(() => {
          expect(mocked.addDocumentLine).toHaveBeenCalledWith("doc-1", {
            productId: "p-bistec",
            presentationId: "pres-10k",
          });
        });
      });

      it("el resultado de la lista nombra la presentación y al elegirlo la manda", async () => {
        const user = userEvent.setup();
        bolsaDeDiez();
        mocked.addDocumentLine.mockResolvedValue({ id: "line-2" });
        await renderDoc();
        await screen.findByText("PAR-500");

        await user.type(screen.getByLabelText(/buscar producto/i), "bolsa10k");
        await user.click(await screen.findByRole("button", { name: /BISTEC-X.*Bolsa 10 Kilos/ }));

        await waitFor(() => {
          expect(mocked.addDocumentLine).toHaveBeenCalledWith("doc-1", {
            productId: "p-bistec",
            presentationId: "pres-10k",
          });
        });
      });

      it("sin presentación encontrada no manda ninguna: el API pone la de factor 1", async () => {
        const user = userEvent.setup();
        soloIbuprofeno();
        mocked.addDocumentLine.mockResolvedValue({ id: "line-2" });
        await renderDoc();
        await screen.findByText("PAR-500");

        await user.type(screen.getByLabelText(/buscar producto/i), "ibu");
        await user.click(screen.getByRole("button", { name: "Agregar" }));

        await waitFor(() => {
          expect(mocked.addDocumentLine).toHaveBeenCalledWith("doc-1", { productId: "p2" });
        });
      });
    });

    /**
     * F10-BULK-07 — Carlos (2026-11-25): «entrada de 2 Bolsas de 1 Kg de queso,
     * 1 Bolsa de 10Kg de Queso, 600 gramos de queso». Buscar otra vez el queso
     * sumaba al renglón del kilo: para tener el de la bolsa había que escanear
     * su código o cambiar la presentación después.
     */
    describe("cada presentación activa es un botón del resultado", () => {
      const queso = (presentations: productsApi.ListedPresentation[]) => {
        mockedProducts.mockResolvedValue({
          total: 1,
          page: 1,
          pageSize: 20,
          items: [
            {
              id: "p-queso",
              sku: "QUESO-OAX",
              name: "Queso Oaxaca",
              baseUnit: "kg",
              isComposite: false,
              isActive: true,
              attributes: {},
              price: "185",
              taxGroupId: null,
              matchedPresentation: null,
              presentations,
            },
          ],
        });
      };
      const KILO = { id: "pres-kg", name: "Kilogramo", factor: "1", isActive: true };
      const BOLSA_1 = { id: "pres-1k", name: "Bolsa 1 Kg", factor: "1", isActive: true };
      const BOLSA_10 = { id: "pres-10k", name: "Bolsa 10 Kg", factor: "10", isActive: true };
      const VIEJA = { id: "pres-5k", name: "Bolsa 5 Kg", factor: "5", isActive: false };

      it("ofrece «Kilogramo · Bolsa 1 Kg · Bolsa 10 Kg» y cada botón agrega su renglón con su presentación", async () => {
        const user = userEvent.setup();
        queso([KILO, BOLSA_1, VIEJA, BOLSA_10]);
        mocked.addDocumentLine.mockResolvedValue({ id: "line-2" });
        await renderDoc();
        await screen.findByText("PAR-500");

        await user.type(screen.getByLabelText(/buscar producto/i), "queso");
        const resultado = (await screen.findByText(/QUESO-OAX/)).closest("li") as HTMLElement;
        const botones = within(resultado).getAllByRole("button");

        expect(botones.map((b) => b.textContent)).toEqual([
          "Kilogramo",
          "Bolsa 1 Kg",
          "Bolsa 10 Kg",
        ]);
        // Una desactivada no se ofrece; cada botón dice de qué producto es.
        expect(within(resultado).queryByRole("button", { name: "Bolsa 5 Kg" })).toBeNull();
        expect(
          within(resultado).getByRole("button", { name: "Bolsa 10 Kg" }),
        ).toHaveAccessibleDescription(/QUESO-OAX.*Queso Oaxaca/);

        await user.click(within(resultado).getByRole("button", { name: "Bolsa 10 Kg" }));

        await waitFor(() => {
          expect(mocked.addDocumentLine).toHaveBeenCalledWith("doc-1", {
            productId: "p-queso",
            presentationId: "pres-10k",
          });
        });
      });

      it("se eligen con el teclado: Tab hasta la presentación y Enter", async () => {
        const user = userEvent.setup();
        queso([KILO, BOLSA_1, BOLSA_10]);
        mocked.addDocumentLine.mockResolvedValue({ id: "line-2" });
        await renderDoc();
        await screen.findByText("PAR-500");

        await user.type(screen.getByLabelText(/buscar producto/i), "queso");
        await screen.findByRole("button", { name: "Bolsa 1 Kg" });

        // Del buscador: «Agregar», «Kilogramo», «Bolsa 1 Kg».
        await user.tab();
        await user.tab();
        await user.tab();
        expect(screen.getByRole("button", { name: "Bolsa 1 Kg" })).toHaveFocus();
        await user.keyboard("{Enter}");

        await waitFor(() => {
          expect(mocked.addDocumentLine).toHaveBeenCalledWith("doc-1", {
            productId: "p-queso",
            presentationId: "pres-1k",
          });
        });
      });

      it("con una sola presentación activa, el resultado sigue siendo un solo botón, como hoy", async () => {
        const user = userEvent.setup();
        queso([KILO, VIEJA]);
        mocked.addDocumentLine.mockResolvedValue({ id: "line-2" });
        await renderDoc();
        await screen.findByText("PAR-500");

        await user.type(screen.getByLabelText(/buscar producto/i), "queso");
        await user.click(await screen.findByRole("button", { name: /QUESO-OAX.*Queso Oaxaca/ }));

        await waitFor(() => {
          expect(mocked.addDocumentLine).toHaveBeenCalledWith("doc-1", { productId: "p-queso" });
        });
        expect(screen.queryByRole("button", { name: "Kilogramo" })).toBeNull();
      });
    });

    /**
     * El caso que Carlos pidió por nombre: tras agregar una línea el foco
     * aterriza en la CANTIDAD, así que la siguiente pasada de pistola dispara
     * desde ahí. Esos dígitos entran en el campo antes de que nadie pueda saber
     * que era un escaneo — deshacerlo es posible, adivinarlo antes no.
     */
    it("escanear con el cursor en la cantidad agrega la línea y deja la cantidad intacta", async () => {
      const user = userEvent.setup();
      soloIbuprofeno();
      mocked.addDocumentLine.mockResolvedValue({ id: "line-2" });
      await renderDoc();
      await screen.findByText("PAR-500");

      const cantidad = screen.getByLabelText(/cantidad/i) as HTMLInputElement;
      await user.click(cantidad);
      expect(cantidad).toHaveValue(3);

      teclearComo(cantidad, "7501055300013", 60);

      await waitFor(() => {
        expect(mocked.addDocumentLine).toHaveBeenCalledWith(
          "doc-1",
          expect.objectContaining({ productId: "p2" }),
        );
      });
      // La cantidad vuelve a lo que tenía, y NO se guarda el código.
      expect(cantidad).toHaveValue(3);
      expect(mocked.updateDocumentLine).not.toHaveBeenCalled();
    });

    it("un código que no está en el catálogo avisa y no agrega nada", async () => {
      const user = userEvent.setup();
      mockedProducts.mockResolvedValue({ total: 0, page: 1, pageSize: 20, items: [] });
      await renderDoc();
      await screen.findByText("PAR-500");

      const campo = screen.getByLabelText(/buscar producto/i) as HTMLInputElement;
      await user.click(campo);
      fireEvent.input(campo, { target: { value: "7501055300013" } });
      fireEvent.submit(campo.form as HTMLFormElement);

      expect(await screen.findByRole("status")).toHaveTextContent("7501055300013");
      expect(mocked.addDocumentLine).not.toHaveBeenCalled();
    });

    it("un confirmado no ofrece el buscador", async () => {
      mocked.getDocument.mockResolvedValue(
        detalle({ status: "confirmed", reasonCode: "invoice", reference: "F-1" }),
      );
      await renderDoc();

      await screen.findByText("PAR-500");
      expect(screen.queryByLabelText(/buscar producto/i)).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/motivo/i)).not.toBeInTheDocument();
    });
  });

  describe("el panel de éxito", () => {
    /**
     * Carlos (2026-09-15): el aviso verde ya no repite el botón. Imprimir vive
     * UNA vez, en la cabecera, como en la orden de compra y en la compra.
     */
    it("tras confirmar muestra el folio, y el botón de imprimir es UNO y está en la cabecera", async () => {
      const user = userEvent.setup();
      mocked.getDocument.mockResolvedValue(detalle({ reasonCode: "invoice", reference: "F-8891" }));
      mocked.confirmDocument.mockImplementation(async () => {
        // Como el servidor real: tras confirmar, la consulta del documento ya
        // lo devuelve confirmado, y la cabecera puede ofrecer su papel.
        mocked.getDocument.mockResolvedValue(
          detalle({ status: "confirmed", reasonCode: "invoice" }),
        );
        return { document: detalle({ status: "confirmed", reasonCode: "invoice" }) };
      });
      await renderDoc();
      await screen.findByText("PAR-500");

      await user.click(screen.getByRole("button", { name: /^confirmar$/i }));
      await user.click(screen.getByRole("button", { name: /^confirmar entrada$/i }));

      const panel = await screen.findByRole("status");

      expect(within(panel).getByText(/ENT-000042/)).toBeInTheDocument();
      expect(within(panel).queryByRole("button", { name: /imprimir/i })).not.toBeInTheDocument();
      expect(screen.getAllByRole("button", { name: /imprimir/i })).toHaveLength(1);
    });
  });
});
