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
 * F9-RESTO-25 — «Pedir la cuenta»: una sola, una por persona (con «Lo
 * compartido se cobra a…») o armada a mano (mover cada renglón a una cuenta
 * y nombrarla). Cada modo manda su cuerpo; armada a mano no deja confirmar
 * con un renglón sin cuenta. Después, la lista de cuentas por cobrar: folio,
 * total y estado, con «Imprimir cuenta», «Cobrar» (solo con `pos:sell`) y
 * «Rehacer» en las pendientes, y el aviso «Lista para cobrar en caja con el
 * folio …».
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
  return router;
}

/** Molletes para la persona 1, un café para la 2 y un agua para compartir: todo pendiente. */
const pendiente = () =>
  buildOrderDetail({
    seats: [
      buildSeatGroup(1, [buildOrderLine({ id: "l1" })], "130.00"),
      buildSeatGroup(
        2,
        [
          buildOrderLine({
            id: "l3",
            lineNo: 3,
            seat: 2,
            description: "Café con leche — Taza",
            quantity: "1",
            estimatedTotal: "35.00",
          }),
        ],
        "35.00",
      ),
      buildSeatGroup(
        null,
        [
          buildOrderLine({
            id: "l2",
            lineNo: 2,
            seat: null,
            description: "Agua natural 1 L — Pieza",
            quantity: "1",
            estimatedTotal: "14.00",
          }),
        ],
        "14.00",
      ),
    ],
  });

/** La misma cuenta ya dividida en dos: la de la persona 1 cobrada y la otra por cobrar. */
const dividida = () =>
  buildOrderDetail({
    seats: [
      buildSeatGroup(
        1,
        [buildOrderLine({ id: "l1", state: "charged", checkId: "c1", estimatedTotal: null })],
        "0.00",
      ),
      buildSeatGroup(
        2,
        [
          buildOrderLine({
            id: "l3",
            seat: 2,
            state: "billing",
            checkId: "c2",
            description: "Café con leche — Taza",
          }),
        ],
        "35.00",
      ),
    ],
    checks: [
      buildCheck({
        id: "c1",
        checkNo: 1,
        folio: "COT-000101",
        status: "charged",
        saleId: "s1",
        total: "130.00",
      }),
      buildCheck({ id: "c2", checkNo: 2, folio: "COT-000102", label: "Ana", total: "49.00" }),
      buildCheck({ id: "c0", checkNo: 2, folio: "COT-000099", status: "canceled", total: "49.00" }),
    ],
  });

const dialogo = () => within(screen.getByRole("dialog", { name: "Pedir la cuenta" }));

async function abrirDivision(u: ReturnType<typeof userEvent.setup>) {
  await u.click(screen.getByRole("button", { name: "Pedir la cuenta" }));
  return dialogo();
}

beforeEach(() => {
  mocked.getRestaurantOrder.mockResolvedValue(pendiente());
  mocked.splitRestaurantOrder.mockResolvedValue(
    buildOrderDetail({ checks: [buildCheck({ id: "c9", folio: "COT-000109" })] }),
  );
  mocked.undoRestaurantCheck.mockResolvedValue(pendiente());
  mocked.printRestaurantCheck.mockResolvedValue(undefined);
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
  vi.clearAllMocks();
});

