import type { RestaurantTable } from "@sellpoint/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import type { ApiError } from "@/lib/api";
import { createQueryClient } from "@/lib/query-client";
import * as restaurantApi from "@/lib/restaurant/api";
import * as warehousesApi from "@/lib/warehouses/api";
import { routeTree } from "@/routeTree.gen";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { buildWarehouse } from "@/test/warehouse-fixture";

vi.mock("@/lib/restaurant/api", () => ({
  listRestaurantTables: vi.fn(),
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
const mocked = vi.mocked(restaurantApi);

/**
 * F9-RESTO-21 — «Configurar mesas»: la tabla de mesas de la sucursal, el alta
 * de una, el alta en serie (con los nombres que saldrán y los que se
 * saltaron), la edición que manda solo lo que cambió, desactivar y eliminar.
 * El 409 de la mesa ocupada se muestra con el mensaje del API.
 */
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

const SALON: RestaurantTable[] = [
  mesa(),
  mesa({
    id: "t2",
    name: "Mesa 2",
    sortOrder: 20,
    state: "occupied",
    order: {
      id: "o-1",
      folio: "CTA-000001",
      guests: 3,
      openedAt: "2026-11-28T18:00:00.000Z",
      estimatedTotal: "195.00",
    },
  }),
  mesa({ id: "t3", name: "Barra", seats: 2, sortOrder: 30, isActive: false }),
];

const OCUPADA: ApiError = {
  statusCode: 409,
  error: "Conflict",
  code: "restaurant.table_occupied",
  message:
    "La mesa tiene una cuenta abierta: ciérrala o cambia la cuenta de mesa antes de desactivarla.",
};

async function renderSetup() {
  useAuthStore.getState().setAuth(
    "jwt-demo",
    buildAuthUser({
      permissions: ["restaurant:read", "restaurant:manage", "warehouses:read"],
      tenant: buildTenantBlock({ usesRestaurant: true }),
      subscription: { ...SUBSCRIPTION_PLUS, modules: ["restaurant"] },
    }),
  );
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/restaurant/setup"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await screen.findByRole("row", { name: /Mesa 1/ });
}

const fila = (nombre: string) =>
  screen.getByRole("row", { name: new RegExp(`^${nombre}\\b`) }) as HTMLElement;

beforeEach(() => {
  vi.mocked(warehousesApi.listWarehouses).mockResolvedValue([buildWarehouse()]);
  mocked.listRestaurantTables.mockResolvedValue(SALON);
  mocked.createRestaurantTable.mockImplementation(async (input) =>
    mesa({ id: "t9", ...input, sortOrder: 40 }),
  );
  mocked.updateRestaurantTable.mockImplementation(async (id, input) => ({
    ...(SALON.find((t) => t.id === id) as RestaurantTable),
    ...input,
  }));
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
  vi.clearAllMocks();
});

describe("Configurar mesas (F9-RESTO-21)", () => {
  it("lista las mesas de la sucursal con sus comensales y su estado", async () => {
    await renderSetup();

    expect(mocked.listRestaurantTables).toHaveBeenCalledWith({ warehouseId: "w1" });
    expect(screen.getByRole("heading", { name: "Configurar mesas" })).toBeInTheDocument();
    expect(within(fila("Mesa 1")).getByText("Activa")).toBeInTheDocument();
    expect(within(fila("Mesa 1")).getByText("4")).toBeInTheDocument();
    expect(within(fila("Mesa 2")).getByText("Ocupada")).toBeInTheDocument();
    expect(within(fila("Barra")).getByText("Inactiva")).toBeInTheDocument();
    expect(within(fila("Barra")).getByRole("button", { name: "Reactivar" })).toBeInTheDocument();
  });

  it("da de alta una mesa con su nombre y sus comensales, dentro de una tarjeta", async () => {
    const u = userEvent.setup();
    await renderSetup();

    await u.click(screen.getByRole("button", { name: "Agregar mesa" }));
    const form = screen.getByRole("form", { name: "Nueva mesa" });
    expect(form.closest('[data-slot="card"]')).not.toBeNull();
    await u.type(within(form).getByLabelText("Nombre"), "  Terraza 1 ");
    const comensales = within(form).getByLabelText("Comensales");
    await u.clear(comensales);
    await u.type(comensales, "6");
    await u.click(within(form).getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(mocked.createRestaurantTable).toHaveBeenCalledWith({
        warehouseId: "w1",
        name: "Terraza 1",
        seats: 6,
      }),
    );
    expect(await screen.findByText("Guardamos la mesa Terraza 1.")).toBeInTheDocument();
  });

  it("sin nombre, o con 31 comensales, no se manda nada y se dice por qué", async () => {
    const u = userEvent.setup();
    await renderSetup();

    await u.click(screen.getByRole("button", { name: "Agregar mesa" }));
    const form = screen.getByRole("form", { name: "Nueva mesa" });
    const comensales = within(form).getByLabelText("Comensales");
    await u.clear(comensales);
    await u.type(comensales, "31");
    await u.click(within(form).getByRole("button", { name: "Guardar" }));

    expect(within(form).getByText("Escribe el nombre de la mesa.")).toBeInTheDocument();
    expect(within(form).getByText("Escribe un número de 1 a 30.")).toBeInTheDocument();
    expect(mocked.createRestaurantTable).not.toHaveBeenCalled();
  });

  it("crea varias de un golpe: dice qué nombres saldrán y cuáles se saltaron", async () => {
    const u = userEvent.setup();
    mocked.bulkCreateRestaurantTables.mockResolvedValue({
      created: Array.from({ length: 9 }, (_, i) =>
        mesa({ id: `n${i}`, name: `Mesa ${i + 4}`, sortOrder: 40 + i }),
      ),
      skipped: ["Mesa 1", "Mesa 2", "Mesa 3"],
    });
    await renderSetup();

    await u.click(screen.getByRole("button", { name: "Crear varias mesas" }));
    const form = screen.getByRole("form", { name: "Crear varias mesas" });
    expect(form.closest('[data-slot="card"]')).not.toBeNull();
    expect(within(form).getByLabelText("Nombre antes del número")).toHaveValue("Mesa");
    await u.type(within(form).getByLabelText("Cuántas"), "12");
    expect(screen.getByTestId("restaurant-bulk-preview")).toHaveTextContent(
      "Se crean de Mesa 1 a Mesa 12. Las que ya existan en la sucursal se saltan.",
    );
    await u.click(within(form).getByRole("button", { name: "Crear mesas" }));

    await waitFor(() =>
      expect(mocked.bulkCreateRestaurantTables).toHaveBeenCalledWith({
        warehouseId: "w1",
        count: 12,
        prefix: "Mesa",
        startAt: 1,
        seats: 4,
      }),
    );
    expect(
      await screen.findByText(
        "Creamos 9 mesas. Ya existían y se saltaron: Mesa 1, Mesa 2, Mesa 3.",
      ),
    ).toBeInTheDocument();
  });

  it("el alta en serie sin cuántas no se manda", async () => {
    const u = userEvent.setup();
    await renderSetup();

    await u.click(screen.getByRole("button", { name: "Crear varias mesas" }));
    const form = screen.getByRole("form", { name: "Crear varias mesas" });
    await u.click(within(form).getByRole("button", { name: "Crear mesas" }));

    expect(within(form).getByText("Escribe un número de 1 a 200.")).toBeInTheDocument();
    expect(mocked.bulkCreateRestaurantTables).not.toHaveBeenCalled();
  });

  it("edita una mesa con lo suyo y manda solo lo que cambió", async () => {
    const u = userEvent.setup();
    await renderSetup();

    await u.click(within(fila("Mesa 1")).getByRole("button", { name: "Editar" }));
    const form = screen.getByRole("form", { name: "Editar mesa" });
    expect(within(form).getByLabelText("Nombre")).toHaveValue("Mesa 1");
    const comensales = within(form).getByLabelText("Comensales");
    expect(comensales).toHaveValue("4");
    await u.clear(comensales);
    await u.type(comensales, "6");
    await u.click(within(form).getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(mocked.updateRestaurantTable).toHaveBeenCalledWith("t1", { seats: 6 }),
    );
    expect(await screen.findByText("Guardamos la mesa Mesa 1.")).toBeInTheDocument();
  });

  it("desactiva una mesa libre", async () => {
    const u = userEvent.setup();
    await renderSetup();

    await u.click(within(fila("Mesa 1")).getByRole("button", { name: "Desactivar" }));

    await waitFor(() =>
      expect(mocked.updateRestaurantTable).toHaveBeenCalledWith("t1", { isActive: false }),
    );
  });

  it("desactivar una mesa ocupada muestra el 409 con el mensaje del API", async () => {
    const u = userEvent.setup();
    mocked.updateRestaurantTable.mockRejectedValue(OCUPADA);
    await renderSetup();

    await u.click(within(fila("Mesa 2")).getByRole("button", { name: "Desactivar" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(OCUPADA.message);
  });

  it("eliminar una mesa sin cuentas la borra; con historial, el API la desactiva y se dice", async () => {
    const u = userEvent.setup();
    mocked.removeRestaurantTable.mockResolvedValueOnce({ outcome: "deleted" });
    mocked.removeRestaurantTable.mockResolvedValueOnce({
      outcome: "deactivated",
      table: mesa({ id: "t3", name: "Barra", isActive: false }),
    });
    await renderSetup();

    await u.click(within(fila("Mesa 1")).getByRole("button", { name: "Eliminar" }));
    await u.click(
      within(screen.getByRole("alertdialog", { name: "Eliminar la mesa Mesa 1" })).getByRole(
        "button",
        { name: "Eliminar mesa" },
      ),
    );
    await waitFor(() => expect(mocked.removeRestaurantTable).toHaveBeenCalledWith("t1"));
    expect(await screen.findByText("Eliminamos la mesa Mesa 1.")).toBeInTheDocument();

    await u.click(within(fila("Barra")).getByRole("button", { name: "Eliminar" }));
    await u.click(
      within(screen.getByRole("alertdialog", { name: "Eliminar la mesa Barra" })).getByRole(
        "button",
        { name: "Eliminar mesa" },
      ),
    );
    expect(
      await screen.findByText(
        "La mesa Barra ya tuvo cuentas: la desactivamos para conservar su historial.",
      ),
    ).toBeInTheDocument();
  });

  it("eliminar una mesa ocupada muestra el 409 con el mensaje del API", async () => {
    const u = userEvent.setup();
    mocked.removeRestaurantTable.mockRejectedValue(OCUPADA);
    await renderSetup();

    await u.click(within(fila("Mesa 2")).getByRole("button", { name: "Eliminar" }));
    await u.click(screen.getByRole("button", { name: "Eliminar mesa" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(OCUPADA.message);
  });
});
