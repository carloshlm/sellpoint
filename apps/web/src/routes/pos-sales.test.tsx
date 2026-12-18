import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import type { AuthUser } from "@/stores/auth.store";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { expectRowActionsColumn } from "@/test/row-actions";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { createI18n } from "../i18n";
import * as posApi from "../lib/pos/api";
import { createQueryClient } from "../lib/query-client";
import { routeTree } from "../routeTree.gen";

/**
 * F4-UI-03 — el historial de ventas.
 *
 * Las dos reglas que se protegen: **las anuladas se ven marcadas, no se
 * esconden** —quien busca una venta que no cuadra necesita encontrarla justo
 * cuando está anulada— y **cada acción se gatea con SU permiso**: leer el
 * historial es `pos:view`, anular es `pos:cancel`, y no son lo mismo.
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
  // «Abrir turno» pide la lista de sucursales de la caja (F10-MANFIX-08).
  listPosWarehouses: vi.fn(),
  // F10-CHANNEL-10: sin canales, el historial es el de siempre.
  listSaleChannels: vi.fn().mockResolvedValue([]),
}));

const mocked = vi.mocked(posApi);

const demoUser = (permissions: string[], timezone?: string): AuthUser =>
  buildAuthUser({
    email: "cajero@demo.test",
    permissions,
    tenant: buildTenantBlock({ id: "t1", name: "Demo", ...(timezone ? { timezone } : {}) }),
  });

const venta = (overrides: Partial<posApi.SaleRow> = {}): posApi.SaleRow => ({
  id: "sale-1",
  folio: "VTA-000001",
  warehouseId: "w1",
  status: "completed",
  paymentMethod: "cash",
  cashReceived: null,
  tipAmount: null,
  tipMethod: null,
  subtotal: "100.00",
  discount: "0.00",
  total: "100.00",
  createdAt: "2026-08-21T16:00:00.000Z",
  barcode: "202608210001",
  items: [],
  warehouse: { id: "w1", name: "Almacén Centro" },
  seller: { id: "u1", name: "Ana Pérez" },
  canceledAt: null,
  cancelReason: null,
  annotations: [],
  ...overrides,
});

const pagina = (rows: posApi.SaleRow[], total = rows.length): posApi.SalesPage => ({
  rows,
  total,
  page: 1,
  pageSize: 20,
});

async function renderRuta(path: string, permissions: string[], timezone?: string) {
  useAuthStore.getState().setAuth("jwt", demoUser(permissions, timezone));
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
}

describe("Historial de ventas (F4-UI-03)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.getSession.mockResolvedValue({ session: null });
    mocked.listPosWarehouses.mockResolvedValue([{ id: "w1", name: "Almacén Centro" }]);
    mocked.listSales.mockResolvedValue(pagina([venta()]));
  });

  describe("el nav", () => {
    /**
     * ⚠ La regla del nav de F2: el grupo se ve con cualquier permiso del
     * dominio y cada item se gatea con el SUYO. Un auditor con solo `pos:view`
     * tiene que llegar al historial sin ver un botón de vender que no puede
     * usar.
     */
    it("con solo `pos:view` muestra el historial y NO la venta", async () => {
      await renderRuta("/pos/sales", ["pos:view"]);

      const nav = await screen.findByRole("group", { name: "Punto de venta" });
      expect(within(nav).getByLabelText("Historial")).toBeInTheDocument();
      expect(within(nav).queryByLabelText("Venta")).not.toBeInTheDocument();
      expect(within(nav).queryByLabelText("Cierre de turno")).not.toBeInTheDocument();
    });

    it("con solo `pos:sell` muestra vender y cerrar, NO el historial", async () => {
      await renderRuta("/pos", ["pos:sell"]);

      const nav = await screen.findByRole("group", { name: "Punto de venta" });
      expect(within(nav).getByLabelText("Venta")).toBeInTheDocument();
      expect(within(nav).getByLabelText("Cierre de turno")).toBeInTheDocument();
      expect(within(nav).queryByLabelText("Historial")).not.toBeInTheDocument();
    });

    it("sin ningún permiso del POS, el grupo entero desaparece", async () => {
      await renderRuta("/dashboard", ["products:read"]);

      await screen.findByRole("navigation");
      expect(screen.queryByRole("group", { name: "Punto de venta" })).not.toBeInTheDocument();
    });
  });

  describe("la pantalla", () => {
    it("sin `pos:view` no se entra, aunque se escriba la URL", async () => {
      await renderRuta("/pos/sales", ["pos:sell"]);

      await waitFor(() => expect(screen.queryByTestId("sales-history")).not.toBeInTheDocument());
      expect(mocked.listSales).not.toHaveBeenCalled();
    });

    it("lista las ventas con su folio, quién vendió y el total", async () => {
      await renderRuta("/pos/sales", ["pos:view"]);

      expect(await screen.findByText("VTA-000001")).toBeInTheDocument();
      expect(screen.getByText("Ana Pérez")).toBeInTheDocument();
      expect(screen.getByText("$100.00")).toBeInTheDocument();
    });

    // Carlos (2026-09-02): un instante se ve en la hora del NEGOCIO, no en la del
    // navegador. 16:00 UTC son las 01:00 del 22 en Tokio (UTC+9, sin horario de
    // verano): distinta de la del CI (UTC) y de la de cualquier Mac de América.
    it("la fecha y hora de la venta salen en la zona del negocio, no en la del navegador", async () => {
      await renderRuta("/pos/sales", ["pos:view"], "Asia/Tokyo");

      expect(await screen.findByText("22/8/26 1:00")).toBeInTheDocument();
    });

    /**
     * El código del ticket como COLUMNA (Carlos, 2026-08-24).
     *
     * Ya se podía buscar por él, pero no se veía: quien tiene el papel en la
     * mano y quiere confirmar que la fila es la suya comparaba contra un dato
     * invisible. Va segunda —pegada al folio— porque las dos son la misma
     * pregunta: «¿cuál venta es ésta?».
     */
    it("el código de barras es la SEGUNDA columna, al lado del folio", async () => {
      mocked.listSales.mockResolvedValue(pagina([venta({ barcode: "202608240045" })]));
      await renderRuta("/pos/sales", ["pos:view"]);

      const fila = (await screen.findByText("VTA-000001")).closest("tr") as HTMLElement;
      const tabla = fila.closest("table") as HTMLElement;

      expect(within(tabla).getAllByRole("columnheader")[1]).toHaveTextContent("Código de barras");
      expect(within(fila).getAllByRole("cell")[1]).toHaveTextContent("202608240045");
    });

    /**
     * Las ventas anteriores al cambio tienen `barcode` nulo y NO se
     * backfillearon (decisión del plan): la columna tiene que decir «no hay»
     * en vez de dejar un hueco que parece un dato perdido.
     */
    it("una venta sin código pinta un guion, no un vacío", async () => {
      mocked.listSales.mockResolvedValue(pagina([venta({ barcode: null })]));
      await renderRuta("/pos/sales", ["pos:view"]);

      const fila = (await screen.findByText("VTA-000001")).closest("tr") as HTMLElement;
      expect(within(fila).getAllByRole("cell")[1]).toHaveTextContent("—");
    });

    /**
     * F4-DISC (Carlos, 2026-09-09): lo descontado se ve en el historial, con
     * su signo y pegado al total; sin descuento, el guion — como el código.
     */
    it("una venta con descuento lo muestra con signo antes del total; sin descuento, un guion", async () => {
      mocked.listSales.mockResolvedValue(
        pagina([
          venta({ discount: "5.00", total: "95.00" }),
          venta({ id: "sale-2", folio: "VTA-000002", barcode: "202608210002" }),
        ]),
      );
      await renderRuta("/pos/sales", ["pos:view"]);

      const conDescuento = (await screen.findByText("VTA-000001")).closest("tr") as HTMLElement;
      const tabla = conDescuento.closest("table") as HTMLElement;
      const encabezados = within(tabla)
        .getAllByRole("columnheader")
        .map((h) => h.textContent);
      const columna = encabezados.indexOf("Descuento");
      expect(columna).toBeGreaterThan(0);
      expect(encabezados[columna + 1]).toBe("Total");
      expect(within(conDescuento).getAllByRole("cell")[columna]).toHaveTextContent(/−.*5\.00/);

      const sinDescuento = screen.getByText("VTA-000002").closest("tr") as HTMLElement;
      expect(within(sinDescuento).getAllByRole("cell")[columna]).toHaveTextContent("—");
    });

    /**
     * El buscador sigue diciendo «Folio o código» —busca por los dos— pero la
     * COLUMNA del folio ya no puede llamarse igual: al lado de la columna del
     * código, «Folio o código» sería mentira.
     */
    it("la columna del folio se llama Folio, aunque el buscador diga Folio o código", async () => {
      await renderRuta("/pos/sales", ["pos:view"]);

      const fila = (await screen.findByText("VTA-000001")).closest("tr") as HTMLElement;
      const tabla = fila.closest("table") as HTMLElement;

      expect(within(tabla).getAllByRole("columnheader")[0]).toHaveTextContent("Folio");
      expect(within(tabla).getAllByRole("columnheader")[0]).not.toHaveTextContent("código");
    });

    /**
     * Carlos, 2026-12-08: «Usar las mismas siluetas en los listados». Mientras
     * llegan las ventas, la silueta ocupa el lugar de la tabla, con sus mismas
     * columnas: cuando llegan, la tabla aparece donde estaba la silueta.
     */
    it("mientras llegan las ventas pinta la silueta de la tabla, con sus mismas columnas", async () => {
      let responder!: (valor: posApi.SalesPage) => void;
      mocked.listSales.mockReturnValue(
        new Promise((resolve) => {
          responder = resolve;
        }),
      );
      await renderRuta("/pos/sales", ["pos:view"]);

      const aviso = await screen.findByRole("status");
      expect(aviso).toHaveAttribute("aria-busy", "true");
      expect(aviso).toHaveTextContent("Cargando…");
      const encabezado = aviso.querySelector('[data-slot="table-skeleton-head"]');
      expect(encabezado).not.toBeNull();
      const columnas = encabezado?.querySelectorAll('[data-slot="skeleton"]').length;

      responder(pagina([venta()]));

      const folio = await screen.findByText("VTA-000001");
      const tabla = folio.closest("table") as HTMLElement;
      expect(within(tabla).getAllByRole("columnheader")).toHaveLength(columnas ?? -1);
      expect(screen.queryByTestId("table-skeleton")).not.toBeInTheDocument();
    });

    it("sin ventas lo dice, en vez de dejar una tabla vacía", async () => {
      mocked.listSales.mockResolvedValue(pagina([]));
      await renderRuta("/pos/sales", ["pos:view"]);

      expect(await screen.findByText(/Todavía no hay ventas/)).toBeInTheDocument();
    });

    /**
     * ⚠ Esconder las anuladas por defecto sería tentador —«ruido»— y sería
     * exactamente lo contrario de lo que necesita quien audita.
     */
    it("una venta anulada se VE, marcada", async () => {
      mocked.listSales.mockResolvedValue(
        pagina([venta({ status: "canceled", canceledAt: "2026-08-21T17:00:00.000Z" })]),
      );
      await renderRuta("/pos/sales", ["pos:view"]);

      const fila = (await screen.findByText("VTA-000001")).closest("tr") as HTMLElement;
      // Acotado a la FILA: "Cancelada" también es una opción del filtro de
      // estado, y buscarlo en toda la pantalla encontraría las dos.
      expect(within(fila).getByText("Cancelada")).toBeInTheDocument();
    });

    it("el filtro por estado consulta al servidor, no filtra en el cliente", async () => {
      await renderRuta("/pos/sales", ["pos:view"]);
      await screen.findByText("VTA-000001");

      await userEvent.selectOptions(screen.getByLabelText("Estado"), "canceled");

      // Server-side: el historial son miles de filas y filtrar en el cliente
      // solo acotaría la página que ya llegó.
      await waitFor(() =>
        expect(mocked.listSales).toHaveBeenCalledWith(
          expect.objectContaining({ status: "canceled" }),
        ),
      );
    });
  });

  describe("anular", () => {
    /**
     * ⚠ `pos:cancel` NO está en el rol de mostrador: deshacer una operación
     * asentada es decisión de gestión. Pintar el botón para quien no puede
     * usarlo sería prometer algo que el API rechaza con 403.
     */
    it("sin `pos:cancel` el botón no se pinta", async () => {
      await renderRuta("/pos/sales", ["pos:view"]);
      await screen.findByText("VTA-000001");

      expect(screen.queryByRole("button", { name: "Cancelar" })).not.toBeInTheDocument();
    });

    it("con `pos:cancel` el botón está", async () => {
      await renderRuta("/pos/sales", ["pos:view", "pos:cancel"]);
      await screen.findByText("VTA-000001");

      expect(screen.getByRole("button", { name: "Cancelar" })).toBeInTheDocument();
    });

    it("una venta YA anulada no ofrece anular de nuevo", async () => {
      mocked.listSales.mockResolvedValue(pagina([venta({ status: "canceled" })]));
      await renderRuta("/pos/sales", ["pos:view", "pos:cancel"]);
      await screen.findByText("VTA-000001");

      // El API contestaría 409 y el botón habría mentido.
      expect(screen.queryByRole("button", { name: "Cancelar" })).not.toBeInTheDocument();
    });

    /**
     * El `colSpan` del diálogo tiene que seguir a la tabla: cada columna nueva
     * lo deja corto y el formulario de anular se encoge contra el borde. Este
     * test es la alarma que avisa cuando alguien agrega una columna y olvida
     * el número.
     */
    it("el diálogo de anular abarca la tabla entera", async () => {
      await renderRuta("/pos/sales", ["pos:view", "pos:cancel"]);
      await screen.findByText("VTA-000001");
      await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));

      const celda = (await screen.findByTestId("cancel-VTA-000001")).closest(
        "td",
      ) as HTMLTableCellElement;
      const tabla = celda.closest("table") as HTMLElement;
      const columnas = within(tabla).getAllByRole("columnheader").length;

      expect(celda.colSpan).toBe(columnas);
    });

    /**
     * F10-MANFIX-18 — en el celular la tabla se desliza y el diálogo salía
     * cortado. La caja con scroll ancla a lo visible el panel de una fila de
     * UNA sola celda (`ui/table.tsx`): si la fila gana otra celda, el ancla
     * se apaga sin avisar. Este test es esa alarma.
     */
    it("el diálogo va solo en su fila, dentro de la caja con scroll: así se queda a la vista en el celular", async () => {
      await renderRuta("/pos/sales", ["pos:view", "pos:cancel"]);
      await screen.findByText("VTA-000001");
      await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));

      const dialogo = await screen.findByTestId("cancel-VTA-000001");

      expect(dialogo.parentElement?.matches("td[colspan]:only-child")).toBe(true);
      expect(dialogo.closest('[data-testid="scrollable-table"]')).not.toBeNull();
    });

    /**
     * El motivo es obligatorio en el API (mínimo 3 caracteres). Decirlo ANTES
     * del clic es mejor que dejar chocar con el 422.
     */
    it("sin motivo el confirmar está bloqueado", async () => {
      await renderRuta("/pos/sales", ["pos:view", "pos:cancel"]);
      await screen.findByText("VTA-000001");
      await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));

      const dialogo = await screen.findByTestId("cancel-VTA-000001");
      expect(within(dialogo).getByRole("button", { name: "Cancelar la venta" })).toBeDisabled();
    });

    it("con motivo, anula y manda la razón", async () => {
      mocked.cancelSale.mockResolvedValue({ ...venta(), status: "canceled" });
      await renderRuta("/pos/sales", ["pos:view", "pos:cancel"]);
      await screen.findByText("VTA-000001");
      await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));

      await userEvent.type(
        await screen.findByLabelText(/Por qué se anula/),
        "el cliente devolvió todo",
      );
      const dialogo = screen.getByTestId("cancel-VTA-000001");
      await userEvent.click(within(dialogo).getByRole("button", { name: "Cancelar la venta" }));

      await waitFor(() =>
        expect(mocked.cancelSale).toHaveBeenCalledWith("sale-1", "el cliente devolvió todo"),
      );
    });

    /**
     * Lección del confirm mudo de F3: el error del server NUNCA se traga.
     */
    it("un rechazo del servidor se pinta DENTRO del diálogo", async () => {
      mocked.cancelSale.mockRejectedValue({
        statusCode: 409,
        message: "Esa venta ya está anulada.",
        error: "Conflict",
        code: "pos.sale_already_canceled",
      });
      await renderRuta("/pos/sales", ["pos:view", "pos:cancel"]);
      await screen.findByText("VTA-000001");
      await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
      await userEvent.type(await screen.findByLabelText(/Por qué se anula/), "me equivoqué");

      const dialogo = screen.getByTestId("cancel-VTA-000001");
      await userEvent.click(within(dialogo).getByRole("button", { name: "Cancelar la venta" }));

      expect(await within(dialogo).findByText(/ya está anulada/)).toBeInTheDocument();
    });
  });
});

