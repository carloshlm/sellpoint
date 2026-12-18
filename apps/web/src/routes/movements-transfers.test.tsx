import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { buildAuthUser } from "@/test/auth-fixture";
import { expectRowActionsColumn } from "@/test/row-actions";
import { buildWarehouse } from "@/test/warehouse-fixture";
import { createI18n } from "../i18n";
import * as inventoryApi from "../lib/inventory/api";
import type { TransferDetail, TransferRow } from "../lib/inventory/transfers-api";
import * as transfersApi from "../lib/inventory/transfers-api";
import { createQueryClient } from "../lib/query-client";
import * as warehousesApi from "../lib/warehouses/api";
import { routeTree } from "../routeTree.gen";
import { type AuthUser, useAuthStore } from "../stores/auth.store";

/**
 * F3-TRANSFER-05/06/07 — la pantalla de traspasos en tránsito.
 *
 * **No captura nada.** Muestra el ESTADO del viaje: qué salió y todavía no
 * llegó, y hace cuánto. El despacho se hace desde Salidas y la recepción desde
 * Entradas — acá solo se lanza esa recepción y, si hace falta, se cancela.
 */
vi.mock("../lib/inventory/transfers-api", () => ({
  listTransfers: vi.fn(),
  getTransfer: vi.fn(),
  createReceiptDraft: vi.fn(),
  cancelTransfer: vi.fn(),
}));
vi.mock("../lib/warehouses/api", () => ({ listWarehouses: vi.fn() }));
// La descarga vive en `inventory/api` y no en `transfers-api`: el endpoint es
// del inventario (`inventory:read`), no del módulo de traspasos.
vi.mock("../lib/inventory/api", () => ({ downloadInTransit: vi.fn() }));

const mocked = vi.mocked(transfersApi);
const mockedInventory = vi.mocked(inventoryApi);
const mockedWarehouses = vi.mocked(warehousesApi.listWarehouses);

const demoUser = (permissions: string[]): AuthUser => buildAuthUser({ permissions });

const fila = (overrides: Partial<TransferRow> = {}): TransferRow => ({
  id: "tr-1",
  documentId: "doc-1",
  folio: "SAL-000124",
  status: "in_transit",
  origin: { id: "w1", name: "Bodega Norte" },
  destination: { id: "w2", name: "Central" },
  createdAt: "2026-08-16T10:00:00.000Z",
  createdBy: { id: "u9", name: "María López" },
  receipt: null,
  lineCount: 3,
  daysInTransit: 1,
  isStale: false,
  canceledAt: null,
  cancelReason: null,
  canceledBy: null,
  ...overrides,
});

const detalle = (overrides: Partial<TransferDetail> = {}): TransferDetail => ({
  id: "tr-1",
  documentId: "doc-1",
  folio: "SAL-000124",
  status: "in_transit",
  origin: { id: "w1", name: "Bodega Norte" },
  destination: { id: "w2", name: "Central" },
  createdAt: "2026-08-16T10:00:00.000Z",
  createdBy: { id: "u9", name: "María López" },
  receivedAt: null,
  receivedBy: null,
  canceledAt: null,
  canceledBy: null,
  cancelReason: null,
  discrepancyNote: null,
  lines: [
    {
      id: "tl-1",
      productId: "p1",
      sku: "PAR-500",
      name: "Paracetamol",
      baseUnit: "unit",
      lot: null,
      quantitySent: "50",
      quantityReceived: null,
      difference: null,
    },
  ],
  ...overrides,
});

const pagina = (
  rows: TransferRow[],
  meta = { incomingCount: 1, outgoingCount: 0, canceledCount: 0 },
) => ({
  rows,
  total: rows.length,
  page: 1,
  pageSize: 20,
  meta,
});

async function renderTransfers(
  permissions: string[] = ["inventory:read", "inventory:movement"],
  defaultWarehouseId: string | null = null,
) {
  useAuthStore.getState().setAuth("jwt-demo", { ...demoUser(permissions), defaultWarehouseId });
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/movements/transfers"] }),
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
  mocked.listTransfers.mockReset();
  mocked.getTransfer.mockReset();
  mocked.createReceiptDraft.mockReset();
  mocked.cancelTransfer.mockReset();
  mockedWarehouses.mockReset();
  mockedWarehouses.mockResolvedValue([
    buildWarehouse({ name: "Bodega Norte" }),
    buildWarehouse({ id: "w2", code: "ALM-002" }),
  ]);
  mocked.listTransfers.mockResolvedValue(pagina([fila()]));
  mocked.getTransfer.mockResolvedValue(detalle());
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
});

