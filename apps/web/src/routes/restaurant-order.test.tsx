import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import type { ApiError } from "@/lib/api";
import { createQueryClient } from "@/lib/query-client";
import * as restaurantApi from "@/lib/restaurant/api";
import { routeTree } from "@/routeTree.gen";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { giveSeveralBranches } from "@/test/branches";
import {
  buildCheck,
  buildOrderDetail,
  buildOrderLine,
  buildSeatGroup,
  LOOKUP_CAFE,
  LOOKUP_DESCORCHE,
  LOOKUP_MOLLETES,
} from "@/test/restaurant-order-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { findTrail } from "@/test/trail";

vi.mock("@/lib/restaurant/api", () => ({
  listRestaurantTables: vi.fn(),
  createRestaurantTable: vi.fn(),
  bulkCreateRestaurantTables: vi.fn(),
  updateRestaurantTable: vi.fn(),
  removeRestaurantTable: vi.fn(),
  getRestaurantSettings: vi.fn(),
  updateRestaurantSettings: vi.fn(),
  openRestaurantOrder: vi.fn(),
  getRestaurantOrder: vi.fn(),
  addRestaurantOrderRound: vi.fn(),
  updateRestaurantOrderLine: vi.fn(),
  voidRestaurantOrderLine: vi.fn(),
  moveRestaurantOrder: vi.fn(),
  cancelRestaurantOrder: vi.fn(),
  splitRestaurantOrder: vi.fn(),
  undoRestaurantCheck: vi.fn(),
  printRestaurantCheck: vi.fn(),
  lookupRestaurantOrder: vi.fn(),
}));
const mocked = vi.mocked(restaurantApi);
const lookup = vi.mocked(restaurantApi.lookupRestaurantOrder);

/**
 * F9-RESTO-23 — la cuenta de una mesa: ver y pedir.
 *
 * Los renglones van por persona («Persona 1») y al final lo de compartir, con
 * el total ESTIMADO y su leyenda. Pedir usa el buscador de la caja
 * (el de la CUENTA, `GET /restaurant/orders/:id/lookup`, que pide
 * `restaurant:attend` y no `pos:sell`; solo productos y servicios): una
 * ronda de varios renglones viaja en UN `POST`, y lo que ya no alcanza llega
 * del API con el nombre del componente que falta. Con «Llevar la cuenta por
 * persona» apagado, no se pregunta a quién va cada cosa.
 */
const ATIENDE = ["restaurant:read", "restaurant:attend", "pos:sell"];

async function renderCuenta(opts: { permissions?: string[]; useSeats?: boolean } = {}) {
  mocked.getRestaurantSettings.mockResolvedValue({
    useSeats: opts.useSeats ?? true,
    dineInChannelId: null,
  });
  useAuthStore.getState().setAuth(
    "jwt-demo",
    buildAuthUser({
      permissions: opts.permissions ?? ATIENDE,
      tenant: buildTenantBlock({ usesRestaurant: true }),
      subscription: { ...SUBSCRIPTION_PLUS, modules: ["restaurant"] },
    }),
  );
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/restaurant/orders/o-1"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await screen.findByRole("heading", { name: "Mesa 3", level: 1 });
  return router;
}

const renglon = (id: string) => screen.getByTestId(`restaurant-line-${id}`);
const panelPedir = () => screen.getByRole("region", { name: "Pedir" });

/** Busca en el panel «Pedir» y toca el resultado que se llama así. */
async function agregar(u: ReturnType<typeof userEvent.setup>, texto: string, nombre: RegExp) {
  const panel = panelPedir();
  await u.clear(within(panel).getByLabelText("Buscar producto o servicio"));
  await u.type(within(panel).getByLabelText("Buscar producto o servicio"), texto);
  await u.click(await within(panel).findByRole("button", { name: nombre }));
}

beforeEach(() => {
  mocked.getRestaurantOrder.mockResolvedValue(buildOrderDetail());
  mocked.addRestaurantOrderRound.mockResolvedValue(buildOrderDetail());
  lookup.mockImplementation(async (_orderId: string, q: string) => ({
    warehouseId: "w1",
    exact: false,
    items: q.startsWith("caf")
      ? [LOOKUP_CAFE]
      : q.startsWith("desc")
        ? [LOOKUP_DESCORCHE]
        : [
            LOOKUP_MOLLETES,
            {
              type: "quote",
              matchedBy: "quote",
              id: "q-9",
              folio: "COT-000009",
              status: "open",
              total: "65.00",
              lineCount: 1,
            },
          ],
  }));
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
  vi.clearAllMocks();
});