/**
 * F4-TICKET-02 — imprimir y reimprimir.
 *
 * Lo que se protege: **fallar no pierde nada.** La venta ya está cobrada y el
 * papel se puede volver a sacar del historial cuando se quiera, así que el
 * error se AVISA y no bloquea ni reintenta.
 */
describe("Imprimir el ticket (F4-TICKET-02)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.getSession.mockResolvedValue({ session: null });
    mocked.listPosWarehouses.mockResolvedValue([{ id: "w1", name: "Almacén Centro" }]);
    mocked.listSales.mockResolvedValue(pagina([venta()]));
    mocked.printTicket.mockResolvedValue(undefined);
  });

  // Carlos (2026-11-01): toda columna de acciones lleva su título.
  it("la última columna se titula «Acciones» y Reimprimir va en ella", async () => {
    await renderRuta("/pos/sales", ["pos:view"]);
    await screen.findByText("VTA-000001");

    expectRowActionsColumn(screen.getByRole("button", { name: "Reimprimir" }));
  });

  it("desde el historial se reimprime cualquier venta", async () => {
    await renderRuta("/pos/sales", ["pos:view"]);
    await screen.findByText("VTA-000001");

    await userEvent.click(screen.getByRole("button", { name: "Reimprimir" }));

    await waitFor(() =>
      expect(mocked.printTicket).toHaveBeenCalledWith("sale", "sale-1", "VTA-000001", undefined),
    );
  });

  /**
   * ⚠ Reimprimir es LEER. Quien reclama trae en la mano el ticket de la venta
   * que se anuló: esconder el botón lo dejaría sin poder comparar nada.
   */
  it("una venta ANULADA también se reimprime", async () => {
    mocked.listSales.mockResolvedValue(pagina([venta({ status: "canceled" })]));
    await renderRuta("/pos/sales", ["pos:view"]);
    await screen.findByText("VTA-000001");

    expect(screen.getByRole("button", { name: "Reimprimir" })).toBeInTheDocument();
  });

  /**
   * El navegador no muestra NADA cuando una descarga falla: sin este aviso el
   * usuario cree que el ticket salió y va a buscarlo a la impresora.
   */
  it("si falla lo dice, y no rompe nada más", async () => {
    mocked.printTicket.mockRejectedValue(new Error("bloqueado"));
    await renderRuta("/pos/sales", ["pos:view"]);
    await screen.findByText("VTA-000001");

    await userEvent.click(screen.getByRole("button", { name: "Reimprimir" }));

    expect(await screen.findByText(/No pudimos abrir el ticket/)).toBeInTheDocument();
    // La fila sigue ahí: imprimir no es una operación sobre la venta.
    expect(screen.getByText("VTA-000001")).toBeInTheDocument();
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
describe("Historial de ventas: rango de fechas (F4-SALE-04)", () => {
  it("pinta el filtro de rango de fechas", async () => {
    await renderRuta("/pos/sales", ["pos:view"]);

    expect(await screen.findByLabelText(/desde/i)).toHaveAttribute("type", "date");
    expect(screen.getByLabelText(/hasta/i)).toHaveAttribute("type", "date");
  });

  it("elegir un rango lo manda al API", async () => {
    await renderRuta("/pos/sales", ["pos:view"]);
    await screen.findByLabelText(/desde/i);

    fireEvent.change(screen.getByLabelText(/desde/i), { target: { value: "2026-08-01" } });
    fireEvent.change(screen.getByLabelText(/hasta/i), { target: { value: "2026-08-24" } });

    await waitFor(() => {
      expect(mocked.listSales).toHaveBeenCalledWith(
        expect.objectContaining({ from: "2026-08-01", to: "2026-08-24" }),
      );
    });
  });

  it("sin rango puesto, no viajan fechas vacías", async () => {
    await renderRuta("/pos/sales", ["pos:view"]);
    await screen.findByLabelText(/desde/i);

    // Mandar `from: ""` haría que el API rechace la consulta por formato.
    const enviado = mocked.listSales.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(enviado.from).toBeUndefined();
    expect(enviado.to).toBeUndefined();
  });
});

/**
 * (1) Carlos: «no se ve alineado el estado con los rangos de fechas».
 *
 * La barra mezclaba dos criterios: el «Estado» era etiqueta al LADO del
 * control (`items-center`) y el filtro de fechas trae la etiqueta ENCIMA. Con
 * alturas distintas, los controles quedaban a distinto nivel. Se unifica al
 * molde del filtro compartido: etiqueta arriba y todo alineado por la BASE.
 */
describe("Historial de ventas: la barra de filtros (F4-SALE-04)", () => {
  it("todos los filtros se alinean por la base, con su etiqueta encima", async () => {
    await renderRuta("/pos/sales", ["pos:view"]);

    const desde = await screen.findByLabelText(/desde/i);
    const barra = desde.closest("div")?.parentElement;

    expect(barra?.className).toContain("items-end");
    expect(barra?.className).not.toContain("items-center");
  });

  /**
   * ── BUSCAR POR FOLIO (2026-08-24) ─────────────────────────────────────
   *
   * Nace junto al código de barras del ticket: se escanea el papel (cámara o
   * pistola USB sobre el campo) y aparece la venta para reimprimir o anular.
   * También sirve dictado por teléfono — el filtro es parcial.
   */
  it("teclear un folio lo manda al API", async () => {
    await renderRuta("/pos/sales", ["pos:view"]);
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText(/folio/i), "000009");

    await waitFor(() => {
      expect(mocked.listSales).toHaveBeenCalledWith(expect.objectContaining({ folio: "000009" }));
    });
  });

  it("un folio vacío NO viaja", async () => {
    await renderRuta("/pos/sales", ["pos:view"]);
    await screen.findByLabelText(/folio/i);

    const enviado = mocked.listSales.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(enviado.folio).toBeUndefined();
  });

  it("el Estado tiene su etiqueta ENCIMA, como los demás", async () => {
    await renderRuta("/pos/sales", ["pos:view"]);

    const select = await screen.findByLabelText(/estado/i);
    // La etiqueta y el control comparten un contenedor en COLUMNA: si fueran
    // hermanos en fila, la etiqueta volvería al costado.
    expect(select.closest("label,div")?.className).toContain("flex-col");
  });
});

/**
 * F10-CHANNEL-10 — el historial muestra el canal: una columna y un filtro
 * «Canal», SOLO si el negocio tiene canales. El filtro manda `channelId` (un
 * id o `none` para las ventas sin canal).
 */
describe("Historial de ventas: el canal (F10-CHANNEL-10)", () => {
  const CANALES: posApi.SaleChannel[] = [
    {
      id: "c-uber",
      name: "Uber Eats",
      kind: "delivery_app",
      defaultPaymentMethod: "transfer",
      isDefault: false,
      isActive: true,
      sortOrder: 10,
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    mocked.getSession.mockResolvedValue({ session: null });
    mocked.listSales.mockResolvedValue(
      pagina([
        venta({
          channel: { id: "c-uber", name: "Uber Eats", kind: "delivery_app" },
          channelRef: "4F2A",
        }),
        venta({ id: "sale-2", folio: "VTA-000002", channel: null, channelRef: null }),
      ]),
    );
  });

  it("sin canales en el negocio, ni la columna ni el filtro aparecen", async () => {
    mocked.listSaleChannels.mockResolvedValue([]);
    await renderRuta("/pos/sales", ["pos:view"]);

    await screen.findByText("VTA-000002");
    await waitFor(() => expect(mocked.listSaleChannels).toHaveBeenCalled());
    expect(screen.queryByRole("columnheader", { name: "Canal" })).toBeNull();
    expect(screen.queryByLabelText("Canal")).toBeNull();
    expect(mocked.listSales.mock.calls.at(-1)?.[0]).not.toHaveProperty("channelId");
  });

  it("con canales, cada venta dice su canal y su número de pedido", async () => {
    mocked.listSaleChannels.mockResolvedValue(CANALES);
    await renderRuta("/pos/sales", ["pos:view"]);

    expect(await screen.findByRole("columnheader", { name: "Canal" })).toBeInTheDocument();
    const fila = screen.getByRole("row", { name: /VTA-000001/ });
    expect(within(fila).getByText("Uber Eats · 4F2A")).toBeInTheDocument();
  });

  it("el filtro «Canal» manda el canal elegido, y «Sin canal» manda `none`", async () => {
    mocked.listSaleChannels.mockResolvedValue(CANALES);
    await renderRuta("/pos/sales", ["pos:view"]);
    const user = userEvent.setup();

    const filtro = await screen.findByLabelText("Canal");
    await user.selectOptions(filtro, "c-uber");
    await waitFor(() =>
      expect(mocked.listSales).toHaveBeenLastCalledWith(
        expect.objectContaining({ channelId: "c-uber", page: 1 }),
      ),
    );

    await user.selectOptions(filtro, "none");
    await waitFor(() =>
      expect(mocked.listSales).toHaveBeenLastCalledWith(
        expect.objectContaining({ channelId: "none" }),
      ),
    );
  });
});

describe("Historial de ventas: la propina (F10-TIPS-REG)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.getSession.mockResolvedValue({ session: null });
    mocked.listSaleChannels.mockResolvedValue([]);
  });

  it("una venta con propina dice «+ propina $17.85» bajo su total; la que no la tiene, nada", async () => {
    mocked.listSales.mockResolvedValue(
      pagina([
        venta({ tipAmount: "17.85", tipMethod: "card" }),
        venta({ id: "sale-2", folio: "VTA-000002" }),
      ]),
    );
    await renderRuta("/pos/sales", ["pos:view"]);

    const conPropina = await screen.findByRole("row", { name: /VTA-000001/ });
    expect(within(conPropina).getByTestId("sale-tip")).toHaveTextContent("+ propina $17.85");
    const sinPropina = screen.getByRole("row", { name: /VTA-000002/ });
    expect(within(sinPropina).queryByTestId("sale-tip")).toBeNull();
    expect(sinPropina).not.toHaveTextContent("propina");
  });
});

