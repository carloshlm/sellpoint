import type { RestaurantTable } from "@sellpoint/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { FLOOR_REFRESH_MS } from "@/components/restaurant/tables-floor";
import { createI18n } from "@/i18n";
import type { ApiError } from "@/lib/api";
import * as posApi from "@/lib/pos/api";
import { createQueryClient } from "@/lib/query-client";
import * as restaurantApi from "@/lib/restaurant/api";
import * as warehousesApi from "@/lib/warehouses/api";
import { routeTree } from "@/routeTree.gen";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { giveSeveralBranches } from "@/test/branches";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { buildWarehouse } from "@/test/warehouse-fixture";

vi.mock("@/lib/restaurant/api", () => ({
  listRestaurantTables: vi.fn(),
  listRestaurantWarehouses: vi.fn(),
  createRestaurantTable: vi.fn(),
  bulkCreateRestaurantTables: vi.fn(),
  updateRestaurantTable: vi.fn(),
  removeRestaurantTable: vi.fn(),
  getRestaurantSettings: vi.fn(),
  updateRestaurantSettings: vi.fn(),
  openRestaurantOrder: vi.fn(),
}));
vi.mock("@/lib/warehouses/api", () => ({
  listWarehouses: vi.fn(),
  createWarehouse: vi.fn(),
  updateWarehouse: vi.fn(),
  deleteWarehouse: vi.fn(),
}));
vi.mock("@/lib/pos/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pos/api")>()),
  listPosWarehouses: vi.fn(),
}));
const mocked = vi.mocked(restaurantApi);

/**
 * F9-RESTO-22 — «Mesas», el salón: una tarjeta por mesa con sus tres estados
 * (libre, ocupada con tiempo y total estimado, por cobrar), el resumen, el
 * refresco cada 15 s, abrir una mesa libre preguntando cuántos son, y entrar
 * a la cuenta: la de la mesa ocupada, la recién abierta o, si otro mesero
 * ganó (409 `restaurant.table_busy`), la que ya existía.
 */
// Medio minuto de colchón: la pantalla toma su «ahora» al montarse, un instante
// ANTES de que el API (este mock) responda.
const haceMinutos = (minutos: number) =>
  new Date(Date.now() - (minutos + 0.5) * 60_000).toISOString();

const mesa = (extra: Partial<RestaurantTable> = {}): RestaurantTable => ({
  id: "t1",
  warehouseId: "w1",
  name: "Mesa 1",
  seats: 4,
  sortOrder: 10,
  isActive: true,
  state: "free",
  order: null,
  joinedTo: null,
  ...extra,
});

const salon = (): RestaurantTable[] => [
  mesa(),
  mesa({
    id: "t2",
    name: "Mesa 2",
    sortOrder: 20,
    state: "occupied",
    order: {
      id: "o-2",
      folio: "CTA-000002",
      guests: 3,
      openedAt: haceMinutos(25),
      estimatedTotal: "195.00",
    },
  }),
  mesa({
    id: "t3",
    name: "Mesa 3",
    sortOrder: 30,
    state: "billing",
    order: {
      id: "o-3",
      folio: "CTA-000003",
      guests: 1,
      openedAt: haceMinutos(65),
      estimatedTotal: "65.00",
    },
  }),
  mesa({ id: "t4", name: "Barra", seats: 2, sortOrder: 40 }),
];

const ATIENDE = ["restaurant:read", "restaurant:attend", "warehouses:read"];

