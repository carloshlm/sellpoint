import type {
  RestaurantOrderList,
  RestaurantOrderSale,
  RestaurantOrderSummary,
  RestaurantTable,
} from "@sellpoint/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as posApi from "@/lib/pos/api";
import { createQueryClient } from "@/lib/query-client";
import * as restaurantApi from "@/lib/restaurant/api";
import { routeTree } from "@/routeTree.gen";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { buildOrderDetail } from "@/test/restaurant-order-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { findTrail } from "@/test/trail";

vi.mock("@/lib/restaurant/api", () => ({
  listRestaurantTables: vi.fn(),
  listRestaurantWarehouses: vi.fn(),
  getRestaurantSettings: vi.fn(),
  listRestaurantOrders: vi.fn(),
  getRestaurantOrder: vi.fn(),
}));
vi.mock("@/lib/pos/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pos/api")>()),
  listPosWarehouses: vi.fn(),
}));
const mocked = vi.mocked(restaurantApi);

/**
 * F9-RESTO-28 — «Cuentas»: el historial de las cuentas de la sucursal, de la
 * más reciente a la más vieja, por fecha, mesa y estado. Cada cuenta dice su
 * mesa, sus comensales, su estado, lo cobrado y los folios de las ventas que
 * la cobraron; la que tiene una venta anulada lo dice (una venta anulada no
 * reabre la cuenta: se marca aquí). La lista llega por páginas (cursor del
 * API) y «Ver más cuentas» pide la siguiente. Tocar el folio abre la cuenta,
 * que fuera de «Abierta» se ve sin acciones.
 */
const CAJERO = ["pos:sell", "pos:quote", "pos:view", "restaurant:read", "restaurant:attend"];

const venta = (extra: Partial<RestaurantOrderSale> = {}): RestaurantOrderSale => ({
  id: "s1",
  folio: "VEN-000041",
  status: "completed",
  amount: "144.00",
  soldAt: "2026-11-28T19:10:00.000Z",
  ...extra,
});

const cuenta = (extra: Partial<RestaurantOrderSummary> = {}): RestaurantOrderSummary => ({
  id: "o-1",
  folio: "CTA-000001",
  status: "closed",
  warehouseId: "w1",
  table: { id: "t3", name: "Mesa 3" },
  guests: 3,
  openedAt: "2026-11-28T18:00:00.000Z",
  closedAt: "2026-11-28T19:10:00.000Z",
  canceledAt: null,
  estimatedTotal: null,
  sales: [venta()],
  chargedTotal: "144.00",
  canceledTotal: "0.00",
  ...extra,
});

const pagina = (items: RestaurantOrderSummary[], nextCursor: string | null = null) =>
  ({ items, nextCursor }) satisfies RestaurantOrderList;

const mesa = (extra: Partial<RestaurantTable> = {}): RestaurantTable => ({
  id: "t3",
  warehouseId: "w1",
  name: "Mesa 3",
  seats: 4,
  sortOrder: 30,
  isActive: true,
  state: "free",
  order: null,
  joinedTo: null,
  ...extra,
});