describe("pedir la cuenta (F9-RESTO-25)", () => {
  it("«Una sola cuenta» manda `single` y avisa con qué folio se cobra en caja", async () => {
    const u = userEvent.setup();
    await renderCuenta();

    const d = await abrirDivision(u);
    await u.click(d.getByRole("button", { name: "Una sola cuenta" }));
    await u.click(d.getByRole("button", { name: "Pedir la cuenta" }));

    await waitFor(() =>
      expect(mocked.splitRestaurantOrder).toHaveBeenCalledWith("o-1", { mode: "single" }),
    );
    expect(
      await screen.findByText("Lista para cobrar en caja con el folio COT-000109."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Pedir la cuenta" })).toBeNull();
  });

  it("«Una por persona» pregunta a quién se cobra lo compartido y manda `by_seat`", async () => {
    const u = userEvent.setup();
    mocked.splitRestaurantOrder.mockResolvedValue(
      buildOrderDetail({
        checks: [
          buildCheck({ id: "c1", folio: "COT-000101" }),
          buildCheck({ id: "c2", checkNo: 2, folio: "COT-000102" }),
        ],
      }),
    );
    await renderCuenta();

    const d = await abrirDivision(u);
    await u.click(d.getByRole("button", { name: "Una por persona" }));
    const compartido = d.getByLabelText("Lo compartido se cobra a…");
    expect(
      within(compartido)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Persona 1", "Persona 2"]);
    await u.selectOptions(compartido, "Persona 2");
    await u.click(d.getByRole("button", { name: "Pedir la cuenta" }));

    await waitFor(() =>
      expect(mocked.splitRestaurantOrder).toHaveBeenCalledWith("o-1", {
        mode: "by_seat",
        sharedToSeat: 2,
      }),
    );
    expect(
      await screen.findByText("Listas para cobrar en caja con los folios COT-000101 y COT-000102."),
    ).toBeInTheDocument();
  });

  it("sin nada pendiente a nombre de una persona, no ofrece «Una por persona»", async () => {
    const u = userEvent.setup();
    mocked.getRestaurantOrder.mockResolvedValue(
      buildOrderDetail({
        seats: [buildSeatGroup(null, [buildOrderLine({ seat: null })], "130.00")],
      }),
    );
    await renderCuenta();

    const d = await abrirDivision(u);
    expect(d.queryByRole("button", { name: "Una por persona" })).toBeNull();
    expect(d.getByRole("button", { name: "Armar las cuentas" })).toBeInTheDocument();
  });

  it("«Armar las cuentas» no deja confirmar con un renglón sin cuenta, y manda cada cuenta con su nombre", async () => {
    const u = userEvent.setup();
    await renderCuenta();

    const d = await abrirDivision(u);
    await u.click(d.getByRole("button", { name: "Armar las cuentas" }));
    await u.type(d.getByLabelText("Nombre de la cuenta 1"), "Ana");
    await u.selectOptions(
      within(d.getByTestId("restaurant-split-line-l1")).getByLabelText("Va en"),
      "Cuenta 1 · Ana",
    );
    await u.selectOptions(
      within(d.getByTestId("restaurant-split-line-l3")).getByLabelText("Va en"),
      "Cuenta 2",
    );

    const confirmar = d.getByRole("button", { name: "Pedir la cuenta" });
    expect(confirmar).toBeDisabled();
    expect(d.getByText(/Queda 1 renglón sin cuenta/)).toBeInTheDocument();

    await u.selectOptions(
      within(d.getByTestId("restaurant-split-line-l2")).getByLabelText("Va en"),
      "Cuenta 2",
    );
    expect(confirmar).toBeEnabled();
    await u.click(confirmar);

    await waitFor(() =>
      expect(mocked.splitRestaurantOrder).toHaveBeenCalledWith("o-1", {
        mode: "custom",
        checks: [{ label: "Ana", lineIds: ["l1"] }, { lineIds: ["l3", "l2"] }],
      }),
    );
  });

  it("«Agregar cuenta» suma otra a dónde mover los renglones; una sin renglones no se pide", async () => {
    const u = userEvent.setup();
    await renderCuenta();

    const d = await abrirDivision(u);
    await u.click(d.getByRole("button", { name: "Armar las cuentas" }));
    await u.click(d.getByRole("button", { name: "Agregar cuenta" }));
    expect(d.getByLabelText("Nombre de la cuenta 3")).toBeInTheDocument();
    for (const id of ["l1", "l3", "l2"]) {
      await u.selectOptions(
        within(d.getByTestId(`restaurant-split-line-${id}`)).getByLabelText("Va en"),
        "Cuenta 3",
      );
    }
    await u.click(d.getByRole("button", { name: "Pedir la cuenta" }));

    await waitFor(() =>
      expect(mocked.splitRestaurantOrder).toHaveBeenCalledWith("o-1", {
        mode: "custom",
        checks: [{ lineIds: ["l1", "l3", "l2"] }],
      }),
    );
  });

  it("si el API la rechaza, su mensaje se ve dentro del diálogo", async () => {
    const u = userEvent.setup();
    const agotado: ApiError = {
      statusCode: 422,
      error: "Unprocessable Entity",
      code: "pos.product_not_available",
      message: "«MOLLETES» no tiene existencia vendible en esta sucursal.",
    };
    mocked.splitRestaurantOrder.mockRejectedValue(agotado);
    await renderCuenta();

    const d = await abrirDivision(u);
    await u.click(d.getByRole("button", { name: "Pedir la cuenta" }));

    expect(await d.findByRole("alert")).toHaveTextContent(agotado.message);
  });

  it("sin nada pendiente no se ofrece pedir la cuenta", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(dividida());
    await renderCuenta();

    expect(screen.queryByRole("button", { name: "Pedir la cuenta" })).toBeNull();
  });
});

describe("las cuentas por cobrar (F9-RESTO-25)", () => {
  it("cada una con su folio, total y estado; la pendiente ofrece imprimir, cobrar y rehacer, la cobrada no", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(dividida());
    await renderCuenta();

    const lista = within(screen.getByRole("region", { name: "Cuentas por cobrar" }));
    expect(lista.queryByText("COT-000099")).toBeNull();

    const cobrada = within(lista.getByTestId("restaurant-check-c1"));
    expect(cobrada.getByText("Cuenta 1 de 2")).toBeInTheDocument();
    expect(cobrada.getByText("COT-000101")).toBeInTheDocument();
    expect(cobrada.getByText("$130.00")).toBeInTheDocument();
    expect(cobrada.getByText("Cobrada")).toBeInTheDocument();
    expect(cobrada.queryByRole("button", { name: "Rehacer" })).toBeNull();
    expect(cobrada.queryByRole("link", { name: "Cobrar" })).toBeNull();
    expect(cobrada.queryByRole("button", { name: "Imprimir cuenta" })).toBeNull();

    const porCobrar = within(lista.getByTestId("restaurant-check-c2"));
    expect(porCobrar.getByText("Cuenta 2 de 2 · Ana")).toBeInTheDocument();
    expect(porCobrar.getByText("COT-000102")).toBeInTheDocument();
    expect(porCobrar.getByText("$49.00")).toBeInTheDocument();
    expect(porCobrar.getByText("Por cobrar")).toBeInTheDocument();
    expect(porCobrar.getByRole("button", { name: "Rehacer" })).toBeInTheDocument();
    expect(porCobrar.getByRole("button", { name: "Imprimir cuenta" })).toBeInTheDocument();
    // Cobro directo (2026-11-28): la caja carga la cuenta sola, abre el cobro
    // y, cobrada, ofrece «Volver a Mesa 3» a esta cuenta.
    expect(porCobrar.getByRole("link", { name: "Cobrar" })).toHaveAttribute(
      "href",
      "/pos?folio=COT-000102&charge=true&back=%2Frestaurant%2Forders%2Fo-1&backLabel=Mesa+3",
    );
  });

  it("una sola cuenta no dice «1 de 1»", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(
      buildOrderDetail({ checks: [buildCheck({ id: "c1" })] }),
    );
    await renderCuenta();

    const lista = within(screen.getByRole("region", { name: "Cuentas por cobrar" }));
    expect(
      within(lista.getByTestId("restaurant-check-c1")).getByText("Cuenta"),
    ).toBeInTheDocument();
    expect(lista.queryByText(/1 de 1/)).toBeNull();
  });

  it("sin «Vender en caja» no se ofrece «Cobrar»", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(dividida());
    await renderCuenta(["restaurant:read", "restaurant:attend"]);

    const porCobrar = within(screen.getByTestId("restaurant-check-c2"));
    expect(porCobrar.queryByRole("link", { name: "Cobrar" })).toBeNull();
    expect(porCobrar.getByRole("button", { name: "Rehacer" })).toBeInTheDocument();
  });

  it("«Imprimir cuenta» pide el papel de esa cuenta", async () => {
    const u = userEvent.setup();
    mocked.getRestaurantOrder.mockResolvedValue(dividida());
    await renderCuenta();

    await u.click(
      within(screen.getByTestId("restaurant-check-c2")).getByRole("button", {
        name: "Imprimir cuenta",
      }),
    );

    expect(mocked.printRestaurantCheck).toHaveBeenCalledWith("c2", "COT-000102");
  });

  /**
   * QA del restaurante (2026-11-28): tras «Rehacer», el aviso seguía diciendo
   * «folios COT-000003, COT-000004 y COT-000005», con el 5 ya anulado. Rehacer
   * es la siguiente acción: el aviso se quita.
   */
  it("«Rehacer» quita el aviso «Listas para cobrar…»: ya no nombra un folio anulado", async () => {
    const u = userEvent.setup();
    mocked.splitRestaurantOrder.mockResolvedValue(
      buildOrderDetail({
        checks: [
          buildCheck({ id: "c1", folio: "COT-000101" }),
          buildCheck({ id: "c2", checkNo: 2, folio: "COT-000102" }),
        ],
      }),
    );
    mocked.undoRestaurantCheck.mockResolvedValue(
      buildOrderDetail({
        checks: [
          buildCheck({ id: "c1", folio: "COT-000101" }),
          buildCheck({ id: "c2", checkNo: 2, folio: "COT-000102", status: "canceled" }),
        ],
      }),
    );
    await renderCuenta();

    const d = await abrirDivision(u);
    await u.click(d.getByRole("button", { name: "Una sola cuenta" }));
    await u.click(d.getByRole("button", { name: "Pedir la cuenta" }));
    expect(
      await screen.findByText("Listas para cobrar en caja con los folios COT-000101 y COT-000102."),
    ).toBeInTheDocument();

    await u.click(
      within(screen.getByTestId("restaurant-check-c2")).getByRole("button", { name: "Rehacer" }),
    );

    await waitFor(() => expect(mocked.undoRestaurantCheck).toHaveBeenCalledWith("o-1", "c2"));
    await waitFor(() => expect(screen.queryByTestId("restaurant-check-c2")).toBeNull());
    expect(screen.queryByText(/para cobrar en caja con/)).toBeNull();
    expect(screen.queryByText(/COT-000102/)).toBeNull();
  });

  it("cancelar la cuenta quita el aviso: sus cuentas por cobrar se cancelaron con ella", async () => {
    const u = userEvent.setup();
    mocked.cancelRestaurantOrder.mockResolvedValue(
      buildOrderDetail({
        status: "canceled",
        canceledAt: "2026-11-28T19:00:00.000Z",
        cancelReason: "Se fueron sin pagar",
        checks: [buildCheck({ id: "c9", folio: "COT-000109", status: "canceled" })],
      }),
    );
    await renderCuenta();

    const d = await abrirDivision(u);
    await u.click(d.getByRole("button", { name: "Una sola cuenta" }));
    await u.click(d.getByRole("button", { name: "Pedir la cuenta" }));
    expect(
      await screen.findByText("Lista para cobrar en caja con el folio COT-000109."),
    ).toBeInTheDocument();

    await u.click(screen.getByRole("button", { name: "Cancelar cuenta" }));
    const confirmacion = within(
      screen.getByRole("alertdialog", { name: "Cancelar la cuenta de Mesa 3" }),
    );
    await u.type(confirmacion.getByLabelText("Motivo"), "Se fueron sin pagar");
    await u.click(confirmacion.getByRole("button", { name: "Cancelar cuenta" }));

    expect(await screen.findByText("Cancelada")).toBeInTheDocument();
    expect(screen.queryByText(/para cobrar en caja con/)).toBeNull();
    expect(screen.queryByTestId("success-notice")).toBeNull();
  });

  it("«Rehacer» manda borrar esa cuenta; si ya se cobró (409), su mensaje se ve en ella", async () => {
    const u = userEvent.setup();
    const cobrada: ApiError = {
      statusCode: 409,
      error: "Conflict",
      code: "restaurant.check_already_charged",
      message:
        "Esa cuenta ya se cobró: no se puede rehacer. Si hace falta, anula la venta en caja.",
    };
    mocked.undoRestaurantCheck.mockRejectedValue(cobrada);
    mocked.getRestaurantOrder.mockResolvedValue(dividida());
    await renderCuenta();

    const porCobrar = within(screen.getByTestId("restaurant-check-c2"));
    await u.click(porCobrar.getByRole("button", { name: "Rehacer" }));

    await waitFor(() => expect(mocked.undoRestaurantCheck).toHaveBeenCalledWith("o-1", "c2"));
    expect(await porCobrar.findByRole("alert")).toHaveTextContent(cobrada.message);
  });
});