describe("la cuenta de una mesa: ver (F9-RESTO-23)", () => {
  it("pinta los renglones por persona, lo de compartir al final y el total estimado con su leyenda", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(
      buildOrderDetail({
        seats: [
          buildSeatGroup(1, [buildOrderLine()], "130.00"),
          buildSeatGroup(
            2,
            [
              buildOrderLine({
                id: "l3",
                lineNo: 3,
                seat: 2,
                description: "Café con leche — Taza",
                quantity: "1",
                note: "Sin azúcar",
                estimatedTotal: "35.00",
                stockShort: true,
              }),
            ],
            "35.00",
          ),
          buildSeatGroup(
            null,
            [
              buildOrderLine({
                id: "l2",
                seat: null,
                description: "Agua natural 1 L — Pieza",
                quantity: "1",
                estimatedTotal: "14.00",
              }),
            ],
            "14.00",
          ),
        ],
        estimatedTotal: "179.00",
      }),
    );
    await renderCuenta();

    expect(mocked.getRestaurantOrder).toHaveBeenCalledWith("o-1");
    expect(screen.getByText(/CTA-000001/)).toBeInTheDocument();
    const grupos = screen
      .getAllByRole("heading", { level: 2 })
      .map((h) => h.textContent)
      .filter((texto) => /Persona|compartir/.test(texto ?? ""));
    expect(grupos).toEqual(["Persona 1", "Persona 2", "Para compartir"]);

    expect(renglon("l1")).toHaveTextContent("Molletes con queso — Pieza");
    expect(renglon("l1")).toHaveTextContent("$130.00");
    expect(within(renglon("l3")).getByText("Sin azúcar")).toBeInTheDocument();
    expect(within(renglon("l3")).getByText("Ya no alcanza")).toBeInTheDocument();
    expect(within(renglon("l1")).queryByText("Ya no alcanza")).toBeNull();

    const total = screen.getByTestId("restaurant-order-total");
    expect(within(total).getByText("Total estimado")).toBeInTheDocument();
    expect(within(total).getByText("$179.00")).toBeInTheDocument();
    expect(total).toHaveTextContent(
      "Con los precios de hoy. Lo que se cobra es lo que diga el ticket de la caja.",
    );
  });

  it("con varias sucursales, la cuenta dice en cuál se atiende (F10-BRANCHTAG)", async () => {
    await renderCuenta();
    expect(screen.queryByTestId("warehouse-tag")).not.toBeInTheDocument();
    giveSeveralBranches("w2");

    const etiqueta = screen.getByTestId("warehouse-tag");
    expect(etiqueta).toHaveTextContent("Central · no es tu sucursal");
    expect(screen.getByRole("heading", { level: 1 }).parentElement).toContainElement(etiqueta);
  });

  it("con «Llevar la cuenta por persona» apagado, los renglones no se agrupan por persona", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(
      buildOrderDetail({
        seats: [buildSeatGroup(null, [buildOrderLine({ seat: null })], "130.00")],
      }),
    );
    await renderCuenta({ useSeats: false });

    expect(renglon("l1")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Para compartir" })).toBeNull();
  });
});

/**
 * QA del restaurante (2026-11-28): «Agregamos 1 renglón a la cuenta.» seguía
 * a la vista después de corregir y de anular. El aviso verde de la cuenta es
 * UNO, el de lo último que salió bien: la siguiente acción lo reemplaza con
 * el suyo o, si no tiene, lo quita.
 */