async function renderCuentas(path = "/restaurant/orders", permissions = CAJERO) {
  useAuthStore.getState().setAuth(
    "jwt-demo",
    buildAuthUser({
      permissions,
      tenant: buildTenantBlock({ usesRestaurant: true }),
      subscription: { ...SUBSCRIPTION_PLUS, modules: ["restaurant"] },
    }),
  );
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

const fila = (id: string) => screen.getByTestId(`restaurant-orders-row-${id}`);

beforeEach(() => {
  mocked.listRestaurantWarehouses.mockResolvedValue([{ id: "w1", name: "Sucursal Centro" }]);
  mocked.listRestaurantTables.mockResolvedValue([
    mesa(),
    mesa({ id: "t9", name: "Terraza 1", sortOrder: 90, isActive: false }),
  ]);
  mocked.getRestaurantSettings.mockResolvedValue({ useSeats: true, dineInChannelId: null });
  mocked.listRestaurantOrders.mockResolvedValue(pagina([cuenta()]));
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
  vi.clearAllMocks();
});

describe("«Cuentas»: el historial (F9-RESTO-28)", () => {
  it("el Mesero, que no cobra, ve las cuentas con las sucursales del restaurante y no con las de la caja", async () => {
    await renderCuentas("/restaurant/orders", ["restaurant:read", "restaurant:attend"]);

    await waitFor(() => expect(fila("o-1")).toBeInTheDocument());
    expect(mocked.listRestaurantWarehouses).toHaveBeenCalled();
    expect(posApi.listPosWarehouses).not.toHaveBeenCalled();
  });

  it("lista las cuentas de la sucursal con su mesa, comensales, estado, lo cobrado y sus folios de venta", async () => {
    mocked.listRestaurantOrders.mockResolvedValue(
      pagina([
        cuenta(),
        cuenta({
          id: "o-2",
          folio: "CTA-000002",
          status: "open",
          table: { id: "t1", name: "Mesa 1" },
          guests: 2,
          closedAt: null,
          estimatedTotal: "65.00",
          sales: [],
          chargedTotal: "0.00",
        }),
        cuenta({
          id: "o-3",
          folio: "CTA-000003",
          status: "canceled",
          table: { id: "t4", name: "Barra" },
          guests: 1,
          closedAt: null,
          canceledAt: "2026-11-28T18:20:00.000Z",
          sales: [],
          chargedTotal: "0.00",
        }),
      ]),
    );
    await renderCuentas();

    expect(await screen.findByRole("heading", { name: "Cuentas", level: 1 })).toBeInTheDocument();
    // La única sucursal llega elegida y el historial abre con todas las cuentas.
    await waitFor(() =>
      expect(mocked.listRestaurantOrders).toHaveBeenCalledWith({
        warehouseId: "w1",
        status: "all",
      }),
    );
    const cerrada = await screen.findByTestId("restaurant-orders-row-o-1");
    expect(within(cerrada).getByRole("link", { name: "CTA-000001" })).toHaveAttribute(
      "href",
      "/restaurant/orders/o-1",
    );
    expect(within(cerrada).getByText("Mesa 3")).toBeInTheDocument();
    expect(within(cerrada).getByText("3")).toBeInTheDocument();
    expect(within(cerrada).getByText("Cerrada")).toBeInTheDocument();
    expect(within(cerrada).getByText("$144.00")).toBeInTheDocument();
    expect(within(cerrada).getByText("VEN-000041")).toBeInTheDocument();
    expect(within(cerrada).queryByText("Anulada")).toBeNull();

    expect(within(fila("o-2")).getByText("Abierta")).toBeInTheDocument();
    expect(within(fila("o-2")).getByText("$0.00")).toBeInTheDocument();
    expect(within(fila("o-3")).getByText("Cancelada")).toBeInTheDocument();
    expect(within(fila("o-3")).getByText("Barra")).toBeInTheDocument();
  });

  it("la cuenta con una venta anulada lo dice: la venta y lo que se anuló", async () => {
    mocked.listRestaurantOrders.mockResolvedValue(
      pagina([
        cuenta({
          sales: [
            venta({ id: "s1", folio: "VEN-000041", status: "canceled", amount: "80.00" }),
            venta({ id: "s2", folio: "VEN-000042", amount: "64.00" }),
          ],
          chargedTotal: "64.00",
          canceledTotal: "80.00",
        }),
        cuenta({ id: "o-2", folio: "CTA-000002" }),
      ]),
    );
    await renderCuentas();

    const conAnulada = await screen.findByTestId("restaurant-orders-row-o-1");
    const anulada = within(conAnulada).getByTestId("restaurant-orders-sale-s1");
    expect(anulada).toHaveTextContent("VEN-000041");
    expect(within(anulada).getByText("Anulada")).toBeInTheDocument();
    expect(within(conAnulada).getByTestId("restaurant-orders-sale-s2")).not.toHaveTextContent(
      "Anulada",
    );
    expect(within(conAnulada).getByText("$64.00")).toBeInTheDocument();
    expect(within(conAnulada).getByText("Anulado: $80.00")).toBeInTheDocument();

    // La cuenta sin ventas anuladas no lleva la marca.
    expect(fila("o-2")).not.toHaveTextContent("Anulad");
  });

  it("filtra por estado, por mesa (también las inactivas) y por fechas", async () => {
    const user = userEvent.setup();
    await renderCuentas();
    await screen.findByTestId("restaurant-orders-row-o-1");

    await user.selectOptions(screen.getByLabelText("Estado"), "Cerradas");
    await waitFor(() =>
      expect(mocked.listRestaurantOrders).toHaveBeenLastCalledWith({
        warehouseId: "w1",
        status: "closed",
      }),
    );

    const mesas = screen.getByLabelText("Mesa");
    expect(within(mesas).getByRole("option", { name: "Terraza 1 (inactiva)" })).toBeInTheDocument();
    await user.selectOptions(mesas, "Mesa 3");
    await waitFor(() =>
      expect(mocked.listRestaurantOrders).toHaveBeenLastCalledWith({
        warehouseId: "w1",
        status: "closed",
        tableId: "t3",
      }),
    );

    fireEvent.change(screen.getByLabelText("Desde"), { target: { value: "2026-11-01" } });
    fireEvent.change(screen.getByLabelText("Hasta"), { target: { value: "2026-11-28" } });
    await waitFor(() =>
      expect(mocked.listRestaurantOrders).toHaveBeenLastCalledWith({
        warehouseId: "w1",
        status: "closed",
        tableId: "t3",
        from: "2026-11-01",
        to: "2026-11-28",
      }),
    );

    // «Todas» vuelve a pedir sin la mesa.
    await user.selectOptions(screen.getByLabelText("Mesa"), "Todas");
    await waitFor(() =>
      expect(mocked.listRestaurantOrders).toHaveBeenLastCalledWith({
        warehouseId: "w1",
        status: "closed",
        from: "2026-11-01",
        to: "2026-11-28",
      }),
    );
  });

  it("pagina con el cursor: «Ver más cuentas» pide la siguiente y suma sus filas", async () => {
    mocked.listRestaurantOrders.mockImplementation(async (params) =>
      params.cursor === "o-1"
        ? pagina([cuenta({ id: "o-0", folio: "CTA-000000", sales: [] })])
        : pagina([cuenta()], "o-1"),
    );
    const user = userEvent.setup();
    await renderCuentas();
    await screen.findByTestId("restaurant-orders-row-o-1");

    await user.click(screen.getByRole("button", { name: "Ver más cuentas" }));

    expect(await screen.findByTestId("restaurant-orders-row-o-0")).toBeInTheDocument();
    expect(fila("o-1")).toBeInTheDocument();
    expect(mocked.listRestaurantOrders).toHaveBeenLastCalledWith({
      warehouseId: "w1",
      status: "all",
      cursor: "o-1",
    });
    // La última página no ofrece más.
    expect(screen.queryByRole("button", { name: "Ver más cuentas" })).toBeNull();
  });

  it("sin cuentas, una frase en lugar de la tabla", async () => {
    mocked.listRestaurantOrders.mockResolvedValue(pagina([]));
    await renderCuentas();

    expect(await screen.findByText("No hay cuentas con estos filtros.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("abrir una cuenta cerrada desde el historial la muestra sin acciones y vuelve a «Cuentas»", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(
      buildOrderDetail({ status: "closed", closedAt: "2026-11-28T19:10:00.000Z" }),
    );
    const user = userEvent.setup();
    const router = await renderCuentas();

    await user.click(await screen.findByRole("link", { name: "CTA-000001" }));

    expect(await screen.findByRole("heading", { name: "Mesa 3", level: 1 })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/restaurant/orders/o-1");
    expect(screen.getByText("Cerrada")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Pedir" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cambiar de mesa" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pedir la cuenta" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Corregir" })).toBeNull();
    expect(await findTrail("Mesa 3")).toMatchObject({
      parents: [["Cuentas", "/restaurant/orders"]],
    });
  });
});