/**
 * F10-SPLITPAY — una venta pagada con varios métodos dice «Varios métodos» y,
 * debajo, cuánto entró por cada uno; la de un solo método no cambia.
 */
describe("Historial de ventas: varios métodos (F10-SPLITPAY)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.getSession.mockResolvedValue({ session: null });
    mocked.listSaleChannels.mockResolvedValue([]);
  });

  it("una venta con efectivo y tarjeta dice «Varios métodos» y el desglose; la de un método, solo su método", async () => {
    mocked.listSales.mockResolvedValue(
      pagina([
        venta({
          paymentMethod: null,
          total: "500.00",
          payments: [
            { method: "cash", amount: "300", received: "500" },
            { method: "card", amount: "200", received: null },
          ],
        }),
        venta({
          id: "sale-2",
          folio: "VTA-000002",
          payments: [{ method: "cash", amount: "100", received: null }],
        }),
      ]),
    );
    await renderRuta("/pos/sales", ["pos:view"]);

    const varios = await screen.findByRole("row", { name: /VTA-000001/ });
    expect(varios).toHaveTextContent("Varios métodos");
    expect(within(varios).getByTestId("sale-payments")).toHaveTextContent(
      "Efectivo $300.00 · Tarjeta $200.00",
    );
    const uno = screen.getByRole("row", { name: /VTA-000002/ });
    expect(uno).toHaveTextContent("Efectivo");
    expect(uno).not.toHaveTextContent("Varios métodos");
    expect(within(uno).queryByTestId("sale-payments")).toBeNull();
  });
});
