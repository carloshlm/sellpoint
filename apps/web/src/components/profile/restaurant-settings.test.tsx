import type { SaleChannel } from "@sellpoint/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import type { ApiError } from "@/lib/api";
import * as posApi from "@/lib/pos/api";
import { createQueryClient } from "@/lib/query-client";
import * as restaurantApi from "@/lib/restaurant/api";
import * as tenantApi from "@/lib/tenant/api";
import type { AuthUser } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { RestaurantSettings } from "./restaurant-settings";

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
vi.mock("@/lib/pos/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pos/api")>()),
  listSaleChannels: vi.fn(),
}));
vi.mock("@/lib/tenant/api", async (importOriginal) => ({
  ...(await importOriginal<typeof tenantApi>()),
  updateMyTenant: vi.fn(),
}));
vi.mock("@/lib/auth/session-resync", () => ({
  resyncSession: vi.fn().mockResolvedValue(undefined),
}));
const mocked = vi.mocked(restaurantApi);
const mockedUpdateTenant = vi.mocked(tenantApi.updateMyTenant);

/**
 * F9-RESTO-27 — la tarjeta «Restaurante» en Mi perfil: sin el módulo no se
 * pinta ni pide nada; apagado, solo el interruptor «Usar mesas y cuentas»;
 * encendido, el canal de las ventas en mesa (de los activos) y llevar la
 * cuenta por persona, guardando solo lo que cambió. El Cajero la ve sin
 * poder cambiarla.
 */
const DUENA = ["tenants:manage", "restaurant:read", "restaurant:manage", "restaurant:attend"];
const CAJERO = ["pos:sell", "restaurant:read", "restaurant:attend"];

const usuario = (opts: {
  permissions: string[];
  modules?: AuthUser["subscription"]["modules"];
  usesRestaurant?: boolean;
  businessType?: AuthUser["tenant"]["businessType"];
}): AuthUser =>
  buildAuthUser({
    permissions: opts.permissions,
    tenant: buildTenantBlock({
      usesRestaurant: opts.usesRestaurant ?? false,
      businessType: opts.businessType === undefined ? "restaurant" : opts.businessType,
    }),
    subscription: { ...SUBSCRIPTION_PLUS, modules: opts.modules ?? ["restaurant"] },
  });

const canal = (extra: Partial<SaleChannel>): SaleChannel => ({
  id: "c-1",
  name: "Mostrador",
  kind: "counter",
  defaultPaymentMethod: null,
  isDefault: true,
  isActive: true,
  sortOrder: 10,
  ...extra,
});

function renderCard(user: AuthUser) {
  return render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RestaurantSettings user={user} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocked.getRestaurantSettings.mockResolvedValue({ useSeats: true, dineInChannelId: null });
  mocked.updateRestaurantSettings.mockImplementation(async (input) => ({
    useSeats: true,
    dineInChannelId: null,
    ...input,
  }));
  vi.mocked(posApi.listSaleChannels).mockResolvedValue([
    canal({}),
    canal({ id: "c-2", name: "En mesa", kind: "dine_in", isDefault: false, sortOrder: 20 }),
  ]);
  mockedUpdateTenant.mockImplementation(async (input) =>
    buildTenantBlock({ usesRestaurant: input.usesRestaurant ?? false }),
  );
});