describe("Traspasos en tránsito (F3-TRANSFER-05)", () => {
  /** Misma historia que documentos y cotizaciones: el server recorta a 20. */
  describe("la paginación (2026-08-25)", () => {
    it("con más de una página, pasar de página consulta al servidor", async () => {
      mocked.listTransfers.mockResolvedValue({ ...pagina([fila()]), total: 45 });
      await renderTransfers();
      const user = userEvent.setup();
      await screen.findByRole("button", { name: /siguiente/i });

      await user.click(screen.getByRole("button", { name: /siguiente/i }));

      await waitFor(() =>
        expect(mocked.listTransfers).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })),
      );
    });

    it("cambiar de tab vuelve a la página 1", async () => {
      mocked.listTransfers.mockResolvedValue({ ...pagina([fila()]), total: 45 });
      await renderTransfers();
      const user = userEvent.setup();
      await screen.findByRole("button", { name: /siguiente/i });

      await user.click(screen.getByRole("button", { name: /siguiente/i }));
      await user.click(screen.getByRole("tab", { name: /salientes|outgoing|env/i }));

      await waitFor(() =>
        expect(mocked.listTransfers).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 })),
      );
    });
  });

  /**
   * F5-EXP-03 — el tránsito en Excel, desde la pantalla de traspasos.
   *
   * El archivo baja el DETALLE —cada partida con su origen, destino y folio—
   * y no el agregado por producto de la ficha: quien lo baja está rastreando
   * mercancía, no mirando un total.
   */
  describe("el export (F5-EXP-03)", () => {
    it("el botón baja lo que está en tránsito", async () => {
      mockedInventory.downloadInTransit.mockResolvedValue(undefined);
      await renderTransfers();

      await userEvent.click(await screen.findByRole("button", { name: /exportar/i }));

      await waitFor(() => expect(mockedInventory.downloadInTransit).toHaveBeenCalledTimes(1));
    });
  });

  it("arranca en «pendientes de recibir» y muestra el folio del despacho", async () => {
    await renderTransfers();

    expect(await screen.findByText("SAL-000124")).toBeInTheDocument();
    expect(mocked.listTransfers).toHaveBeenCalledWith(
      expect.objectContaining({ direction: "incoming" }),
    );
  });

  // Carlos (2026-11-01): toda columna de acciones lleva su título.
  it("la última columna se titula «Acciones» y «Recibir» va en una línea", async () => {
    await renderTransfers();

    const [recibir] = await screen.findAllByRole("button", { name: "Recibir" });
    expectRowActionsColumn(recibir as HTMLElement);
  });

  it("cambiar de tab cambia la dirección del request", async () => {
    const { user } = await renderTransfers();
    await screen.findByText("SAL-000124");

    await user.click(screen.getByRole("tab", { name: /pendientes de enviar/i }));

    await waitFor(() => {
      expect(mocked.listTransfers).toHaveBeenCalledWith(
        expect.objectContaining({ direction: "outgoing" }),
      );
    });
  });

  it("los contadores salen de `meta`, no de contar filas", async () => {
    // 1 fila en pantalla pero 7 entrantes en total: si los contadores se
    // calcularan contando la página, dirían 1 y mentirían con la paginación.
    mocked.listTransfers.mockResolvedValue(
      pagina([fila()], { incomingCount: 7, outgoingCount: 4, canceledCount: 0 }),
    );
    await renderTransfers();

    const entrantes = await screen.findByRole("tab", { name: /pendientes de recibir/i });
    expect(entrantes).toHaveTextContent("7");
    expect(screen.getByRole("tab", { name: /pendientes de enviar/i })).toHaveTextContent("4");
  });

  /** El badge sale del DATO `isStale`, no de comparar días en la pantalla. */
  it("un traspaso demorado se marca", async () => {
    mocked.listTransfers.mockResolvedValue(pagina([fila({ daysInTransit: 8, isStale: true })]));
    await renderTransfers();

    const filaTr = (await screen.findByText("SAL-000124")).closest("tr") as HTMLElement;

    expect(within(filaTr).getByTestId("stale-badge")).toBeInTheDocument();
  });

  it("uno reciente no lleva badge", async () => {
    await renderTransfers();

    const filaTr = (await screen.findByText("SAL-000124")).closest("tr") as HTMLElement;

    expect(within(filaTr).queryByTestId("stale-badge")).not.toBeInTheDocument();
  });

  it("el folio enlaza al documento de despacho", async () => {
    await renderTransfers();

    const enlace = await screen.findByRole("link", { name: "SAL-000124" });

    expect(enlace).toHaveAttribute("href", "/movements/documents/doc-1");
  });

  it("filtrar por destino manda el filtro al server", async () => {
    const { user } = await renderTransfers();
    await screen.findByText("SAL-000124");

    await user.selectOptions(screen.getByLabelText(/destino/i), "w2");

    await waitFor(() => {
      expect(mocked.listTransfers).toHaveBeenCalledWith(
        expect.objectContaining({ destinationWarehouseId: "w2" }),
      );
    });
  });

  it("con una sucursal asignada «Traspasos» abre sin filtrar por destino y muestra lo recién enviado", async () => {
    // El usuario trabaja en w1 y acaba de enviar un traspaso a w2: si el filtro
    // «Destino» arrancara en su sucursal, la lista abriría vacía.
    await renderTransfers(["inventory:read"], "w1");

    expect(await screen.findByText("SAL-000124")).toBeInTheDocument();
    expect(screen.getByLabelText(/destino/i)).toHaveValue("");
    expect(mocked.listTransfers).not.toHaveBeenCalledWith(
      expect.objectContaining({ destinationWarehouseId: expect.anything() }),
    );
  });

  /**
   * Carlos (2026-09-01): un traspaso cancelado no se perdía de la base, pero
   * sí de la pantalla. La pestaña «Cancelados» lo enseña con su motivo y su
   * fecha — y sin acciones: sobre un cancelado no hay nada que recibir ni
   * que volver a cancelar.
   */
  it("la pestaña «Cancelados» pide ese status y muestra el motivo, sin acciones", async () => {
    const { user } = await renderTransfers();
    await screen.findByText("SAL-000124");
    mocked.listTransfers.mockResolvedValue(
      pagina(
        [
          fila({
            status: "canceled",
            canceledAt: "2026-08-30T15:00:00.000Z",
            cancelReason: "El camión nunca salió del patio",
            canceledBy: { id: "u1", name: "Ana Pérez" },
          }),
        ],
        { incomingCount: 0, outgoingCount: 0, canceledCount: 1 },
      ),
    );

    await user.click(screen.getByRole("tab", { name: /Cancelados/ }));

    await waitFor(() => {
      expect(mocked.listTransfers).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "canceled" }),
      );
    });
    // Y sin `direction`: un cancelado se ve seas el origen o el destino.
    const ultimo = mocked.listTransfers.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(ultimo.direction).toBeUndefined();

    expect(await screen.findByText("El camión nunca salió del patio")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Recibir" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancelar traspaso" })).not.toBeInTheDocument();
  });

  it("sin nada en tránsito, cada tab dice lo suyo", async () => {
    mocked.listTransfers.mockResolvedValue(
      pagina([], { incomingCount: 0, outgoingCount: 0, canceledCount: 0 }),
    );
    await renderTransfers();

    expect(await screen.findByText(/no hay traspasos/i)).toBeInTheDocument();
  });
});

