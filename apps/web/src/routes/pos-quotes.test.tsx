import { MODULE_KEYS, type SaleChannel } from "@sellpoint/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import esCommon from "@/i18n/es/common.json";
import type { AuthUser } from "@/stores/auth.store";
import { useAuthStore } from "@/stores/auth.store";
import { useCartStore } from "@/stores/cart.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { giveSeveralBranches } from "@/test/branches";
import { expectRowActionsColumn } from "@/test/row-actions";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { createI18n } from "../i18n";
import * as posApi from "../lib/pos/api";
import { posFolioLink } from "../lib/pos/folio-link";
import { createQueryClient } from "../lib/query-client";
import * as warehousesApi from "../lib/warehouses/api";
import { routeTree } from "../routeTree.gen";

/**
 * F4-QUOTE-03 y F4-QUOTE-04 — cotizar y cargar.
 *
 * Las dos reglas que se protegen: **cotizar no exige turno de caja** —es
 * responder "¿cuánto me sale?", no una operación— y **al cargarla, lo que
 * cambió se VE antes de cobrar**: los precios se releen del catálogo y la
 * disponibilidad se resuelve contra el almacén del turno, que puede no ser el
 * de la cotización.
 */
vi.mock("../lib/pos/api", () => ({
  getSession: vi.fn(),
  openSession: vi.fn(),
  getSessionTotals: vi.fn(),
  closeSession: vi.fn(),
  lookup: vi.fn(),
  createSale: vi.fn(),
  listSales: vi.fn(),
  cancelSale: vi.fn(),
  printTicket: vi.fn(),
  createQuote: vi.fn(),
  listQuotes: vi.fn(),
  cancelQuote: vi.fn(),
  getQuoteForSale: vi.fn(),
  // El cobro pide los canales del negocio (F10-CHANNEL-09): sin canales, el
  // cobro de siempre.
  listSaleChannels: vi.fn().mockResolvedValue([]),
  // «Abrir turno» y el armador piden SU lista de sucursales (F10-MANFIX-08).
  listPosWarehouses: vi.fn(),
  listQuoteWarehouses: vi.fn(),
}));
// `listScopedWarehouses` NO existe: el alcance se pide con
// `listWarehouses({ scoped: true })`. El mock la declaraba y nadie lo notaba
// porque ningún test la USABA — un mock de una función inexistente es una
// mentira que solo se descubre cuando alguien intenta apoyarse en ella.
vi.mock("../lib/warehouses/api", () => ({
  listWarehouses: vi.fn(),
}));

const mocked = vi.mocked(posApi);
const mockedWarehouses = vi.mocked(warehousesApi);

const PIEZA: posApi.LookupPresentation = {
  id: "pres-pieza",
  name: "Pieza",
  factor: "1",
  price: "15.00",
  barcode: null,
  isDefaultSale: true,
  allowFractionalInput: false,
  isBase: true,
};

const AGUA: posApi.LookupProductItem = {
  type: "product",
  matchedBy: "text",
  id: "prod-agua",
  sku: "AGUA",
  name: "Agua mineral",
  baseUnit: "unit",
  isComposite: false,
  available: "50",
  expired: "0",
  presentations: [PIEZA],
  matchedPresentationId: null,
};

const demoUser = (permissions: string[], extra: Partial<AuthUser> = {}): AuthUser =>
  buildAuthUser({
    email: "cajero@demo.test",
    defaultWarehouseId: "w1",
    permissions,
    tenant: buildTenantBlock({ id: "t1", name: "Demo" }),
    ...extra,
  });

const sesion = (): posApi.CashboxSession => ({
  id: "s1",
  folio: "TUR-000001",
  warehouseId: "w1",
  status: "open",
  openedAt: "2026-08-21T15:00:00.000Z",
  closedAt: null,
  openingCash: "0",
  declaredCash: null,
  calculatedCash: null,
  cashDifference: null,
  closingNote: null,
  warehouse: { id: "w1", name: "Almacén Centro" },
});

const cotizacion = (overrides: Partial<posApi.QuoteRow> = {}): posApi.QuoteRow => ({
  id: "quote-1",
  folio: "COT-000001",
  warehouseId: "w1",
  status: "open",
  total: "30.00",
  note: null,
  createdAt: "2026-08-21T16:00:00.000Z",
  lines: [],
  warehouse: { id: "w1", name: "Almacén Centro" },
  author: { id: "u1", name: "Ana Pérez" },
  sourceModule: null,
  ...overrides,
});

/** El renglón de la lista con ese folio. */
const filaDe = (folio: string) => screen.getByText(folio).closest("tr") as HTMLElement;

const paraVender = (overrides: Partial<posApi.QuoteForSale> = {}): posApi.QuoteForSale => ({
  id: "quote-1",
  folio: "COT-000001",
  status: "open",
  warehouseId: "w1",
  note: null,
  quotedTotal: "30.00",
  lines: [
    {
      lineNo: 1,
      productId: "prod-agua",
      serviceId: null,
      presentationId: PIEZA.id,
      description: "Agua mineral — Pieza",
      quantity: "2",
      quotedUnitPrice: "15",
      unitPrice: "15",
      unavailable: false,
      shortfall: null,
      item: AGUA,
    },
  ],
  ...overrides,
});