describe("La tarjeta «Restaurante» en Mi perfil (F9-RESTO-27)", () => {
  it("sin el módulo no se pinta ni pide nada", () => {
    const { container } = renderCard(usuario({ permissions: DUENA, modules: [] }));

    expect(container).toBeEmptyDOMElement();
    expect(mocked.getRestaurantSettings).not.toHaveBeenCalled();
    expect(posApi.listSaleChannels).not.toHaveBeenCalled();
  });

  it("apagado, solo muestra el interruptor; encenderlo manda usesRestaurant", async () => {
    const u = userEvent.setup();
    renderCard(usuario({ permissions: DUENA }));

    const tarjeta = screen.getByTestId("restaurant-settings");
    const interruptor = within(tarjeta).getByRole("checkbox", { name: "Usar mesas y cuentas" });
    expect(interruptor).not.toBeChecked();
    expect(within(tarjeta).queryByLabelText("Canal de las ventas en mesa")).toBeNull();
    expect(within(tarjeta).queryByLabelText("Llevar la cuenta por persona")).toBeNull();
    expect(mocked.getRestaurantSettings).not.toHaveBeenCalled();

    await u.click(interruptor);

    // El hook le pasa a `updateMyTenant` el contexto de React Query como segundo argumento.
    await waitFor(() =>
      expect(mockedUpdateTenant.mock.calls[0]?.[0]).toEqual({ usesRestaurant: true }),
    );
  });

  it("si el API rechaza encenderlo, el interruptor regresa y se dice por qué", async () => {
    const u = userEvent.setup();
    const sinPlan: ApiError = {
      statusCode: 402,
      error: "Payment Required",
      code: "billing.module_not_enabled",
      message: "Tu plan no incluye este módulo.",
    };
    mockedUpdateTenant.mockRejectedValue(sinPlan);
    renderCard(usuario({ permissions: DUENA }));

    const interruptor = screen.getByRole("checkbox", { name: "Usar mesas y cuentas" });
    await u.click(interruptor);

    expect(await screen.findByRole("alert")).toHaveTextContent(sinPlan.message);
    expect(interruptor).not.toBeChecked();
  });

  it("encendido, elige el canal de mesa entre los activos y la cuenta por persona; guarda solo lo que cambió", async () => {
    const u = userEvent.setup();
    renderCard(usuario({ permissions: DUENA, usesRestaurant: true }));

    const selector = await screen.findByLabelText("Canal de las ventas en mesa");
    await waitFor(() =>
      expect(
        within(selector)
          .getAllByRole("option")
          .map((o) => o.textContent),
      ).toEqual(["Sin canal", "Mostrador", "En mesa"]),
    );
    expect(posApi.listSaleChannels).toHaveBeenCalledWith({ active: true });
    expect(screen.getByLabelText("Llevar la cuenta por persona")).toBeChecked();

    await u.selectOptions(selector, "c-2");
    await u.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(mocked.updateRestaurantSettings).toHaveBeenCalledWith({ dineInChannelId: "c-2" }),
    );
    expect(
      await screen.findByText("Guardamos la configuración del restaurante."),
    ).toBeInTheDocument();
  });

  it("apagar la cuenta por persona manda solo useSeats", async () => {
    const u = userEvent.setup();
    mocked.getRestaurantSettings.mockResolvedValue({ useSeats: true, dineInChannelId: "c-2" });
    renderCard(usuario({ permissions: DUENA, usesRestaurant: true }));

    await u.click(await screen.findByLabelText("Llevar la cuenta por persona"));
    await u.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(mocked.updateRestaurantSettings).toHaveBeenCalledWith({ useSeats: false }),
    );
  });

  it("el Cajero la ve sin poder cambiarla", async () => {
    renderCard(usuario({ permissions: CAJERO, usesRestaurant: true }));

    expect(
      screen.getByText("Solo quien administra el negocio cambia esta configuración."),
    ).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Usar mesas y cuentas" })).toBeDisabled();
    expect(await screen.findByLabelText("Canal de las ventas en mesa")).toBeDisabled();
    expect(screen.getByLabelText("Llevar la cuenta por persona")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Guardar" })).toBeNull();
  });

  it("sin `restaurant:read` ni `tenants:manage` no se pinta", () => {
    const { container } = renderCard(usuario({ permissions: ["pos:sell"], usesRestaurant: true }));

    expect(container).toBeEmptyDOMElement();
  });
});

/**
 * F9-RESTO-33 — la tarjeta se le ofrece a quien atiende en mesa: un tipo con
 * el rasgo `tableService`, o el módulo ya encendido. Cambiar el tipo a uno
 * sin mesas no apaga nada: mientras esté encendido, la tarjeta sigue ahí.
 */