describe("Lanzar la recepción (F3-TRANSFER-06)", () => {
  it("el diálogo NO captura cantidades: solo confirma la intención", async () => {
    const { user } = await renderTransfers();
    await screen.findByText("SAL-000124");

    await user.click(screen.getByRole("button", { name: /recibir/i }));

    const dialogo = await screen.findByRole("alertdialog");
    expect(within(dialogo).getByText(/SAL-000124/)).toBeInTheDocument();
    expect(within(dialogo).getByText(/Bodega Norte/)).toBeInTheDocument();
    // Nada de inputs de cantidad: el conteo ocurre en la pantalla del
    // documento, que ya tiene esa tabla. Una segunda copia divergiría.
    expect(within(dialogo).queryByRole("spinbutton")).not.toBeInTheDocument();
  });

  it("el resumen dice «1 línea» en singular y «3 líneas» en plural", async () => {
    mocked.listTransfers.mockResolvedValue(
      pagina([fila({ lineCount: 1 }), fila({ id: "tr-2", folio: "SAL-000125", lineCount: 3 })]),
    );
    const { user } = await renderTransfers();
    await screen.findByText("SAL-000124");

    await user.click(screen.getAllByRole("button", { name: /recibir/i })[0] as HTMLElement);
    const uno = await screen.findByRole("alertdialog");
    expect(within(uno).getByText(/SAL-000124.*· 1 línea ·/)).toBeInTheDocument();
    expect(within(uno).queryByText(/1 líneas/)).not.toBeInTheDocument();
    await user.click(within(uno).getByRole("button", { name: /cancelar/i }));

    await user.click(screen.getAllByRole("button", { name: /recibir/i })[1] as HTMLElement);
    const tres = await screen.findByRole("alertdialog");
    expect(within(tres).getByText(/SAL-000125.*· 3 líneas ·/)).toBeInTheDocument();
  });

  it("«Crear entrada» postea el borrador y navega a la pantalla del documento", async () => {
    mocked.createReceiptDraft.mockResolvedValue({ id: "ent-9", folio: "ENT-000043" });
    const { user, router } = await renderTransfers();
    await screen.findByText("SAL-000124");

    await user.click(screen.getByRole("button", { name: /recibir/i }));
    await user.click(await screen.findByRole("button", { name: /crear entrada/i }));

    await waitFor(() => {
      expect(mocked.createReceiptDraft).toHaveBeenCalledWith("tr-1");
    });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/movements/documents/ent-9");
    });
  });

  /** Si otro lo cerró mientras tanto, se avisa en vez de dejar un 409 mudo. */
  it("un 409 se explica y no navega", async () => {
    mocked.createReceiptDraft.mockRejectedValue({ statusCode: 409, message: "ya cerrado" });
    const { user, router } = await renderTransfers();
    await screen.findByText("SAL-000124");

    await user.click(screen.getByRole("button", { name: /recibir/i }));
    await user.click(await screen.findByRole("button", { name: /crear entrada/i }));

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/movements/transfers");
  });

  it("sin `inventory:movement` no se puede lanzar la recepción", async () => {
    await renderTransfers(["inventory:read"]);

    await screen.findByText("SAL-000124");
    expect(screen.queryByRole("button", { name: /recibir/i })).not.toBeInTheDocument();
  });
});