async function renderRuta(path: string, permissions: string[], extra: Partial<AuthUser> = {}) {
  useAuthStore.getState().setAuth("jwt", demoUser(permissions, extra));
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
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

describe("Cotización (F4-QUOTE-03 / F4-QUOTE-04)", () => {
  /**
   * La paginación de VERDAD (Carlos, 2026-08-25): el server siempre recortó a
   * 20 y la pantalla no lo decía — la cotización 21 desaparecía en silencio.
   */
  /**
   * F9-CLINIC-16 — una cotización emitida por un módulo dice de dónde vino.
   * El POS no sabe qué es «medical_clinic»: traduce la clave si existe.
   */
  // Carlos (2026-11-01): toda columna de acciones lleva su título.
  it("la última columna se titula «Acciones» y Reimprimir / Cancelar van en una línea", async () => {
    mocked.listQuotes.mockResolvedValue({
      rows: [cotizacion({ id: "q2", folio: "COT-000002" })],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    await renderRuta("/pos/quotes", ["pos:quote"]);
    await screen.findByText("COT-000002");

    expectRowActionsColumn(screen.getByRole("button", { name: "Reimprimir" }));
  });

  // Carlos (2026-09-02): un instante se ve en la hora del NEGOCIO, no en la del
  // navegador (16:00 UTC = 01:00 del 22 en Tokio, UTC+9 sin horario de verano).
  it("la fecha y hora de la cotización salen en la zona del negocio, no en la del navegador", async () => {
    mocked.listQuotes.mockResolvedValue({ rows: [cotizacion()], total: 1, page: 1, pageSize: 20 });
    await renderRuta("/pos/quotes", ["pos:quote"], {
      tenant: buildTenantBlock({ id: "t1", name: "Demo", timezone: "Asia/Tokyo" }),
    });

    expect(await screen.findByText("22/8/26 1:00")).toBeInTheDocument();
  });

  it("la lista dice de dónde vino una cotización emitida por un módulo", async () => {
    mocked.listQuotes.mockResolvedValue({
      rows: [
        cotizacion({ sourceModule: "medical_clinic" }),
        cotizacion({ id: "q2", folio: "COT-000002" }),
      ],
      total: 2,
      page: 1,
      pageSize: 20,
    });
    await renderRuta("/pos/quotes", ["pos:quote"]);
    await screen.findByText("COT-000002");
    expect(filaDe("COT-000001")).toHaveTextContent("Consultorio Médico");
    expect(screen.getAllByText("Consultorio Médico")).toHaveLength(1);
  });

  /**
   * QA del restaurante (2026-11-28): con «De un módulo», la del restaurante
   * decía «restaurant», en inglés y crudo. El nombre sale del mismo catálogo
   * que el menú y el backoffice, para TODO módulo: la caja no sabe de módulos
   * (ley 16) y no lleva una lista propia que se quede atrás.
   */
  it("cada módulo se nombra como en el menú, nunca con su clave: «Restaurante», no «restaurant»", async () => {
    mocked.listQuotes.mockResolvedValue({
      rows: MODULE_KEYS.map((key, i) =>
        cotizacion({ id: `q-${key}`, folio: `COT-00010${i}`, sourceModule: key }),
      ),
      total: MODULE_KEYS.length,
      page: 1,
      pageSize: 20,
    });
    await renderRuta("/pos/quotes", ["pos:quote"]);
    await screen.findByText("COT-000100");

    const nombres = MODULE_KEYS.map(
      (_key, i) => filaDe(`COT-00010${i}`).querySelector("td")?.textContent ?? "",
    );
    expect(nombres).toEqual(
      MODULE_KEYS.map((key, i) => `COT-00010${i}${esCommon.layout.nav.modules[key].group}`),
    );
    expect(filaDe(`COT-00010${MODULE_KEYS.indexOf("restaurant")}`)).toHaveTextContent(
      "Restaurante",
    );
    for (const key of MODULE_KEYS) {
      expect(screen.queryByText(key, { exact: true })).toBeNull();
    }
  });

  describe("la paginación (2026-08-25)", () => {
    it("con más de una página, pasar de página consulta al servidor", async () => {
      mocked.listQuotes.mockResolvedValue({
        rows: [cotizacion()],
        total: 45,
        page: 1,
        pageSize: 20,
      });
      await renderRuta("/pos/quotes", ["pos:quote"]);
      await screen.findByText("COT-000001");
      const user = userEvent.setup();

      await user.click(screen.getByRole("button", { name: /siguiente/i }));

      await waitFor(() =>
        expect(mocked.listQuotes).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })),
      );
    });

    it("cambiar el filtro de estado vuelve a la página 1", async () => {
      mocked.listQuotes.mockResolvedValue({
        rows: [cotizacion()],
        total: 45,
        page: 1,
        pageSize: 20,
      });
      await renderRuta("/pos/quotes", ["pos:quote"]);
      await screen.findByText("COT-000001");
      const user = userEvent.setup();

      await user.click(screen.getByRole("button", { name: /siguiente/i }));
      await user.selectOptions(screen.getByLabelText(/estado/i), "open");

      await waitFor(() =>
        expect(mocked.listQuotes).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 })),
      );
    });
  });

  /**
   * F10-MANFIX-12 — **Cancelar** en la lista actuaba de un clic, mientras que
   * cancelar una venta pide confirmación. Y no tiene vuelta atrás: el papel
   * que el cliente se llevó deja de cobrarse. Ahora pregunta con el mismo
   * aviso que la venta, que nombra el folio para ver que se apuntó a la fila
   * correcta.
   */
  describe("cancelar desde la lista (F10-MANFIX-12)", () => {
    const AVISO = "Cancelar la cotización COT-000001";

    beforeEach(() => {
      mocked.listQuotes.mockResolvedValue({
        rows: [cotizacion()],
        total: 1,
        page: 1,
        pageSize: 20,
      });
    });

    async function abrirAviso() {
      await renderRuta("/pos/quotes", ["pos:quote"]);
      await screen.findByText("COT-000001");
      await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
      return screen.findByRole("alertdialog", { name: AVISO });
    }

    it("el clic abre el aviso, a lo ancho de la tabla, y NO cancela", async () => {
      const aviso = await abrirAviso();

      expect(aviso).toHaveTextContent(
        "La cotización COT-000001 deja de valer: si el cliente regresa con el papel, ya no se podrá cobrar. No se borra — queda en la lista como Cancelada.",
      );
      // El `colSpan` sigue a la tabla: una columna nueva lo dejaría corto.
      const celda = aviso.closest("td") as HTMLTableCellElement;
      const tabla = celda.closest("table") as HTMLElement;
      expect(celda.colSpan).toBe(within(tabla).getAllByRole("columnheader").length);
      expect(mocked.cancelQuote).not.toHaveBeenCalled();
    });

    /**
     * F10-MANFIX-18 — en el celular la tabla se desliza y el aviso salía
     * cortado, con sus botones fuera de la vista. La caja con scroll ancla a
     * lo visible el panel de una fila de UNA sola celda (`ui/table.tsx`).
     */
    it("el aviso va solo en su fila, dentro de la caja con scroll: así se queda a la vista en el celular", async () => {
      const aviso = await abrirAviso();

      expect(aviso.parentElement?.matches("td[colspan]:only-child")).toBe(true);
      expect(aviso.closest('[data-testid="scrollable-table"]')).not.toBeNull();
    });

    it("confirmar la cancela y cierra el aviso", async () => {
      mocked.cancelQuote.mockResolvedValue({ ...cotizacion(), status: "canceled" } as never);
      const aviso = await abrirAviso();

      await userEvent.click(within(aviso).getByRole("button", { name: "Cancelar la cotización" }));

      await waitFor(() => expect(mocked.cancelQuote).toHaveBeenCalledWith("quote-1", undefined));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    });

    it("volver sin confirmar cierra el aviso y no cancela nada", async () => {
      const aviso = await abrirAviso();

      await userEvent.click(within(aviso).getByRole("button", { name: "Cancelar" }));

      expect(screen.queryByRole("alertdialog", { name: AVISO })).not.toBeInTheDocument();
      expect(mocked.cancelQuote).not.toHaveBeenCalled();
    });

    /** Lección del confirm mudo de F3: el error del server NUNCA se traga. */
    it("un rechazo del servidor se pinta DENTRO del aviso", async () => {
      mocked.cancelQuote.mockRejectedValue({
        statusCode: 409,
        message: "Esa cotización ya se usó o se canceló.",
        error: "Conflict",
        code: "pos.quote_not_open",
      });
      const aviso = await abrirAviso();

      await userEvent.click(within(aviso).getByRole("button", { name: "Cancelar la cotización" }));

      expect(
        await within(aviso).findByText("Esa cotización ya se usó o se canceló."),
      ).toBeInTheDocument();
    });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useCartStore.getState().clear();
    // Devuelve promesa: el papel sale solo al generar la cotización y el
    // componente encadena un `.catch()` sobre lo que esto devuelva.
    mocked.printTicket.mockResolvedValue(undefined);
    mocked.getSession.mockResolvedValue({ session: null });
    mocked.listPosWarehouses.mockResolvedValue([{ id: "w1", name: "Almacén Centro" }]);
    mocked.listQuoteWarehouses.mockResolvedValue([{ id: "w1", name: "Almacén Centro" }]);
    mocked.getSessionTotals.mockResolvedValue({
      totals: [],
      cashExpenses: { total: "0", count: 0, items: [] },
      openingCash: "0",
      expectedCash: "0",
      tips: [],
    });
    mocked.listQuotes.mockResolvedValue({ rows: [], total: 0, page: 1, pageSize: 20 });
    mockedWarehouses.listWarehouses.mockResolvedValue([
      { id: "w1", name: "Almacén Centro", isActive: true },
    ] as never);
  });

  describe("el nav", () => {
    it("con `pos:quote` aparece «Cotización»", async () => {
      await renderRuta("/pos/quotes", ["pos:quote"]);

      const nav = await screen.findByRole("group", { name: "Punto de venta" });
      expect(within(nav).getByLabelText("Cotización")).toBeInTheDocument();
    });

    /**
     * ⚠ La regla del nav de F2: cada item con SU permiso. Quien cobra no
     * necesariamente cotiza.
     */
    it("sin `pos:quote` NO aparece, aunque se pueda vender", async () => {
      await renderRuta("/pos", ["pos:sell"]);

      const nav = await screen.findByRole("group", { name: "Punto de venta" });
      expect(within(nav).queryByLabelText("Cotización")).not.toBeInTheDocument();
    });
  });

  describe("armar una cotización (F4-QUOTE-03)", () => {
    /**
     * ⚠ LA INVARIANTE DEL MÓDULO. Cotizar es responder "¿cuánto me sale?", y
     * eso pasa en el mostrador o por teléfono. La pantalla de venta ofrece
     * abrir turno cuando no hay; esta NO puede hacer eso.
     */
    it("se entra SIN turno abierto y no se pide abrirlo", async () => {
      await renderRuta("/pos/quotes/new", ["pos:quote"]);

      expect(await screen.findByTestId("quote-builder")).toBeInTheDocument();
      expect(screen.queryByTestId("open-session")).not.toBeInTheDocument();
    });

    /**
     * F10-MANFIX-08 — el armador pedía las sucursales a la lista de
     * inventario, que exige `warehouses:read`: al cajero (Seller) le
     * respondía 403 y la pantalla decía «No hay sucursales disponibles». La
     * cotización trae su propia lista (`GET /pos/quotes/warehouses`, con
     * `pos:quote`).
     */
    it("el cajero (Seller) ve su sucursal asignada en el armador, no el aviso de que no hay", async () => {
      mocked.listQuoteWarehouses.mockResolvedValue([
        { id: "w1", name: "Almacén Centro" },
        { id: "w2", name: "Sucursal Norte" },
      ]);
      // Lo que el API le contesta a un Seller en la lista de inventario.
      mockedWarehouses.listWarehouses.mockRejectedValue(
        Object.assign(new Error("No tienes permiso."), { status: 403 }),
      );

      await renderRuta(
        "/pos/quotes/new",
        ["pos:sell", "pos:quote", "pos:view", "products:read", "services:read"],
        { defaultWarehouseId: "w2" },
      );

      const selector = await screen.findByLabelText("Sucursal");
      await waitFor(() => expect(selector).toHaveValue("w2"));
      expect(within(selector).getByRole("option", { name: "Sucursal Norte" })).toBeInTheDocument();
      expect(screen.queryByText(/no hay sucursales disponibles/i)).not.toBeInTheDocument();
      // Ni siquiera la pide: sería un 403 cada vez que alguien cotiza.
      expect(mockedWarehouses.listWarehouses).not.toHaveBeenCalled();
    });

    it("cotizar desde otra sucursal se avisa junto al selector (F10-BRANCHTAG)", async () => {
      mocked.listQuoteWarehouses.mockResolvedValue([
        { id: "w1", name: "Almacén Centro" },
        { id: "w2", name: "Sucursal Norte" },
      ]);
      await renderRuta("/pos/quotes/new", ["pos:sell", "pos:quote"], { defaultWarehouseId: "w2" });
      await waitFor(() => expect(screen.getByLabelText("Sucursal")).toHaveValue("w2"));
      giveSeveralBranches("w2");

      await userEvent.setup().selectOptions(screen.getByLabelText("Sucursal"), "Almacén Centro");
      expect(screen.getByLabelText("Sucursal")).toHaveAccessibleDescription(
        "No es tu sucursal asignada.",
      );
    });

    /**
     * Sin sucursales, el aviso de inventario le pedía «crear una» a quien no
     * puede: quien cotiza la PIDE, como en compras y gastos.
     */
    it("sin sucursales, el aviso dice a quién pedirla, no que cree una", async () => {
      mocked.listQuoteWarehouses.mockResolvedValue([]);

      await renderRuta("/pos/quotes/new", ["pos:quote"]);

      expect(
        await screen.findByText(
          "No tienes una sucursal donde cotizar. Pídele a un administrador que te dé acceso a una.",
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText(/crea una/i)).not.toBeInTheDocument();
    });

    it("sin líneas no deja generar", async () => {
      await renderRuta("/pos/quotes/new", ["pos:quote"]);
      await screen.findByTestId("quote-builder");

      expect(screen.getByRole("button", { name: "Generar cotización" })).toBeDisabled();
    });

    it("con un renglón sin cantidad, Generar espera", async () => {
      await renderRuta("/pos/quotes/new", ["pos:quote"]);
      await screen.findByTestId("quote-builder");
      useCartStore.getState().add(AGUA, { quantity: "1" });
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Generar cotización" })).toBeEnabled(),
      );

      useCartStore.getState().setQuantity(useCartStore.getState().lines[0]?.key ?? "", "");

      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Generar cotización" })).toBeDisabled(),
      );
    });

    it("con un escaneo todavía agregándose, Generar espera", async () => {
      await renderRuta("/pos/quotes/new", ["pos:quote"]);
      await screen.findByTestId("quote-builder");
      useCartStore.getState().add(AGUA, { quantity: "1" });
      // Primero habilitado: si no, el aserto de abajo pasaría por el carrito
      // vacío y no por el escaneo pendiente.
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Generar cotización" })).toBeEnabled(),
      );

      useCartStore.setState({ pendingScans: 1 });

      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Generar cotización" })).toBeDisabled(),
      );

      useCartStore.setState({ pendingScans: 0 });

      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Generar cotización" })).toBeEnabled(),
      );
    });

    it("manda ids y cantidades y pinta el folio", async () => {
      mocked.createQuote.mockResolvedValue({
        id: "quote-1",
        folio: "COT-000007",
        warehouseId: "w1",
        status: "open",
        total: "30.00",
        note: null,
        createdAt: "2026-08-21T16:00:00.000Z",
        lines: [],
        sourceModule: null,
      });
      await renderRuta("/pos/quotes/new", ["pos:quote"]);
      await screen.findByTestId("quote-builder");
      useCartStore.getState().add(AGUA, { quantity: "2" });

      await userEvent.click(await screen.findByRole("button", { name: "Generar cotización" }));

      await waitFor(() => expect(mocked.createQuote).toHaveBeenCalledTimes(1));
      expect(mocked.createQuote.mock.calls[0]?.[0]?.lines).toEqual([
        { productId: "prod-agua", presentationId: PIEZA.id, quantity: 2 },
      ]);
      expect(await screen.findByTestId("quote-done")).toHaveTextContent("COT-000007");
      // Carlos, 2026-09-04: el papel de la cotización sale SOLO al generarla,
      // igual que el ticket de la venta. El botón queda para repetirlo.
      await waitFor(() =>
        expect(mocked.printTicket).toHaveBeenCalledWith(
          "quote",
          "quote-1",
          "COT-000007",
          undefined,
        ),
      );
      expect(mocked.printTicket).toHaveBeenCalledTimes(1);
    });

    /**
     * F10-BULK-05 — la cotización usa el mismo carrito y el mismo teclado que
     * la venta: 250 g del queso por kilo viajan como 0.25.
     */
    it("en la cotización también se escriben gramos, y viajan en kilos", async () => {
      localStorage.removeItem("sellpoint.captureUnit.kg");
      mocked.createQuote.mockResolvedValue({
        id: "quote-2",
        folio: "COT-000008",
        warehouseId: "w1",
        status: "open",
        total: "46.25",
        note: null,
        createdAt: "2026-11-25T16:00:00.000Z",
        lines: [],
        sourceModule: null,
      });
      const kilogramo = {
        ...PIEZA,
        id: "pres-queso-kg",
        name: "Kilogramo",
        price: "185.00",
        allowFractionalInput: true,
      };
      await renderRuta("/pos/quotes/new", ["pos:quote"]);
      await screen.findByTestId("quote-builder");
      useCartStore.getState().add({
        ...AGUA,
        id: "prod-queso",
        sku: "QUESO-OAX",
        name: "Queso Oaxaca",
        baseUnit: "kg",
        presentations: [kilogramo],
      });

      await userEvent.click(await screen.findByText("Queso Oaxaca"));
      const numpad = await screen.findByTestId("numpad");
      await userEvent.click(
        within(numpad).getByRole("button", { name: "Escribir la cantidad en gramos" }),
      );
      for (const tecla of ["2", "5", "0"]) {
        await userEvent.click(within(numpad).getByRole("button", { name: tecla }));
      }
      await userEvent.click(screen.getByRole("button", { name: "Generar cotización" }));

      await waitFor(() => expect(mocked.createQuote).toHaveBeenCalledTimes(1));
      expect(mocked.createQuote.mock.calls[0]?.[0]?.lines).toEqual([
        { productId: "prod-queso", presentationId: kilogramo.id, quantity: 0.25 },
      ]);
      localStorage.removeItem("sellpoint.captureUnit.kg");
    });

    /**
     * Un carrito que sobrevive a la cotización terminaría cobrado por segunda
     * vez desde la pantalla de venta, ya sin vínculo al folio.
     */
    it("generada la cotización, el carrito queda vacío", async () => {
      mocked.createQuote.mockResolvedValue({
        id: "quote-1",
        folio: "COT-000007",
        warehouseId: "w1",
        status: "open",
        total: "30.00",
        note: null,
        createdAt: "2026-08-21T16:00:00.000Z",
        lines: [],
        sourceModule: null,
      });
      await renderRuta("/pos/quotes/new", ["pos:quote"]);
      await screen.findByTestId("quote-builder");
      useCartStore.getState().add(AGUA, { quantity: "2" });
      await userEvent.click(await screen.findByRole("button", { name: "Generar cotización" }));

      await waitFor(() => expect(useCartStore.getState().lines).toHaveLength(0));
    });

    /**
     * Visto al grabar el tutorial de cotizaciones (2026-12-16): la nota se
     * quedaba escrita con el carrito ya vacío, y la cotización del siguiente
     * cliente salía con la nota del anterior.
     */
    it("generada la cotización, la nota se borra y la siguiente sale sin ella", async () => {
      mocked.createQuote.mockResolvedValue({
        id: "quote-1",
        folio: "COT-000007",
        warehouseId: "w1",
        status: "open",
        total: "30.00",
        note: "Pasa el jueves",
        createdAt: "2026-08-21T16:00:00.000Z",
        lines: [],
        sourceModule: null,
      });
      await renderRuta("/pos/quotes/new", ["pos:quote"]);
      await screen.findByTestId("quote-builder");
      useCartStore.getState().add(AGUA, { quantity: "2" });
      await userEvent.type(screen.getByLabelText("Nota (opcional)"), "Pasa el jueves");
      await userEvent.click(await screen.findByRole("button", { name: "Generar cotización" }));

      await waitFor(() => expect(mocked.createQuote).toHaveBeenCalledTimes(1));
      expect(mocked.createQuote.mock.calls[0]?.[0]?.note).toBe("Pasa el jueves");
      await waitFor(() => expect(screen.getByLabelText("Nota (opcional)")).toHaveValue(""));

      useCartStore.getState().add(AGUA, { quantity: "1" });
      await userEvent.click(await screen.findByRole("button", { name: "Generar cotización" }));
      await waitFor(() => expect(mocked.createQuote).toHaveBeenCalledTimes(2));
      expect(mocked.createQuote.mock.calls[1]?.[0]).not.toHaveProperty("note");
    });

    /**
     * Visto al grabar el tutorial (2026-12-16): con el teclado en pantalla
     * abierto (el foco en la nota), el aviso con el folio salía arriba, fuera
     * de la vista. En una tableta tocar el botón no le quita el foco al campo:
     * por eso el clic va sin mover el foco. Generada la cotización, el campo
     * suelta el foco (el teclado se cierra) y el aviso entra a la vista.
     */
    it("generada la cotización, el teclado se cierra y el aviso con el folio entra a la vista", async () => {
      const scroll = vi.fn();
      const original = HTMLElement.prototype.scrollIntoView;
      HTMLElement.prototype.scrollIntoView = scroll;
      try {
        mocked.createQuote.mockResolvedValue({
          id: "quote-1",
          folio: "COT-000007",
          warehouseId: "w1",
          status: "open",
          total: "30.00",
          note: "Pasa el jueves",
          createdAt: "2026-08-21T16:00:00.000Z",
          lines: [],
          sourceModule: null,
        });
        await renderRuta("/pos/quotes/new", ["pos:quote"]);
        await screen.findByTestId("quote-builder");
        useCartStore.getState().add(AGUA, { quantity: "2" });
        const nota = screen.getByLabelText("Nota (opcional)");
        await userEvent.type(nota, "Pasa el jueves");
        expect(nota).toHaveFocus();

        fireEvent.click(await screen.findByRole("button", { name: "Generar cotización" }));

        const aviso = await screen.findByTestId("quote-done");
        await waitFor(() => expect(nota).not.toHaveFocus());
        expect(scroll).toHaveBeenCalled();
        expect(scroll.mock.contexts.at(-1)).toBe(aviso);
      } finally {
        HTMLElement.prototype.scrollIntoView = original;
      }
    });

    it("si el servidor rechaza la cotización, la nota se queda para volver a intentar", async () => {
      mocked.createQuote.mockRejectedValue({
        statusCode: 422,
        message: "«AGUA» no tiene existencia vendible en este almacén.",
        error: "Unprocessable Entity",
        code: "pos.product_not_available",
      });
      await renderRuta("/pos/quotes/new", ["pos:quote"]);
      await screen.findByTestId("quote-builder");
      useCartStore.getState().add(AGUA, { quantity: "2" });
      await userEvent.type(screen.getByLabelText("Nota (opcional)"), "Pasa el jueves");
      await userEvent.click(await screen.findByRole("button", { name: "Generar cotización" }));

      expect(await screen.findByText(/no tiene existencia vendible/)).toBeInTheDocument();
      expect(screen.getByLabelText("Nota (opcional)")).toHaveValue("Pasa el jueves");
    });

    it("un rechazo del servidor se pinta, no deja el botón muerto", async () => {
      mocked.createQuote.mockRejectedValue({
        statusCode: 422,
        message: "«AGUA» no tiene existencia vendible en este almacén.",
        error: "Unprocessable Entity",
        code: "pos.product_not_available",
      });
      await renderRuta("/pos/quotes/new", ["pos:quote"]);
      await screen.findByTestId("quote-builder");
      useCartStore.getState().add(AGUA, { quantity: "2" });

      await userEvent.click(await screen.findByRole("button", { name: "Generar cotización" }));

      expect(await screen.findByText(/no tiene existencia vendible/)).toBeInTheDocument();
    });
  });

  describe("cargar en la venta (F4-QUOTE-04)", () => {
    async function abrirPanel(quote = paraVender()) {
      mocked.getSession.mockResolvedValue({ session: sesion() });
      mocked.lookup.mockResolvedValue({
        warehouseId: "w1",
        exact: true,
        items: [
          {
            type: "quote",
            matchedBy: "quote",
            id: quote.id,
            folio: quote.folio,
            status: "open",
            total: quote.quotedTotal,
            lineCount: quote.lines.length,
          },
        ],
      });
      mocked.getQuoteForSale.mockResolvedValue(quote);

      await renderRuta("/pos", ["pos:sell"]);
      await userEvent.type(await screen.findByLabelText("Buscar"), "COT-000001");
      return screen.findByTestId("quote-load-panel");
    }

    /**
     * ⚠ El folio abre una CONFIRMACIÓN, no un volcado directo. Es el único
     * punto del POS donde lo que el cliente tiene en la mano y lo que se va a
     * cobrar pueden no coincidir.
     */
    it("teclear el folio COT abre el panel de confirmación", async () => {
      await abrirPanel();

      expect(screen.getByTestId("quote-load-panel")).toBeInTheDocument();
      expect(useCartStore.getState().lines).toHaveLength(0);
    });

    /**
     * ⚠ La cotización NO congela precios. El del papel se muestra TACHADO, no
     * se esconde: es lo que deja explicar la diferencia en vez de discutirla.
     */
    it("un precio cambiado muestra el nuevo Y el del papel", async () => {
      const quote = paraVender();
      quote.lines[0] = { ...quote.lines[0]!, unitPrice: "20", quotedUnitPrice: "15" };
      await abrirPanel(quote);

      const linea = screen.getByTestId("quote-line-1");
      expect(within(linea).getByText(/\$20\.00/)).toBeInTheDocument();
      expect(screen.getByTestId("quote-old-1")).toHaveTextContent("$15.00");
    });

    it("un faltante viene MARCADO, no escondido", async () => {
      const quote = paraVender();
      quote.lines[0] = { ...quote.lines[0]!, shortfall: "2" };
      await abrirPanel(quote);

      expect(within(screen.getByTestId("quote-line-1")).getByRole("alert")).toHaveTextContent(
        /Faltan 2/,
      );
    });

    /**
     * F4-CONCEPT-08 — un concepto cotizado («Flete a domicilio») se vuelca al
     * carrito como un renglón más, sin unidad ni existencia, y se cobra por
     * el id de su línea. `QuoteLoadPanel` no cambió: solo el carrito aprendió.
     */
    it("una cotización con concepto se vuelca con su renglón y se cobra por quoteLineId", async () => {
      const quote = paraVender({ quotedTotal: "180.00" });
      quote.lines.push({
        lineNo: 2,
        productId: null,
        serviceId: null,
        presentationId: null,
        description: "Flete a domicilio",
        quantity: "1",
        quotedUnitPrice: "150",
        unitPrice: "150",
        unavailable: false,
        shortfall: null,
        item: {
          type: "concept",
          matchedBy: "quote",
          id: "ql-flete",
          description: "Flete a domicilio",
          unitPrice: "150",
          sourceModule: null,
        },
      });
      await abrirPanel(quote);
      expect(
        within(screen.getByTestId("quote-line-2")).getByText("Flete a domicilio"),
      ).toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: "Cargar al carrito" }));

      await waitFor(() => expect(useCartStore.getState().lines).toHaveLength(2));
      expect(useCartStore.getState().lines[1]).toMatchObject({
        type: "concept",
        quoteLineId: "ql-flete",
      });
      // El renglón se ve en el carrito con su descripción y su importe.
      expect(screen.getByTestId("cart-line-concept:ql-flete")).toHaveTextContent(
        "Flete a domicilio",
      );
      expect(screen.getByTestId("cart-total-concept:ql-flete")).toHaveTextContent("$150.00");
    });

    it("confirmar vuelca al carrito Y recuerda el folio para el vínculo", async () => {
      await abrirPanel();

      await userEvent.click(screen.getByRole("button", { name: "Cargar al carrito" }));

      await waitFor(() => expect(useCartStore.getState().lines).toHaveLength(1));
      expect(useCartStore.getState().lines[0]?.quantity).toBe("2");
      // Sin esto la venta no marcaría la cotización como `loaded` y el papel
      // podría cobrarse de nuevo.
      expect(useCartStore.getState().quoteId).toBe("quote-1");
    });

    /**
     * ⚠ Un folio ya cargado no es un "no existe": quien tiene el papel en la
     * mano necesita saber cuál de las dos cosas pasó.
     */
    it("un folio ya cargado muestra el error del servidor", async () => {
      mocked.getSession.mockResolvedValue({ session: sesion() });
      mocked.lookup.mockResolvedValue({
        warehouseId: "w1",
        exact: true,
        items: [
          {
            type: "quote",
            matchedBy: "quote",
            id: "quote-1",
            folio: "COT-000001",
            status: "loaded",
            total: "30.00",
            lineCount: 1,
          },
        ],
      });
      mocked.getQuoteForSale.mockRejectedValue({
        statusCode: 409,
        message: "Esa cotización ya se usó o se canceló.",
        error: "Conflict",
        code: "pos.quote_not_open",
      });

      await renderRuta("/pos", ["pos:sell"]);
      await userEvent.type(await screen.findByLabelText("Buscar"), "COT-000001");

      expect(await screen.findByText(/ya se usó o se canceló/)).toBeInTheDocument();
      expect(useCartStore.getState().lines).toHaveLength(0);
    });

    it("una línea que ya no se vende no se carga, y las demás sí", async () => {
      const quote = paraVender();
      quote.lines = [
        { ...quote.lines[0]!, lineNo: 1 },
        {
          ...quote.lines[0]!,
          lineNo: 2,
          description: "Producto retirado",
          unitPrice: null,
          unavailable: true,
          item: null,
        },
      ];
      await abrirPanel(quote);

      await userEvent.click(screen.getByRole("button", { name: "Cargar al carrito" }));

      await waitFor(() => expect(useCartStore.getState().lines).toHaveLength(1));
    });
  });
});

