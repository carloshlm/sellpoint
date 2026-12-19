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
import {
  buildCheck,
  buildOrderDetail,
  buildOrderLine,
  buildSeatGroup,
} from "@/test/restaurant-order-fixture";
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
  addRestaurantOrderRound: vi.fn(),
  updateRestaurantOrderLine: vi.fn(),
  voidRestaurantOrderLine: vi.fn(),
  moveRestaurantOrder: vi.fn(),
  cancelRestaurantOrder: vi.fn(),
  splitRestaurantOrder: vi.fn(),
  undoRestaurantCheck: vi.fn(),
  printRestaurantCheck: vi.fn(),
}));
const mocked = vi.mocked(restaurantApi);

/**
 * F9-RESTO-24 — la cuenta de una mesa: corregir un renglón (cantidad, nota y
 * persona), anularlo con su motivo, cambiar la cuenta de mesa (solo a una
 * libre de la misma sucursal) y cancelarla con su motivo. Cada acción manda
 * lo suyo y, si el API la rechaza (409), su mensaje se ve donde se pidió. Los
 * renglones cobrados, y los que ya van en una cuenta por cobrar, se ven y no
 * se tocan.
 */
const ATIENDE = ["restaurant:read", "restaurant:attend", "pos:sell"];

const conflicto = (code: string, message: string): ApiError => ({
  statusCode: 409,
  error: "Conflict",
  code,
  message,
});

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
  return router;
}

const renglon = (id: string) => within(screen.getByTestId(`restaurant-line-${id}`));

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

beforeEach(() => {
  mocked.getRestaurantOrder.mockResolvedValue(buildOrderDetail());
  mocked.updateRestaurantOrderLine.mockResolvedValue(buildOrderDetail());
  mocked.voidRestaurantOrderLine.mockResolvedValue(buildOrderDetail());
  mocked.moveRestaurantOrder.mockResolvedValue(
    buildOrderDetail({ table: { id: "t5", name: "Mesa 5" } }),
  );
  mocked.cancelRestaurantOrder.mockResolvedValue(
    buildOrderDetail({
      status: "canceled",
      canceledAt: "2026-11-28T19:00:00.000Z",
      cancelReason: "Se fueron sin pedir",
    }),
  );
  mocked.listRestaurantTables.mockResolvedValue([
    mesa({ id: "t1", name: "Mesa 1" }),
    mesa({
      id: "t2",
      name: "Mesa 2",
      state: "occupied",
      order: {
        id: "o-2",
        folio: "CTA-000002",
        guests: 2,
        openedAt: "2026-11-28T18:10:00.000Z",
        estimatedTotal: "70.00",
      },
    }),
    mesa({ id: "t3", name: "Mesa 3", state: "occupied" }),
    mesa({ id: "t5", name: "Mesa 5", seats: 6 }),
  ]);
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
  vi.clearAllMocks();
});