describe("el aviso de éxito dura hasta la siguiente acción", () => {
  const AGREGAMOS = "Agregamos 1 renglón a la cuenta.";

  async function conRondaAgregada(u: ReturnType<typeof userEvent.setup>) {
    await renderCuenta();
    await agregar(u, "moll", /Molletes con queso/);
    await u.click(within(panelPedir()).getByRole("button", { name: "Agregar a la cuenta" }));
    expect(await screen.findByText(AGREGAMOS)).toBeInTheDocument();
  }

  it("corregir un renglón quita «Agregamos…»", async () => {
    const u = userEvent.setup();
    mocked.updateRestaurantOrderLine.mockResolvedValue(buildOrderDetail());
    await conRondaAgregada(u);

    await u.click(within(renglon("l1")).getByRole("button", { name: "Corregir" }));
    const form = within(screen.getByRole("form", { name: /^Corregir/ }));
    await u.click(form.getByRole("button", { name: "Uno más" }));
    await u.click(form.getByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(mocked.updateRestaurantOrderLine).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText(AGREGAMOS)).toBeNull());
    expect(screen.queryByTestId("success-notice")).toBeNull();
  });

  it("anular un renglón quita «Agregamos…»", async () => {
    const u = userEvent.setup();
    mocked.voidRestaurantOrderLine.mockResolvedValue(buildOrderDetail());
    await conRondaAgregada(u);

    await u.click(within(renglon("l1")).getByRole("button", { name: "Anular" }));
    const dialogo = within(screen.getByRole("alertdialog", { name: /^Anular/ }));
    await u.type(dialogo.getByLabelText("Motivo"), "Se equivocó de platillo");
    await u.click(dialogo.getByRole("button", { name: "Anular renglón" }));

    await waitFor(() => expect(mocked.voidRestaurantOrderLine).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText(AGREGAMOS)).toBeNull());
    expect(screen.queryByTestId("success-notice")).toBeNull();
  });

  it("cambiar de mesa lo reemplaza: queda solo «La cuenta pasó a Mesa 5.»", async () => {
    const u = userEvent.setup();
    mocked.listRestaurantTables.mockResolvedValue([
      {
        id: "t5",
        warehouseId: "w1",
        name: "Mesa 5",
        seats: 6,
        sortOrder: 50,
        isActive: true,
        state: "free",
        order: null,
        joinedTo: null,
      },
    ]);
    mocked.moveRestaurantOrder.mockResolvedValue(
      buildOrderDetail({ table: { id: "t5", name: "Mesa 5" } }),
    );
    await conRondaAgregada(u);

    await u.click(screen.getByRole("button", { name: "Cambiar de mesa" }));
    const dialogo = within(await screen.findByRole("dialog", { name: "Cambiar de mesa" }));
    await u.click(await dialogo.findByRole("button", { name: /Mesa 5/ }));

    expect(await screen.findByText("La cuenta pasó a Mesa 5.")).toBeInTheDocument();
    expect(screen.queryByText(AGREGAMOS)).toBeNull();
    expect(screen.getAllByTestId("success-notice")).toHaveLength(1);
  });
});

