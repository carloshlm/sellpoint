import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as posApi from "@/lib/pos/api";
import { createQueryClient } from "@/lib/query-client";
import * as restaurantApi from "@/lib/restaurant/api";
import * as warehousesApi from "@/lib/warehouses/api";
import { routeTree } from "@/routeTree.gen";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { buildOrderDetail } from "@/test/restaurant-order-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";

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
  listRestaurantOrders: vi.fn(),
  addRestaurantOrderRound: vi.fn(),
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
 * F9-RESTO-19 — las cuatro rutas del restaurante y sus compuertas.
 *
 * Incluido en el plan no es encendido (invariante 10): sin el módulo, o con
 * «Usar mesas y cuentas» apagado, la entrada no aparece en el menú y la URL no
 * abre ni redirige: dice qué pasó y NO llama al API (sin el módulo todo es
 * 402, y un 402 abriría la vitrina de planes). Sin el permiso, la puerta de
 * siempre. El Cajero atiende mesas, pero no las da de alta.
 */
const TODO = ["restaurant:read", "restaurant:attend", "restaurant:manage"];
const CAJERO = ["pos:sell", "pos:quote", "pos:view", "restaurant:read", "restaurant:attend"];

const usuario = (opts: {
  permissions: string[];
  modules?: AuthUser["subscription"]["modules"];
  usesRestaurant?: boolean;
}): AuthUser =>
  buildAuthUser({
    permissions: opts.permissions,
    tenant: buildTenantBlock({ usesRestaurant: opts.usesRestaurant ?? true }),
    subscription: { ...SUBSCRIPTION_PLUS, modules: opts.modules ?? ["restaurant"] },
  });

async function renderEn(path: string, user: AuthUser) {
  useAuthStore.getState().setAuth("jwt-demo", user);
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

const ningunaLlamada = () => {
  for (const fn of Object.values(mocked)) {
    expect(fn).not.toHaveBeenCalled();
  }
};

beforeEach(() => {
  mocked.listRestaurantTables.mockResolvedValue([]);
  mocked.getRestaurantSettings.mockResolvedValue({ useSeats: true, dineInChannelId: null });
  mocked.getRestaurantOrder.mockResolvedValue(buildOrderDetail());
  mocked.listRestaurantOrders.mockResolvedValue({ items: [], nextCursor: null });
  vi.mocked(warehousesApi.listWarehouses).mockResolvedValue([]);
  vi.mocked(posApi.listPosWarehouses).mockResolvedValue([]);
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
  vi.clearAllMocks();
});

const RUTAS = [
  { path: "/restaurant/tables", need: "restaurant:read", heading: "Mesas" },
  { path: "/restaurant/orders", need: "restaurant:read", heading: "Cuentas" },
  // La cuenta se titula con el nombre de su mesa (F9-RESTO-23).
  { path: "/restaurant/orders/o-1", need: "restaurant:read", heading: "Mesa 3" },
  { path: "/restaurant/setup", need: "restaurant:manage", heading: "Configurar mesas" },
] as const;

describe.each(RUTAS)("la ruta $path (F9-RESTO-19)", ({ path, need, heading }) => {
  it("sin el módulo, la URL no abre ni redirige, no hay grupo en el menú y no pide nada", async () => {
    const router = await renderEn(path, usuario({ permissions: TODO, modules: [] }));

    const puerta = await screen.findByTestId("restaurant-gate");
    expect(
      within(puerta).getByText("El plan de tu negocio no incluye el módulo Restaurante."),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(path);
    expect(screen.queryByRole("group", { name: "Restaurante" })).toBeNull();
    expect(screen.queryByRole("heading", { name: heading })).toBeNull();
    ningunaLlamada();
  });

  it("con el módulo y «Usar mesas y cuentas» apagado, tampoco abre ni pide nada", async () => {
    const router = await renderEn(path, usuario({ permissions: TODO, usesRestaurant: false }));

    const puerta = await screen.findByTestId("restaurant-gate");
    expect(within(puerta).getByText(/todavía no usa mesas y cuentas/)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(path);
    expect(screen.queryByRole("group", { name: "Restaurante" })).toBeNull();
    ningunaLlamada();
  });

  it(`sin ${need}, la puerta de permisos`, async () => {
    const otros = TODO.filter((code) => code !== need && code !== "restaurant:read");
    await renderEn(path, usuario({ permissions: need === "restaurant:read" ? [] : otros }));

    expect(await screen.findByText("Sin permiso")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: heading })).toBeNull();
  });

  it("encendido y con el permiso, abre", async () => {
    await renderEn(path, usuario({ permissions: TODO }));

    expect(await screen.findByRole("heading", { name: heading })).toBeInTheDocument();
    expect(screen.queryByTestId("restaurant-gate")).toBeNull();
  });
});

describe("el menú del restaurante (F9-RESTO-19)", () => {
  it("el Cajero ve «Mesas» y «Cuentas», pero no «Configurar mesas»", async () => {
    await renderEn("/restaurant/tables", usuario({ permissions: CAJERO }));

    const grupo = await screen.findByRole("group", { name: "Restaurante" });
    expect(within(grupo).getByRole("link", { name: "Mesas" })).toHaveAttribute(
      "href",
      "/restaurant/tables",
    );
    expect(within(grupo).getByRole("link", { name: "Cuentas" })).toHaveAttribute(
      "href",
      "/restaurant/orders",
    );
    expect(within(grupo).queryByRole("link", { name: "Configurar mesas" })).toBeNull();
  });

  it("el Cajero que escribe la URL de «Configurar mesas» ve la puerta de permisos", async () => {
    await renderEn("/restaurant/setup", usuario({ permissions: CAJERO }));

    expect(await screen.findByText("Sin permiso")).toBeInTheDocument();
  });
});