describe("corregir un renglón (F9-RESTO-24)", () => {
  it("cambia la cantidad, la persona y la nota, y manda solo lo que cambió", async () => {
    const u = userEvent.setup();
    await renderCuenta();

    await u.click(renglon("l1").getByRole("button", { name: "Corregir" }));
    const form = within(screen.getByRole("form", { name: "Corregir Molletes con queso — Pieza" }));
    expect(form.getByLabelText("Cantidad")).toHaveValue("2");
    await u.click(form.getByRole("button", { name: "Uno más" }));
    await u.selectOptions(form.getByLabelText("Para quién"), "Persona 2");
    await u.type(form.getByLabelText("Nota para la cocina"), "Sin frijol");
    await u.click(form.getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(mocked.updateRestaurantOrderLine).toHaveBeenCalledWith("o-1", "l1", {
        quantity: 3,
        seat: 2,
        note: "Sin frijol",
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("form", { name: /^Corregir/ })).not.toBeInTheDocument(),
    );
  });

  /**
   * Un servicio se corrige en enteros (Carlos, 2026-12-19), pero uno que
   * quedó pedido con decimales antes de la regla conserva su cantidad: solo
   * se revisa la cantidad que se cambia.
   */
  it("un servicio pedido con decimales cambia su nota sin tocar la cantidad, y no acepta una cantidad nueva con decimales", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(
      buildOrderDetail({
        seats: [
          buildSeatGroup(
            1,
            [
              buildOrderLine({
                id: "l9",
                kind: "service",
                productId: null,
                serviceId: "s-desc",
                presentationId: null,
                description: "Descorche",
                quantity: "0.5",
              }),
            ],
            "75.00",
          ),
        ],
      }),
    );
    const u = userEvent.setup();
    await renderCuenta();

    await u.click(renglon("l9").getByRole("button", { name: "Corregir" }));
    const form = within(screen.getByRole("form", { name: "Corregir Descorche" }));
    await u.clear(form.getByLabelText("Cantidad"));
    await u.type(form.getByLabelText("Cantidad"), "1.5");
    await u.click(form.getByRole("button", { name: "Guardar" }));
    expect(await form.findByText("Un servicio se pide en unidades enteras.")).toBeInTheDocument();
    expect(mocked.updateRestaurantOrderLine).not.toHaveBeenCalled();

    await u.clear(form.getByLabelText("Cantidad"));
    await u.type(form.getByLabelText("Cantidad"), "0.5");
    await u.type(form.getByLabelText("Nota para la cocina"), "En la barra");
    await u.click(form.getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(mocked.updateRestaurantOrderLine).toHaveBeenCalledWith("o-1", "l9", {
        note: "En la barra",
      }),
    );
  });

  it("borrar la nota la quita (`note: null`) y no manda lo que no cambió", async () => {
    const u = userEvent.setup();
    mocked.getRestaurantOrder.mockResolvedValue(
      buildOrderDetail({
        seats: [buildSeatGroup(1, [buildOrderLine({ note: "Sin frijol" })], "130.00")],
      }),
    );
    await renderCuenta();

    await u.click(renglon("l1").getByRole("button", { name: "Corregir" }));
    const form = within(screen.getByRole("form", { name: /^Corregir/ }));
    await u.clear(form.getByLabelText("Nota para la cocina"));
    await u.click(form.getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(mocked.updateRestaurantOrderLine).toHaveBeenCalledWith("o-1", "l1", { note: null }),
    );
  });

  it("si el API la rechaza (409), su mensaje se ve en el renglón y el formulario sigue abierto", async () => {
    const u = userEvent.setup();
    const enCuenta = conflicto(
      "restaurant.line_in_pending_check",
      "Ese renglón ya está en una cuenta por cobrar: rehaz la división para cambiarlo.",
    );
    mocked.updateRestaurantOrderLine.mockRejectedValue(enCuenta);
    await renderCuenta();

    await u.click(renglon("l1").getByRole("button", { name: "Corregir" }));
    const form = within(screen.getByRole("form", { name: /^Corregir/ }));
    await u.click(form.getByRole("button", { name: "Uno más" }));
    await u.click(form.getByRole("button", { name: "Guardar" }));

    expect(await form.findByRole("alert")).toHaveTextContent(enCuenta.message);
    expect(form.getByRole("button", { name: "Guardar" })).toBeInTheDocument();
  });
});

describe("anular un renglón (F9-RESTO-24)", () => {
  it("pide el motivo: sin él no deja anular; con él manda el motivo", async () => {
    const u = userEvent.setup();
    await renderCuenta();

    await u.click(renglon("l1").getByRole("button", { name: "Anular" }));
    const dialogo = within(screen.getByRole("alertdialog", { name: /^Anular/ }));
    const confirmar = dialogo.getByRole("button", { name: "Anular renglón" });
    expect(confirmar).toBeDisabled();
    await u.type(dialogo.getByLabelText("Motivo"), "Se equivocó de platillo");
    expect(confirmar).toBeEnabled();
    await u.click(confirmar);

    await waitFor(() =>
      expect(mocked.voidRestaurantOrderLine).toHaveBeenCalledWith("o-1", "l1", {
        reason: "Se equivocó de platillo",
      }),
    );
  });

  it("si el API lo rechaza (409), su mensaje se ve dentro de la confirmación", async () => {
    const u = userEvent.setup();
    const cobrado = conflicto(
      "restaurant.line_already_charged",
      "Ese renglón ya se cobró: no se puede cambiar.",
    );
    mocked.voidRestaurantOrderLine.mockRejectedValue(cobrado);
    await renderCuenta();

    await u.click(renglon("l1").getByRole("button", { name: "Anular" }));
    const dialogo = within(screen.getByRole("alertdialog", { name: /^Anular/ }));
    await u.type(dialogo.getByLabelText("Motivo"), "Ya no lo quiso");
    await u.click(dialogo.getByRole("button", { name: "Anular renglón" }));

    expect(await dialogo.findByRole("alert")).toHaveTextContent(cobrado.message);
  });
});

