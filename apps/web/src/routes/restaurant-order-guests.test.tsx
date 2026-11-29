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
  splitRestaurantOrder: vi.fn(),
  undoRestaurantCheck: vi.fn(),
  printRestaurantCheck: vi.fn(),
}));
const mocked = vi.mocked(restaurantApi);

/**
 * F9-RESTO-35 — cambiar las personas de una cuenta abierta: arriman una silla,
 * o alguien se fue. Junto a «3 personas», «Cambiar» abre el mismo molde que
 * abrir una mesa: botones del 1 al 8 (un toque cambia) y el número tecleado,
 * de 1 a 30; los lugares de la mesa son solo una referencia. Al subir, «¿Para
 * quién?» ya ofrece a la persona nueva. Si alguien con cosas pedidas se
 * quedaría fuera, el API responde 422 y su mensaje se ve en el diálogo.
 */
const ATIENDE = ["restaurant:read", "restaurant:attend", "pos:sell"];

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
  await screen.findByRole("heading", { name: "Mesa 3", level: 1 });
}

const dialogo = () =>
  within(screen.getByRole("dialog", { name: "Cambiar las personas de Mesa 3" }));
const personasDe = (grupo: HTMLElement) =>
  within(grupo)
    .getAllByRole("button")
    .map((b) => b.textContent);

beforeEach(() => {
  mocked.getRestaurantOrder.mockResolvedValue(buildOrderDetail());
  mocked.changeRestaurantOrderGuests.mockImplementation(async (_id, { guests }) =>
    buildOrderDetail({ guests }),
  );
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
  vi.clearAllMocks();
});

describe("cambiar las personas de la cuenta (F9-RESTO-35)", () => {
  it("«Cambiar», junto a «3 personas», ofrece del 1 al 8 y un toque manda las personas nuevas", async () => {
    const u = userEvent.setup();
    await renderCuenta();

    const personas = screen.getByTestId("restaurant-order-guests");
    expect(personas).toHaveTextContent("3 personas");
    await u.click(
      within(personas.parentElement as HTMLElement).getByRole("button", {
        name: "Cambiar las personas",
      }),
    );
    const grupo = dialogo().getByRole("group", { name: "¿Cuántas personas son?" });
    expect(personasDe(grupo)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    expect(within(grupo).getByRole("button", { name: "3" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await u.click(within(grupo).getByRole("button", { name: "4" }));

    await waitFor(() =>
      expect(mocked.changeRestaurantOrderGuests).toHaveBeenCalledWith("o-1", { guests: 4 }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByTestId("restaurant-order-guests")).toHaveTextContent("4 personas");
  });

  it("al subir las personas, «¿Para quién?» ofrece a la persona nueva", async () => {
    const u = userEvent.setup();
    await renderCuenta();
    const paraQuien = () =>
      within(screen.getByRole("region", { name: "Pedir" })).getByRole("group", {
        name: "¿Para quién?",
      });
    expect(personasDe(paraQuien())).toEqual([
      "Persona 1",
      "Persona 2",
      "Persona 3",
      "Para compartir",
    ]);

    await u.click(screen.getByRole("button", { name: "Cambiar las personas" }));
    await u.click(dialogo().getByRole("button", { name: "4" }));

    await waitFor(() =>
      expect(personasDe(paraQuien())).toEqual([
        "Persona 1",
        "Persona 2",
        "Persona 3",
        "Persona 4",
        "Para compartir",
      ]),
    );
  });

  it("si son más de 8, se escribe cuántas, de 1 a 30; fuera de eso no manda nada y dice por qué", async () => {
    const u = userEvent.setup();
    await renderCuenta();

    await u.click(screen.getByRole("button", { name: "Cambiar las personas" }));
    await u.type(dialogo().getByLabelText("Personas"), "31");
    await u.click(dialogo().getByRole("button", { name: "Guardar" }));
    expect(dialogo().getByText("Escribe un número de 1 a 30.")).toBeInTheDocument();
    expect(mocked.changeRestaurantOrderGuests).not.toHaveBeenCalled();

    await u.clear(dialogo().getByLabelText("Personas"));
    await u.type(dialogo().getByLabelText("Personas"), "12");
    await u.click(dialogo().getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(mocked.changeRestaurantOrderGuests).toHaveBeenCalledWith("o-1", { guests: 12 }),
    );
    expect(await screen.findByTestId("restaurant-order-guests")).toHaveTextContent("12 personas");
  });

  it("tocar las mismas personas que ya son cierra el diálogo sin mandar nada", async () => {
    const u = userEvent.setup();
    await renderCuenta();

    await u.click(screen.getByRole("button", { name: "Cambiar las personas" }));
    await u.click(dialogo().getByRole("button", { name: "3" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocked.changeRestaurantOrderGuests).not.toHaveBeenCalled();
  });

  it("si alguien con cosas pedidas se quedaría fuera (422), el mensaje del API se ve y el diálogo sigue", async () => {
    const u = userEvent.setup();
    const debajo: ApiError = {
      statusCode: 422,
      error: "Unprocessable Entity",
      code: "restaurant.guests_below_seats",
      message: "Hay cosas pedidas para la persona 3: pásalas a otra persona antes de quitarla.",
    };
    mocked.changeRestaurantOrderGuests.mockRejectedValue(debajo);
    await renderCuenta();

    await u.click(screen.getByRole("button", { name: "Cambiar las personas" }));
    await u.click(dialogo().getByRole("button", { name: "2" }));

    expect(await dialogo().findByRole("alert")).toHaveTextContent(debajo.message);
    expect(screen.getByTestId("restaurant-order-guests")).toHaveTextContent("3 personas");
  });

  it("sin «Atender mesas» se ven las personas, sin «Cambiar»", async () => {
    await renderCuenta(["restaurant:read"]);
    expect(screen.getByTestId("restaurant-order-guests")).toHaveTextContent("3 personas");
    expect(screen.queryByRole("button", { name: "Cambiar las personas" })).toBeNull();
  });

  it("una cuenta cerrada dice cuántas personas fueron, sin «Cambiar»", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(
      buildOrderDetail({ status: "closed", closedAt: "2026-11-28T20:00:00.000Z" }),
    );
    await renderCuenta();

    expect(screen.getByTestId("restaurant-order-guests")).toHaveTextContent("3 personas");
    expect(screen.queryByRole("button", { name: "Cambiar las personas" })).toBeNull();
  });
});