describe("A quién se le ofrece la tarjeta «Restaurante» (F9-RESTO-33)", () => {
  // F9-RESTO-34: ya no «ni pide nada»: a quien la regla no se la ofrece, se le
  // pregunta al API si ya tiene mesas (`offered`).
  it("una farmacia en Plus con las mesas apagadas y sin mesas no la ve", async () => {
    mocked.getRestaurantSettings.mockResolvedValue({
      useSeats: true,
      dineInChannelId: null,
      offered: false,
    });
    const { container } = renderCard(usuario({ permissions: DUENA, businessType: "pharmacy" }));

    await waitFor(() => expect(mocked.getRestaurantSettings).toHaveBeenCalledTimes(1));
    expect(container).toBeEmptyDOMElement();
  });

  it("una cafetería con las mesas apagadas ve solo el interruptor", () => {
    renderCard(usuario({ permissions: DUENA, businessType: "cafe" }));

    expect(screen.getByRole("checkbox", { name: "Usar mesas y cuentas" })).not.toBeChecked();
    expect(screen.queryByLabelText("Canal de las ventas en mesa")).toBeNull();
  });

  it("una farmacia que ya las tiene encendidas la sigue viendo, con todo", async () => {
    renderCard(usuario({ permissions: DUENA, businessType: "pharmacy", usesRestaurant: true }));

    expect(screen.getByRole("checkbox", { name: "Usar mesas y cuentas" })).toBeChecked();
    expect(await screen.findByLabelText("Canal de las ventas en mesa")).toBeInTheDocument();
  });

  it("un negocio sin tipo elegido no la ve mientras estén apagadas", () => {
    const { container } = renderCard(usuario({ permissions: DUENA, businessType: null }));

    expect(container).toBeEmptyDOMElement();
  });
});

/**
 * F9-RESTO-34 — para que el dueño no pierda la tarjeta si apaga las mesas que
 * el backoffice le encendió, `GET /restaurant/settings` dice `offered`: su tipo
 * atiende en mesa, o el módulo está encendido, o ya tiene mesas dadas de alta.
 * Solo se pregunta cuando la regla de F9-RESTO-33 no se la ofrece (lo demás ya
 * lo sabe el negocio), y mientras carga o si el campo no viene vale esa regla.
 */
describe("La tarjeta se guía por `offered` del API (F9-RESTO-34)", () => {
  it("la ferretería que las apagó sigue viendo la tarjeta porque ya tiene mesas", async () => {
    mocked.getRestaurantSettings.mockResolvedValue({
      useSeats: true,
      dineInChannelId: null,
      offered: true,
    });
    renderCard(usuario({ permissions: DUENA, businessType: "hardware" }));

    const tarjeta = await screen.findByTestId("restaurant-settings");
    expect(
      within(tarjeta).getByRole("checkbox", { name: "Usar mesas y cuentas" }),
    ).not.toBeChecked();
    expect(within(tarjeta).queryByLabelText("Canal de las ventas en mesa")).toBeNull();
    expect(mocked.getRestaurantSettings).toHaveBeenCalledTimes(1);
  });

  it("una ferretería sin mesas, con las mesas apagadas, no la ve", async () => {
    mocked.getRestaurantSettings.mockResolvedValue({
      useSeats: true,
      dineInChannelId: null,
      offered: false,
    });
    const { container } = renderCard(usuario({ permissions: DUENA, businessType: "hardware" }));

    await waitFor(() => expect(mocked.getRestaurantSettings).toHaveBeenCalledTimes(1));
    expect(container).toBeEmptyDOMElement();
  });

  it("sin `restaurant:read` no se le pregunta al API y vale la regla de F9-RESTO-33", () => {
    const { container } = renderCard(
      usuario({ permissions: ["tenants:manage"], businessType: "hardware" }),
    );

    expect(container).toBeEmptyDOMElement();
    expect(mocked.getRestaurantSettings).not.toHaveBeenCalled();
  });
});