describe("cambiar de mesa (F9-RESTO-24)", () => {
  it("ofrece solo las mesas libres de la sucursal y manda la elegida", async () => {
    const u = userEvent.setup();
    await renderCuenta();

    await u.click(screen.getByRole("button", { name: "Cambiar de mesa" }));
    const dialogo = within(await screen.findByRole("dialog", { name: "Cambiar de mesa" }));
    await dialogo.findByRole("button", { name: /Mesa 1/ });
    expect(mocked.listRestaurantTables).toHaveBeenCalledWith({ warehouseId: "w1", active: true });
    const ofrecidas = dialogo
      .getAllByRole("button")
      .map((b) => b.textContent ?? "")
      .filter((texto) => texto.startsWith("Mesa"));
    expect(ofrecidas.map((texto) => texto.split("Para")[0])).toEqual(["Mesa 1", "Mesa 5"]);
    await u.click(dialogo.getByRole("button", { name: /Mesa 5/ }));

    await waitFor(() =>
      expect(mocked.moveRestaurantOrder).toHaveBeenCalledWith("o-1", { tableId: "t5" }),
    );
    expect(await screen.findByText("La cuenta pasó a Mesa 5.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Mesa 5", level: 1 })).toBeInTheDocument();
  });

  it("si otro mesero ocupó la mesa (409), su mensaje se ve en el diálogo", async () => {
    const u = userEvent.setup();
    const ocupada = conflicto(
      "restaurant.table_busy",
      "La mesa ya tiene abierta la cuenta CTA-000009.",
    );
    mocked.moveRestaurantOrder.mockRejectedValue(ocupada);
    await renderCuenta();

    await u.click(screen.getByRole("button", { name: "Cambiar de mesa" }));
    const dialogo = within(await screen.findByRole("dialog", { name: "Cambiar de mesa" }));
    await u.click(await dialogo.findByRole("button", { name: /Mesa 1/ }));

    expect(await dialogo.findByRole("alert")).toHaveTextContent(ocupada.message);
  });
});

/**
 * F10-RESTO-CUENTAS (S4) — «Cancelar cuenta» de toda la mesa pasa a llamarse
 * «Cancelar la mesa», para no confundirse con «Cancelar» de una cuenta por
 * cobrar. Con algo cobrado ya no se puede: sale deshabilitado y dice por qué.
 */
