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
import { routeTree } from "@/routeTree.gen";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { buildOrderDetail } from "@/test/restaurant-order-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";

vi.mock("@/lib/restaurant/api", () => ({
  listRestaurantTables: vi.fn(),
  getRestaurantSettings: vi.fn(),
  updateRestaurantSettings: vi.fn(),
  openRestaurantOrder: vi.fn(),
  getRestaurantOrder: vi.fn(),
  addRestaurantOrderRound: vi.fn(),
  updateRestaurantOrderLine: vi.fn(),
  voidRestaurantOrderLine: vi.fn(),
  moveRestaurantOrder: vi.fn(),
  cancelRestaurantOrder: vi.fn(),
  changeRestaurantOrderGuests: vi.fn(),
  joinRestaurantTable: vi.fn(),
  unjoinRestaurantTable: vi.fn(),
  splitRestaurantOrder: vi.fn(),
  undoRestaurantCheck: vi.fn(),
  printRestaurantCheck: vi.fn(),
}));
const mocked = vi.mocked(restaurantApi);

/**
 * F9-RESTO-36 — unir mesas: cuando el cliente junta dos mesas, la cuenta de
 * una se queda con las dos. «Unir mesa» ofrece, de la MISMA sucursal, las
 * mesas libres y las ocupadas cuya cuenta todavía no pidió la cuenta («Su
 * cuenta se suma a esta»); se confirma antes de mandar nada. El encabezado
 * dice «Mesa 3 + Mesa 1», y cada mesa unida tiene «Separar» con una
 * confirmación corta. Cada rechazo del API se ve donde se pidió.
 */
const ATIENDE = ["restaurant:read", "restaurant:attend", "pos:sell"];

const mesa = (extra: Partial<RestaurantTable>): RestaurantTable => ({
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

const brief = (id: string, folio: string, guests = 2) => ({
  id,
  folio,
  guests,
  openedAt: "2026-11-28T18:10:00.000Z",
  estimatedTotal: "70.00",
});

/** El salón de la Sucursal Centro (w1) y una mesa de otra sucursal, por si el API la mandara. */
const salon = (): RestaurantTable[] => [
  mesa({ id: "t1", name: "Mesa 1" }),
  mesa({ id: "t2", name: "Mesa 2", state: "occupied", order: brief("o-2", "CTA-000002") }),
  mesa({ id: "t3", name: "Mesa 3", state: "occupied", order: brief("o-1", "CTA-000001", 3) }),
  mesa({ id: "t4", name: "Mesa 4", state: "billing", order: brief("o-4", "CTA-000004") }),
  mesa({ id: "t5", name: "Mesa 5", warehouseId: "w2" }),
  mesa({
    id: "t6",
    name: "Mesa 6",
    state: "occupied",
    order: brief("o-9", "CTA-000009"),
    joinedTo: { orderId: "o-9", folio: "CTA-000009", tableName: "Mesa 8" },
  }),
  mesa({ id: "t7", name: "Mesa 7" }),
];

async function renderCuenta(permissions: string[] = ATIENDE) {
  mocked.getRestaurantSettings.mockResolvedValue({ useSeats: true, dineInChannelId: null });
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
  await screen.findByRole("heading", { level: 1 });
}

const titulo = () => screen.getByRole("heading", { level: 1 }).textContent;

async function abrirUnir(u: ReturnType<typeof userEvent.setup>) {
  await u.click(screen.getByRole("button", { name: "Unir mesa" }));
  const dialogo = within(
    await screen.findByRole("dialog", { name: "Unir una mesa a esta cuenta" }),
  );
  await dialogo.findByRole("button", { name: /^Mesa 1/ });
  return dialogo;
}

const ofrecidas = (dialogo: ReturnType<typeof within>) =>
  dialogo
    .getAllByRole("button")
    .map((b: HTMLElement) => b.textContent ?? "")
    .filter((texto: string) => texto.startsWith("Mesa"))
    .map((texto: string) => texto.match(/^Mesa \d+/)?.[0]);

beforeEach(() => {
  mocked.getRestaurantOrder.mockResolvedValue(
    buildOrderDetail({ joinedTables: [{ id: "t7", name: "Mesa 7" }] }),
  );
  mocked.listRestaurantTables.mockImplementation(async () =>
    salon().map((t) =>
      t.id === "t7"
        ? {
            ...t,
            state: "occupied",
            order: brief("o-1", "CTA-000001", 3),
            joinedTo: { orderId: "o-1", folio: "CTA-000001", tableName: "Mesa 3" },
          }
        : t,
    ),
  );
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
  vi.clearAllMocks();
});

describe("el encabezado de una cuenta con mesas unidas (F9-RESTO-36)", () => {
  it("dice «Mesa 3 + Mesa 7» y nombra cada mesa unida con su «Separar»", async () => {
    await renderCuenta();

    expect(titulo()).toBe("Mesa 3 + Mesa 7");
    const unidas = screen.getByRole("list", { name: "Mesas unidas" });
    expect(within(unidas).getByText("Mesa 7")).toBeInTheDocument();
    expect(within(unidas).getByRole("button", { name: "Separar Mesa 7" })).toBeInTheDocument();
  });

  // F9-RESTO-42: el API las manda en el orden del salón; la pantalla no las
  // reordena. Por texto, «Mesa 10» saldría antes que «Mesa 2».
  it("nombra las mesas unidas en el orden en que llegan: «Mesa 1 + Mesa 2 + Mesa 10»", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(
      buildOrderDetail({
        table: { id: "t1", name: "Mesa 1" },
        joinedTables: [
          { id: "t2", name: "Mesa 2" },
          { id: "t10", name: "Mesa 10" },
        ],
      }),
    );
    await renderCuenta();

    expect(titulo()).toBe("Mesa 1 + Mesa 2 + Mesa 10");
    const unidas = within(screen.getByRole("list", { name: "Mesas unidas" }));
    expect(unidas.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      expect.stringContaining("Mesa 2"),
      expect.stringContaining("Mesa 10"),
    ]);
  });

  it("sin mesas unidas, el encabezado es el de la mesa y no hay lista", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(buildOrderDetail());
    await renderCuenta();

    expect(titulo()).toBe("Mesa 3");
    expect(screen.queryByRole("list", { name: "Mesas unidas" })).toBeNull();
  });

  it("sin «Atender mesas» se leen las mesas unidas, sin «Unir mesa» ni «Separar»", async () => {
    await renderCuenta(["restaurant:read"]);

    expect(titulo()).toBe("Mesa 3 + Mesa 7");
    expect(screen.queryByRole("button", { name: "Unir mesa" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Separar/ })).toBeNull();
  });

  it("una cuenta cerrada no ofrece «Unir mesa» ni «Separar»", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(
      buildOrderDetail({
        status: "closed",
        closedAt: "2026-11-28T20:00:00.000Z",
        joinedTables: [{ id: "t7", name: "Mesa 7" }],
      }),
    );
    await renderCuenta();

    expect(screen.queryByRole("button", { name: "Unir mesa" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Separar/ })).toBeNull();
  });
});