/**
 * F9-RESTO-26 — la caja abre el folio que llega en la dirección
 * (`/pos?folio=COT-000123`), igual que si se hubiera tecleado. Es del núcleo y
 * no sabe quién la llama: le sirve igual a la cuenta de una mesa que al
 * consultorio. Sin turno, pide abrirlo y el folio espera.
 */
describe("el folio que llega en la dirección (F9-RESTO-26)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCartStore.getState().clear();
    mocked.listPosWarehouses.mockResolvedValue([{ id: "w1", name: "Almacén Centro" }]);
    mocked.getSessionTotals.mockResolvedValue({
      totals: [],
      cashExpenses: { total: "0", count: 0, items: [] },
      openingCash: "0",
      expectedCash: "0",
      tips: [],
    });
    mockedWarehouses.listWarehouses.mockResolvedValue([
      { id: "w1", name: "Almacén Centro", isActive: true },
    ] as never);
  });

  it("con ?folio= abre el panel de ese folio, sin teclear nada", async () => {
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.getQuoteForSale.mockResolvedValue(paraVender({ folio: "COT-000123" }));

    const router = await renderRuta("/pos?folio=COT-000123", ["pos:sell"]);

    expect(await screen.findByTestId("quote-load-panel")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Cargar la cotización COT-000123" }),
    ).toBeInTheDocument();
    expect(mocked.getQuoteForSale).toHaveBeenCalledWith("COT-000123");
    expect(mocked.lookup).not.toHaveBeenCalled();
    // Abre la confirmación, no vuelca: el carrito sigue vacío.
    expect(useCartStore.getState().lines).toHaveLength(0);

    await userEvent.click(screen.getByRole("button", { name: "Cargar al carrito" }));

    await waitFor(() => expect(useCartStore.getState().quoteId).toBe("quote-1"));
    expect(useCartStore.getState().lines).toHaveLength(1);
    // La dirección se limpia: recargar la página no vuelve a abrir el folio.
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(screen.queryByTestId("quote-load-panel")).not.toBeInTheDocument();
  });

  it("un folio ya cobrado muestra su mensaje de siempre", async () => {
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.getQuoteForSale.mockRejectedValue({
      statusCode: 409,
      message: "Esa cotización ya se usó o se canceló.",
      error: "Conflict",
      code: "pos.quote_not_open",
    });

    await renderRuta("/pos?folio=COT-000123", ["pos:sell"]);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Esa cotización ya se usó o se canceló.",
    );
    expect(useCartStore.getState().lines).toHaveLength(0);
  });

  it("sin el parámetro, la caja es la de hoy", async () => {
    mocked.getSession.mockResolvedValue({ session: sesion() });

    await renderRuta("/pos", ["pos:sell"]);

    expect(await screen.findByLabelText("Buscar")).toBeInTheDocument();
    expect(screen.queryByTestId("quote-load-panel")).not.toBeInTheDocument();
    expect(mocked.getQuoteForSale).not.toHaveBeenCalled();
  });

  it("sin turno, pide abrirlo y conserva el folio para después", async () => {
    mocked.getSession.mockResolvedValueOnce({ session: null });
    mocked.openSession.mockResolvedValue(sesion());
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.listPosWarehouses.mockResolvedValue([{ id: "w1", name: "Almacén Centro" }]);
    mocked.getQuoteForSale.mockResolvedValue(paraVender({ folio: "COT-000123" }));

    await renderRuta("/pos?folio=COT-000123", ["pos:sell"]);

    const apertura = await screen.findByTestId("open-session");
    expect(apertura).toHaveTextContent(
      "Al abrir tu turno se abre la cotización COT-000123 para cobrarla.",
    );
    // Sin turno no hay contra qué almacén resolverla: todavía no se pide.
    expect(mocked.getQuoteForSale).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Abrir turno" }));

    expect(await screen.findByTestId("quote-load-panel")).toBeInTheDocument();
    expect(mocked.getQuoteForSale).toHaveBeenCalledWith("COT-000123");
  });

  it("un folio vacío en la dirección se ignora", async () => {
    mocked.getSession.mockResolvedValue({ session: sesion() });

    await renderRuta("/pos?folio=%20%20", ["pos:sell"]);

    expect(await screen.findByLabelText("Buscar")).toBeInTheDocument();
    expect(screen.queryByTestId("quote-load-panel")).not.toBeInTheDocument();
  });

  it("posFolioLink arma la dirección /pos?folio=… que la caja entiende", async () => {
    mocked.getSession.mockResolvedValue({ session: sesion() });
    const router = await renderRuta("/pos", ["pos:sell"]);

    expect(router.buildLocation(posFolioLink("COT-000123")).href).toBe("/pos?folio=COT-000123");
  });
});