describe("cancelar la mesa (F9-RESTO-24 / F10-RESTO-CUENTAS)", () => {
  it("pide el motivo y, al cancelar, la cuenta queda cancelada y sin acciones", async () => {
    const u = userEvent.setup();
    await renderCuenta();

    await u.click(screen.getByRole("button", { name: "Cancelar la mesa" }));
    const dialogo = within(screen.getByRole("alertdialog", { name: "Cancelar Mesa 3" }));
    const confirmar = dialogo.getByRole("button", { name: "Cancelar la mesa" });
    expect(confirmar).toBeDisabled();
    await u.type(dialogo.getByLabelText("Motivo"), "Se fueron sin pedir");
    await u.click(confirmar);

    await waitFor(() =>
      expect(mocked.cancelRestaurantOrder).toHaveBeenCalledWith("o-1", {
        reason: "Se fueron sin pedir",
      }),
    );
    expect(await screen.findByText("Cancelada")).toBeInTheDocument();
    expect(screen.getByText("Se canceló: Se fueron sin pedir")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cambiar de mesa" })).toBeNull();
    expect(renglon("l1").queryByRole("button", { name: "Corregir" })).toBeNull();
  });

  it("si ya se cobró parte (409), su mensaje se ve dentro de la confirmación", async () => {
    const u = userEvent.setup();
    const cobrada = conflicto(
      "restaurant.order_has_charges",
      "Ya se cobró parte de la mesa: cancela las cuentas por cobrar una por una.",
    );
    mocked.cancelRestaurantOrder.mockRejectedValue(cobrada);
    await renderCuenta();

    await u.click(screen.getByRole("button", { name: "Cancelar la mesa" }));
    const dialogo = within(screen.getByRole("alertdialog", { name: "Cancelar Mesa 3" }));
    await u.type(dialogo.getByLabelText("Motivo"), "Error");
    await u.click(dialogo.getByRole("button", { name: "Cancelar la mesa" }));

    expect(await dialogo.findByRole("alert")).toHaveTextContent(cobrada.message);
  });

  it("con alguna cuenta cobrada sale deshabilitado y dice por qué", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(
      buildOrderDetail({
        checks: [
          buildCheck({ id: "c1", status: "charged", saleId: "s1", saleFolio: "VTA-000045" }),
          buildCheck({ id: "c2", checkNo: 2, folio: "COT-000102" }),
        ],
      }),
    );
    await renderCuenta();

    const boton = screen.getByRole("button", { name: "Cancelar la mesa" });
    expect(boton).toBeDisabled();
    expect(boton).toHaveAccessibleDescription(
      "Ya se cobró parte de la mesa: cancela las cuentas por cobrar una por una.",
    );
    expect(mocked.cancelRestaurantOrder).not.toHaveBeenCalled();
  });

  it("una cuenta cobrada y luego cancelada no lo deshabilita: solo cuentan las cobradas vivas", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(
      buildOrderDetail({
        checks: [
          buildCheck({ id: "c0", status: "canceled", saleId: "s1", saleFolio: "VTA-000045" }),
          buildCheck({ id: "c1", folio: "COT-000110" }),
        ],
      }),
    );
    await renderCuenta();

    const boton = screen.getByRole("button", { name: "Cancelar la mesa" });
    expect(boton).toBeEnabled();
    expect(boton).not.toHaveAccessibleDescription();
    expect(screen.queryByText(/Ya se cobró parte de la mesa/)).toBeNull();
  });
});

describe("lo que ya va a cobrarse no se toca (F9-RESTO-24)", () => {
  it("un renglón cobrado, uno por cobrar y uno anulado se ven, sin Corregir ni Anular", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(
      buildOrderDetail({
        seats: [
          buildSeatGroup(
            1,
            [
              buildOrderLine({ id: "l1", state: "charged", checkId: "c1", estimatedTotal: null }),
              buildOrderLine({ id: "l4", lineNo: 4, state: "billing", checkId: "c2" }),
              buildOrderLine({
                id: "l5",
                lineNo: 5,
                state: "voided",
                estimatedTotal: null,
                voided: { at: "2026-11-28T18:30:00.000Z", byName: "Luis Pérez", reason: "Se cayó" },
              }),
              buildOrderLine({ id: "l6", lineNo: 6 }),
            ],
            "130.00",
          ),
        ],
        checks: [
          buildCheck({ id: "c1", status: "charged", saleId: "s1" }),
          buildCheck({ id: "c2", checkNo: 2, folio: "COT-000102" }),
        ],
      }),
    );
    await renderCuenta();

    expect(renglon("l1").getByText("Cobrado")).toBeInTheDocument();
    expect(renglon("l4").getByText("Por cobrar")).toBeInTheDocument();
    expect(renglon("l5").getByText("Anulado")).toBeInTheDocument();
    expect(renglon("l5").getByText("Se anuló: Se cayó")).toBeInTheDocument();
    for (const id of ["l1", "l4", "l5"]) {
      expect(renglon(id).queryByRole("button", { name: "Corregir" })).toBeNull();
      expect(renglon(id).queryByRole("button", { name: "Anular" })).toBeNull();
    }
    expect(renglon("l6").getByRole("button", { name: "Corregir" })).toBeInTheDocument();
  });

  it("sin «Atender mesas» no hay acciones", async () => {
    await renderCuenta(["restaurant:read"]);

    expect(renglon("l1").queryByRole("button", { name: "Corregir" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cambiar de mesa" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancelar la mesa" })).toBeNull();
  });
});