async function renderSalon(permissions: string[] = ATIENDE) {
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
    history: createMemoryHistory({ initialEntries: ["/restaurant/tables"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await screen.findByTestId("restaurant-table-t1");
  return router;
}

const tarjeta = (id: string) => screen.getByTestId(`restaurant-table-${id}`);

beforeEach(() => {
  vi.mocked(warehousesApi.listWarehouses).mockResolvedValue([buildWarehouse()]);
  mocked.listRestaurantWarehouses.mockResolvedValue([{ id: "w1", name: "Central" }]);
  mocked.listRestaurantTables.mockImplementation(async () => salon());
  mocked.openRestaurantOrder.mockResolvedValue({ id: "o-9", folio: "CTA-000009" });
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Mesas, el salón (F9-RESTO-22)", () => {
  it("pinta los tres estados: libre, ocupada con su tiempo y su total estimado, y por cobrar", async () => {
    await renderSalon();

    expect(mocked.listRestaurantTables).toHaveBeenCalledWith({ warehouseId: "w1", active: true });
    const libre = tarjeta("t1");
    expect(within(libre).getByText("Libre")).toBeInTheDocument();
    expect(within(libre).getByText("Para 4 personas")).toBeInTheDocument();

    const ocupada = tarjeta("t2");
    expect(within(ocupada).getByText("Ocupada")).toBeInTheDocument();
    expect(within(ocupada).getByText("CTA-000002")).toBeInTheDocument();
    expect(within(ocupada).getByText(/3 personas/)).toBeInTheDocument();
    expect(within(ocupada).getByTestId("restaurant-table-elapsed-t2")).toHaveTextContent("25 min");
    expect(within(ocupada).getByText("$195.00")).toBeInTheDocument();
    expect(within(ocupada).getByText("Total estimado")).toBeInTheDocument();

    const porCobrar = tarjeta("t3");
    expect(within(porCobrar).getByText("Por cobrar")).toBeInTheDocument();
    expect(within(porCobrar).getByTestId("restaurant-table-elapsed-t3")).toHaveTextContent(
      "1 h 05 min",
    );

    const cuentas = within(screen.getByLabelText("Cómo está el salón"))
      .getAllByRole("definition")
      .map((dd) => dd.textContent);
    expect(cuentas).toEqual(["2", "1", "1"]);
  });

  it("con varias sucursales, el selector avisa si el salón no es el de la persona (F10-BRANCHTAG)", async () => {
    await renderSalon();
    giveSeveralBranches("w2");
    expect(screen.getByLabelText("Sucursal")).toHaveAccessibleDescription(
      "No es tu sucursal asignada.",
    );
  });

  it("vuelve a pedir el salón cada 15 segundos: otro mesero pudo abrir una mesa", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await renderSalon();
    const antes = mocked.listRestaurantTables.mock.calls.length;

    await vi.advanceTimersByTimeAsync(FLOOR_REFRESH_MS);

    await waitFor(() =>
      expect(mocked.listRestaurantTables.mock.calls.length).toBeGreaterThan(antes),
    );
    expect(FLOOR_REFRESH_MS).toBe(15_000);
  });

  it("tocar una mesa ocupada entra a su cuenta", async () => {
    const u = userEvent.setup();
    const router = await renderSalon();

    await u.click(tarjeta("t2"));

    await waitFor(() => expect(router.state.location.pathname).toBe("/restaurant/orders/o-2"));
  });

  it("tocar una mesa libre pregunta cuántos son y abre la cuenta con un toque", async () => {
    const u = userEvent.setup();
    const router = await renderSalon();

    await u.click(tarjeta("t1"));
    const dialogo = screen.getByRole("dialog", { name: "Abrir la cuenta de Mesa 1" });
    const rapidos = within(within(dialogo).getByRole("group", { name: "¿Cuántas personas son?" }))
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(rapidos).toEqual(["1", "2", "3", "4"]);
    await u.click(within(dialogo).getByRole("button", { name: "3" }));

    await waitFor(() =>
      expect(mocked.openRestaurantOrder).toHaveBeenCalledWith({ tableId: "t1", guests: 3 }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe("/restaurant/orders/o-9"));
  });

  it("si son más que los lugares, se escribe cuántos", async () => {
    const u = userEvent.setup();
    await renderSalon();

    await u.click(tarjeta("t4"));
    const dialogo = screen.getByRole("dialog", { name: "Abrir la cuenta de Barra" });
    await u.type(within(dialogo).getByLabelText("Personas"), "5");
    await u.click(within(dialogo).getByRole("button", { name: "Abrir cuenta" }));

    await waitFor(() =>
      expect(mocked.openRestaurantOrder).toHaveBeenCalledWith({ tableId: "t4", guests: 5 }),
    );
  });

  it("sin cuántos son, o con más de 30, no se abre nada y se dice por qué", async () => {
    const u = userEvent.setup();
    await renderSalon();

    await u.click(tarjeta("t1"));
    const dialogo = screen.getByRole("dialog", { name: "Abrir la cuenta de Mesa 1" });
    await u.click(within(dialogo).getByRole("button", { name: "Abrir cuenta" }));
    expect(within(dialogo).getByText("Escribe un número de 1 a 30.")).toBeInTheDocument();
    await u.type(within(dialogo).getByLabelText("Personas"), "31");
    await u.click(within(dialogo).getByRole("button", { name: "Abrir cuenta" }));

    expect(within(dialogo).getByText("Escribe un número de 1 a 30.")).toBeInTheDocument();
    expect(mocked.openRestaurantOrder).not.toHaveBeenCalled();
  });

  it("si otro mesero la abrió primero (409 table_busy), entra a la cuenta que ya existe", async () => {
    const u = userEvent.setup();
    const ocupada: ApiError = {
      statusCode: 409,
      error: "Conflict",
      code: "restaurant.table_busy",
      message: "La mesa ya tiene su cuenta abierta: CTA-000007.",
      orderId: "o-7",
      folio: "CTA-000007",
    };
    mocked.openRestaurantOrder.mockRejectedValue(ocupada);
    const router = await renderSalon();

    await u.click(tarjeta("t1"));
    await u.click(within(screen.getByRole("dialog")).getByRole("button", { name: "2" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/restaurant/orders/o-7"));
  });

  it("otro rechazo del API se muestra dentro del diálogo con su mensaje", async () => {
    const u = userEvent.setup();
    const apagado: ApiError = {
      statusCode: 409,
      error: "Conflict",
      code: "restaurant.not_enabled",
      message: "Este negocio no usa mesas y cuentas. Enciéndelas en Mi perfil.",
    };
    mocked.openRestaurantOrder.mockRejectedValue(apagado);
    const router = await renderSalon();

    await u.click(tarjeta("t1"));
    const dialogo = screen.getByRole("dialog");
    await u.click(within(dialogo).getByRole("button", { name: "2" }));

    expect(await within(dialogo).findByRole("alert")).toHaveTextContent(apagado.message);
    expect(router.state.location.pathname).toBe("/restaurant/tables");
  });

  it("sin «Atender mesas» una mesa libre no se puede abrir; la ocupada sí se consulta", async () => {
    await renderSalon(["restaurant:read", "warehouses:read"]);

    expect(tarjeta("t1").tagName).toBe("DIV");
    expect(tarjeta("t2")).toHaveAttribute("href", "/restaurant/orders/o-2");
  });

  it("una mesa unida se pinta ocupada con «Unida a Mesa 2» y lleva a la cuenta principal (F9-RESTO-36)", async () => {
    const u = userEvent.setup();
    const [libre, principal] = salon();
    mocked.listRestaurantTables.mockResolvedValue([
      libre as RestaurantTable,
      principal as RestaurantTable,
      mesa({
        id: "t5",
        name: "Mesa 5",
        sortOrder: 50,
        state: "occupied",
        // El API manda el resumen de la cuenta principal, la de la Mesa 2.
        order: (principal as RestaurantTable).order,
        joinedTo: { orderId: "o-2", folio: "CTA-000002", tableName: "Mesa 2" },
      }),
    ]);
    const router = await renderSalon();

    const unida = tarjeta("t5");
    expect(within(unida).getByText("Ocupada")).toBeInTheDocument();
    expect(within(unida).getByText("Unida a Mesa 2")).toBeInTheDocument();
    expect(within(unida).getByText("CTA-000002")).toBeInTheDocument();
    // El total y las personas son de la cuenta principal: se leen en la Mesa 2.
    expect(within(unida).queryByText("$195.00")).toBeNull();
    expect(unida).toHaveAttribute("href", "/restaurant/orders/o-2");

    await u.click(unida);
    await waitFor(() => expect(router.state.location.pathname).toBe("/restaurant/orders/o-2"));
  });

  it("sin «Atender mesas», la mesa unida también lleva a la cuenta principal", async () => {
    mocked.listRestaurantTables.mockResolvedValue([
      mesa(),
      mesa({
        id: "t5",
        name: "Mesa 5",
        state: "billing",
        order: null,
        joinedTo: { orderId: "o-2", folio: "CTA-000002", tableName: "Mesa 2" },
      }),
    ]);
    await renderSalon(["restaurant:read", "warehouses:read"]);

    expect(within(tarjeta("t5")).getByText("Por cobrar")).toBeInTheDocument();
    expect(tarjeta("t5")).toHaveAttribute("href", "/restaurant/orders/o-2");
  });

  // El Mesero (solo estos dos permisos) veía «No hay sucursales disponibles»:
  // la lista se pedía a la caja, que exige `pos:sell`, y él no cobra.
  it.each([
    ["el Mesero", ["restaurant:read", "restaurant:attend"]],
    ["el Cajero", ["restaurant:read", "restaurant:attend", "pos:sell"]],
  ])(
    "%s, sin `warehouses:read`, ve su salón con las sucursales del restaurante",
    async (_rol, permisos) => {
      await renderSalon(permisos);

      expect(mocked.listRestaurantWarehouses).toHaveBeenCalled();
      expect(posApi.listPosWarehouses).not.toHaveBeenCalled();
      expect(warehousesApi.listWarehouses).not.toHaveBeenCalled();
      expect(tarjeta("t1").tagName).toBe("BUTTON");
    },
  );
});