describe("Cancelar un traspaso (F3-TRANSFER-07)", () => {
  const conManage = ["inventory:read", "inventory:movement", "inventory:manage"];

  it("la acción solo existe con `inventory:manage`", async () => {
    await renderTransfers(conManage);
    expect(await screen.findByRole("button", { name: /cancelar traspaso/i })).toBeInTheDocument();
  });

  it("un operario con `inventory:movement` NO la ve", async () => {
    await renderTransfers(["inventory:read", "inventory:movement"]);

    await screen.findByText("SAL-000124");
    expect(screen.queryByRole("button", { name: /cancelar traspaso/i })).not.toBeInTheDocument();
  });

  /**
   * La leyenda no es un adorno: es lo único que le dice a quien cancela que el
   * saldo NO vuelve solo, y qué hacer si la mercancía reaparece.
   */
  it("el diálogo avisa que el stock no vuelve al origen", async () => {
    const { user } = await renderTransfers(conManage);
    await screen.findByText("SAL-000124");

    await user.click(screen.getByRole("button", { name: /cancelar traspaso/i }));

    const dialogo = await screen.findByRole("alertdialog");
    expect(within(dialogo).getByText(/no vuelve al origen/i)).toBeInTheDocument();
    expect(within(dialogo).getByText(/motivo Ajuste/i)).toBeInTheDocument();
  });

  it("sin justificación el confirmar queda deshabilitado", async () => {
    const { user } = await renderTransfers(conManage);
    await screen.findByText("SAL-000124");

    await user.click(screen.getByRole("button", { name: /cancelar traspaso/i }));

    const dialogo = await screen.findByRole("alertdialog");
    expect(within(dialogo).getByRole("button", { name: /^cancelar traspaso$/i })).toBeDisabled();
  });

  it("con justificación, el request la lleva", async () => {
    mocked.cancelTransfer.mockResolvedValue(undefined);
    const { user } = await renderTransfers(conManage);
    await screen.findByText("SAL-000124");

    await user.click(screen.getByRole("button", { name: /cancelar traspaso/i }));
    const dialogo = await screen.findByRole("alertdialog");
    await user.type(
      within(dialogo).getByLabelText(/justificación/i),
      "El camión nunca salió del patio",
    );
    await user.click(within(dialogo).getByRole("button", { name: /^cancelar traspaso$/i }));

    await waitFor(() => {
      expect(mocked.cancelTransfer).toHaveBeenCalledWith("tr-1", "El camión nunca salió del patio");
    });
  });
});