describe("la cuenta de una mesa: pedir (F9-RESTO-23)", () => {
  it("busca con el buscador de la caja en la sucursal de la mesa y solo ofrece productos y servicios", async () => {
    const u = userEvent.setup();
    await renderCuenta();

    await u.type(within(panelPedir()).getByLabelText("Buscar producto o servicio"), "moll");

    expect(
      await within(panelPedir()).findByRole("button", { name: /Molletes con queso/ }),
    ).toBeInTheDocument();
    expect(lookup).toHaveBeenLastCalledWith("o-1", "moll");
    expect(within(panelPedir()).queryByText("COT-000009")).toBeNull();
  });

  it("el Mesero, que no tiene pos:sell, también busca y pide: el buscador es el de la cuenta", async () => {
    const u = userEvent.setup();
    await renderCuenta({ permissions: ["restaurant:read", "restaurant:attend"] });

    await agregar(u, "moll", /Molletes con queso/);

    expect(lookup).toHaveBeenLastCalledWith("o-1", "moll");
    expect(await within(panelPedir()).findByText(/Molletes con queso/)).toBeInTheDocument();
  });

  it("una ronda de dos renglones manda UN solo POST, con la persona, la cantidad y la nota de cada uno", async () => {
    const u = userEvent.setup();
    await renderCuenta();

    await agregar(u, "moll", /Molletes con queso/);
    // Lo que se agrega va a la persona elegida arriba.
    await u.click(
      within(within(panelPedir()).getByRole("group", { name: "¿Para quién?" })).getByRole(
        "button",
        { name: "Persona 2" },
      ),
    );
    await agregar(u, "caf", /Café con leche/);

    const borrador = within(panelPedir()).getAllByTestId("restaurant-draft-line");
    expect(borrador).toHaveLength(2);
    expect(within(borrador[0] as HTMLElement).getByLabelText("Para quién")).toHaveValue("1");
    const cafe = within(borrador[1] as HTMLElement);
    expect(cafe.getByLabelText("Para quién")).toHaveValue("2");
    await u.click(cafe.getByRole("button", { name: "Uno más" }));
    await u.selectOptions(cafe.getByLabelText("Presentación"), "Jarra");
    await u.type(cafe.getByLabelText("Nota para la cocina"), "Sin azúcar");
    await u.selectOptions(cafe.getByLabelText("Para quién"), "Para compartir");

    await u.click(within(panelPedir()).getByRole("button", { name: "Agregar a la cuenta" }));

    await waitFor(() => expect(mocked.addRestaurantOrderRound).toHaveBeenCalledTimes(1));
    expect(mocked.addRestaurantOrderRound).toHaveBeenCalledWith("o-1", {
      lines: [
        { productId: "p-moll", presentationId: "pr-moll", quantity: 1, seat: 1 },
        {
          productId: "p-cafe",
          presentationId: "pr-cafe-jarra",
          quantity: 2,
          seat: null,
          note: "Sin azúcar",
        },
      ],
    });
    expect(await screen.findByText("Agregamos 2 renglones a la cuenta.")).toBeInTheDocument();
    expect(within(panelPedir()).queryAllByTestId("restaurant-draft-line")).toHaveLength(0);
  });

  it("un servicio se pide por su id, sin presentación", async () => {
    const u = userEvent.setup();
    await renderCuenta();

    await agregar(u, "desc", /Descorche/);
    await u.click(within(panelPedir()).getByRole("button", { name: "Agregar a la cuenta" }));

    await waitFor(() =>
      expect(mocked.addRestaurantOrderRound).toHaveBeenCalledWith("o-1", {
        lines: [{ serviceId: "s-desc", quantity: 1, seat: 1 }],
      }),
    );
  });

  /** Como en la caja (Carlos, 2026-12-19): un servicio no tiene media unidad. */
  it("un servicio no se pide con decimales: avisa y no manda la ronda", async () => {
    const u = userEvent.setup();
    await renderCuenta();

    await agregar(u, "desc", /Descorche/);
    const borrador = within(within(panelPedir()).getByTestId("restaurant-draft-line"));
    await u.clear(borrador.getByLabelText("Cantidad"));
    await u.type(borrador.getByLabelText("Cantidad"), "0.5");
    await u.click(within(panelPedir()).getByRole("button", { name: "Agregar a la cuenta" }));

    expect(
      await borrador.findByText("Un servicio se pide en unidades enteras."),
    ).toBeInTheDocument();
    expect(mocked.addRestaurantOrderRound).not.toHaveBeenCalled();
  });

  it("si ya no alcanza, el aviso del API nombra el componente y la ronda no se pierde", async () => {
    const u = userEvent.setup();
    const sinQueso: ApiError = {
      statusCode: 422,
      error: "Unprocessable Entity",
      code: "restaurant.not_enough_stock",
      message: "Ya no alcanza «Queso mozzarella»: lo demás está comprometido en cuentas abiertas.",
    };
    mocked.addRestaurantOrderRound.mockRejectedValue(sinQueso);
    await renderCuenta();

    await agregar(u, "moll", /Molletes con queso/);
    await u.click(within(panelPedir()).getByRole("button", { name: "Agregar a la cuenta" }));

    expect(await within(panelPedir()).findByRole("alert")).toHaveTextContent(
      "Ya no alcanza «Queso mozzarella»",
    );
    expect(within(panelPedir()).getAllByTestId("restaurant-draft-line")).toHaveLength(1);
  });

  it("con «Llevar la cuenta por persona» apagado no pregunta a quién va: la ronda viaja sin persona", async () => {
    const u = userEvent.setup();
    await renderCuenta({ useSeats: false });

    await agregar(u, "moll", /Molletes con queso/);

    expect(within(panelPedir()).queryByRole("group", { name: "¿Para quién?" })).toBeNull();
    expect(within(panelPedir()).queryByLabelText("Para quién")).toBeNull();
    await u.click(within(panelPedir()).getByRole("button", { name: "Agregar a la cuenta" }));

    await waitFor(() =>
      expect(mocked.addRestaurantOrderRound).toHaveBeenCalledWith("o-1", {
        lines: [{ productId: "p-moll", presentationId: "pr-moll", quantity: 1 }],
      }),
    );
  });

  it("sin «Atender mesas» la cuenta se consulta, pero no se pide", async () => {
    await renderCuenta({ permissions: ["restaurant:read"] });

    expect(renglon("l1")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Pedir" })).toBeNull();
  });

  it("una cuenta cerrada no ofrece pedir", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(
      buildOrderDetail({ status: "closed", closedAt: "2026-11-28T19:30:00.000Z" }),
    );
    await renderCuenta();

    expect(screen.getByText("Cerrada")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Pedir" })).toBeNull();
  });

  /**
   * QA del restaurante (2026-11-28): la cuenta cerrada decía «Total estimado
   * $0.00» con «Con los precios de hoy…»: ya no falta cobrar nada y el estimado
   * engaña. Cerrada o cancelada, dice lo cobrado, la suma de sus cuentas
   * cobradas, con su propia etiqueta y sin la leyenda del estimado.
   */
  it("una cuenta cerrada dice lo cobrado, no el total estimado ni su leyenda", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(
      buildOrderDetail({
        status: "closed",
        closedAt: "2026-11-28T19:30:00.000Z",
        taxMode: "excluded",
        seats: [
          buildSeatGroup(
            1,
            [buildOrderLine({ state: "charged", checkId: "c1", estimatedTotal: null })],
            "0.00",
          ),
        ],
        checks: [
          buildCheck({ id: "c1", folio: "COT-000101", status: "charged", total: "130.00" }),
          buildCheck({
            id: "c2",
            checkNo: 2,
            folio: "COT-000102",
            status: "charged",
            total: "49.50",
          }),
          buildCheck({
            id: "c0",
            checkNo: 2,
            folio: "COT-000099",
            status: "canceled",
            total: "49.50",
          }),
        ],
        estimatedTotal: "0.00",
        estimatedTaxTotal: "0.00",
      }),
    );
    await renderCuenta();

    const total = screen.getByTestId("restaurant-order-total");
    expect(within(total).getByText("Total cobrado")).toBeInTheDocument();
    expect(within(total).getByText("$179.50")).toBeInTheDocument();
    expect(total).not.toHaveTextContent("estimado");
    expect(total).not.toHaveTextContent("Con los precios de hoy");
    expect(total).not.toHaveTextContent("$0.00");
  });

  it("una cuenta cancelada dice que no se cobró nada", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(
      buildOrderDetail({
        status: "canceled",
        canceledAt: "2026-11-28T19:00:00.000Z",
        cancelReason: "Se fueron sin pedir",
      }),
    );
    await renderCuenta();

    const total = screen.getByTestId("restaurant-order-total");
    expect(within(total).getByText("Total cobrado")).toBeInTheDocument();
    expect(within(total).getByText("$0.00")).toBeInTheDocument();
    expect(total).not.toHaveTextContent("Con los precios de hoy");
  });

  /**
   * QA en sandbox (2026-11-28): en una cuenta cerrada cada persona decía $0.00,
   * porque el subtotal del grupo solo suma lo que falta cobrar. El subtotal dice
   * lo que consumió esa persona: lo cobrado (`chargedTotal`) más lo que falta
   * (`estimatedTotal`), sin lo anulado.
   */
  it("en una cuenta cerrada cada persona dice lo suyo, no $0.00", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(
      buildOrderDetail({
        status: "closed",
        closedAt: "2026-11-28T19:30:00.000Z",
        seats: [
          buildSeatGroup(
            1,
            [
              buildOrderLine({
                id: "l1",
                state: "charged",
                checkId: "c1",
                estimatedTotal: null,
                chargedTotal: "95.00",
              }),
            ],
            "0.00",
          ),
          buildSeatGroup(
            2,
            [
              buildOrderLine({
                id: "l2",
                lineNo: 2,
                seat: 2,
                state: "charged",
                checkId: "c1",
                estimatedTotal: null,
                chargedTotal: "30.00",
              }),
            ],
            "0.00",
          ),
        ],
        checks: [buildCheck({ id: "c1", status: "charged", total: "125.00" })],
        estimatedTotal: "0.00",
        estimatedTaxTotal: "0.00",
      }),
    );
    await renderCuenta();

    const persona1 = screen.getByRole("heading", { name: "Persona 1" }).parentElement;
    const persona2 = screen.getByRole("heading", { name: "Persona 2" }).parentElement;
    expect(persona1).toHaveTextContent("$95.00");
    expect(persona2).toHaveTextContent("$30.00");
  });

  it("el subtotal de una persona suma lo cobrado y lo que falta, sin lo anulado", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(
      buildOrderDetail({
        seats: [
          buildSeatGroup(
            1,
            [
              buildOrderLine({
                id: "l1",
                state: "charged",
                checkId: "c1",
                estimatedTotal: null,
                chargedTotal: "95.00",
              }),
              buildOrderLine({ id: "l2", lineNo: 2, state: "pending", estimatedTotal: "65.00" }),
              buildOrderLine({
                id: "l3",
                lineNo: 3,
                state: "voided",
                estimatedTotal: "40.00",
                voided: {
                  at: "2026-11-28T18:10:00.000Z",
                  byName: "Luis Pérez",
                  reason: "Se equivocó",
                },
              }),
            ],
            "65.00",
          ),
        ],
      }),
    );
    await renderCuenta();

    const persona1 = screen.getByRole("heading", { name: "Persona 1" }).parentElement;
    expect(persona1).toHaveTextContent("$160.00");
  });

  it("una cuenta abierta regresa al salón, no al historial (F9-RESTO-28)", async () => {
    await renderCuenta();

    const { parents } = await findTrail("Mesa 3");
    expect(parents).toEqual([["Mesas", "/restaurant/tables"]]);
  });
});