/**
 * El cobro directo (2026-11-28, pedido de Carlos): «si viene del módulo de
 * restaurante debería ir directo al cobro». La caja no sabe quién la llama:
 * el enlace pide el comportamiento por la dirección (`charge`, `back`,
 * `backLabel`). Con el carrito vacío y una cotización que se carga completa,
 * la caja la vuelca sola y abre el cobro; en cualquier otro caso, el panel de
 * siempre. Cobrada la venta, «Volver a {{backLabel}}» regresa a quien llamó.
 */
describe("el cobro directo desde un enlace (charge)", () => {
  const DIRECTO = "/pos?folio=COT-000123&charge=1";
  const CON_REGRESO = `${DIRECTO}&back=${encodeURIComponent("/restaurant/orders/o-1")}&backLabel=${encodeURIComponent("Mesa 2")}`;

  const venta = (): posApi.Sale => ({
    id: "sale-1",
    folio: "VTA-000007",
    barcode: null,
    warehouseId: "w1",
    status: "completed",
    paymentMethod: "card",
    cashReceived: null,
    tipAmount: null,
    tipMethod: null,
    subtotal: "30.00",
    discount: "0.00",
    total: "30.00",
    createdAt: "2026-11-28T16:00:00.000Z",
    items: [],
    annotations: [],
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useCartStore.getState().clear();
    mocked.listPosWarehouses.mockResolvedValue([{ id: "w1", name: "Almacén Centro" }]);
    mocked.listSaleChannels.mockResolvedValue([]);
    mocked.printTicket.mockResolvedValue(undefined);
    mocked.createSale.mockResolvedValue(venta());
    mocked.getSessionTotals.mockResolvedValue({
      totals: [],
      cashExpenses: { total: "0", count: 0, items: [] },
      openingCash: "0",
      expectedCash: "0",
      tips: [],
    });
  });

  /** Cobra con tarjeta lo que haya en el carrito y espera el aviso verde. */
  async function cobrarConTarjeta() {
    const cobro = within(await screen.findByTestId("checkout-panel"));
    await userEvent.click(cobro.getByRole("button", { name: "Tarjeta" }));
    await userEvent.click(cobro.getByRole("button", { name: "Cobrar" }));
    return screen.findByTestId("sale-done");
  }

  it("con el carrito vacío carga la cotización sola y abre el cobro, sin el panel", async () => {
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.getQuoteForSale.mockResolvedValue(paraVender({ folio: "COT-000123" }));

    const router = await renderRuta(DIRECTO, ["pos:sell"]);

    expect(await screen.findByRole("dialog", { name: "Cobrar" })).toBeInTheDocument();
    expect(screen.queryByTestId("quote-load-panel")).not.toBeInTheDocument();
    expect(mocked.getQuoteForSale).toHaveBeenCalledWith("COT-000123");
    // El mismo volcado que «Cargar al carrito»: las líneas y el vínculo.
    expect(useCartStore.getState().lines).toHaveLength(1);
    expect(useCartStore.getState().lines[0]?.quantity).toBe("2");
    expect(useCartStore.getState().quoteId).toBe("quote-1");
    // `charge` sale de la dirección junto con el folio: recargar no vuelve a
    // disparar el cobro.
    await waitFor(() => expect(router.state.location.search).toEqual({}));
  });

  it("si el carrito ya tiene renglones, no mezcla: muestra el panel de siempre", async () => {
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.getQuoteForSale.mockResolvedValue(paraVender({ folio: "COT-000123" }));
    // El carrito que ya estaba armado en este turno, de esta cuenta.
    useAuthStore.getState().setAuth("jwt", demoUser(["pos:sell"]));
    const user = useAuthStore.getState().user as AuthUser;
    useCartStore.getState().claim(`${user.tenant.id}:${user.id}`, "s1");
    useCartStore.getState().add({ ...AGUA, id: "prod-otro", sku: "OTRO", name: "Otro" });

    await renderRuta(DIRECTO, ["pos:sell"]);

    expect(await screen.findByTestId("quote-load-panel")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Cobrar" })).not.toBeInTheDocument();
    expect(useCartStore.getState().lines).toHaveLength(1);
    expect(useCartStore.getState().quoteId).toBeNull();
  });

  it("una cotización que ya no se puede cobrar muestra su mensaje de siempre y no abre el cobro", async () => {
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.getQuoteForSale.mockRejectedValue({
      statusCode: 409,
      message: "Esa cotización ya se usó o se canceló.",
      error: "Conflict",
      code: "pos.quote_not_open",
    });

    await renderRuta(DIRECTO, ["pos:sell"]);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Esa cotización ya se usó o se canceló.",
    );
    expect(screen.queryByRole("dialog", { name: "Cobrar" })).not.toBeInTheDocument();
    expect(useCartStore.getState().lines).toHaveLength(0);
  });

  it.each([
    ["un renglón que ya no se vende", { unitPrice: null, unavailable: true, item: null }],
    ["un renglón que no alcanza", { shortfall: "2" }],
  ])("con %s muestra el panel de siempre y no carga nada", async (_caso, cambio) => {
    mocked.getSession.mockResolvedValue({ session: sesion() });
    const quote = paraVender({ folio: "COT-000123" });
    quote.lines[0] = { ...(quote.lines[0] as posApi.QuoteForSaleLine), ...cambio };
    mocked.getQuoteForSale.mockResolvedValue(quote);

    await renderRuta(DIRECTO, ["pos:sell"]);

    expect(await screen.findByTestId("quote-load-panel")).toBeInTheDocument();
    expect(within(screen.getByTestId("quote-line-1")).getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Cobrar" })).not.toBeInTheDocument();
    expect(useCartStore.getState().lines).toHaveLength(0);
  });

  it("sin turno, pide abrirlo y al abrirlo sigue con el cobro directo", async () => {
    mocked.getSession.mockResolvedValueOnce({ session: null });
    mocked.openSession.mockResolvedValue(sesion());
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.getQuoteForSale.mockResolvedValue(paraVender({ folio: "COT-000123" }));

    await renderRuta(DIRECTO, ["pos:sell"]);

    expect(await screen.findByTestId("open-session")).toHaveTextContent(
      "Al abrir tu turno se abre la cotización COT-000123 para cobrarla.",
    );
    expect(mocked.getQuoteForSale).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Abrir turno" }));

    expect(await screen.findByRole("dialog", { name: "Cobrar" })).toBeInTheDocument();
    expect(screen.queryByTestId("quote-load-panel")).not.toBeInTheDocument();
    expect(useCartStore.getState().quoteId).toBe("quote-1");
  });

  it("si la cajera cancela el cobro, la cuenta queda en el carrito y el panel no se reabre", async () => {
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.getQuoteForSale.mockResolvedValue(paraVender({ folio: "COT-000123" }));

    await renderRuta(DIRECTO, ["pos:sell"]);
    const cobro = within(await screen.findByTestId("checkout-panel"));
    await userEvent.click(cobro.getByRole("button", { name: "Cancelar" }));

    expect(await screen.findByLabelText("Buscar")).toBeInTheDocument();
    expect(screen.queryByTestId("checkout-panel")).not.toBeInTheDocument();
    expect(screen.queryByTestId("quote-load-panel")).not.toBeInTheDocument();
    expect(useCartStore.getState().lines).toHaveLength(1);
    expect(useCartStore.getState().quoteId).toBe("quote-1");
  });

  it("cobrada la venta, «Volver a Mesa 2» regresa a la dirección que pidió el enlace", async () => {
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.getQuoteForSale.mockResolvedValue(paraVender({ folio: "COT-000123" }));
    // La dirección tal como la arma `posFolioLink`: la ida y la vuelta.
    const enlace = createRouter({ routeTree, history: createMemoryHistory() }).buildLocation(
      posFolioLink("COT-000123", {
        charge: true,
        back: "/restaurant/orders/o-1",
        backLabel: "Mesa 2",
      }),
    ).href;

    await renderRuta(enlace, ["pos:sell"]);
    const aviso = await cobrarConTarjeta();

    expect(mocked.createSale.mock.calls[0]?.[0]).toMatchObject({ quoteId: "quote-1" });
    expect(aviso).toHaveTextContent("Venta VTA-000007 cobrada.");
    expect(within(aviso).getByRole("link", { name: "Volver a Mesa 2" })).toHaveAttribute(
      "href",
      "/restaurant/orders/o-1",
    );
  });

  it("si la venta no cobra la cotización del enlace, no hay «Volver»", async () => {
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.getQuoteForSale.mockResolvedValue(paraVender({ folio: "COT-000123" }));
    mocked.lookup.mockResolvedValue({ warehouseId: "w1", exact: true, items: [AGUA] });

    await renderRuta(CON_REGRESO, ["pos:sell"]);
    // La cajera cancela el cobro, vacía el carrito y cobra otra cosa.
    const cobro = within(await screen.findByTestId("checkout-panel"));
    await userEvent.click(cobro.getByRole("button", { name: "Cancelar" }));
    await userEvent.click(screen.getByRole("button", { name: "Vaciar carrito" }));
    await userEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Vaciar" }),
    );
    await userEvent.type(screen.getByLabelText("Buscar"), "AGUA");
    await waitFor(() => expect(useCartStore.getState().lines).toHaveLength(1));
    await userEvent.click(screen.getByRole("button", { name: "Cobrar" }));
    const aviso = await cobrarConTarjeta();

    expect(mocked.createSale.mock.calls[0]?.[0]).not.toHaveProperty("quoteId");
    expect(within(aviso).queryByRole("link", { name: /Volver/ })).not.toBeInTheDocument();
  });

  it("sin etiqueta, el botón dice solo «Volver»", async () => {
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.getQuoteForSale.mockResolvedValue(paraVender({ folio: "COT-000123" }));

    await renderRuta(`${DIRECTO}&back=${encodeURIComponent("/restaurant/orders/o-1")}`, [
      "pos:sell",
    ]);
    const aviso = await cobrarConTarjeta();

    expect(within(aviso).getByRole("link", { name: "Volver" })).toHaveAttribute(
      "href",
      "/restaurant/orders/o-1",
    );
  });

  it("«Volver» se limpia al empezar otra venta", async () => {
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.getQuoteForSale.mockResolvedValue(paraVender({ folio: "COT-000123" }));
    mocked.lookup.mockResolvedValue({
      warehouseId: "w1",
      exact: true,
      items: [AGUA],
    });

    await renderRuta(CON_REGRESO, ["pos:sell"]);
    const aviso = await cobrarConTarjeta();
    expect(within(aviso).getByRole("link", { name: "Volver a Mesa 2" })).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Buscar"), "AGUA");

    await waitFor(() => expect(useCartStore.getState().lines).toHaveLength(1));
    expect(screen.queryByRole("link", { name: "Volver a Mesa 2" })).not.toBeInTheDocument();
  });

  it.each([
    ["https://evil.test/robar"],
    ["//evil.test"],
    ["/\\evil.test"],
    ["/ok\t/evil"],
    ["javascript:alert(1)"],
    [`/${"x".repeat(200)}`],
  ])("un regreso que no es una ruta interna (%s) se descarta", async (back) => {
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.getQuoteForSale.mockResolvedValue(paraVender({ folio: "COT-000123" }));

    await renderRuta(`${DIRECTO}&back=${encodeURIComponent(back)}&backLabel=Mesa%202`, [
      "pos:sell",
    ]);
    const aviso = await cobrarConTarjeta();

    expect(aviso).toHaveTextContent("Venta VTA-000007 cobrada.");
    expect(within(aviso).queryByRole("link", { name: /Volver/ })).not.toBeInTheDocument();
  });

  it("una etiqueta de más de 40 caracteres se descarta y el botón dice «Volver»", async () => {
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.getQuoteForSale.mockResolvedValue(paraVender({ folio: "COT-000123" }));

    await renderRuta(
      `${DIRECTO}&back=${encodeURIComponent("/restaurant/orders/o-1")}&backLabel=${"M".repeat(41)}`,
      ["pos:sell"],
    );
    const aviso = await cobrarConTarjeta();

    expect(within(aviso).getByRole("link", { name: "Volver" })).toBeInTheDocument();
  });

  it("sin charge, el regreso no abre el cobro: el panel de siempre", async () => {
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.getQuoteForSale.mockResolvedValue(paraVender({ folio: "COT-000123" }));

    await renderRuta(
      `/pos?folio=COT-000123&back=${encodeURIComponent("/restaurant/orders/o-1")}&backLabel=Mesa%202`,
      ["pos:sell"],
    );

    expect(await screen.findByTestId("quote-load-panel")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Cobrar" })).not.toBeInTheDocument();
    expect(useCartStore.getState().lines).toHaveLength(0);
  });

  it("posFolioLink con opciones arma charge, back y backLabel; sin ellas, la dirección de siempre", async () => {
    mocked.getSession.mockResolvedValue({ session: sesion() });
    const router = await renderRuta("/pos", ["pos:sell"]);

    const href = router.buildLocation(
      posFolioLink("COT-000009", {
        charge: true,
        back: "/restaurant/orders/o-1",
        backLabel: "Mesa 2",
      }),
    ).href;

    expect(href).toBe(
      "/pos?folio=COT-000009&charge=true&back=%2Frestaurant%2Forders%2Fo-1&backLabel=Mesa+2",
    );
    expect(router.buildLocation(posFolioLink("COT-000009")).href).toBe("/pos?folio=COT-000009");
    expect(router.buildLocation(posFolioLink("COT-000009", {})).href).toBe("/pos?folio=COT-000009");
  });

  /**
   * F10-RESTO-CUENTAS (S3) — Carlos: «ahí podrías poner el número de mesa que
   * se está cobrando […] y también el botón para regresar a las cuentas por
   * cobrar de la mesa (Volver a la mesa 1)». Antes de cobrar, una franja dice
   * qué se cobra con lo que mandó el enlace (`backLabel` y `backNote`) y ofrece
   * el regreso. La caja no sabe qué es una mesa: pinta el texto que le llega.
   */
  describe("la franja «Cobrando» antes de cobrar (backNote)", () => {
    const enlaceConNota = (backNote?: string) =>
      createRouter({ routeTree, history: createMemoryHistory() }).buildLocation(
        posFolioLink("COT-000123", {
          charge: true,
          back: "/restaurant/orders/o-1",
          backLabel: "Mesa 2",
          ...(backNote !== undefined && { backNote }),
        }),
      ).href;

    beforeEach(() => {
      mocked.getSession.mockResolvedValue({ session: sesion() });
      mocked.getQuoteForSale.mockResolvedValue(paraVender({ folio: "COT-000123" }));
    });

    it("posFolioLink manda backNote en la dirección; sin él, la de siempre", async () => {
      const router = await renderRuta("/pos", ["pos:sell"]);

      expect(enlaceConNota("Cuenta 2 de 4")).toBe(
        "/pos?folio=COT-000123&charge=true&back=%2Frestaurant%2Forders%2Fo-1&backLabel=Mesa+2&backNote=Cuenta+2+de+4",
      );
      expect(router.buildLocation(posFolioLink("COT-000123", { charge: true })).href).toBe(
        "/pos?folio=COT-000123&charge=true",
      );
    });

    it("con el cobro abierto, dice «Cobrando: Mesa 2 · Cuenta 2 de 4» y ofrece «Volver a Mesa 2»", async () => {
      await renderRuta(enlaceConNota("Cuenta 2 de 4"), ["pos:sell"]);
      await screen.findByTestId("checkout-panel");

      const franja = screen.getByTestId("sale-returning");
      expect(franja).toHaveTextContent(/^Cobrando: Mesa 2 · Cuenta 2 de 4/);
      expect(within(franja).getByRole("link", { name: "Volver a Mesa 2" })).toHaveAttribute(
        "href",
        "/restaurant/orders/o-1",
      );
      expect(screen.queryByTestId("sale-done")).not.toBeInTheDocument();
    });

    it("si la cajera cierra el cobro, la franja sigue mientras la cuenta esté en el carrito", async () => {
      await renderRuta(enlaceConNota("Cuenta 2 de 4"), ["pos:sell"]);
      const cobro = within(await screen.findByTestId("checkout-panel"));
      await userEvent.click(cobro.getByRole("button", { name: "Cancelar" }));

      expect(await screen.findByLabelText("Buscar")).toBeInTheDocument();
      expect(screen.getByTestId("sale-returning")).toHaveTextContent(
        /^Cobrando: Mesa 2 · Cuenta 2 de 4/,
      );
    });

    it("sin backNote dice solo «Cobrando: Mesa 2»", async () => {
      await renderRuta(enlaceConNota(), ["pos:sell"]);
      await screen.findByTestId("checkout-panel");

      const franja = screen.getByTestId("sale-returning");
      expect(franja).toHaveTextContent(/^Cobrando: Mesa 2Volver a Mesa 2$/);
      expect(franja).not.toHaveTextContent("·");
    });

    it("un backNote de más de 80 caracteres se descarta: dice solo «Cobrando: Mesa 2»", async () => {
      await renderRuta(enlaceConNota("C".repeat(81)), ["pos:sell"]);
      await screen.findByTestId("checkout-panel");

      expect(screen.getByTestId("sale-returning")).toHaveTextContent(
        /^Cobrando: Mesa 2Volver a Mesa 2$/,
      );
    });

    it("«Volver a Mesa 2» suelta la cuenta del carrito y regresa a la dirección del enlace", async () => {
      const router = await renderRuta(enlaceConNota("Cuenta 2 de 4"), ["pos:sell"]);
      await screen.findByTestId("checkout-panel");
      expect(useCartStore.getState().quoteId).toBe("quote-1");

      await userEvent.click(
        within(screen.getByTestId("sale-returning")).getByRole("link", { name: "Volver a Mesa 2" }),
      );

      await waitFor(() => expect(router.state.location.pathname).toBe("/restaurant/orders/o-1"));
      // El carrito se guarda entre visitas: si no se suelta, la siguiente
      // cuenta de la mesa encontraría esta adentro y no se cobraría directo.
      expect(useCartStore.getState().lines).toHaveLength(0);
      expect(useCartStore.getState().quoteId).toBeNull();
      expect(mocked.createSale).not.toHaveBeenCalled();
    });

    it("si se vacía el carrito, la franja se va: ya no se cobra esa cuenta", async () => {
      await renderRuta(enlaceConNota("Cuenta 2 de 4"), ["pos:sell"]);
      const cobro = within(await screen.findByTestId("checkout-panel"));
      await userEvent.click(cobro.getByRole("button", { name: "Cancelar" }));
      await userEvent.click(screen.getByRole("button", { name: "Vaciar carrito" }));
      await userEvent.click(
        within(screen.getByRole("alertdialog")).getByRole("button", { name: "Vaciar" }),
      );

      await waitFor(() => expect(useCartStore.getState().quoteId).toBeNull());
      expect(screen.queryByTestId("sale-returning")).not.toBeInTheDocument();
    });

    it("cobrada la cuenta, la franja «Cobrando» se va y la verde ofrece «Volver a Mesa 2»", async () => {
      await renderRuta(enlaceConNota("Cuenta 2 de 4"), ["pos:sell"]);
      const aviso = await cobrarConTarjeta();

      expect(screen.queryByTestId("sale-returning")).not.toBeInTheDocument();
      expect(within(aviso).getByRole("link", { name: "Volver a Mesa 2" })).toHaveAttribute(
        "href",
        "/restaurant/orders/o-1",
      );
    });

    it("sin regreso en el enlace no hay franja «Cobrando»", async () => {
      await renderRuta(DIRECTO, ["pos:sell"]);
      await screen.findByTestId("checkout-panel");

      expect(screen.queryByTestId("sale-returning")).not.toBeInTheDocument();
    });
  });
});

/**
 * F9-RESTO-40 — la caja respeta la cotización que se cobra «tal cual»
 * (`chargeAsIs`). La marca la pone quien emitió la cotización y la caja no
 * sabe quién: con ella en el carrito no se busca ni se escanea, no se quitan
 * renglones ni se cambian cantidades, no hay descuento y el canal es el de la
 * cotización. Queda cobrar o «Soltar la cotización»; lo que falte o sobre se
 * corrige donde se emitió.
 */
describe("la cotización que se cobra tal cual (F9-RESTO-40)", () => {
  const DIRECTO = "/pos?folio=COT-000009&charge=1";
  const LINEA = "product:prod-agua:pres-pieza";
  const AVISO = "COT-000009 se cobra tal cual: lo que falte o sobre se corrige en su origen.";
  // Con código de autorización: «Aplicar descuento» existe en el cobro.
  const CON_PIN: Partial<AuthUser> = {
    tenant: buildTenantBlock({
      id: "t1",
      name: "Demo",
      discountCodeSetAt: "2026-11-01T00:00:00.000Z",
    }),
  };
  const canal = (extra: Partial<SaleChannel>): SaleChannel => ({
    id: "c-mostrador",
    name: "Mostrador",
    kind: "counter",
    defaultPaymentMethod: null,
    isDefault: true,
    isActive: true,
    sortOrder: 10,
    ...extra,
  });
  const CANALES = [
    canal({}),
    canal({ id: "c-mesa", name: "En mesa", kind: "dine_in", isDefault: false, sortOrder: 20 }),
  ];
  const talCual = (overrides: Partial<posApi.QuoteForSale> = {}) =>
    paraVender({ folio: "COT-000009", chargeAsIs: true, ...overrides });

  const venta = (): posApi.Sale => ({
    id: "sale-1",
    folio: "VTA-000007",
    barcode: null,
    warehouseId: "w1",
    status: "completed",
    paymentMethod: "card",
    cashReceived: null,
    tipAmount: null,
    tipMethod: null,
    subtotal: "30.00",
    discount: "0.00",
    total: "30.00",
    createdAt: "2026-11-28T16:00:00.000Z",
    items: [],
    annotations: [],
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useCartStore.getState().clear();
    mocked.getSession.mockResolvedValue({ session: sesion() });
    mocked.listPosWarehouses.mockResolvedValue([{ id: "w1", name: "Almacén Centro" }]);
    mocked.listSaleChannels.mockResolvedValue([]);
    mocked.printTicket.mockResolvedValue(undefined);
    mocked.createSale.mockResolvedValue(venta());
    mocked.getSessionTotals.mockResolvedValue({
      totals: [],
      cashExpenses: { total: "0", count: 0, items: [] },
      openingCash: "0",
      expectedCash: "0",
      tips: [],
    });
  });

  /** El carrito de este turno y de esta cuenta, armado antes de entrar. */
  function carritoPrevio() {
    useAuthStore.getState().setAuth("jwt", demoUser(["pos:sell"]));
    const user = useAuthStore.getState().user as AuthUser;
    useCartStore.getState().claim(`${user.tenant.id}:${user.id}`, "s1");
  }

  /** Entra con el cobro directo, espera el cobro y lo cancela: queda el carrito. */
  async function cargadaSinCobrar(quote = talCual(), extra: Partial<AuthUser> = CON_PIN) {
    mocked.getQuoteForSale.mockResolvedValue(quote);
    await renderRuta(DIRECTO, ["pos:sell"], extra);
    const cobro = within(await screen.findByTestId("checkout-panel"));
    await userEvent.click(cobro.getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByTestId("checkout-panel")).not.toBeInTheDocument());
  }

  it("con la marca, el cobro se abre igual pero sin «Aplicar descuento»", async () => {
    mocked.getQuoteForSale.mockResolvedValue(talCual());

    await renderRuta(DIRECTO, ["pos:sell"], CON_PIN);

    const cobro = within(await screen.findByTestId("checkout-panel"));
    expect(cobro.queryByRole("button", { name: "Aplicar descuento" })).not.toBeInTheDocument();
    expect(useCartStore.getState()).toMatchObject({
      quoteId: "quote-1",
      quoteFolio: "COT-000009",
      chargeAsIs: true,
    });
  });

  it("con la marca no hay buscador ni «×», y tocar la cantidad no abre el teclado", async () => {
    await cargadaSinCobrar();

    expect(screen.getByTestId("charge-as-is")).toHaveTextContent(AVISO);
    expect(screen.queryByLabelText("Buscar")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Quitar" })).not.toBeInTheDocument();
    // «Soltar la cotización» hace lo que hacía «Vaciar carrito»: no van los dos.
    expect(screen.queryByRole("button", { name: "Vaciar carrito" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId(`cart-qty-${LINEA}`));
    expect(screen.queryByRole("button", { name: "Ocultar teclado" })).not.toBeInTheDocument();
    expect(useCartStore.getState().lines).toHaveLength(1);
    expect(useCartStore.getState().lines[0]?.quantity).toBe("2");
  });

  /**
   * B6-FIX-2 (2026-11-29): el servidor exige el canal de la cotización tal cual
   * y lo hereda si la venta no manda ninguno. Por eso la caja no lo manda: así
   * un canal que se desactivó después de pedir la cuenta no la deja sin cobrar.
   */
  it("el canal queda en el de la cotización, deshabilitado, y la venta no lo manda: lo hereda", async () => {
    mocked.listSaleChannels.mockResolvedValue(CANALES);
    mocked.getQuoteForSale.mockResolvedValue(
      talCual({ channel: { id: "c-mesa", name: "En mesa", kind: "dine_in" } }),
    );

    await renderRuta(DIRECTO, ["pos:sell"], CON_PIN);
    const cobro = within(await screen.findByTestId("checkout-panel"));
    const selector = await cobro.findByLabelText("Canal de venta");

    expect(selector).toBeDisabled();
    expect(selector).toHaveValue("c-mesa");
    await userEvent.click(cobro.getByRole("button", { name: "Tarjeta" }));
    await userEvent.click(cobro.getByRole("button", { name: "Cobrar" }));
    await screen.findByTestId("sale-done");
    const cuerpo = mocked.createSale.mock.calls[0]?.[0];
    expect(cuerpo).toMatchObject({ quoteId: "quote-1" });
    expect(cuerpo).not.toHaveProperty("channelId");
    expect(cuerpo).not.toHaveProperty("discount");
  });

  it("con el canal de la cotización ya desactivado, la venta tampoco manda el canal por omisión", async () => {
    mocked.listSaleChannels.mockResolvedValue(CANALES);
    mocked.getQuoteForSale.mockResolvedValue(
      talCual({ channel: { id: "c-vieja", name: "Terraza", kind: "dine_in" } }),
    );

    await renderRuta(DIRECTO, ["pos:sell"], CON_PIN);
    const cobro = within(await screen.findByTestId("checkout-panel"));
    await userEvent.click(cobro.getByRole("button", { name: "Tarjeta" }));
    await userEvent.click(cobro.getByRole("button", { name: "Cobrar" }));
    await screen.findByTestId("sale-done");
    const cuerpo = mocked.createSale.mock.calls[0]?.[0];
    expect(cuerpo).not.toHaveProperty("channelId");
    expect(cuerpo).not.toHaveProperty("channelRef");
  });

  it("«Soltar la cotización» vacía el carrito, la cotización sigue pendiente y el buscador vuelve", async () => {
    await cargadaSinCobrar();

    await userEvent.click(screen.getByRole("button", { name: "Soltar la cotización" }));

    expect(await screen.findByLabelText("Buscar")).toBeInTheDocument();
    expect(screen.queryByTestId("charge-as-is")).not.toBeInTheDocument();
    expect(useCartStore.getState()).toMatchObject({
      lines: [],
      quoteId: null,
      quoteFolio: null,
      chargeAsIs: false,
    });
    // Soltarla no la cancela: la cuenta sigue esperando en su origen.
    expect(mocked.cancelQuote).not.toHaveBeenCalled();
    expect(mocked.createSale).not.toHaveBeenCalled();
  });

  it("el rechazo «se cobra tal cual» del servidor se ve con su mensaje", async () => {
    mocked.getQuoteForSale.mockResolvedValue(talCual());
    mocked.createSale.mockRejectedValue({
      statusCode: 422,
      message: "Esta cotización se cobra tal cual: corrígela en su origen.",
      error: "Unprocessable Entity",
      code: "pos.quote_charge_as_is",
    });

    await renderRuta(DIRECTO, ["pos:sell"]);
    const cobro = within(await screen.findByTestId("checkout-panel"));
    await userEvent.click(cobro.getByRole("button", { name: "Tarjeta" }));
    await userEvent.click(cobro.getByRole("button", { name: "Cobrar" }));

    expect(await cobro.findByRole("alert")).toHaveTextContent(
      "Esta cotización se cobra tal cual: corrígela en su origen.",
    );
    expect(useCartStore.getState()).toMatchObject({ quoteId: "quote-1", chargeAsIs: true });
  });

  it("sin la marca, el carrito de una cotización es el de hoy", async () => {
    mocked.listSaleChannels.mockResolvedValue(CANALES);
    mocked.getQuoteForSale.mockResolvedValue(paraVender({ folio: "COT-000009" }));

    await renderRuta(DIRECTO, ["pos:sell"], CON_PIN);
    const cobro = within(await screen.findByTestId("checkout-panel"));
    expect(cobro.getByRole("button", { name: "Aplicar descuento" })).toBeInTheDocument();
    expect(await cobro.findByLabelText("Canal de venta")).toBeEnabled();
    await userEvent.click(cobro.getByRole("button", { name: "Cancelar" }));

    expect(await screen.findByLabelText("Buscar")).toBeInTheDocument();
    expect(screen.queryByTestId("charge-as-is")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Quitar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Vaciar carrito" })).toBeInTheDocument();
    await userEvent.click(screen.getByTestId(`cart-qty-${LINEA}`));
    expect(screen.getByRole("button", { name: "Ocultar teclado" })).toBeInTheDocument();
    expect(useCartStore.getState().chargeAsIs).toBe(false);
  });

  it("con una cotización tal cual en el carrito, otra no se carga encima", async () => {
    carritoPrevio();
    useCartStore.getState().add(AGUA, { quantity: "2" });
    useCartStore.getState().setQuote({ id: "quote-9", folio: "COT-000009", chargeAsIs: true });
    mocked.getQuoteForSale.mockResolvedValue(paraVender({ id: "quote-10", folio: "COT-000010" }));

    await renderRuta("/pos?folio=COT-000010&charge=1", ["pos:sell"]);

    const panel = within(await screen.findByTestId("quote-load-panel"));
    expect(panel.getByRole("button", { name: "Cargar al carrito" })).toBeDisabled();
    expect(panel.getByTestId("charge-as-is-blocked")).toHaveTextContent(
      "El carrito ya tiene COT-000009, que se cobra tal cual: cóbrala o suéltala primero.",
    );
    expect(screen.queryByRole("dialog", { name: "Cobrar" })).not.toBeInTheDocument();
    expect(useCartStore.getState()).toMatchObject({ quoteId: "quote-9", chargeAsIs: true });
    expect(useCartStore.getState().lines[0]?.quantity).toBe("2");
  });

  it("el enlace de la MISMA cotización que ya está en el carrito abre el cobro sin duplicarla", async () => {
    carritoPrevio();
    useCartStore.getState().add(AGUA, { quantity: "2" });
    useCartStore.getState().setQuote({ id: "quote-1", folio: "COT-000009", chargeAsIs: true });
    mocked.getQuoteForSale.mockResolvedValue(talCual());

    await renderRuta(DIRECTO, ["pos:sell"]);

    expect(await screen.findByRole("dialog", { name: "Cobrar" })).toBeInTheDocument();
    expect(screen.queryByTestId("quote-load-panel")).not.toBeInTheDocument();
    expect(useCartStore.getState().lines).toHaveLength(1);
    expect(useCartStore.getState().lines[0]?.quantity).toBe("2");
  });

  it("una cotización tal cual no se mezcla con lo que ya tenía el carrito", async () => {
    carritoPrevio();
    useCartStore.getState().add({ ...AGUA, id: "prod-otro", sku: "OTRO", name: "Otro" });
    mocked.getQuoteForSale.mockResolvedValue(talCual());

    await renderRuta(DIRECTO, ["pos:sell"]);

    const panel = within(await screen.findByTestId("quote-load-panel"));
    expect(panel.getByRole("button", { name: "Cargar al carrito" })).toBeDisabled();
    expect(panel.getByTestId("charge-as-is-blocked")).toHaveTextContent(
      "COT-000009 se cobra tal cual: se carga completa y en un carrito vacío.",
    );
    expect(useCartStore.getState()).toMatchObject({ quoteId: null, chargeAsIs: false });
    expect(useCartStore.getState().lines).toHaveLength(1);
  });

  it("una cotización tal cual con un renglón que ya no se vende no se carga a medias", async () => {
    const quote = talCual();
    quote.lines.push({
      lineNo: 2,
      productId: "prod-viejo",
      serviceId: null,
      presentationId: null,
      description: "Refresco de temporada",
      quantity: "1",
      quotedUnitPrice: "20",
      unitPrice: null,
      unavailable: true,
      shortfall: null,
      item: null,
    });
    mocked.getQuoteForSale.mockResolvedValue(quote);

    await renderRuta(DIRECTO, ["pos:sell"]);

    const panel = within(await screen.findByTestId("quote-load-panel"));
    expect(panel.getByRole("button", { name: "Cargar al carrito" })).toBeDisabled();
    // El carrito YA está vacío: pedir «un carrito vacío» confundía. La causa
    // es el renglón, y se corrige donde se emitió la cotización.
    expect(panel.getByTestId("charge-as-is-blocked")).toHaveTextContent(
      "COT-000009 se cobra tal cual y no se puede cargar completa: corrígela en su origen.",
    );
    expect(useCartStore.getState().lines).toHaveLength(0);
  });

  it("con el carrito ocupado y un renglón que no se vende, el aviso sigue pidiendo el carrito vacío", async () => {
    carritoPrevio();
    useCartStore.getState().add({ ...AGUA, id: "prod-otro", sku: "OTRO", name: "Otro" });
    const quote = talCual();
    quote.lines.push({
      lineNo: 2,
      productId: "prod-viejo",
      serviceId: null,
      presentationId: null,
      description: "Refresco de temporada",
      quantity: "1",
      quotedUnitPrice: "20",
      unitPrice: null,
      unavailable: true,
      shortfall: null,
      item: null,
    });
    mocked.getQuoteForSale.mockResolvedValue(quote);

    await renderRuta(DIRECTO, ["pos:sell"]);

    const panel = within(await screen.findByTestId("quote-load-panel"));
    expect(panel.getByRole("button", { name: "Cargar al carrito" })).toBeDisabled();
    expect(panel.getByTestId("charge-as-is-blocked")).toHaveTextContent(
      "COT-000009 se cobra tal cual: se carga completa y en un carrito vacío.",
    );
    expect(useCartStore.getState().lines).toHaveLength(1);
  });
});

/**
 * ── FILTRO POR RANGO DE FECHAS (2026-08-24, pedido de Carlos) ─────────────
 *
 * El mismo `DateRangeFilter` que ya usan Entradas, Salidas e Inventario: son
 * cuatro pantallas hoy y los reportes de F5 pedirán la quinta. Copiarlo sería
 * garantizar que una se quede atrás y mienta sin ponerse roja.
 *
 * Ninguna de las dos arranca acotada, a diferencia del Kardex: acá se entra a
 * buscar «la venta que no cuadra» o «la cotización de la semana pasada», y un
 * rango por defecto escondería justo lo que se busca.
 */
describe("Cotizaciones: rango de fechas (F4-QUOTE-01)", () => {
  it("pinta el filtro de rango de fechas", async () => {
    await renderRuta("/pos/quotes", ["pos:quote"]);

    expect(await screen.findByLabelText(/desde/i)).toHaveAttribute("type", "date");
    expect(screen.getByLabelText(/hasta/i)).toHaveAttribute("type", "date");
  });

  it("elegir un rango lo manda al API", async () => {
    await renderRuta("/pos/quotes", ["pos:quote"]);
    await screen.findByLabelText(/desde/i);

    fireEvent.change(screen.getByLabelText(/desde/i), { target: { value: "2026-08-01" } });
    fireEvent.change(screen.getByLabelText(/hasta/i), { target: { value: "2026-08-24" } });

    await waitFor(() => {
      expect(mocked.listQuotes).toHaveBeenCalledWith(
        expect.objectContaining({ from: "2026-08-01", to: "2026-08-24" }),
      );
    });
  });

  it("sin rango puesto, no viajan fechas vacías", async () => {
    await renderRuta("/pos/quotes", ["pos:quote"]);
    await screen.findByLabelText(/desde/i);

    // Mandar `from: ""` haría que el API rechace la consulta por formato.
    const enviado = mocked.listQuotes.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(enviado.from).toBeUndefined();
    expect(enviado.to).toBeUndefined();
  });
});

/**
 * F9-RESTO-29 — la lista filtra por origen y abre en «Del mostrador»: un
 * módulo que emite decenas de cotizaciones al día (las cuentas de las mesas)
 * no debe llenarla. La caja no conoce a los módulos: solo distingue si la
 * cotización vino de uno. Buscar un folio la encuentra sea cual sea su origen.
 */
describe("Cotizaciones: el origen (F9-RESTO-29)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.getSession.mockResolvedValue({ session: null });
    mocked.listQuotes.mockResolvedValue({ rows: [], total: 0, page: 1, pageSize: 20 });
  });

  it("abre en «Del mostrador» y lo pide así al API", async () => {
    await renderRuta("/pos/quotes", ["pos:quote"]);

    const origen = await screen.findByLabelText("Origen");
    expect(origen).toHaveValue("direct");
    expect(within(origen).getByRole("option", { selected: true })).toHaveTextContent(
      "Del mostrador",
    );
    expect(
      within(origen)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Del mostrador", "De un módulo", "Todas"]);
    await waitFor(() =>
      expect(mocked.listQuotes).toHaveBeenLastCalledWith(
        expect.objectContaining({ origin: "direct", page: 1 }),
      ),
    );
  });

  it("«De un módulo» pide origin=module y «Todas», origin=all, desde la página 1", async () => {
    mocked.listQuotes.mockResolvedValue({
      rows: [cotizacion()],
      total: 45,
      page: 1,
      pageSize: 20,
    });
    await renderRuta("/pos/quotes", ["pos:quote"]);
    const user = userEvent.setup();
    await screen.findByText("COT-000001");
    await user.click(screen.getByRole("button", { name: /siguiente/i }));
    await waitFor(() =>
      expect(mocked.listQuotes).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })),
    );

    await user.selectOptions(screen.getByLabelText("Origen"), "De un módulo");
    await waitFor(() =>
      expect(mocked.listQuotes).toHaveBeenLastCalledWith(
        expect.objectContaining({ origin: "module", page: 1 }),
      ),
    );

    await user.selectOptions(screen.getByLabelText("Origen"), "Todas");
    await waitFor(() =>
      expect(mocked.listQuotes).toHaveBeenLastCalledWith(
        expect.objectContaining({ origin: "all", page: 1 }),
      ),
    );
  });

  it("buscar un folio muestra lo que el API encuentra, aunque venga de un módulo", async () => {
    mocked.listQuotes.mockImplementation(async (query) =>
      query?.folio === "123"
        ? {
            rows: [cotizacion({ folio: "COT-000123", sourceModule: "medical_clinic" })],
            total: 1,
            page: 1,
            pageSize: 20,
          }
        : { rows: [], total: 0, page: 1, pageSize: 20 },
    );
    await renderRuta("/pos/quotes", ["pos:quote"]);
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText("Folio"), "123");

    // El filtro sigue en «Del mostrador»: la caja no esconde lo que el API
    // encontró por folio, porque el API ya buscó en todas.
    expect(await screen.findByText("COT-000123")).toBeInTheDocument();
    expect(filaDe("COT-000123")).toHaveTextContent("Consultorio Médico");
    expect(screen.getByLabelText("Origen")).toHaveValue("direct");
  });
});
