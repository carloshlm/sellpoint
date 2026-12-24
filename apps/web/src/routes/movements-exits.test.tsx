import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { buildAuthUser } from "@/test/auth-fixture";
import { buildWarehouse } from "@/test/warehouse-fixture";
import { createI18n } from "../i18n";
import * as inventoryApi from "../lib/inventory/api";
import type { DocumentDetail, DocumentRow } from "../lib/inventory/types";
import * as productsApi from "../lib/products/api";
import { createQueryClient } from "../lib/query-client";
import * as rbacApi from "../lib/rbac/api";
import * as warehousesApi from "../lib/warehouses/api";
import { routeTree } from "../routeTree.gen";
import { type AuthUser, useAuthStore } from "../stores/auth.store";

/**
 * F3-EXIT-02 — la cara de SALIDA de la pantalla del documento.
 *
 * Lo propio de una salida frente a una entrada: el stock puede NO alcanzar.
 * Por eso la previa muestra el disponible por línea y bloquea antes de mover
 * nada — y lo hace **sumando las líneas del mismo producto**, que es el caso
 * que se escapa cuando cada fila se mira sola.
 *
 * Y el traspaso, que no es un tipo de documento aparte: es esta misma salida
 * con motivo `transfer` y un almacén destino.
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
  moveExcessToNextLot: vi.fn(),
  importDocumentLines: vi.fn(),
}));
vi.mock("../lib/warehouses/api", () => ({ listWarehouses: vi.fn() }));
vi.mock("../lib/products/api", () => ({ listProducts: vi.fn() }));
vi.mock("../lib/rbac/api", () => ({ listUsers: vi.fn() }));

const mocked = vi.mocked(inventoryApi);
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
  available: "10",
  stockBefore: "10",
  stockAfter: "7",
  lotPlan: null,
  errors: [],
  ...overrides,
});

const detalle = (overrides: Partial<DocumentDetail> = {}): DocumentDetail => ({
  id: "doc-1",
  folio: "SAL-000124",
  type: "exit",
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
  // TRES almacenes a propósito: excluido el origen quedan dos, así que el
  // selector NO auto-elige y "sin destino" es un estado alcanzable de verdad.
  mockedWarehouses.mockResolvedValue([
    buildWarehouse(),
    buildWarehouse({ id: "w2", code: "ALM-002", name: "Bodega Norte" }),
    buildWarehouse({ id: "w3", code: "ALM-003", name: "Bodega Sur" }),
  ]);
  mockedProducts.mockReset();
  mockedProducts.mockResolvedValue({ total: 0, page: 1, pageSize: 20, items: [] });
  mockedUsers.mockReset();
  mockedUsers.mockResolvedValue([]);
  mocked.getDocument.mockResolvedValue(detalle());
  mocked.updateDocumentHeader.mockResolvedValue(detalle());
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
});

describe("La cara de salida del documento (F3-EXIT-02)", () => {
  describe("los motivos de una salida", () => {
    it("ofrece los de salida, incluido Traspaso, y ninguno de entrada", async () => {
      await renderDoc();

      const select = await screen.findByLabelText(/motivo/i);
      const opciones = within(select)
        .getAllByRole("option")
        .map((o) => o.textContent);

      expect(opciones).toEqual(
        expect.arrayContaining(["Ajuste", "Traspaso", "Merma o pérdida", "Consumo interno"]),
      );
      expect(opciones).not.toContain("Factura de compra");
      expect(opciones).not.toContain("Devolución de cliente");
    });

    /**
     * El consumo pide el ÁREA o el concepto, no un "número de referencia".
     * Reusar la etiqueta genérica dejaría a quien registra un consumo de
     * limpieza buscando qué número inventar.
     */
    it("el consumo interno pide el área o concepto", async () => {
      mocked.getDocument.mockResolvedValue(detalle({ reasonCode: "consumption" }));
      await renderDoc();

      expect(await screen.findByLabelText(/área o concepto/i)).toBeInTheDocument();
    });

    it("merma pide Nota y ofrece Autoriza", async () => {
      mocked.getDocument.mockResolvedValue(detalle({ reasonCode: "loss" }));
      await renderDoc();

      expect(await screen.findByLabelText(/nota/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/autoriza/i)).toBeInTheDocument();
    });
  });

  describe("el traspaso es esta misma salida con destino", () => {
    it("elegir traspaso muestra la sucursal destino y EXCLUYE el origen", async () => {
      mocked.getDocument.mockResolvedValue(detalle({ reasonCode: "transfer" }));
      await renderDoc();

      // Mientras carga, el destino ya es un desplegable deshabilitado con su id
      // (2026-09-14): se espera a que lleguen las opciones REALES antes de leerlas.
      await screen.findByRole("option", { name: "Bodega Norte" });
      const destino = screen.getByLabelText(/sucursal destino/i);
      const opciones = within(destino)
        .getAllByRole("option")
        .map((o) => o.textContent);

      expect(opciones).toContain("Bodega Norte");
      // El origen es Central: mandarse mercancía a sí mismo no existe, y la
      // base lo rechaza con un CHECK. Que no aparezca es la única forma
      // honesta de decirlo.
      expect(opciones).not.toContain("Central");
    });

    it("avisa que la mercancía queda en tránsito hasta que el destino confirme", async () => {
      mocked.getDocument.mockResolvedValue(detalle({ reasonCode: "transfer" }));
      await renderDoc();

      expect(await screen.findByText(/en tránsito/i)).toBeInTheDocument();
    });

    it("elegir destino guarda `linkedWarehouseId`", async () => {
      const user = userEvent.setup();
      mocked.getDocument.mockResolvedValue(detalle({ reasonCode: "transfer" }));
      await renderDoc();

      // Se elige cuando el destino ya cargó: el desplegable de carga está
      // deshabilitado y no tiene la opción (2026-09-14).
      await waitFor(() => expect(screen.getByLabelText(/sucursal destino/i)).toBeEnabled());
      await user.selectOptions(screen.getByLabelText(/sucursal destino/i), "w2");

      await waitFor(() => {
        expect(mocked.updateDocumentHeader).toHaveBeenCalledWith(
          "doc-1",
          expect.objectContaining({ linkedWarehouseId: "w2" }),
        );
      });
    });

    it("sin destino elegido no se confirma", async () => {
      mocked.getDocument.mockResolvedValue(detalle({ reasonCode: "transfer" }));
      await renderDoc();

      await screen.findByLabelText(/sucursal destino/i);
      expect(screen.getByRole("button", { name: /^confirmar$/i })).toBeDisabled();
    });

    it("tras confirmar un traspaso, el panel de éxito lleva a traspasos en tránsito", async () => {
      const user = userEvent.setup();
      mocked.getDocument.mockResolvedValue(
        detalle({ reasonCode: "transfer", linkedWarehouseId: "w2" }),
      );
      mocked.confirmDocument.mockResolvedValue({
        document: detalle({ status: "confirmed", reasonCode: "transfer" }),
      });
      await renderDoc();
      await screen.findByText("PAR-500");

      await user.click(screen.getByRole("button", { name: /^confirmar$/i }));
      await user.click(screen.getByRole("button", { name: /^confirmar salida$/i }));

      const panel = await screen.findByRole("status");
      const link = within(panel).getByRole("link", { name: /tránsito/i });

      expect(link).toHaveAttribute("href", "/movements/transfers");
    });

    /**
     * Una salida por merma no tiene destino: ofrecerlo sería ruido.
     *
     * Se busca por TEXTO y no por `queryByLabelText`: mientras el selector de
     * almacenes está cargando renderiza "Cargando…" en vez del `<select>`, así
     * que la etiqueta no apunta a ningún control y `queryByLabelText` daría
     * null aunque el campo esté ahí. La primera versión de este test pasaba
     * con el destino renderizado SIEMPRE — no tenía dientes.
     */
    it("una merma no muestra sucursal destino", async () => {
      mocked.getDocument.mockResolvedValue(detalle({ reasonCode: "loss" }));
      await renderDoc();

      await screen.findByLabelText(/nota/i);
      expect(screen.queryByText(/sucursal destino/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/en tránsito/i)).not.toBeInTheDocument();
    });
  });

  describe("el disponible por línea", () => {
    /**
     * Carlos, 2026-12-23: «10 Pieza = 10 piezas / Disponible: 180 piezas = 180
     * Pieza: siento que es muy redundante». Lo que hay ya lo dice Stock.
     */
    it("en la unidad base no repite nada: lo que hay lo dice Stock", async () => {
      const PIEZA = {
        id: "pres-pieza",
        name: "Pieza",
        factor: "1",
        allowFractionalInput: false,
        isPurchasable: true,
        isSellable: true,
        isBase: true,
      };
      const base = detalle({ reasonCode: "loss", reasonNote: "rota" });
      mocked.getDocument.mockResolvedValue({
        ...base,
        rows: [fila({ presentationId: "pres-pieza" })],
        products: base.products.map((p) => ({ ...p, presentations: [PIEZA] })),
      });
      await renderDoc();

      const filaProducto = (await screen.findByText("PAR-500")).closest("tr") as HTMLElement;

      expect(within(filaProducto).getByText("10 → 7")).toBeInTheDocument();
      expect(within(filaProducto).queryByText(/=|disponible|alcanza/i)).not.toBeInTheDocument();
    });

    /**
     * Quien saca en cajas necesita saber para cuántas cajas alcanza, no hacer
     * la división de cabeza sobre el mostrador.
     */
    it("con una caja dice cuánto es y para cuántas cajas alcanza", async () => {
      mocked.getDocument.mockResolvedValue(
        detalle({
          reasonCode: "loss",
          reasonNote: "rota",
          rows: [fila({ presentationId: "pres-caja", available: "120", quantityBase: "36" })],
        }),
      );
      await renderDoc();

      const filaProducto = (await screen.findByText("PAR-500")).closest("tr") as HTMLElement;

      expect(within(filaProducto).getByText("= 36 piezas · alcanza para 10")).toBeInTheDocument();
    });

    it("si los renglones de arriba ya pidieron de más, alcanza para 0 y no para menos", async () => {
      mocked.getDocument.mockResolvedValue(
        detalle({
          rows: [fila({ presentationId: "pres-caja", available: "-20", quantityBase: "36" })],
        }),
      );
      await renderDoc();

      expect(await screen.findByText("= 36 piezas · alcanza para 0")).toBeInTheDocument();
    });

    /**
     * El caso que se escapa cuando cada fila se valida sola: dos líneas del
     * MISMO producto, 6 + 5 sobre 10 disponibles. El servidor las encadena
     * (la segunda parte del saldo que dejó la primera) y marca la que se pasa.
     */
    it("dos líneas del mismo producto que juntas exceden el stock se marcan", async () => {
      mocked.getDocument.mockResolvedValue(
        detalle({
          reasonCode: "loss",
          reasonNote: "rota",
          rows: [
            fila({
              lineNo: 1,
              quantityInput: "6",
              quantityBase: "6",
              stockBefore: "10",
              stockAfter: "4",
              available: "10",
            }),
            fila({
              lineNo: 2,
              quantityInput: "5",
              quantityBase: "5",
              stockBefore: "4",
              stockAfter: "-1",
              available: "4",
              errors: [
                {
                  field: "quantity",
                  code: "inventory.insufficient_stock",
                  args: { sku: "PAR-500", available: "4", requested: "5" },
                },
              ],
            }),
          ],
          summary: { lines: 2, products: 1, newLots: 0, errors: 1 },
        }),
      );
      await renderDoc();

      const filas = (await screen.findAllByText("PAR-500")).map(
        (el) => el.closest("tr") as HTMLElement,
      );

      // El código ya está en la fila: el aviso no lo repite.
      expect(within(filas[1] as HTMLElement).getByText("Hay 4 y se piden 5.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^confirmar$/i })).toBeDisabled();
    });

    it.each([
      ["lo que ya quedó en negativo se lee como cero", "PAR-500", "-22", "Hay 0 y se piden 8."],
      [
        "lo que falta es de un componente: ahí sí dice de cuál",
        "HARINA",
        "2",
        "No hay suficiente existencia de «HARINA»: hay 2 y se piden 8.",
      ],
    ])("%s", async (_caso, sku, available, aviso) => {
      mocked.getDocument.mockResolvedValue(
        detalle({
          rows: [
            fila({
              errors: [
                {
                  field: "quantity",
                  code: "inventory.insufficient_stock",
                  args: { sku, available, requested: "8" },
                },
              ],
            }),
          ],
        }),
      );
      await renderDoc();

      expect(await screen.findByText(aviso)).toBeInTheDocument();
    });
  });

  /**
   * F3-EXIT-02 — el reparto FEFO y el techo de un compuesto.
   *
   * El reparto sale del MISMO `allocateFefo` que usa el confirm: lo que se ve
   * acá es de donde realmente va a salir la mercancía, no una estimación.
   */
  /**
   * Carlos (2026-12-23): «que sí te recomiende el próximo a vencer pero que
   * puedas elegir el lote que pondrás en la salida». Y ese mismo día, «un
   * renglón, un lote»: el que se ve en el selector es el que sale. Los números
   * son los de sus capturas: 50 en ST2 y 130 en ST1.
   */
  describe("elegir el lote", () => {
    const barras = (overrides: Partial<DocumentDetail["products"][number]> = {}) => ({
      id: "p1",
      sku: "PAR-500",
      name: "Oatmeal Bars",
      baseUnit: "unit",
      isComposite: false,
      tracksLots: true,
      location: null,
      availableUnits: null,
      presentations: [],
      lots: [
        { lotCode: "ST2", expiresAt: "2027-02-28T00:00:00.000Z", quantity: "50", expired: false },
        { lotCode: "ST1", expiresAt: "2027-05-28T00:00:00.000Z", quantity: "130", expired: false },
      ],
      ...overrides,
    });
    const conLotes = (
      row: Partial<DocumentRow> = {},
      overrides: Partial<DocumentDetail> = {},
    ): DocumentDetail =>
      detalle({
        reasonCode: "adjustment",
        reasonNote: "Prueba",
        rows: [
          fila({
            quantityInput: "10",
            quantityBase: "10",
            lotCode: "ST2",
            ...row,
          }),
        ],
        products: [barras()],
        ...overrides,
      });
    const opciones = (select: HTMLElement) =>
      within(select)
        .getAllByRole("option")
        .map((option) => option.textContent);

    /** Los grupos de la lista, con lo que ofrece cada uno. */
    const grupos = (select: HTMLElement) =>
      Object.fromEntries(
        [...select.querySelectorAll("optgroup")].map((group) => [group.label, opciones(group)]),
      );

    /** Un renglón que sale de lo que no tiene lote: `lotCode` va en `null`. */
    const sinLote = (quantity: string) => ({
      lotCode: null,
      lotPlan: [{ lotCode: null, expiresAt: null, location: "", quantity }],
    });

    it("abre en el lote del renglón y ofrece cada uno con su caducidad y lo que hay", async () => {
      mocked.getDocument.mockResolvedValue(conLotes());
      await renderDoc();

      const select = await screen.findByRole("combobox", { name: "Lote" });

      expect(screen.getByRole("columnheader", { name: "Lote" })).toBeInTheDocument();
      expect(select).toHaveDisplayValue("ST2 · vence 28/02/2027 · hay 50");
      expect(grupos(select)).toEqual({
        Recomendado: ["ST2 · vence 28/02/2027 · hay 50"],
        "Otros lotes": ["ST1 · vence 28/05/2027 · hay 130"],
      });
      expect(screen.queryByRole("button", { name: /al siguiente lote/ })).not.toBeInTheDocument();
    });

    /** Lo sin lote sale primero (Carlos, 2026-10-31), también antes de escribir la cantidad. */
    it("con existencias sin lote, eso es lo recomendado y se puede elegir", async () => {
      const products = [barras({ unlotted: "5" })];
      mocked.getDocument.mockResolvedValue(
        conLotes({ quantityInput: null, quantityBase: null }, { products }),
      );
      mocked.updateDocumentLine.mockResolvedValue({});
      await renderDoc();

      const select = await screen.findByRole("combobox", { name: "Lote" });
      expect(select).toHaveDisplayValue("ST2 · vence 28/02/2027 · hay 50");
      expect(grupos(select)).toEqual({
        Recomendado: ["Sin lote · hay 5"],
        "Otros lotes": ["ST2 · vence 28/02/2027 · hay 50", "ST1 · vence 28/05/2027 · hay 130"],
      });

      await userEvent.selectOptions(select, "Sin lote · hay 5");
      expect(mocked.updateDocumentLine).toHaveBeenCalledWith("doc-1", "line-1", {
        lotCode: null,
        location: null,
        expiresAt: null,
      });
    });

    it("lo sin lote que no alcanza también se avisa", async () => {
      mocked.getDocument.mockResolvedValue(
        conLotes(
          {
            ...sinLote("5"),
            errors: [
              {
                field: "quantity",
                code: "inventory.insufficient_unlotted_stock",
                args: { sku: "PAR-500", available: "5", requested: "10" },
              },
            ],
          },
          { products: [barras({ unlotted: "5" })] },
        ),
      );
      await renderDoc();

      expect(await screen.findByText("Sin lote hay 5 y se piden 10.")).toBeInTheDocument();
      expect(screen.getByRole("combobox", { name: "Lote" })).toHaveDisplayValue("Sin lote · hay 5");
    });

    /** Los borradores de antes de «un renglón, un lote» no tienen su lote escrito. */
    it("un renglón sin lote escrito enseña el lote del que va a salir", async () => {
      mocked.getDocument.mockResolvedValue(
        conLotes({
          lotCode: null,
          lotPlan: [
            { lotCode: "ST2", expiresAt: "2027-02-28", location: "O-01-02", quantity: "10" },
          ],
        }),
      );
      await renderDoc();

      expect(await screen.findByRole("combobox", { name: "Lote" })).toHaveDisplayValue(
        "ST2 · vence 28/02/2027 · hay 50",
      );
    });

    /**
     * Carlos, 2026-12-23: «si pongo más piezas de las que un lote tiene creo
     * que debería marcar error, ¿no? para que agregue otra línea con el
     * siguiente lote». Pidió 160 y ST2 tiene 50.
     */
    describe("si el lote no alcanza", () => {
      const deMas = (row: Partial<DocumentRow> = {}) =>
        fila({
          quantityInput: "160",
          quantityBase: "160",
          lotCode: "ST2",
          excess: { quantity: "110", nextLotCode: "ST1" },
          errors: [
            {
              field: "quantity",
              code: "inventory.insufficient_lot_stock",
              args: { sku: "PAR-500", lotCode: "ST2", available: "50", requested: "160" },
            },
          ],
          ...row,
        });
      const renglon = (lineNo: number, lotCode: string, quantity: string) =>
        fila({
          id: `line-${lineNo}`,
          lineNo,
          lotCode,
          quantityInput: quantity,
          quantityBase: quantity,
          excess: null,
        });
      const documento = (...rows: DocumentRow[]) =>
        conLotes(
          {},
          {
            rows,
            summary: {
              lines: rows.length,
              products: 1,
              newLots: 0,
              errors: rows.filter((row) => row.errors.length > 0).length,
            },
          },
        );
      const cantidades = () =>
        screen
          .getAllByRole("spinbutton", { name: "Cantidad" })
          .map((input) => (input as HTMLInputElement).value);
      /** Más que la espera del autoguardado (400 ms). */
      const esperaAlAutoguardado = () => new Promise((resolve) => setTimeout(resolve, 700));

      it("lo dice, no deja confirmar y ofrece pasar lo que falta al siguiente", async () => {
        mocked.getDocument.mockResolvedValue(documento(deMas()));
        mocked.moveExcessToNextLot.mockResolvedValue({ id: "line-2" });
        await renderDoc();

        expect(await screen.findByText("ST2 tiene 50 y se piden 160.")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Confirmar" })).toBeDisabled();

        mocked.getDocument.mockResolvedValue(
          documento(renglon(1, "ST2", "50"), renglon(2, "ST1", "110")),
        );
        await userEvent.click(screen.getByRole("button", { name: "Pasar 110 al siguiente lote" }));

        expect(mocked.moveExcessToNextLot).toHaveBeenCalledExactlyOnceWith("doc-1", "line-1");
        await waitFor(() => expect(cantidades()).toEqual(["50", "110"]));
        expect(
          screen
            .getAllByRole("combobox", { name: "Lote" })
            .map((select) => (select as HTMLSelectElement).value),
        ).toEqual(["ST2", "ST1"]);
        // El cursor queda en el renglón que se abrió.
        await waitFor(() =>
          expect(screen.getAllByRole("spinbutton", { name: "Cantidad" })[1]).toHaveFocus(),
        );
        // El campo decía 160: sin tomar lo nuevo, el autoguardado lo regresaría.
        await esperaAlAutoguardado();
        expect(mocked.updateDocumentLine).not.toHaveBeenCalled();
      });

      it("si el siguiente lote ya tiene renglón, ahí se ve la suma", async () => {
        mocked.getDocument.mockResolvedValue(documento(deMas(), renglon(2, "ST1", "20")));
        mocked.moveExcessToNextLot.mockResolvedValue({ id: "line-2" });
        await renderDoc();
        const boton = await screen.findByRole("button", { name: "Pasar 110 al siguiente lote" });

        mocked.getDocument.mockResolvedValue(
          documento(renglon(1, "ST2", "50"), renglon(2, "ST1", "130")),
        );
        await userEvent.click(boton);

        await waitFor(() => expect(cantidades()).toEqual(["50", "130"]));
        await esperaAlAutoguardado();
        expect(mocked.updateDocumentLine).not.toHaveBeenCalled();
      });

      it("espera a que se guarde la cantidad que se está escribiendo", async () => {
        mocked.getDocument.mockResolvedValue(documento(deMas()));
        mocked.updateDocumentLine.mockResolvedValue({});
        await renderDoc();
        const boton = await screen.findByRole("button", { name: "Pasar 110 al siguiente lote" });
        expect(boton).toBeEnabled();

        mocked.getDocument.mockResolvedValue(
          documento(
            deMas({
              quantityInput: "1600",
              quantityBase: "1600",
              excess: { quantity: "1550", nextLotCode: "ST1" },
            }),
          ),
        );
        await userEvent.type(screen.getByRole("spinbutton", { name: "Cantidad" }), "0");
        expect(boton).toBeDisabled();

        expect(
          await screen.findByRole("button", { name: "Pasar 1550 al siguiente lote" }),
        ).toBeEnabled();
      });

      it("si ya no hay otro lote, queda el aviso y nada que pasar", async () => {
        mocked.getDocument.mockResolvedValue(documento(deMas({ excess: null })));
        await renderDoc();

        expect(await screen.findByText("ST2 tiene 50 y se piden 160.")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /al siguiente lote/ })).not.toBeInTheDocument();
      });

      /** Carlos, 2026-12-23: pidió 200 y entre todos los lotes hay 180. */
      it("si no alcanza ni con todos los lotes, dice cuánto queda en total", async () => {
        const total = (available: string) =>
          deMas({
            quantityInput: "200",
            quantityBase: "200",
            excess: null,
            errors: [
              {
                field: "quantity",
                code: "inventory.insufficient_stock",
                args: { sku: "PAR-500", available, requested: "200" },
              },
            ],
          });
        mocked.getDocument.mockResolvedValue(
          documento(total("180"), { ...total("1"), id: "line-2", lineNo: 2 }),
        );
        await renderDoc();

        expect(
          await screen.findByText("Solo quedan 180 en total y se piden 200."),
        ).toBeInTheDocument();
        expect(screen.getByText("Solo queda 1 en total y se piden 200.")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /al siguiente lote/ })).not.toBeInTheDocument();
      });

      it("si no se pudo pasar, dice por qué", async () => {
        mocked.getDocument.mockResolvedValue(documento(deMas()));
        mocked.moveExcessToNextLot.mockRejectedValue({ message: "Se cayó la red." });
        await renderDoc();

        await userEvent.click(
          await screen.findByRole("button", { name: "Pasar 110 al siguiente lote" }),
        );

        expect(await screen.findByRole("alert")).toHaveTextContent("Se cayó la red.");
        expect(cantidades()).toEqual(["160"]);
      });

      /** El servidor sí lo pasó, pero la respuesta no llegó: el error no debe deshacerlo. */
      it("si solo se perdió la respuesta, los campos toman lo que quedó guardado", async () => {
        mocked.getDocument.mockResolvedValue(documento(deMas(), renglon(2, "ST1", "20")));
        mocked.moveExcessToNextLot.mockRejectedValue({ message: "Se cayó la red." });
        await renderDoc();
        const boton = await screen.findByRole("button", { name: "Pasar 110 al siguiente lote" });

        mocked.getDocument.mockResolvedValue(
          documento(renglon(1, "ST2", "50"), renglon(2, "ST1", "130")),
        );
        await userEvent.click(boton);

        await waitFor(() => expect(cantidades()).toEqual(["50", "130"]));
        await esperaAlAutoguardado();
        expect(mocked.updateDocumentLine).not.toHaveBeenCalled();
      });

      /** La recarga de lo que uno mismo guardó no es un cambio de alguien más. */
      it("regresar a la cantidad de antes mientras se guarda otra no se pierde", async () => {
        mocked.getDocument.mockResolvedValue(documento(renglon(1, "ST2", "3")));
        let guardado: (value: unknown) => void = () => {};
        mocked.updateDocumentLine.mockReturnValueOnce(
          new Promise((resolve) => {
            guardado = resolve;
          }),
        );
        mocked.updateDocumentLine.mockResolvedValue({});
        await renderDoc();
        const campo = await screen.findByRole("spinbutton", { name: "Cantidad" });

        fireEvent.change(campo, { target: { value: "5" } });
        await waitFor(() =>
          expect(mocked.updateDocumentLine).toHaveBeenCalledWith("doc-1", "line-1", {
            quantity: 5,
          }),
        );
        fireEvent.change(campo, { target: { value: "3" } });
        mocked.getDocument.mockResolvedValue(documento(renglon(1, "ST2", "5")));
        guardado({});

        await waitFor(() =>
          expect(mocked.updateDocumentLine).toHaveBeenLastCalledWith("doc-1", "line-1", {
            quantity: 3,
          }),
        );
        expect(campo).toHaveValue(3);
      });

      it("a granel dice la unidad; en cajas, cuántas cajas", async () => {
        const kilo = { ...CAJA, id: "pres-kg", name: "Kilogramo", factor: "1", isBase: true };
        mocked.getDocument.mockResolvedValue(
          conLotes(
            {},
            {
              rows: [
                deMas({
                  presentationId: "pres-kg",
                  excess: { quantity: "1.5", nextLotCode: "ST1" },
                }),
                deMas({
                  id: "line-2",
                  lineNo: 2,
                  presentationId: "pres-caja",
                  excess: { quantity: "2", nextLotCode: "ST1" },
                }),
              ],
              products: [barras({ baseUnit: "kg", presentations: [kilo, CAJA] })],
            },
          ),
        );
        await renderDoc();

        expect(
          (await screen.findAllByRole("button", { name: /al siguiente lote/ })).map(
            (boton) => boton.textContent,
          ),
        ).toEqual(["Pasar 1.500 kilogramos al siguiente lote", "Pasar 2 al siguiente lote"]);
      });

      it("quien solo consulta lee el aviso, sin el botón", async () => {
        mocked.getDocument.mockResolvedValue(documento(deMas()));
        await renderDoc(["inventory:read"]);

        expect(await screen.findByText("ST2 tiene 50 y se piden 160.")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /al siguiente lote/ })).not.toBeInTheDocument();
      });
    });

    /** El buscador encuentra solo este producto. */
    const buscaBarras = () =>
      mockedProducts.mockResolvedValue({
        total: 1,
        page: 1,
        pageSize: 20,
        items: [
          {
            id: "p1",
            sku: "PAR-500",
            name: "Oatmeal Bars",
            baseUnit: "unit",
            isComposite: false,
            isActive: true,
            attributes: {},
            price: "20",
            taxGroupId: null,
            matchedPresentation: null,
            presentations: [],
          },
        ],
      });

    /** Un renglón sin cantidad todavía no necesita otro lote: el API devuelve ese mismo. */
    it("agregar otra vez un producto sin cantidad regresa el cursor a su renglón", async () => {
      mocked.getDocument.mockResolvedValue(conLotes({ quantityInput: null, quantityBase: null }));
      buscaBarras();
      mocked.addDocumentLine.mockResolvedValue({ id: "line-1" });
      await renderDoc();

      const buscador = await screen.findByLabelText(/buscar producto/i);
      for (const vez of [1, 2]) {
        await userEvent.type(buscador, "PAR-500{Enter}");
        await waitFor(() => expect(mocked.addDocumentLine).toHaveBeenCalledTimes(vez));
        await waitFor(() =>
          expect(screen.getByRole("spinbutton", { name: "Cantidad" })).toHaveFocus(),
        );
      }
    });

    /** Agregar otra vez el producto abre el siguiente lote; sin otro, hay que decirlo. */
    it("al agregar un producto sin más lotes, dice por qué no se agregó", async () => {
      const aviso =
        "Todos los lotes de «PAR-500» con existencias ya tienen su renglón. Cambia la cantidad ahí.";
      mocked.getDocument.mockResolvedValue(conLotes());
      buscaBarras();
      mocked.addDocumentLine.mockRejectedValue({ message: aviso });
      await renderDoc();

      const buscador = await screen.findByLabelText(/buscar producto/i);
      await userEvent.type(buscador, "PAR-500{Enter}");

      expect(await screen.findByRole("alert")).toHaveTextContent(aviso);
      // El lote lo elige el servidor: la pantalla no manda ninguno.
      expect(mocked.addDocumentLine).toHaveBeenCalledWith("doc-1", { productId: "p1" });

      await userEvent.type(buscador, "x");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    /**
     * Carlos, 2026-12-23: «¿recomiendas que pueda agregar dos líneas con el
     * mismo lote?». No: 10 y 4 de ST2 son un renglón de 14. El lote se ve en la
     * lista, con el renglón que ya lo tiene, y no se deja elegir.
     */
    it("el lote que ya está en otro renglón se ve, pero no se puede elegir", async () => {
      mocked.getDocument.mockResolvedValue(
        conLotes(
          {},
          {
            rows: [
              fila({ quantityBase: "10", lotCode: "ST2" }),
              fila({ id: "line-2", lineNo: 2, quantityBase: "4", lotCode: "ST1" }),
            ],
          },
        ),
      );
      await renderDoc();

      const [primero, segundo] = (await screen.findAllByRole("combobox", {
        name: "Lote",
      })) as [HTMLElement, HTMLElement];
      expect(grupos(primero)).toEqual({
        Recomendado: ["ST2 · vence 28/02/2027 · hay 50"],
        "Otros lotes": ["ST1 · vence 28/05/2027 · ya está en el renglón 2"],
      });
      expect(grupos(segundo)).toEqual({
        Recomendado: ["ST1 · vence 28/05/2027 · hay 130"],
        "Otros lotes": ["ST2 · vence 28/02/2027 · ya está en el renglón 1"],
      });
      expect(within(segundo).getByRole("option", { name: /^ST1/ })).toBeEnabled();
      expect(within(segundo).getByRole("option", { name: /^ST2/ })).toBeDisabled();

      await userEvent.selectOptions(segundo, "ST2");
      expect(mocked.updateDocumentLine).not.toHaveBeenCalled();
    });

    it("lo que no tiene lote tampoco se repite", async () => {
      mocked.getDocument.mockResolvedValue(
        conLotes(
          {},
          {
            rows: [
              fila({ quantityBase: "5", ...sinLote("5") }),
              fila({ id: "line-2", lineNo: 2, quantityBase: "4", lotCode: "ST2" }),
            ],
            products: [barras({ unlotted: "20" })],
          },
        ),
      );
      await renderDoc();

      const segundo = (await screen.findAllByRole("combobox", { name: "Lote" }))[1] as HTMLElement;
      expect(
        within(segundo).getByRole("option", { name: "Sin lote · ya está en el renglón 1" }),
      ).toBeDisabled();
    });

    /** 3 cajas y 5 piezas sueltas no se suman sin convertir: son dos renglones. */
    it("en otra presentación el mismo lote sí se puede elegir", async () => {
      mocked.getDocument.mockResolvedValue(
        conLotes(
          {},
          {
            rows: [
              fila({ quantityBase: "10", lotCode: "ST2" }),
              fila({
                id: "line-2",
                lineNo: 2,
                presentationId: "pres-caja",
                quantityBase: "12",
                lotCode: "ST1",
              }),
            ],
            products: [barras({ presentations: [CAJA] })],
          },
        ),
      );
      await renderDoc();

      const segundo = (await screen.findAllByRole("combobox", { name: "Lote" }))[1] as HTMLElement;
      expect(
        within(segundo).getByRole("option", { name: "ST2 · vence 28/02/2027 · quedan 40" }),
      ).toBeEnabled();
    });

    /**
     * El renglón que viene de «Próximos a vencer» trae su ubicación y solo toma
     * lo de ahí: para lo que el lote tiene en otra hace falta un segundo renglón.
     */
    it("si el otro renglón solo toma de una ubicación, el mismo lote sí se puede elegir", async () => {
      mocked.getDocument.mockResolvedValue(
        conLotes(
          {},
          {
            rows: [
              fila({ quantityBase: "10", lotCode: "ST2", location: "O-01-02" }),
              fila({ id: "line-2", lineNo: 2, quantityBase: "4", lotCode: "ST1" }),
            ],
          },
        ),
      );
      await renderDoc();

      const [primero, segundo] = (await screen.findAllByRole("combobox", {
        name: "Lote",
      })) as [HTMLElement, HTMLElement];
      expect(
        within(segundo).getByRole("option", { name: "ST2 · vence 28/02/2027 · quedan 40" }),
      ).toBeEnabled();
      // Al revés no: elegir otro lote suelta la ubicación, y ST1 ya está completo.
      expect(within(primero).getByRole("option", { name: /^ST1/ })).toBeDisabled();
    });

    /** Los borradores que ya lo repetían siguen igual; el de abajo dice cuál es el otro. */
    it("un borrador con el lote repetido lo conserva y dice en qué renglón está", async () => {
      mocked.getDocument.mockResolvedValue(
        conLotes(
          {},
          {
            rows: [
              fila({ quantityBase: "10", lotCode: "ST2" }),
              fila({ id: "line-2", lineNo: 2, quantityBase: "4", lotCode: "ST2" }),
            ],
          },
        ),
      );
      await renderDoc();

      const [primero, segundo] = (await screen.findAllByRole("combobox", {
        name: "Lote",
      })) as [HTMLElement, HTMLElement];
      expect(primero).toHaveDisplayValue("ST2 · vence 28/02/2027 · hay 50");
      expect(segundo).toHaveDisplayValue("ST2 · vence 28/02/2027 · ya está en el renglón 1");
      expect(grupos(segundo).Recomendado).toEqual(["ST1 · vence 28/05/2027 · hay 130"]);
    });

    /**
     * Carlos, 2026-12-23: con dos renglones del mismo lote, la lista decía «hay
     * 130» y el aviso «tiene 100». Son los números de su captura, cada renglón
     * en su presentación: en la misma, el lote ya no se repite.
     */
    it("la lista resta lo que ya apartaron los renglones de arriba", async () => {
      const renglon = (lineNo: number, quantity: string, lotCode: string) =>
        fila({
          id: `line-${lineNo}`,
          lineNo,
          presentationId: `pres-${lineNo}`,
          quantityInput: quantity,
          quantityBase: quantity,
          lotCode,
        });
      mocked.getDocument.mockResolvedValue(
        conLotes(
          {},
          {
            rows: [
              renglon(1, "10", "ST2"),
              renglon(2, "30", "ST1"),
              renglon(3, "130", "ST1"),
              renglon(4, "40", "ST2"),
            ],
          },
        ),
      );
      await renderDoc();

      const selectores = await screen.findAllByRole("combobox", { name: "Lote" });
      expect(selectores.map((select) => opciones(select))).toEqual([
        ["ST2 · vence 28/02/2027 · hay 50", "ST1 · vence 28/05/2027 · hay 130"],
        ["ST2 · vence 28/02/2027 · quedan 40", "ST1 · vence 28/05/2027 · hay 130"],
        // A ST2 no le queda nada libre: el recomendado es ST1 y va primero.
        ["ST1 · vence 28/05/2027 · quedan 100", "ST2 · vence 28/02/2027 · quedan 40"],
        // Lo que el renglón 3 pide de más no deja el lote en negativo.
        ["ST2 · vence 28/02/2027 · quedan 40", "ST1 · vence 28/05/2027 · quedan 0"],
      ]);
    });

    /**
     * El recomendado es el que abriría un renglón nuevo: el que vence primero
     * de los que no tienen ya su renglón. Otro producto con el mismo código de
     * lote no cuenta.
     */
    it("con dos renglones, a cada uno le recomienda su lote", async () => {
      mocked.getDocument.mockResolvedValue(
        conLotes(
          {},
          {
            rows: [
              fila({ quantityBase: "10", lotCode: "ST2" }),
              fila({ id: "line-2", lineNo: 2, productId: "p2", quantityBase: "5", lotCode: "ST2" }),
              fila({ id: "line-3", lineNo: 3, quantityBase: "30", lotCode: "ST1" }),
            ],
            products: [barras(), barras({ id: "p2", sku: "OTRO" })],
          },
        ),
      );
      await renderDoc();

      const selectores = await screen.findAllByRole("combobox", { name: "Lote" });
      expect(selectores.map((select) => grupos(select).Recomendado)).toEqual([
        ["ST2 · vence 28/02/2027 · hay 50"],
        ["ST2 · vence 28/02/2027 · hay 50"],
        ["ST1 · vence 28/05/2027 · hay 130"],
      ]);
    });

    it("en cajas recomienda un lote donde quepa una completa", async () => {
      const lots = [
        { lotCode: "ST2", expiresAt: "2027-02-28", quantity: "5", expired: false },
        { lotCode: "ST1", expiresAt: "2027-05-28", quantity: "130", expired: false },
      ];
      mocked.getDocument.mockResolvedValue(
        conLotes(
          { presentationId: "pres-caja", lotCode: "ST1", quantityInput: "1", quantityBase: "12" },
          { products: [barras({ lots, presentations: [CAJA] })] },
        ),
      );
      await renderDoc();

      expect(grupos(await screen.findByRole("combobox", { name: "Lote" }))).toEqual({
        Recomendado: ["ST1 · vence 28/05/2027 · hay 130"],
        "Otros lotes": ["ST2 · vence 28/02/2027 · hay 5"],
      });
    });

    it("sin nada libre no recomienda ninguno", async () => {
      mocked.getDocument.mockResolvedValue(
        conLotes(
          {},
          {
            rows: [
              fila({ quantityBase: "50", lotCode: "ST2" }),
              fila({ id: "line-2", lineNo: 2, quantityBase: "130", lotCode: "ST1" }),
              fila({
                id: "line-3",
                lineNo: 3,
                presentationId: "pres-otra",
                quantityBase: "1",
                lotCode: "ST1",
              }),
            ],
          },
        ),
      );
      await renderDoc();

      const tercero = (await screen.findAllByRole("combobox", { name: "Lote" }))[2] as HTMLElement;
      expect(grupos(tercero)).toEqual({});
      expect(opciones(tercero)).toEqual([
        "ST2 · vence 28/02/2027 · quedan 0",
        "ST1 · vence 28/05/2027 · quedan 0",
      ]);
    });

    it("a granel resta sin perder decimales", async () => {
      mocked.getDocument.mockResolvedValue(
        conLotes(
          {},
          {
            rows: [
              fila({ lotCode: "Q1", quantityBase: "0.1" }),
              fila({ id: "line-2", lineNo: 2, lotCode: "Q1", quantityBase: "0.2" }),
              fila({ id: "line-3", lineNo: 3, presentationId: "pres-otra", lotCode: "Q1" }),
            ],
            products: [
              barras({
                baseUnit: "kg",
                lots: [{ lotCode: "Q1", expiresAt: null, quantity: "2.5", expired: false }],
              }),
            ],
          },
        ),
      );
      await renderDoc();

      const selectores = await screen.findAllByRole("combobox", { name: "Lote" });
      expect(opciones(selectores[2] as HTMLElement)).toEqual(["Q1 · quedan 2.200"]);
    });

    it("elegir uno lo guarda solo y suelta la ubicación y la caducidad del anterior", async () => {
      mocked.getDocument.mockResolvedValue(conLotes());
      mocked.updateDocumentLine.mockResolvedValue({});
      await renderDoc();
      const select = await screen.findByRole("combobox", { name: "Lote" });

      mocked.getDocument.mockResolvedValue(conLotes({ lotCode: "ST1" }));
      await userEvent.selectOptions(select, "ST1");

      expect(mocked.updateDocumentLine).toHaveBeenCalledWith("doc-1", "line-1", {
        lotCode: "ST1",
        location: null,
        expiresAt: null,
      });
      await waitFor(() =>
        expect(screen.getByRole("combobox", { name: "Lote" })).toHaveDisplayValue(
          "ST1 · vence 28/05/2027 · hay 130",
        ),
      );

      await userEvent.selectOptions(screen.getByRole("combobox", { name: "Lote" }), "ST2");
      expect(mocked.updateDocumentLine).toHaveBeenLastCalledWith("doc-1", "line-1", {
        lotCode: "ST2",
        location: null,
        expiresAt: null,
      });
    });

    /**
     * La fila guarda sola lo que se teclea en una ENTRADA (lote, caducidad y
     * ubicación). En una salida esos campos no existen, y su autoguardado
     * devolvía la línea a lo de antes medio segundo después de elegir.
     */
    it("lo elegido se queda: la fila no vuelve a guardar lo de antes", async () => {
      mocked.getDocument.mockResolvedValue(
        conLotes({ location: "O-01-02", expiresAt: "2027-02-28" }),
      );
      mocked.updateDocumentLine.mockResolvedValue({});
      await renderDoc();
      const select = await screen.findByRole("combobox", { name: "Lote" });

      mocked.getDocument.mockResolvedValue(conLotes({ lotCode: "ST1" }));
      await userEvent.selectOptions(select, "ST1");
      await waitFor(() => expect(mocked.getDocument).toHaveBeenCalledTimes(2));
      // Más que la espera del autoguardado (400 ms).
      await new Promise((resolve) => setTimeout(resolve, 700));

      expect(mocked.updateDocumentLine.mock.calls).toEqual([
        ["doc-1", "line-1", { lotCode: "ST1", location: null, expiresAt: null }],
      ]);
    });

    it("si no se pudo guardar, lo dice y regresa al lote que estaba", async () => {
      mocked.getDocument.mockResolvedValue(conLotes());
      mocked.updateDocumentLine.mockRejectedValue({ message: "Se cayó la red." });
      await renderDoc();

      await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Lote" }), "ST1");

      expect(await screen.findByText("Se cayó la red.")).toBeInTheDocument();
      expect(screen.getByRole("combobox", { name: "Lote" })).toHaveValue("ST2");
    });

    it("un lote vencido se ofrece y dice que ya venció", async () => {
      mocked.getDocument.mockResolvedValue(
        conLotes(
          { lotCode: "SF" },
          {
            products: [
              barras({
                lots: [
                  { lotCode: "ST0", expiresAt: "2026-01-31", quantity: "3", expired: true },
                  { lotCode: "SF", expiresAt: null, quantity: "7", expired: false },
                ],
              }),
            ],
          },
        ),
      );
      await renderDoc();

      expect(opciones(await screen.findByRole("combobox", { name: "Lote" }))).toEqual([
        "ST0 · venció 31/01/2026 · hay 3",
        "SF · hay 7",
      ]);
    });

    it("un lote elegido que ya no tiene existencias sigue a la vista, con su aviso", async () => {
      mocked.getDocument.mockResolvedValue(
        conLotes({
          lotCode: "ST9",
          errors: [
            {
              field: "lotCode",
              code: "inventory.insufficient_lot_stock",
              args: { lotCode: "ST9", available: "0", requested: "10" },
            },
          ],
        }),
      );
      await renderDoc();

      expect(await screen.findByRole("combobox", { name: "Lote" })).toHaveDisplayValue(
        "ST9 · hay 0",
      );
      expect(screen.getByText("ST9 tiene 0 y se piden 10.")).toBeInTheDocument();
    });

    /** El lector escribe como un teclado: con el foco en el selector, sus dígitos cambiarían el lote. */
    it("escanear con el foco en el selector no cambia el lote", async () => {
      mocked.getDocument.mockResolvedValue(conLotes());
      await renderDoc();
      const select = await screen.findByRole("combobox", { name: "Lote" });

      const letra = createEvent.keyDown(select, { key: "S" });
      fireEvent(select, letra);
      expect(letra.defaultPrevented).toBe(true);
      for (const key of ["ArrowDown", "Tab", " ", "Enter"]) {
        const tecla = createEvent.keyDown(select, { key });
        fireEvent(select, tecla);
        expect(tecla.defaultPrevented).toBe(false);
      }
    });

    it("sin productos con lote no hay columna", async () => {
      mocked.getDocument.mockResolvedValue(detalle({ reasonCode: "loss", reasonNote: "rota" }));
      await renderDoc();

      await screen.findByText("PAR-500");
      expect(screen.queryByRole("columnheader", { name: "Lote" })).not.toBeInTheDocument();
    });

    it("si todo lo que hay es sin lote, lo dice y no hay selector", async () => {
      mocked.getDocument.mockResolvedValue(
        conLotes(sinLote("10"), { products: [barras({ lots: [], unlotted: "12" })] }),
      );
      await renderDoc();

      expect(await screen.findByRole("cell", { name: "Sin lote" })).toBeInTheDocument();
      expect(screen.queryByRole("combobox", { name: "Lote" })).not.toBeInTheDocument();
    });

    it("solo el producto que lleva lote tiene selector; el que no tiene de dónde elegir, un guion", async () => {
      mocked.getDocument.mockResolvedValue(
        conLotes(
          {},
          {
            rows: [
              fila({ lotCode: "ST2" }),
              fila({ id: "line-2", lineNo: 2, productId: "p2", sku: "AGUA" }),
              fila({ id: "line-3", lineNo: 3, productId: "p3", sku: "SIN-SALDO" }),
            ],
            products: [
              barras(),
              barras({ id: "p2", sku: "AGUA", tracksLots: false, lots: undefined }),
              barras({ id: "p3", sku: "SIN-SALDO", lots: [] }),
            ],
          },
        ),
      );
      await renderDoc();

      await screen.findByText("AGUA");
      expect(screen.getAllByRole("combobox", { name: "Lote" })).toHaveLength(1);
      for (const sku of ["AGUA", "SIN-SALDO"]) {
        const renglon = screen.getByText(sku).closest("tr") as HTMLElement;
        expect(within(renglon).getByRole("cell", { name: "—" })).toBeInTheDocument();
      }
    });

    /** «Consulta» abre el documento con `inventory:read`, sin poder moverlo. */
    it("quien solo consulta lee de qué lote saldrá el borrador, sin selector", async () => {
      mocked.getDocument.mockResolvedValue(conLotes());
      await renderDoc(["inventory:read"]);

      expect(await screen.findByRole("columnheader", { name: "Lote" })).toBeInTheDocument();
      expect(screen.queryByRole("combobox", { name: "Lote" })).not.toBeInTheDocument();
      expect(screen.getByRole("cell", { name: "ST2 · vence 28/02/2027" })).toBeInTheDocument();
    });

    /** Al confirmar, cada renglón queda con el lote del que salió. */
    it("en una salida confirmada se lee el lote del que salió, sin selector", async () => {
      mocked.getDocument.mockResolvedValue(
        conLotes(
          {},
          {
            status: "confirmed",
            confirmedAt: "2026-12-23T22:52:00.000Z",
            rows: [
              fila({ lotCode: "ST1", available: null }),
              fila({ id: "line-2", lineNo: 2, available: null }),
            ],
            products: [barras({ lots: undefined })],
          },
        ),
      );
      await renderDoc();

      expect(await screen.findByRole("columnheader", { name: "Lote" })).toBeInTheDocument();
      expect(screen.queryByRole("combobox", { name: "Lote" })).not.toBeInTheDocument();
      expect(screen.getByRole("cell", { name: "ST1" })).toBeInTheDocument();
      // Sin lote escrito no se sabe de cuál salió: así quedaron las de antes.
      const segunda = screen.getAllByRole("row")[2] as HTMLElement;
      expect(within(segunda).getByRole("cell", { name: "—" })).toBeInTheDocument();
    });
  });

  describe("un producto compuesto", () => {
    it("avisa que se descuentan sus componentes y cuántas unidades se pueden armar", async () => {
      mocked.getDocument.mockResolvedValue(
        detalle({
          reasonCode: "consumption",
          reference: "cocina",
          products: [
            {
              id: "p1",
              sku: "PAR-500",
              name: "Pan",
              baseUnit: "unit",
              isComposite: true,
              tracksLots: false,
              location: null,
              availableUnits: 3,
              presentations: [],
            },
          ],
        }),
      );
      await renderDoc();

      const filaProducto = (await screen.findByText("PAR-500")).closest("tr") as HTMLElement;

      expect(within(filaProducto).getByText(/se descontarán sus componentes/i)).toBeInTheDocument();
      // El techo son las unidades ARMABLES con lo que hay EN ESTE almacén.
      expect(within(filaProducto).getByText(/se pueden armar 3/i)).toBeInTheDocument();
    });
  });

  /**
   * F10-BULK-07 y 08 — lo mismo que en una entrada: el buscador ofrece cada
   * presentación como botón y el producto con varios renglones lleva su
   * resumen. Un traspaso es esta misma salida, así que también lo tiene.
   */
  describe("varias presentaciones del mismo producto", () => {
    const QUESO_PRODUCT = {
      id: "p-queso",
      sku: "QUESO-OAX",
      name: "Queso Oaxaca",
      baseUnit: "kg",
      isComposite: false,
      tracksLots: false,
      location: null,
      availableUnits: null,
      presentations: [
        {
          id: "pres-kg",
          name: "Kilogramo",
          factor: "1",
          allowFractionalInput: true,
          isPurchasable: true,
          isSellable: true,
        },
        {
          id: "pres-1k",
          name: "Bolsa 1 Kg",
          factor: "1",
          allowFractionalInput: false,
          isPurchasable: true,
          isSellable: true,
        },
      ],
    };

    it("en un traspaso, el buscador también ofrece cada presentación activa", async () => {
      const user = userEvent.setup();
      mocked.getDocument.mockResolvedValue(
        detalle({ reasonCode: "transfer", linkedWarehouseId: "w2" }),
      );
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
            presentations: [
              { id: "pres-kg", name: "Kilogramo", factor: "1", isActive: true },
              { id: "pres-1k", name: "Bolsa 1 Kg", factor: "1", isActive: true },
            ],
          },
        ],
      });
      mocked.addDocumentLine.mockResolvedValue({ id: "line-2" });
      await renderDoc();
      await screen.findByText("PAR-500");

      await user.type(screen.getByLabelText(/buscar producto/i), "queso");
      await user.click(await screen.findByRole("button", { name: "Bolsa 1 Kg" }));

      await waitFor(() => {
        expect(mocked.addDocumentLine).toHaveBeenCalledWith("doc-1", {
          productId: "p-queso",
          presentationId: "pres-1k",
        });
      });
    });

    it("el resumen del producto resta: la salida dice el signo negativo", async () => {
      mocked.getDocument.mockResolvedValue(
        detalle({
          reasonCode: "loss",
          reasonNote: "se echó a perder",
          rows: [
            fila({
              id: "line-1",
              lineNo: 1,
              productId: "p-queso",
              sku: "QUESO-OAX",
              presentationId: "pres-1k",
              quantityInput: "1",
              quantityBase: "1",
              available: "5",
              stockBefore: "5",
              stockAfter: "4",
            }),
            fila({
              id: "line-2",
              lineNo: 2,
              productId: "p-queso",
              sku: "QUESO-OAX",
              presentationId: "pres-kg",
              quantityInput: "0.6",
              quantityBase: "0.6",
              available: "4",
              stockBefore: "4",
              stockAfter: "3.4",
            }),
          ],
          products: [QUESO_PRODUCT],
          summary: { lines: 2, products: 1, newLots: 0, errors: 0 },
        }),
      );
      await renderDoc();

      expect(
        await screen.findByText(
          "Queso Oaxaca · 2 renglones · −1.600 kilogramos · existencias 5 → 3.400 kilogramos",
        ),
      ).toBeInTheDocument();
    });
  });
});