describe("unir una mesa (F9-RESTO-36)", () => {
  it("ofrece solo, de su sucursal, las libres y las ocupadas que todavía no piden la cuenta", async () => {
    const u = userEvent.setup();
    await renderCuenta();

    const dialogo = await abrirUnir(u);
    expect(mocked.listRestaurantTables).toHaveBeenCalledWith({ warehouseId: "w1", active: true });
    // Fuera: la suya (3), la que ya pidió la cuenta (4), la de otra sucursal
    // (5), la unida a otra cuenta (6) y la que ya está unida a esta (7).
    expect(ofrecidas(dialogo)).toEqual(["Mesa 1", "Mesa 2"]);
    const ocupada = dialogo.getByRole("button", { name: /^Mesa 2/ });
    expect(ocupada).toHaveTextContent("CTA-000002");
    expect(ocupada).toHaveTextContent("Su cuenta se suma a esta");
    expect(dialogo.getByRole("button", { name: /^Mesa 1/ })).toHaveTextContent(
      "Libre · Para 4 personas",
    );
  });

  it("una libre: se confirma antes de mandarla y el encabezado ya la nombra", async () => {
    const u = userEvent.setup();
    mocked.joinRestaurantTable.mockResolvedValue(
      buildOrderDetail({
        joinedTables: [
          { id: "t1", name: "Mesa 1" },
          { id: "t7", name: "Mesa 7" },
        ],
      }),
    );
    await renderCuenta();

    const dialogo = await abrirUnir(u);
    await u.click(dialogo.getByRole("button", { name: /^Mesa 1/ }));
    expect(mocked.joinRestaurantTable).not.toHaveBeenCalled();
    expect(
      dialogo.getByText(
        "Mesa 1 queda ocupada por esta cuenta y se libera sola cuando la cuenta se cierre o se cancele, o cuando la separes.",
      ),
    ).toBeInTheDocument();
    await u.click(dialogo.getByRole("button", { name: "Unir mesa" }));

    await waitFor(() =>
      expect(mocked.joinRestaurantTable).toHaveBeenCalledWith("o-1", { tableId: "t1" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(titulo()).toBe("Mesa 3 + Mesa 1 + Mesa 7");
    expect(screen.getByText("Mesa 1 se unió a esta cuenta.")).toBeInTheDocument();
  });

  it("una ocupada: avisa que su cuenta se suma a esta, y la cuenta trae sus personas", async () => {
    const u = userEvent.setup();
    mocked.joinRestaurantTable.mockResolvedValue(
      buildOrderDetail({
        guests: 5,
        joinedTables: [
          { id: "t2", name: "Mesa 2" },
          { id: "t7", name: "Mesa 7" },
        ],
      }),
    );
    await renderCuenta();

    const dialogo = await abrirUnir(u);
    await u.click(dialogo.getByRole("button", { name: /^Mesa 2/ }));
    expect(
      dialogo.getByText(
        "La cuenta CTA-000002 de Mesa 2 se suma a esta, con todo lo que se pidió y sus personas, y esa cuenta se cancela.",
      ),
    ).toBeInTheDocument();
    await u.click(dialogo.getByRole("button", { name: "Unir mesa" }));

    await waitFor(() =>
      expect(mocked.joinRestaurantTable).toHaveBeenCalledWith("o-1", { tableId: "t2" }),
    );
    expect(await screen.findByText("La cuenta CTA-000002 de Mesa 2 se sumó a esta.")).toBeVisible();
    expect(screen.getByTestId("restaurant-order-guests")).toHaveTextContent("5 personas");
  });

  it("«Elegir otra» regresa a la lista sin mandar nada", async () => {
    const u = userEvent.setup();
    await renderCuenta();

    const dialogo = await abrirUnir(u);
    await u.click(dialogo.getByRole("button", { name: /^Mesa 2/ }));
    await u.click(dialogo.getByRole("button", { name: "Elegir otra" }));

    expect(ofrecidas(dialogo)).toEqual(["Mesa 1", "Mesa 2"]);
    expect(mocked.joinRestaurantTable).not.toHaveBeenCalled();
  });

  it("si el API lo rechaza (409), su mensaje se ve en el diálogo", async () => {
    const u = userEvent.setup();
    const conCuentas: ApiError = {
      statusCode: 409,
      error: "Conflict",
      code: "restaurant.join_has_checks",
      message: "Mesa 2 ya pidió la cuenta: rehaz sus cuentas por cobrar antes de unirla.",
    };
    mocked.joinRestaurantTable.mockRejectedValue(conCuentas);
    await renderCuenta();

    const dialogo = await abrirUnir(u);
    await u.click(dialogo.getByRole("button", { name: /^Mesa 2/ }));
    await u.click(dialogo.getByRole("button", { name: "Unir mesa" }));

    expect(await dialogo.findByRole("alert")).toHaveTextContent(conCuentas.message);
    expect(titulo()).toBe("Mesa 3 + Mesa 7");
  });

  it("sin mesas que unir, lo dice", async () => {
    const u = userEvent.setup();
    mocked.listRestaurantTables.mockResolvedValue([
      mesa({ id: "t3", name: "Mesa 3", state: "occupied", order: brief("o-1", "CTA-000001", 3) }),
      mesa({ id: "t4", name: "Mesa 4", state: "billing", order: brief("o-4", "CTA-000004") }),
    ]);
    await renderCuenta();

    await u.click(screen.getByRole("button", { name: "Unir mesa" }));
    const dialogo = within(
      await screen.findByRole("dialog", { name: "Unir una mesa a esta cuenta" }),
    );

    expect(
      await dialogo.findByText(
        "No hay en esta sucursal otra mesa libre, ni una ocupada que todavía no pida la cuenta.",
      ),
    ).toBeInTheDocument();
  });
});

describe("separar una mesa unida (F9-RESTO-36)", () => {
  it("pide confirmación, manda la mesa y el encabezado ya no la nombra", async () => {
    const u = userEvent.setup();
    mocked.unjoinRestaurantTable.mockResolvedValue(buildOrderDetail());
    await renderCuenta();

    await u.click(screen.getByRole("button", { name: "Separar Mesa 7" }));
    const confirmacion = within(screen.getByRole("alertdialog", { name: "Separar Mesa 7" }));
    expect(
      confirmacion.getByText("Mesa 7 queda libre. Lo que se pidió se queda en esta cuenta."),
    ).toBeInTheDocument();
    await u.click(confirmacion.getByRole("button", { name: "Separar mesa" }));

    await waitFor(() => expect(mocked.unjoinRestaurantTable).toHaveBeenCalledWith("o-1", "t7"));
    await waitFor(() => expect(titulo()).toBe("Mesa 3"));
    expect(screen.getByText("Mesa 7 quedó libre.")).toBeInTheDocument();
  });

  it("si el API lo rechaza, su mensaje se ve dentro de la confirmación", async () => {
    const u = userEvent.setup();
    const noUnida: ApiError = {
      statusCode: 404,
      error: "Not Found",
      code: "restaurant.table_not_joined",
      message: "Esa mesa ya no está unida a esta cuenta.",
    };
    mocked.unjoinRestaurantTable.mockRejectedValue(noUnida);
    await renderCuenta();

    await u.click(screen.getByRole("button", { name: "Separar Mesa 7" }));
    const confirmacion = within(screen.getByRole("alertdialog", { name: "Separar Mesa 7" }));
    await u.click(confirmacion.getByRole("button", { name: "Separar mesa" }));

    expect(await confirmacion.findByRole("alert")).toHaveTextContent(noUnida.message);
  });
});
