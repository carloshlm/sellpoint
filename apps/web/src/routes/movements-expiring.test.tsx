import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { buildAuthUser } from "@/test/auth-fixture";
import { giveSeveralBranches } from "@/test/branches";
import { buildWarehouse } from "@/test/warehouse-fixture";
import { summarizeExpiringValue } from "../components/inventory/expiring-list";
import { createI18n } from "../i18n";
import * as inventoryApi from "../lib/inventory/api";
import type { ExpiredExit, ExpiringRow } from "../lib/inventory/types";
import { createQueryClient } from "../lib/query-client";
import * as warehousesApi from "../lib/warehouses/api";
import { routeTree } from "../routeTree.gen";
import { type AuthUser, useAuthStore } from "../stores/auth.store";

/**
 * F3-LOTS-03 — la pantalla de "próximos a vencer".
 *
 * Sin cron y sin notificaciones: es una CONSULTA que se hace al abrirla. Lo YA
 * vencido aparece igual que lo que está por vencer —sigue en el estante y hay
 * que sacarlo—, y por eso se marca en vez de esconderse.
 */
vi.mock("../lib/inventory/api", () => ({
  listExpiring: vi.fn(),
  createExpiredExit: vi.fn(),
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
  downloadExpiring: vi.fn(),
}));
vi.mock("../lib/warehouses/api", () => ({ listWarehouses: vi.fn() }));

const mocked = vi.mocked(inventoryApi);
const mockedWarehouses = vi.mocked(warehousesApi.listWarehouses);

const demoUser = (permissions: string[]): AuthUser => buildAuthUser({ permissions });

const fila = (overrides: Partial<ExpiringRow> = {}): ExpiringRow => ({
  productId: "p1",
  sku: "YOG-1",
  name: "Yogur natural",
  lot: { id: "l1", lotCode: "st10", expiresAt: "2026-07-01T00:00:00.000Z" },
  warehouse: { id: "w1", name: "Central" },
  location: "A-1",
  quantity: "4",
  daysLeft: 10,
  expired: false,
  ...overrides,
});

async function renderExpiring(permissions: string[] = ["inventory:read", "inventory:movement"]) {
  useAuthStore.getState().setAuth("jwt-demo", demoUser(permissions));
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/movements/expiring"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return { router, user: userEvent.setup() };
}

beforeEach(() => {
  for (const fn of Object.values(mocked)) {
    if (typeof fn === "function" && "mockReset" in fn) {
      (fn as { mockReset: () => void }).mockReset();
    }
  }
  mockedWarehouses.mockReset();
  mockedWarehouses.mockResolvedValue([buildWarehouse()]);
  mocked.listExpiring.mockResolvedValue([fila()]);
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
});