/**
 * El traspaso NO se cierra al crear el borrador de recepción: se cierra al
 * CONFIRMARLO, porque hasta entonces nadie contó lo que llegó. Eso es correcto
 * y no se toca. Lo que estaba mal era la pantalla: seguía ofreciendo "Recibir"
 * como si el clic anterior no hubiera hecho nada, y quien recibía volvía a
 * apretarlo esperando otra cosa.
 */
describe("Recepción ya empezada", () => {
  it("con borrador abierto, el botón lleva a ese documento en vez de ofrecer recibir de nuevo", async () => {
    mocked.listTransfers.mockResolvedValue(
      pagina([fila({ receipt: { id: "doc-ent-2", folio: "ENT-000002" } })]),
    );
    await renderTransfers();

    const continuar = await screen.findByTestId("continue-receipt");
    expect(continuar).toHaveTextContent("ENT-000002");
    expect(continuar).toHaveAttribute("href", "/movements/documents/doc-ent-2");
    expect(screen.queryByRole("button", { name: /^recibir$/i })).not.toBeInTheDocument();
  });

  it("sin borrador, el botón de recibir sigue estando", async () => {
    mocked.listTransfers.mockResolvedValue(pagina([fila({ receipt: null })]));
    await renderTransfers();

    expect(await screen.findByRole("button", { name: /^recibir$/i })).toBeInTheDocument();
    expect(screen.queryByTestId("continue-receipt")).not.toBeInTheDocument();
  });
});

/**
 * Carlos (2026-09-01): la pestaña «Cancelados» lleva los mismos filtros que
 * los otros listados de movimientos —folio, sucursal, desde y hasta— y deja
 * de ofrecer «Destino», que era el filtro de lo pendiente.
 */
describe("los filtros de la pestaña Cancelados", () => {
  async function irACancelados() {
    const { user } = await renderTransfers();
    await user.click(await screen.findByRole("tab", { name: /cancelados/i }));
    await waitFor(() => {
      expect(mocked.listTransfers).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "canceled" }),
      );
    });
    return user;
  }

  it("ofrece folio, sucursal, desde y hasta; «Destino» solo vive en lo pendiente", async () => {
    await irACancelados();

    expect(screen.getByLabelText(/buscar por folio/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^sucursal$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/desde/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/hasta/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^destino$/i)).not.toBeInTheDocument();
  });

  it("el folio viaja al servidor, desde la página 1", async () => {
    const user = await irACancelados();

    await user.type(screen.getByLabelText(/buscar por folio/i), "SAL-000008");

    await waitFor(() => {
      expect(mocked.listTransfers).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "canceled", folio: "SAL-000008", page: 1 }),
      );
    });
  });

  it("la sucursal y el rango viajan como `warehouseId`, `from` y `to`", async () => {
    const user = await irACancelados();

    await user.selectOptions(screen.getByLabelText(/^sucursal$/i), "w2");
    fireEvent.change(screen.getByLabelText(/desde/i), { target: { value: "2026-09-01" } });
    fireEvent.change(screen.getByLabelText(/hasta/i), { target: { value: "2026-09-02" } });

    await waitFor(() => {
      expect(mocked.listTransfers).toHaveBeenLastCalledWith(
        expect.objectContaining({
          status: "canceled",
          warehouseId: "w2",
          from: "2026-09-01",
          to: "2026-09-02",
        }),
      );
    });
    expect(mocked.listTransfers).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ destinationWarehouseId: expect.anything() }),
    );
  });
});
