import type { RestaurantTable } from "@sellpoint/shared";
import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as posApi from "@/lib/pos/api";
import { createQueryClient } from "@/lib/query-client";
import * as restaurantApi from "@/lib/restaurant/api";
import * as warehousesApi from "@/lib/warehouses/api";
import { routeTree } from "@/routeTree.gen";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { buildWarehouse } from "@/test/warehouse-fixture";
import { FLOOR_REFRESH_MS } from "./tables-floor";

vi.mock("@/lib/restaurant/api", () => ({
  listRestaurantTables: vi.fn(),
  getRestaurantSettings: vi.fn(),
  openRestaurantOrder: vi.fn(),
}));
vi.mock("@/lib/warehouses/api", () => ({
  listWarehouses: vi.fn(),
}));
vi.mock("@/lib/pos/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pos/api")>()),
  listPosWarehouses: vi.fn(),
}));
const mocked = vi.mocked(restaurantApi);

/**
 * F10-SEC2-17 — el salón gasta menos: cada celular lo vuelve a pedir cada
 * 15 s, y nada mientras su pantalla no está a la vista. Al volver a ella, lo
 * pide enseguida para ponerse al día.
 */
const table: RestaurantTable = {
  id: "t1",
  warehouseId: "w1",
  name: "Mesa 1",
  seats: 4,
  sortOrder: 10,
  isActive: true,
  state: "free",
  order: null,
  joinedTo: null,
};

async function renderFloor() {
  useAuthStore.getState().setAuth(
    "jwt-demo",
    buildAuthUser({
      permissions: ["restaurant:read", "restaurant:attend", "warehouses:read"],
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
}

const floorCalls = () => mocked.listRestaurantTables.mock.calls.length;

beforeEach(() => {
  vi.mocked(warehousesApi.listWarehouses).mockResolvedValue([buildWarehouse()]);
  vi.mocked(posApi.listPosWarehouses).mockResolvedValue([{ id: "w1", name: "Central" }]);
  mocked.listRestaurantTables.mockResolvedValue([table]);
});

afterEach(() => {
  focusManager.setFocused(undefined);
  useAuthStore.getState().clearAuth();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("TablesFloor: cada cuánto se refresca el salón (F10-SEC2-17)", () => {
  it("vuelve a pedir el salón cada 15 segundos, no antes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await renderFloor();
    const before = floorCalls();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(floorCalls()).toBe(before);

    await vi.advanceTimersByTimeAsync(5_000);
    await waitFor(() => expect(floorCalls()).toBe(before + 1));
    expect(FLOOR_REFRESH_MS).toBe(15_000);
  });

  it("con la pantalla fuera de la vista no lo pide, y al volver lo pide enseguida", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await renderFloor();
    const before = floorCalls();

    focusManager.setFocused(false);
    await vi.advanceTimersByTimeAsync(FLOOR_REFRESH_MS * 3);
    expect(floorCalls()).toBe(before);

    focusManager.setFocused(true);
    await waitFor(() => expect(floorCalls()).toBe(before + 1));
  });
});