describe("Próximos a vencer (F3-LOTS-03)", () => {
  /**
   * F5-EXP-03 — exportar desde la pantalla que ya se está viendo.
   *
   * No hay pantalla nueva en Reportes: la tarjeta del hub enlaza acá. Y el
   * permiso sigue siendo `inventory:read`, porque el archivo es la MISMA
   * lectura en otro formato.
   */
  describe("el export (F5-EXP-03)", () => {
    it("exporta con el plazo que está elegido", async () => {
      const { user } = await renderExpiring();
      await screen.findByText("YOG-1");

      await user.click(screen.getByRole("button", { name: "7 días" }));
      await user.click(screen.getByRole("button", { name: /exportar/i }));

      await waitFor(() => expect(mocked.downloadExpiring).toHaveBeenCalledWith({ days: 7 }));
    });

    /**
     * ⚠ Si la descarga falla, SE DICE. Una promesa rechazada que nadie atrapa
     * deja a la persona esperando un archivo que no va a llegar —y en CI
     * aparece como «unhandled error», que fue justo como se descubrió
     * (2026-08-24)—.
     */
    it("si la descarga falla, lo dice en vez de quedarse callada", async () => {
      mocked.downloadExpiring.mockRejectedValue(new Error("500"));
      const { user } = await renderExpiring();
      await screen.findByText("YOG-1");

      await user.click(screen.getByRole("button", { name: /exportar/i }));

      expect(await screen.findByRole("alert")).toBeInTheDocument();
    });

    /**
     * El archivo baja lo MISMO que la pantalla muestra. Si exportara siempre
     * los 30 días por defecto, quien filtró a 7 abriría un Excel con cosas
     * que no había pedido y no tendría cómo saber por qué.
     */
    it("con el plazo por defecto exporta 30 días", async () => {
      const { user } = await renderExpiring();
      await screen.findByText("YOG-1");

      await user.click(screen.getByRole("button", { name: /exportar/i }));

      await waitFor(() => expect(mocked.downloadExpiring).toHaveBeenCalledWith({ days: 30 }));
    });
  });

  it("pide 30 días por defecto y muestra el lote con su caducidad", async () => {
    await renderExpiring();

    expect(await screen.findByText("YOG-1")).toBeInTheDocument();
    expect(screen.getByText("st10")).toBeInTheDocument();
    // Fecha de CALENDARIO: el 1 de julio se ve como 01/07, no como 30/06.
    expect(screen.getByText("01/07/2026")).toBeInTheDocument();
    expect(mocked.listExpiring).toHaveBeenCalledWith(expect.objectContaining({ days: 30 }));
  });

  it("cambiar el filtro a 7 días vuelve a consultar", async () => {
    const { user } = await renderExpiring();
    await screen.findByText("YOG-1");

    await user.click(screen.getByRole("button", { name: "7 días" }));

    await waitFor(() => {
      expect(mocked.listExpiring).toHaveBeenCalledWith(expect.objectContaining({ days: 7 }));
    });
  });

  /**
   * Carlos (2026-09-15): «Vencidos» es su propio filtro y va PRIMERO, delante
   * de los plazos. Al entrar sigue mandando 30 días.
   */
  it("«Vencidos» va primero y pide solo lo vencido, y el export baja lo mismo", async () => {
    const { user } = await renderExpiring();
    await screen.findByText("YOG-1");

    const filtros = screen
      .getAllByRole("button")
      .map((b) => b.textContent)
      // Exacto: el aviso de la prueba del plan también dice «días».
      .filter((texto) => texto !== null && /^(Vencidos|\d+ días)$/.test(texto));
    expect(filtros).toEqual(["Vencidos", "7 días", "30 días", "90 días"]);

    await user.click(screen.getByRole("button", { name: "Vencidos" }));

    await waitFor(() => {
      expect(mocked.listExpiring).toHaveBeenCalledWith({ days: 0, onlyExpired: true });
    });
    await user.click(screen.getByRole("button", { name: /exportar/i }));
    await waitFor(() => {
      expect(mocked.downloadExpiring).toHaveBeenCalledWith({ days: 0, onlyExpired: true });
    });
  });

  /**
   * Lo vencido no se esconde: es lo MÁS urgente. Y se distingue por dato
   * (`expired`), no por el signo de un número que hay que interpretar.
   */
  it("lo ya vencido se marca", async () => {
    mocked.listExpiring.mockResolvedValue([
      fila({
        lot: { id: "l9", lotCode: "viejo", expiresAt: "2026-06-01T00:00:00.000Z" },
        daysLeft: -12,
        expired: true,
      }),
    ]);
    await renderExpiring();

    const filaVencida = (await screen.findByText("viejo")).closest("tr") as HTMLElement;

    expect(within(filaVencida).getByText(/vencido/i)).toBeInTheDocument();
  });

  it("lo que todavía no vence dice cuántos días le quedan", async () => {
    await renderExpiring();

    const filaProducto = (await screen.findByText("st10")).closest("tr") as HTMLElement;

    expect(within(filaProducto).getByText(/10 días/i)).toBeInTheDocument();
  });

  it("sin nada por vencer muestra un estado vacío, no una tabla en blanco", async () => {
    mocked.listExpiring.mockResolvedValue([]);
    await renderExpiring();

    expect(await screen.findByText(/nada por vencer/i)).toBeInTheDocument();
  });

  /**
   * F10-EXPIRED (Carlos, 2026-12-25) — una salida por renglón eran una docena
   * de documentos para el mismo trabajo. Ahora se eligen los lotes, o todos, y
   * sale una sola en borrador, de una sucursal.
   */
  describe("dar salida a varios caducados (F10-EXPIRED)", () => {
    const vencida = (id: string, overrides: Partial<ExpiringRow> = {}) =>
      fila({
        lot: { id, lotCode: `CAD-${id}`, expiresAt: "2026-06-01T00:00:00.000Z" },
        daysLeft: -12,
        expired: true,
        draft: null,
        ...overrides,
      });
    const NORTE = { id: "w2", name: "Norte" };
    const EXIT: ExpiredExit = { id: "doc-9", folio: "SAL-000200" };
    const casilla = (name: string | RegExp) => screen.findByRole("checkbox", { name });
    const boton = () => screen.getByRole("button", { name: "Dar salida por caducado" });
    const barra = () => within(screen.getByTestId("expired-exit-bar"));

    it("solo lo vencido lleva casilla: lo que todavía se vende no", async () => {
      mocked.listExpiring.mockResolvedValue([vencida("a"), fila()]);
      await renderExpiring();

      const casillas = await screen.findAllByRole("checkbox");
      expect(casillas.map((c) => c.getAttribute("aria-label"))).toEqual([
        "Seleccionar todo lo vencido",
        "Seleccionar el lote CAD-a de Yogur natural, Central · A-1",
      ]);
      // Sin nada elegido la barra dice qué hacer, y el botón espera.
      expect(barra().getByText(/^Selecciona los lotes vencidos/)).toBeInTheDocument();
      expect(boton()).toBeDisabled();
    });

    it("sin nada vencido no hay casillas ni botón", async () => {
      await renderExpiring();
      await screen.findByText("YOG-1");
      expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
      expect(screen.queryByTestId("expired-exit-bar")).not.toBeInTheDocument();
    });

    it("los elegidos viajan en una sola petición, y se abre su borrador", async () => {
      mocked.listExpiring.mockResolvedValue([
        vencida("a"),
        vencida("b", { location: "" }),
        vencida("c"),
      ]);
      mocked.createExpiredExit.mockResolvedValue(EXIT);
      mocked.getDocument.mockReturnValue(new Promise(() => {}));
      const { router, user } = await renderExpiring();

      await user.click(await casilla(/CAD-a/));
      await user.click(await casilla(/CAD-b/));
      expect(barra().getByText("2 lotes seleccionados")).toBeInTheDocument();
      await user.click(boton());

      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/movements/documents/doc-9"),
      );
      expect(mocked.createExpiredExit).toHaveBeenCalledTimes(1);
      expect(mocked.createExpiredExit.mock.calls[0]?.[0]).toEqual({
        warehouseId: "w1",
        lots: [
          { lotId: "a", location: "A-1" },
          { lotId: "b", location: "" },
        ],
      });
    });

    it("«Seleccionar todo» marca y desmarca todo lo vencido", async () => {
      mocked.listExpiring.mockResolvedValue([vencida("a"), vencida("b"), fila()]);
      const { user } = await renderExpiring();

      const todos = await casilla("Seleccionar todo lo vencido");
      await user.click(todos);
      expect(todos).toBeChecked();
      expect(barra().getByText("2 lotes seleccionados")).toBeInTheDocument();
      await user.click(todos);
      expect(boton()).toBeDisabled();
    });

    /**
     * Carlos, 2026-12-25: con «Todas» se creaba una salida por sucursal y
     * alguna se podía quedar abierta sin que nadie la cerrara. Cada quien
     * coteja su anaquel: una sucursal y un folio a la vez.
     */
    describe("con varias sucursales, una a la vez", () => {
      const CON_SUCURSALES = ["inventory:read", "inventory:movement", "warehouses:read"];
      const PIDE_SUCURSAL = "Elige una sucursal para dar salida a lo caducado.";
      const TODO = [vencida("a"), vencida("b", { warehouse: NORTE })];

      const renderBranches = async (permissions = CON_SUCURSALES, rows = TODO) => {
        mockedWarehouses.mockResolvedValue([
          buildWarehouse(),
          buildWarehouse({ id: "w2", name: "Norte" }),
        ]);
        mocked.listExpiring.mockImplementation(async ({ warehouseId }) =>
          rows.filter((row) => warehouseId === undefined || row.warehouse.id === warehouseId),
        );
        const screenUser = await renderExpiring(permissions);
        giveSeveralBranches();
        return screenUser;
      };

      it("en «Todas» solo se consulta, y dice que elijas una sucursal", async () => {
        await renderBranches();

        expect(await screen.findByText(PIDE_SUCURSAL)).toBeInTheDocument();
        expect(screen.getByLabelText("Sucursal")).toHaveDisplayValue("Todas las sucursales");
        expect(screen.getByText("CAD-a")).toBeInTheDocument();
        expect(screen.getByText("CAD-b")).toBeInTheDocument();
        expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
        expect(screen.queryByTestId("expired-exit-bar")).not.toBeInTheDocument();
      });

      it("al elegir una salen sus casillas, el botón la nombra y se abre su único folio", async () => {
        mocked.createExpiredExit.mockResolvedValue(EXIT);
        mocked.getDocument.mockReturnValue(new Promise(() => {}));
        const { router, user } = await renderBranches();

        await screen.findByText(PIDE_SUCURSAL);
        await user.selectOptions(screen.getByLabelText("Sucursal"), "Norte");
        await user.click(await casilla("Seleccionar todo lo vencido"));
        expect(screen.queryByText(PIDE_SUCURSAL)).not.toBeInTheDocument();
        expect(barra().getByText("1 lote seleccionado")).toBeInTheDocument();
        await user.click(barra().getByRole("button", { name: "Dar salida en Norte" }));

        await waitFor(() =>
          expect(router.state.location.pathname).toBe("/movements/documents/doc-9"),
        );
        expect(mocked.createExpiredExit.mock.calls[0]?.[0]).toEqual({
          warehouseId: "w2",
          lots: [{ lotId: "b", location: "A-1" }],
        });
      });

      it("regresar a «Todas» suelta lo elegido", async () => {
        const { user } = await renderBranches();
        await screen.findByText(PIDE_SUCURSAL);
        await user.selectOptions(screen.getByLabelText("Sucursal"), "Norte");
        await user.click(await casilla(/CAD-b/));

        await user.selectOptions(screen.getByLabelText("Sucursal"), "Todas las sucursales");
        expect(await screen.findByText(PIDE_SUCURSAL)).toBeInTheDocument();
        expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
        await user.selectOptions(screen.getByLabelText("Sucursal"), "Norte");
        expect(await casilla(/CAD-b/)).not.toBeChecked();
      });

      it("quien solo tiene acceso a una ve las casillas desde el principio", async () => {
        mockedWarehouses.mockResolvedValue([buildWarehouse({ id: "w2", name: "Norte" })]);
        mocked.listExpiring.mockResolvedValue([vencida("b", { warehouse: NORTE })]);
        await renderExpiring(CON_SUCURSALES);
        giveSeveralBranches();

        expect(await casilla(/CAD-b/)).toBeInTheDocument();
        expect(screen.queryByText(PIDE_SUCURSAL)).not.toBeInTheDocument();
      });

      it.each([
        ["sin nada vencido", CON_SUCURSALES, [fila()], "st10"],
        ["sin permiso de dar salida", ["inventory:read", "warehouses:read"], TODO, "CAD-a"],
      ])("%s no pide elegir sucursal", async (_, permissions, rows, lotCode) => {
        await renderBranches(permissions, rows);
        expect(await screen.findByDisplayValue("Todas las sucursales")).toBeInTheDocument();
        expect(await screen.findByText(lotCode)).toBeInTheDocument();
        expect(screen.queryByText(PIDE_SUCURSAL)).not.toBeInTheDocument();
      });
    });

    it("un lote que ya está en una salida lo dice con su folio, y no se puede elegir otra vez", async () => {
      mocked.listExpiring.mockResolvedValue([
        vencida("a", { draft: { id: "doc-7", folio: "SAL-000024" } }),
        vencida("b"),
      ]);
      const { user } = await renderExpiring();

      expect(await screen.findByRole("link", { name: "SAL-000024" })).toHaveAttribute(
        "href",
        "/movements/documents/doc-7",
      );
      expect(screen.getByText(/^Ya está en/)).toBeInTheDocument();
      expect(screen.queryByRole("checkbox", { name: /CAD-a/ })).not.toBeInTheDocument();
      await user.click(await casilla("Seleccionar todo lo vencido"));
      expect(barra().getByText("1 lote seleccionado")).toBeInTheDocument();
    });

    it("si la lista cambió mientras tanto, lo dice y la vuelve a leer", async () => {
      mocked.listExpiring
        .mockResolvedValueOnce([vencida("a"), vencida("b")])
        .mockResolvedValue([
          vencida("a", { draft: { id: "doc-7", folio: "SAL-000024" } }),
          vencida("b"),
        ]);
      mocked.createExpiredExit.mockRejectedValue(new Error("La lista cambió"));
      const { user } = await renderExpiring();

      await user.click(await casilla("Seleccionar todo lo vencido"));
      await user.click(boton());

      expect(await barra().findByRole("alert")).toHaveTextContent("La lista cambió");
      expect(await screen.findByRole("link", { name: "SAL-000024" })).toBeInTheDocument();
      // El que ya entró en otra salida deja de contar; el otro sigue elegido.
      expect(barra().getByText("1 lote seleccionado")).toBeInTheDocument();
      expect(boton()).toBeEnabled();
    });

    it("si después del rechazo ya no queda nada vencido, el mensaje no se pierde", async () => {
      mocked.listExpiring.mockResolvedValueOnce([vencida("a")]).mockResolvedValue([]);
      mocked.createExpiredExit.mockRejectedValue(new Error("La lista cambió"));
      const { user } = await renderExpiring();

      await user.click(await casilla(/CAD-a/));
      await user.click(boton());

      expect(await screen.findByText(/nada por vencer/i)).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent("La lista cambió");
    });

    /**
     * Tocar una casilla con la petición en camino soltaba su respuesta: la
     * salida se creaba y la pantalla no decía ni su folio.
     */
    it("mientras se crea la salida, las casillas y los filtros esperan", async () => {
      mockedWarehouses.mockResolvedValue([buildWarehouse(), buildWarehouse({ id: "w2" })]);
      mocked.listExpiring.mockResolvedValue([vencida("a"), vencida("b")]);
      let finish: (exit: ExpiredExit) => void = () => {};
      mocked.getDocument.mockReturnValue(new Promise(() => {}));
      mocked.createExpiredExit.mockReturnValue(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      const { router, user } = await renderExpiring([
        "inventory:read",
        "inventory:movement",
        "warehouses:read",
      ]);
      giveSeveralBranches();
      await user.selectOptions(await screen.findByDisplayValue("Todas las sucursales"), "w1");
      await user.click(await casilla("Seleccionar todo lo vencido"));
      const enviar = screen.getByRole("button", { name: "Dar salida en Central" });
      await user.click(enviar);

      for (const control of [
        ...screen.getAllByRole("checkbox"),
        screen.getByRole("button", { name: "Vencidos" }),
        screen.getByRole("button", { name: "90 días" }),
        screen.getByLabelText("Sucursal"),
        enviar,
      ]) {
        expect(control).toBeDisabled();
      }

      finish(EXIT);
      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/movements/documents/doc-9"),
      );
    });

    it("el filtro de sucursal acota la lista y el Excel", async () => {
      mockedWarehouses.mockResolvedValue([
        buildWarehouse(),
        buildWarehouse({ id: "w2", name: "Norte" }),
      ]);
      mocked.listExpiring.mockResolvedValue([vencida("a")]);
      const { user } = await renderExpiring([
        "inventory:read",
        "inventory:movement",
        "warehouses:read",
      ]);
      await casilla(/CAD-a/);
      // Con una sola sucursal no hay nada que filtrar.
      expect(screen.queryByLabelText("Sucursal")).not.toBeInTheDocument();
      giveSeveralBranches();

      // Abre en «Todas»: la asignada no se elige sola en una consulta.
      const filtro = await screen.findByDisplayValue("Todas las sucursales");
      expect(filtro).toBe(screen.getByLabelText("Sucursal"));
      await user.selectOptions(filtro, "Norte");

      await waitFor(() =>
        expect(mocked.listExpiring).toHaveBeenLastCalledWith({ days: 30, warehouseId: "w2" }),
      );
      await user.click(screen.getByRole("button", { name: /exportar/i }));
      await waitFor(() =>
        expect(mocked.downloadExpiring).toHaveBeenCalledWith({ days: 30, warehouseId: "w2" }),
      );
    });

    it("con `reports:read` dice cuánto vale lo elegido; sin él, solo cuántos lotes", async () => {
      mocked.listExpiring.mockResolvedValue([
        vencida("a", { unitCost: "8.00", value: "32.00" }),
        vencida("b", { unitCost: "3.52", value: "10.55" }),
        vencida("c", { productId: "p3", unitCost: null, value: null }),
      ]);
      const { user } = await renderExpiring([
        "inventory:read",
        "inventory:movement",
        "reports:read",
      ]);
      await user.click(await casilla(/CAD-a/));
      expect(barra().getByText("$32.00 al costo")).toBeInTheDocument();
      await user.click(await casilla("Seleccionar todo lo vencido"));
      expect(barra().getByText("$42.55 al costo")).toBeInTheDocument();
      expect(barra().getByText("sin contar 1 producto sin costo")).toBeInTheDocument();
    });

    it("más de 500 a la vez no se mandan: dice cuántos caben", async () => {
      mocked.listExpiring.mockResolvedValue(
        Array.from({ length: 501 }, (_, i) => vencida(String(i))),
      );
      const { user } = await renderExpiring();
      await user.click(await casilla("Seleccionar todo lo vencido"));

      expect(barra().getByText(/^Puedes dar salida a 500 lotes a la vez/)).toBeInTheDocument();
      expect(boton()).toBeDisabled();
    }, 20_000);

    it("sin `inventory:movement` se ve pero no se puede dar salida", async () => {
      mocked.listExpiring.mockResolvedValue([vencida("a")]);
      await renderExpiring(["inventory:read"]);

      await screen.findByText("YOG-1");
      expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /dar salida/i })).not.toBeInTheDocument();
    });
  });

  /**
   * F10-KPI-10 — es donde el dueño decide qué poner al frente o en promoción,
   * y lo decide por dinero, no por piezas. El valor es dinero: solo con
   * `reports:read`.
   */
  describe("cuánto vale lo que vence (F10-KPI-10)", () => {
    const CON_DINERO = ["inventory:read", "inventory:movement", "reports:read"];
    const otra = (overrides: Partial<ExpiringRow>) =>
      fila({
        productId: "p2",
        sku: "LEC-1",
        name: "Leche entera",
        lot: { id: "l2", lotCode: "st20", expiresAt: "2026-07-05T00:00:00.000Z" },
        ...overrides,
      });

    it("con `reports:read` se ven la columna «Valor» y el total del plazo", async () => {
      mocked.listExpiring.mockResolvedValue([
        fila({ unitCost: "8.00", value: "32.00" }),
        otra({ unitCost: "3.52", value: "10.55" }),
      ]);
      await renderExpiring(CON_DINERO);

      const filaYogur = (await screen.findByText("YOG-1")).closest("tr") as HTMLElement;
      expect(screen.getByRole("columnheader", { name: "Valor" })).toBeInTheDocument();
      expect(within(filaYogur).getByText("$32.00")).toHaveClass("text-right", "tabular-nums");
      expect(
        screen.getByText("$42.55 al costo en los próximos 30 días", { exact: false }),
      ).toBeInTheDocument();
      expect(screen.queryByText(/sin contar/)).not.toBeInTheDocument();
    });

    it("el total dice el plazo que está elegido, y «ya vencido» con Vencidos", async () => {
      mocked.listExpiring.mockResolvedValue([fila({ unitCost: "8.00", value: "32.00" })]);
      const { user } = await renderExpiring(CON_DINERO);
      await screen.findByText("YOG-1");

      await user.click(screen.getByRole("button", { name: "7 días" }));
      expect(
        await screen.findByText("$32.00 al costo en los próximos 7 días", { exact: false }),
      ).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Vencidos" }));
      expect(
        await screen.findByText("$32.00 al costo, ya vencido", { exact: false }),
      ).toBeInTheDocument();
    });

    /**
     * Una fila sin costo dice «—»: no suma ni finge un cero. Y el total
     * avisa cuántos PRODUCTOS se quedaron fuera (la leche sale en dos lotes y
     * cuenta una vez).
     */
    it("una fila sin costo dice «—», no suma, y el total avisa cuántos productos no cuentan", async () => {
      mocked.listExpiring.mockResolvedValue([
        fila({ unitCost: "8.00", value: "32.00" }),
        otra({ unitCost: null, value: null }),
        otra({
          lot: { id: "l3", lotCode: "st21", expiresAt: "2026-07-06T00:00:00.000Z" },
          unitCost: null,
          value: null,
        }),
      ]);
      await renderExpiring(CON_DINERO);

      const filaLeche = (await screen.findByText("st20")).closest("tr") as HTMLElement;
      expect(within(filaLeche).getByText("—")).toBeInTheDocument();
      expect(within(filaLeche).queryByText(/\$0/)).not.toBeInTheDocument();
      expect(
        screen.getByText("$32.00 al costo en los próximos 30 días", { exact: false }),
      ).toBeInTheDocument();
      expect(
        screen.getByText("sin contar 1 producto sin costo", { exact: false }),
      ).toBeInTheDocument();
    });

    it("si ninguna fila tiene costo, no hay un total en $0.00", async () => {
      mocked.listExpiring.mockResolvedValue([fila({ unitCost: null, value: null })]);
      await renderExpiring(CON_DINERO);

      const filaYogur = (await screen.findByText("YOG-1")).closest("tr") as HTMLElement;
      expect(within(filaYogur).getByText("—")).toBeInTheDocument();
      expect(screen.queryByText(/al costo/)).not.toBeInTheDocument();
      expect(screen.queryByText(/\$0\.00/)).not.toBeInTheDocument();
    });

    it("sin `reports:read` no hay columna ni total, aunque llegara el valor", async () => {
      mocked.listExpiring.mockResolvedValue([fila({ unitCost: "8.00", value: "32.00" })]);
      await renderExpiring(["inventory:read", "inventory:movement"]);

      await screen.findByText("YOG-1");
      expect(screen.queryByRole("columnheader", { name: "Valor" })).not.toBeInTheDocument();
      expect(screen.queryByText(/al costo/)).not.toBeInTheDocument();
      expect(screen.queryByText("$32.00")).not.toBeInTheDocument();
    });

    it("con un API anterior (sin los campos) la pantalla queda como hoy", async () => {
      await renderExpiring(CON_DINERO);

      await screen.findByText("YOG-1");
      expect(screen.queryByRole("columnheader", { name: "Valor" })).not.toBeInTheDocument();
      expect(screen.queryByText(/al costo/)).not.toBeInTheDocument();
    });

    /**
     * El total se suma en centavos ENTEROS. Con flotantes, 0.57 + 1.15 da
     * 1.7199999999999998, y en centavos 56.99999999999999 + 114.99999999999999:
     * la pantalla lo redondea y no se nota, pero el número ya está mal.
     */
    it("el total se suma en centavos enteros, nunca con flotantes", () => {
      const resumen = summarizeExpiringValue([
        fila({ value: "0.57" }),
        otra({ value: "1.15" }),
        fila({ productId: "p3", value: "0.07" }),
      ]);

      expect(resumen).toEqual({ totalCents: 179, uncostedProducts: 0 });
    });
  });
});
