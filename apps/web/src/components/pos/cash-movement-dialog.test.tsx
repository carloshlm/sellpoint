import type { ModuleKey } from "@sellpoint/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as cashboxApi from "@/lib/expenses/cashbox-api";
import * as posApi from "@/lib/pos/api";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { CloseSession } from "./close-session";
import { SessionBar } from "./session-bar";

/**
 * F10-CASHMOV-04 — «Efectivo» en la barra del turno: entradas y retiros.
 *
 * Hoy del cajón solo salen gastos, así que el efectivo que el cajero se lleva
 * a la caja fuerte aparece como FALTANTE en el arqueo. El diálogo registra la
 * entrada o el retiro en el momento, sin salir de la venta, y el cierre lo
 * cuenta. Estas pruebas cuidan lo que el cajero ve y lo que viaja al API
 * (contrato L5 de `odd/tasks/f10-cashmov.md`).
 */
vi.mock("@/lib/pos/api", async (original) => ({
  ...(await original<typeof import("@/lib/pos/api")>()),
  getSessionTotals: vi.fn(),
  listCashMovements: vi.fn(),
  createCashMovement: vi.fn(),
  cancelCashMovement: vi.fn(),
}));

// F10-CASHREASON-08 y F10-CASHCAT: lo que la caja usa del catálogo de Gastos.
vi.mock("@/lib/expenses/cashbox-api", () => ({
  listCashboxCategories: vi.fn(),
  createCashboxPayment: vi.fn(),
  createCashboxEntry: vi.fn(),
  createCashboxWithdrawal: vi.fn(),
  cancelCashboxPayment: vi.fn(),
}));

const mocked = vi.mocked(posApi);
const mockedCashbox = vi.mocked(cashboxApi);

const CODIGO_CONFIGURADO = "2026-11-01T15:00:00.000Z";

const TURNO: posApi.CashboxSession = {
  id: "s1",
  folio: "TUR-000042",
  warehouseId: "w1",
  status: "open",
  openedAt: "2026-11-23T14:00:00.000Z",
  closedAt: null,
  openingCash: "500",
  declaredCash: null,
  calculatedCash: null,
  cashDifference: null,
  closingNote: null,
  warehouse: { id: "w1", name: "Sucursal Centro" },
};

const ARQUEO: posApi.SessionArqueo = {
  totals: [{ method: "cash", total: "430.50", count: 3 }],
  cashExpenses: { total: "90", count: 1, items: [] },
  openingCash: "500",
  expectedCash: "840.50",
  tips: [],
};

const movimiento = (extra: Partial<posApi.CashMovement> = {}): posApi.CashMovement => ({
  id: "m1",
  type: "out",
  reason: "safe",
  amount: "500",
  note: null,
  authorized: true,
  status: "active",
  // 17:30 UTC son las 11:30 en la Ciudad de México, la zona del negocio demo.
  createdAt: "2026-11-23T17:30:00.000Z",
  createdBy: { id: "u1", name: "Luis Ramírez" },
  canceledAt: null,
  canceledBy: null,
  cancelReason: null,
  ...extra,
});

/**
 * Monta la pieza con el negocio con o sin código de autorización configurado
 * y, desde F10-CASHREASON-08, con o sin el módulo de Gastos (sin él, por
 * omisión: el diálogo de siempre). F10-CASHCAT bloque 2: `i18n` permite
 * montarla en inglés.
 */
function montar(
  pieza: ReactNode,
  discountCodeSetAt: string | null = CODIGO_CONFIGURADO,
  modules: ModuleKey[] = [],
  i18n = createI18n(),
) {
  useAuthStore.getState().setAuth(
    "jwt",
    buildAuthUser({
      permissions: ["pos:sell"],
      tenant: buildTenantBlock({ discountCodeSetAt }),
      subscription: { ...SUBSCRIPTION_PLUS, modules },
    }),
  );
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>{pieza}</QueryClientProvider>
    </I18nextProvider>,
  );
  return userEvent.setup();
}

/** Abre el diálogo desde la barra y lo devuelve. */
async function abrirDialogo(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    within(screen.getByTestId("session-bar")).getByRole("button", { name: "Efectivo" }),
  );
  return screen.findByRole("dialog", { name: "Entradas y retiros de efectivo" });
}

/** Las opciones del motivo, en el orden en que se ven. */
const motivos = (dialogo: HTMLElement) =>
  within(within(dialogo).getByLabelText("Motivo"))
    .getAllByRole("option")
    .map((opcion) => opcion.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.getState().clearAuth();
  mocked.getSessionTotals.mockResolvedValue(ARQUEO);
  mocked.listCashMovements.mockResolvedValue({ movements: [] });
});

describe("«Efectivo» en la barra del turno", () => {
  it("la barra lo ofrece y no pide los movimientos hasta que lo abres", async () => {
    const user = montar(<SessionBar session={TURNO} />);

    const barra = screen.getByTestId("session-bar");
    expect(barra).toHaveTextContent("Sucursal Centro");
    expect(mocked.listCashMovements).not.toHaveBeenCalled();

    const dialogo = await abrirDialogo(user);
    await waitFor(() => expect(mocked.listCashMovements).toHaveBeenCalledTimes(1));
    expect(
      await within(dialogo).findByText("Todavía no hay entradas ni retiros en este turno."),
    ).toBeInTheDocument();
  });
});

describe("el diálogo de entradas y retiros", () => {
  it("la lista de motivos cambia con el tipo", async () => {
    const user = montar(<SessionBar session={TURNO} />);
    const dialogo = await abrirDialogo(user);

    await user.click(within(dialogo).getByRole("button", { name: "Entrada" }));
    expect(within(dialogo).getByRole("button", { name: "Entrada" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // F10-CASHREASON-09: la caja fuerte y el dueño también entran, con su nombre de entrada.
    expect(motivos(dialogo)).toEqual([
      "Fondo para cambio",
      "De la caja fuerte",
      "Aportación del dueño",
      "Otro",
    ]);

    await user.click(within(dialogo).getByRole("button", { name: "Retiro" }));
    expect(motivos(dialogo)).toEqual([
      "A la caja fuerte",
      "Depósito al banco",
      "Retiro del dueño",
      "Otro",
    ]);
  });

  it("con «Otro» la nota es obligatoria: sin ella no se registra", async () => {
    const user = montar(<SessionBar session={TURNO} />, null);
    const dialogo = await abrirDialogo(user);
    const registrar = () => within(dialogo).getByRole("button", { name: "Registrar retiro" });

    await user.type(within(dialogo).getByLabelText("Importe"), "100");
    // Con un motivo de la lista, la nota es opcional.
    expect(within(dialogo).getByLabelText("Nota (opcional)")).toBeInTheDocument();
    expect(registrar()).toBeEnabled();

    await user.selectOptions(within(dialogo).getByLabelText("Motivo"), "Otro");
    expect(within(dialogo).getByText("Con «Otro», escribe de qué se trata.")).toBeInTheDocument();
    expect(registrar()).toBeDisabled();

    await user.type(within(dialogo).getByLabelText("Nota"), "Pago de la tanda");
    expect(registrar()).toBeEnabled();
    expect(within(dialogo).getByLabelText("Nota")).toHaveAttribute("maxLength", "300");
  });

  it("el código aparece solo en un retiro y solo si el negocio lo tiene", async () => {
    const user = montar(<SessionBar session={TURNO} />);
    const dialogo = await abrirDialogo(user);

    await user.click(within(dialogo).getByRole("button", { name: "Retiro" }));
    const codigo = within(dialogo).getByLabelText("Código de autorización");
    expect(codigo).toHaveAttribute("type", "password");
    expect(
      within(dialogo).getByText("Lo define el administrador en Mi perfil."),
    ).toBeInTheDocument();

    await user.click(within(dialogo).getByRole("button", { name: "Entrada" }));
    expect(within(dialogo).queryByLabelText("Código de autorización")).not.toBeInTheDocument();
  });

  it("sin código configurado, el retiro no lo pide", async () => {
    const user = montar(<SessionBar session={TURNO} />, null);
    const dialogo = await abrirDialogo(user);

    await user.click(within(dialogo).getByRole("button", { name: "Retiro" }));
    expect(within(dialogo).queryByLabelText("Código de autorización")).not.toBeInTheDocument();
  });

  it("un retiro manda el importe como número y el código; mal escrito, el código no deja registrar", async () => {
    mocked.createCashMovement.mockResolvedValue(movimiento());
    const user = montar(<SessionBar session={TURNO} />);
    const dialogo = await abrirDialogo(user);

    await user.click(within(dialogo).getByRole("button", { name: "Retiro" }));
    await user.type(within(dialogo).getByLabelText("Importe"), "500");
    await user.selectOptions(within(dialogo).getByLabelText("Motivo"), "A la caja fuerte");
    await user.type(within(dialogo).getByLabelText("Código de autorización"), "12");
    expect(within(dialogo).getByText("Escribe el código de 4 a 8 dígitos")).toBeInTheDocument();
    expect(within(dialogo).getByRole("button", { name: "Registrar retiro" })).toBeDisabled();

    await user.type(within(dialogo).getByLabelText("Código de autorización"), "34");
    await user.click(within(dialogo).getByRole("button", { name: "Registrar retiro" }));

    await waitFor(() => expect(mocked.createCashMovement).toHaveBeenCalledTimes(1));
    expect(mocked.createCashMovement.mock.calls[0]?.[0]).toStrictEqual({
      type: "out",
      reason: "safe",
      amount: 500,
      code: "1234",
    });
    // Sin el módulo de Gastos, el retiro sigue por el camino de siempre (F10-CASHCAT).
    expect(mockedCashbox.createCashboxWithdrawal).not.toHaveBeenCalled();
    expect(mockedCashbox.listCashboxCategories).not.toHaveBeenCalled();
  });

  it("una entrada no manda código, aunque el negocio lo tenga, y sí su nota", async () => {
    mocked.createCashMovement.mockResolvedValue(
      movimiento({ type: "in", reason: "change_fund", amount: "250.5" }),
    );
    const user = montar(<SessionBar session={TURNO} />);
    const dialogo = await abrirDialogo(user);

    await user.click(within(dialogo).getByRole("button", { name: "Entrada" }));
    await user.type(within(dialogo).getByLabelText("Importe"), "250.50");
    await user.type(within(dialogo).getByLabelText("Nota (opcional)"), "  Monedas del banco  ");
    await user.click(within(dialogo).getByRole("button", { name: "Registrar entrada" }));

    await waitFor(() => expect(mocked.createCashMovement).toHaveBeenCalledTimes(1));
    expect(mocked.createCashMovement.mock.calls[0]?.[0]).toStrictEqual({
      type: "in",
      reason: "change_fund",
      amount: 250.5,
      note: "Monedas del banco",
    });
    expect(mockedCashbox.createCashboxEntry).not.toHaveBeenCalled();
  });

  it("un importe en cero o mal escrito no se registra", async () => {
    const user = montar(<SessionBar session={TURNO} />, null);
    const dialogo = await abrirDialogo(user);
    const importe = within(dialogo).getByLabelText("Importe");

    await user.type(importe, "0");
    expect(within(dialogo).getByText("El importe debe ser mayor que cero.")).toBeInTheDocument();
    expect(within(dialogo).getByRole("button", { name: "Registrar retiro" })).toBeDisabled();

    await user.clear(importe);
    await user.type(importe, "50,5");
    expect(within(dialogo).getByRole("button", { name: "Registrar retiro" })).toBeDisabled();
    expect(mocked.createCashMovement).not.toHaveBeenCalled();
  });

  it("si el API lo rechaza, el diálogo dice su motivo con sus palabras", async () => {
    mocked.createCashMovement.mockRejectedValue({
      statusCode: 409,
      error: "Conflict",
      message: "El retiro deja el efectivo esperado debajo de cero: en el cajón hay $840.50.",
    });
    const user = montar(<SessionBar session={TURNO} />, null);
    const dialogo = await abrirDialogo(user);

    await user.type(within(dialogo).getByLabelText("Importe"), "10000");
    await user.click(within(dialogo).getByRole("button", { name: "Registrar retiro" }));

    expect(await within(dialogo).findByRole("alert")).toHaveTextContent(
      "El retiro deja el efectivo esperado debajo de cero: en el cajón hay $840.50.",
    );
  });

  /**
   * Visto al grabar el tutorial (2026-12-16): el aviso del código equivocado
   * seguía ahí mientras se escribía el bueno. Corregir el código lo quita.
   */
  it("el aviso del código equivocado se quita en cuanto se corrige el código", async () => {
    mocked.createCashMovement.mockRejectedValue({
      statusCode: 403,
      error: "Forbidden",
      message: "El código de autorización no es correcto.",
    });
    const user = montar(<SessionBar session={TURNO} />);
    const dialogo = await abrirDialogo(user);

    await user.click(within(dialogo).getByRole("button", { name: "Retiro" }));
    await user.type(within(dialogo).getByLabelText("Importe"), "500");
    await user.selectOptions(within(dialogo).getByLabelText("Motivo"), "A la caja fuerte");
    const codigo = within(dialogo).getByLabelText("Código de autorización");
    await user.type(codigo, "1111");
    await user.click(within(dialogo).getByRole("button", { name: "Registrar retiro" }));
    expect(
      await within(dialogo).findByText("El código de autorización no es correcto."),
    ).toBeInTheDocument();

    await user.clear(codigo);
    await user.type(codigo, "1");

    expect(within(dialogo).queryByText("El código de autorización no es correcto.")).toBeNull();
  });

  it("registrar un retiro desde el cierre refresca el arqueo y la lista", async () => {
    mocked.createCashMovement.mockResolvedValue(movimiento());
    const user = montar(<CloseSession session={TURNO} />, null);
    // El arqueo llega después de pintar la pantalla: se espera su número.
    await waitFor(() => expect(screen.getByTestId("expected-cash")).toHaveTextContent("$840.50"));
    expect(screen.queryByTestId("total-cash-out")).not.toBeInTheDocument();

    const dialogo = await abrirDialogo(user);
    await within(dialogo).findByText("Todavía no hay entradas ni retiros en este turno.");
    // Lo que el API contesta después del alta: el retiro cuenta en el esperado.
    mocked.getSessionTotals.mockResolvedValue({
      ...ARQUEO,
      expectedCash: "340.50",
      cashIn: "0",
      cashOut: "500",
    });
    mocked.listCashMovements.mockResolvedValue({ movements: [movimiento()] });

    await user.type(within(dialogo).getByLabelText("Importe"), "500");
    await user.click(within(dialogo).getByRole("button", { name: "Registrar retiro" }));

    expect(await screen.findByTestId("total-cash-out")).toHaveTextContent("−$500.00");
    expect(screen.getByTestId("expected-cash")).toHaveTextContent("$340.50");
    const lista = within(dialogo).getByRole("list", { name: "Movimientos del turno" });
    expect(within(lista).getAllByRole("listitem")).toHaveLength(1);
    expect(within(dialogo).getByRole("status")).toHaveTextContent("Retiro registrado.");
  });
});

describe("la lista de movimientos y anular", () => {
  const ENTRADA = movimiento({
    id: "m2",
    type: "in",
    reason: "change_fund",
    amount: "300",
    createdAt: "2026-11-23T18:05:00.000Z",
  });
  const RETIRO = movimiento({ id: "m1", note: "Bolsa 14" });

  it("cada movimiento con su tipo, motivo, importe, nota, hora y quién, en el orden del API", async () => {
    mocked.listCashMovements.mockResolvedValue({ movements: [ENTRADA, RETIRO] });
    const user = montar(<SessionBar session={TURNO} />);
    const dialogo = await abrirDialogo(user);

    const lista = await within(dialogo).findByRole("list", { name: "Movimientos del turno" });
    const [primero, segundo] = within(lista).getAllByRole("listitem");
    expect(primero).toHaveTextContent("Entrada");
    expect(primero).toHaveTextContent("Fondo para cambio");
    expect(primero).toHaveTextContent("+$300.00");
    expect(primero).toHaveTextContent("12:05");
    expect(segundo).toHaveTextContent("Retiro");
    expect(segundo).toHaveTextContent("A la caja fuerte");
    expect(segundo).toHaveTextContent("−$500.00");
    expect(segundo).toHaveTextContent("Bolsa 14");
    expect(segundo).toHaveTextContent("11:30");
    expect(segundo).toHaveTextContent("Registró Luis Ramírez");
  });

  it("anular un retiro pide el motivo y nunca el código", async () => {
    mocked.listCashMovements.mockResolvedValue({ movements: [ENTRADA, RETIRO] });
    mocked.cancelCashMovement.mockResolvedValue({ ...RETIRO, status: "canceled" });
    const user = montar(<CloseSession session={TURNO} />);
    await screen.findByTestId("expected-cash");
    const dialogo = await abrirDialogo(user);
    const lista = await within(dialogo).findByRole("list", { name: "Movimientos del turno" });
    const retiro = within(lista).getAllByRole("listitem")[1] as HTMLElement;

    await user.click(within(retiro).getByRole("button", { name: "Anular" }));
    const confirmar = within(dialogo).getByRole("alertdialog");
    expect(within(confirmar).queryByLabelText("Código de autorización")).not.toBeInTheDocument();
    const boton = within(confirmar).getByRole("button", { name: "Anular el movimiento" });
    expect(boton).toBeDisabled();
    // F10-PEND-04: el mismo tope que el API (300), como la nota.
    expect(within(confirmar).getByLabelText("Por qué se anula")).toHaveAttribute(
      "maxLength",
      "300",
    );

    await user.type(within(confirmar).getByLabelText("Por qué se anula"), "Se registró dos veces");
    expect(boton).toBeEnabled();
    const totalesAntes = mocked.getSessionTotals.mock.calls.length;
    await user.click(boton);

    await waitFor(() =>
      expect(mocked.cancelCashMovement).toHaveBeenCalledWith("m1", {
        reason: "Se registró dos veces",
      }),
    );
    expect(mocked.cancelCashMovement.mock.calls[0]?.[1]).not.toHaveProperty("code");
    // Anular cambia el esperado: el arqueo se vuelve a pedir.
    await waitFor(() =>
      expect(mocked.getSessionTotals.mock.calls.length).toBeGreaterThan(totalesAntes),
    );
  });

  it("anular un movimiento borra el aviso de un retiro rechazado: su cifra ya no es la del cajón", async () => {
    mocked.createCashMovement.mockRejectedValue({
      statusCode: 422,
      error: "Unprocessable Entity",
      message: "El efectivo del cajón no puede quedar debajo de cero: hay $840.50.",
    });
    mocked.listCashMovements.mockResolvedValue({ movements: [ENTRADA, RETIRO] });
    mocked.cancelCashMovement.mockResolvedValue({ ...RETIRO, status: "canceled" });
    const user = montar(<SessionBar session={TURNO} />, null);
    const dialogo = await abrirDialogo(user);

    await user.type(within(dialogo).getByLabelText("Importe"), "10000");
    await user.click(within(dialogo).getByRole("button", { name: "Registrar retiro" }));
    expect(await within(dialogo).findByRole("alert")).toHaveTextContent("hay $840.50");

    const lista = await within(dialogo).findByRole("list", { name: "Movimientos del turno" });
    const retiro = within(lista).getAllByRole("listitem")[1] as HTMLElement;
    mocked.listCashMovements.mockResolvedValue({
      movements: [
        ENTRADA,
        {
          ...RETIRO,
          status: "canceled",
          canceledAt: "2026-11-23T18:10:00.000Z",
          canceledBy: { id: "u1", name: "Luis Ramírez" },
          cancelReason: "Se registró dos veces",
        },
      ],
    });
    await user.click(within(retiro).getByRole("button", { name: "Anular" }));
    const confirmar = within(dialogo).getByRole("alertdialog");
    await user.type(within(confirmar).getByLabelText("Por qué se anula"), "Se registró dos veces");
    await user.click(within(confirmar).getByRole("button", { name: "Anular el movimiento" }));

    await waitFor(() => expect(within(dialogo).queryByRole("alert")).not.toBeInTheDocument());
  });

  it("anular una entrada pide el código cuando el negocio lo tiene", async () => {
    mocked.listCashMovements.mockResolvedValue({ movements: [ENTRADA, RETIRO] });
    mocked.cancelCashMovement.mockResolvedValue({ ...ENTRADA, status: "canceled" });
    const user = montar(<SessionBar session={TURNO} />);
    const dialogo = await abrirDialogo(user);
    const lista = await within(dialogo).findByRole("list", { name: "Movimientos del turno" });
    const entrada = within(lista).getAllByRole("listitem")[0] as HTMLElement;

    await user.click(within(entrada).getByRole("button", { name: "Anular" }));
    const confirmar = within(dialogo).getByRole("alertdialog");
    const boton = within(confirmar).getByRole("button", { name: "Anular el movimiento" });
    await user.type(within(confirmar).getByLabelText("Por qué se anula"), "No era cambio");
    // Sin el código, no se anula: bajar el esperado es lo mismo que un retiro.
    expect(boton).toBeDisabled();

    await user.type(within(confirmar).getByLabelText("Código de autorización"), "1234");
    await user.click(boton);

    await waitFor(() =>
      expect(mocked.cancelCashMovement.mock.calls[0]).toStrictEqual([
        "m2",
        { reason: "No era cambio", code: "1234" },
      ]),
    );
  });

  it("al anular, el aviso del código equivocado se quita en cuanto se corrige el código", async () => {
    mocked.listCashMovements.mockResolvedValue({ movements: [ENTRADA, RETIRO] });
    mocked.cancelCashMovement.mockRejectedValue({
      statusCode: 403,
      error: "Forbidden",
      message: "El código de autorización no es correcto.",
    });
    const user = montar(<SessionBar session={TURNO} />);
    const dialogo = await abrirDialogo(user);
    const lista = await within(dialogo).findByRole("list", { name: "Movimientos del turno" });
    const entrada = within(lista).getAllByRole("listitem")[0] as HTMLElement;

    await user.click(within(entrada).getByRole("button", { name: "Anular" }));
    const confirmar = within(dialogo).getByRole("alertdialog");
    await user.type(within(confirmar).getByLabelText("Por qué se anula"), "No era cambio");
    const codigo = within(confirmar).getByLabelText("Código de autorización");
    await user.type(codigo, "1111");
    await user.click(within(confirmar).getByRole("button", { name: "Anular el movimiento" }));
    expect(
      await within(confirmar).findByText("El código de autorización no es correcto."),
    ).toBeInTheDocument();

    await user.clear(codigo);
    await user.type(codigo, "1");

    expect(within(confirmar).queryByText("El código de autorización no es correcto.")).toBeNull();
  });

  it("sin código configurado, anular una entrada solo pide el motivo", async () => {
    mocked.listCashMovements.mockResolvedValue({ movements: [ENTRADA] });
    mocked.cancelCashMovement.mockResolvedValue({ ...ENTRADA, status: "canceled" });
    const user = montar(<SessionBar session={TURNO} />, null);
    const dialogo = await abrirDialogo(user);
    const lista = await within(dialogo).findByRole("list", { name: "Movimientos del turno" });

    await user.click(within(lista).getByRole("button", { name: "Anular" }));
    const confirmar = within(dialogo).getByRole("alertdialog");
    expect(within(confirmar).queryByLabelText("Código de autorización")).not.toBeInTheDocument();
    await user.type(within(confirmar).getByLabelText("Por qué se anula"), "No era cambio");
    await user.click(within(confirmar).getByRole("button", { name: "Anular el movimiento" }));

    await waitFor(() =>
      expect(mocked.cancelCashMovement.mock.calls[0]).toStrictEqual([
        "m2",
        { reason: "No era cambio" },
      ]),
    );
  });

  it("si el API rechaza la anulación, se dice con sus palabras", async () => {
    mocked.listCashMovements.mockResolvedValue({ movements: [RETIRO] });
    mocked.cancelCashMovement.mockRejectedValue({
      statusCode: 409,
      error: "Conflict",
      message: "Ese movimiento ya está anulado.",
    });
    const user = montar(<SessionBar session={TURNO} />, null);
    const dialogo = await abrirDialogo(user);
    const lista = await within(dialogo).findByRole("list", { name: "Movimientos del turno" });

    await user.click(within(lista).getByRole("button", { name: "Anular" }));
    const confirmar = within(dialogo).getByRole("alertdialog");
    await user.type(within(confirmar).getByLabelText("Por qué se anula"), "Duplicado");
    await user.click(within(confirmar).getByRole("button", { name: "Anular el movimiento" }));

    expect(await within(confirmar).findByRole("alert")).toHaveTextContent(
      "Ese movimiento ya está anulado.",
    );
  });

  it("un movimiento anulado se ve tachado, con su motivo, y ya no ofrece «Anular»", async () => {
    mocked.listCashMovements.mockResolvedValue({
      movements: [
        {
          ...RETIRO,
          status: "canceled",
          canceledAt: "2026-11-23T18:10:00.000Z",
          canceledBy: { id: "u2", name: "Ana Pérez" },
          cancelReason: "Se registró dos veces",
        },
      ],
    });
    const user = montar(<SessionBar session={TURNO} />);
    const dialogo = await abrirDialogo(user);
    const lista = await within(dialogo).findByRole("list", { name: "Movimientos del turno" });
    const anulado = within(lista).getByRole("listitem");

    expect(within(anulado).getByText("−$500.00")).toHaveClass("line-through");
    expect(anulado).toHaveTextContent("Anulado");
    expect(anulado).toHaveTextContent("Anuló Ana Pérez: Se registró dos veces");
    expect(within(anulado).queryByRole("button", { name: "Anular" })).not.toBeInTheDocument();
  });

  // 2026-12-17: cancelar una venta en efectivo de un turno ya cerrado saca el
  // efectivo de este turno como «Devolución de venta», con el folio en la nota.
  // No se anula a mano (el API lo rechaza), así que no ofrece «Anular».
  it("una «Devolución de venta» dice su motivo y su folio, y no ofrece «Anular»", async () => {
    mocked.listCashMovements.mockResolvedValue({
      movements: [{ ...RETIRO, reason: "sale_refund", amount: "14.00", note: "VTA-000483" }],
    });
    const user = montar(<SessionBar session={TURNO} />);
    const dialogo = await abrirDialogo(user);
    const lista = await within(dialogo).findByRole("list", { name: "Movimientos del turno" });
    const devolucion = within(lista).getByRole("listitem");

    expect(devolucion).toHaveTextContent("Devolución de venta");
    expect(devolucion).toHaveTextContent("VTA-000483");
    expect(within(devolucion).queryByRole("button", { name: "Anular" })).not.toBeInTheDocument();
  });
});

/**
 * F10-CASHREASON-08 y F10-CASHCAT — con el módulo de Gastos, el motivo es SOLO
 * el catálogo del negocio: lo activo y marcado «Desde la caja» (Carlos,
 * 2026-11-29: «sólo aparecerán los elementos del catálogo que estén activos en
 * su opción desde la caja»). En un retiro, «Categorías de retiro» (las de
 * retiro) y «Tus gastos» (las de gasto marcadas); en una entrada, «Categorías
 * de entrada» (Carlos, 2026-11-30: «para que se vea uniforme el diseño»).
 * Un pago es un GASTO del cajón, con su llave contra el doble clic; un
 * traslado y una entrada siguen siendo movimientos.
 */
describe("con el módulo de Gastos, el motivo es el catálogo (F10-CASHREASON-08, F10-CASHCAT)", () => {
  const categoria = (
    id: string,
    name: string,
    needsNote = false,
    affectsProfit = false,
  ): cashboxApi.CashboxCategory => ({
    id,
    code: id,
    name,
    needsNote,
    affectsProfit,
  });
  const HIELO = categoria("k1", "Hielo");
  const GARRAFON = categoria("k2", "Garrafón");
  const FONDO = categoria("e1", "Fondo para cambio");
  const ABONO = categoria("k3", "Abono de un cliente");
  const OTRA_ENTRADA = categoria("e9", "Otro", true);
  const A_LA_CAJA = categoria("w1", "A la caja fuerte");
  // Una propia: no está en la lista fija, así que solo puede venir del catálogo.
  const BOLSA = categoria("w2", "Bolsa al banco");
  const OTRO_RETIRO = categoria("w9", "Otro", true);
  const CATALOGO: cashboxApi.CashboxCategories = {
    payments: [HIELO, GARRAFON],
    entries: [FONDO, ABONO, OTRA_ENTRADA],
    // «Depósito al banco» y «Retiro del dueño» no vienen: el dueño los apagó.
    withdrawals: [A_LA_CAJA, BOLSA, OTRO_RETIRO],
  };
  const CON_GASTOS: ModuleKey[] = ["expenses"];
  const LLAVE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const SIN_MOTIVOS =
    "No hay motivos disponibles en la caja. Pídele al administrador que los active en Compras y gastos › Categorías de gastos.";

  const pago = (extra: Partial<cashboxApi.CashboxPayment> = {}): cashboxApi.CashboxPayment => ({
    id: "p1",
    folio: "GAS-000080",
    amount: "80",
    description: "Hielo",
    category: { id: "k1", name: "Hielo" },
    // 18:30 UTC son las 12:30 en la Ciudad de México.
    createdAt: "2026-11-23T18:30:00.000Z",
    createdBy: { id: "u1", name: "Luis Ramírez" },
    status: "active",
    cancelable: true,
    ...extra,
  });

  /** Los grupos del motivo, cada uno con su título y sus opciones. */
  const grupos = (dialogo: HTMLElement) =>
    [...within(dialogo).getByLabelText("Motivo").querySelectorAll("optgroup")].map((grupo) => [
      grupo.label,
      [...grupo.querySelectorAll("option")].map((opcion) => opcion.textContent),
    ]);

  /** El texto de la opción elegida en «Motivo». */
  const elegido = (dialogo: HTMLElement) =>
    (within(dialogo).getByLabelText("Motivo") as HTMLSelectElement).selectedOptions[0]?.textContent;

  /** Abre el diálogo con el módulo y espera a que llegue el catálogo. */
  async function abrirConCatalogo(discountCodeSetAt: string | null = CODIGO_CONFIGURADO) {
    const user = montar(<SessionBar session={TURNO} />, discountCodeSetAt, CON_GASTOS);
    const dialogo = await abrirDialogo(user);
    await waitFor(() => expect(mockedCashbox.listCashboxCategories).toHaveBeenCalledTimes(1));
    return { user, dialogo };
  }

  beforeEach(() => {
    mockedCashbox.listCashboxCategories.mockResolvedValue(CATALOGO);
  });

  it("sin el módulo de Gastos no pide las categorías y el diálogo es el de hoy", async () => {
    const user = montar(<SessionBar session={TURNO} />);
    const dialogo = await abrirDialogo(user);
    await within(dialogo).findByText("Todavía no hay entradas ni retiros en este turno.");

    expect(mockedCashbox.listCashboxCategories).not.toHaveBeenCalled();
    expect(grupos(dialogo)).toEqual([]);
    expect(motivos(dialogo)).toEqual([
      "A la caja fuerte",
      "Depósito al banco",
      "Retiro del dueño",
      "Otro",
    ]);
    // Sin el módulo no hay utilidad neta que explicar: la lista fija no lleva leyenda.
    expect(within(dialogo).queryByText(/utilidad/)).toBeNull();
    expect(within(dialogo).queryByText(SIN_MOTIVOS)).toBeNull();

    // F10-CASHCAT bloque 2: la entrada sin el módulo tampoco gana grupo.
    await user.click(within(dialogo).getByRole("button", { name: "Entrada" }));
    expect(grupos(dialogo)).toEqual([]);
    expect(motivos(dialogo)).toEqual([
      "Fondo para cambio",
      "De la caja fuerte",
      "Aportación del dueño",
      "Otro",
    ]);
  });

  it("el retiro trae «Categorías de retiro» con las de retiro y «Tus gastos» con las de gasto, sin la lista fija", async () => {
    const { dialogo } = await abrirConCatalogo();
    await within(dialogo).findByRole("option", { name: "Bolsa al banco" });

    expect(grupos(dialogo)).toEqual([
      ["Categorías de retiro", ["A la caja fuerte", "Bolsa al banco", "Otro"]],
      ["Tus gastos", ["Hielo", "Garrafón"]],
    ]);
    // Ninguna opción suelta: lo apagado en el catálogo no aparece.
    expect(motivos(dialogo)).toEqual([
      "A la caja fuerte",
      "Bolsa al banco",
      "Otro",
      "Hielo",
      "Garrafón",
    ]);
    expect(elegido(dialogo)).toBe("A la caja fuerte");
    expect(within(dialogo).queryByText(SIN_MOTIVOS)).toBeNull();
  });

  it("la leyenda de «Motivo» dice qué es y qué le pasa a la utilidad: un gasto la baja, un traslado no la cambia", async () => {
    const { user, dialogo } = await abrirConCatalogo();
    await within(dialogo).findByRole("option", { name: "Hielo" });

    // «A la caja fuerte» mueve el efectivo de lugar: no es un gasto.
    expect(elegido(dialogo)).toBe("A la caja fuerte");
    expect(
      within(dialogo).getByText("Solo saca efectivo del cajón: no cambia la utilidad."),
    ).toBeInTheDocument();
    expect(
      within(dialogo).queryByText("Queda registrado como gasto: baja la utilidad."),
    ).toBeNull();

    await user.selectOptions(within(dialogo).getByLabelText("Motivo"), "Hielo");
    expect(
      within(dialogo).getByText("Queda registrado como gasto: baja la utilidad."),
    ).toBeInTheDocument();
    expect(
      within(dialogo).queryByText("Solo saca efectivo del cajón: no cambia la utilidad."),
    ).toBeNull();

    await user.selectOptions(within(dialogo).getByLabelText("Motivo"), "Otro");
    expect(
      within(dialogo).getByText("Solo saca efectivo del cajón: no cambia la utilidad."),
    ).toBeInTheDocument();
    expect(
      within(dialogo).queryByText("Queda registrado como gasto: baja la utilidad."),
    ).toBeNull();
  });

  it("con «Afecta la utilidad», la leyenda dice que la baja o la sube, aunque no sea un gasto ni una venta (F10-CASHCAT-09)", async () => {
    const prestamo = categoria("w5", "Préstamo a un empleado", false, true);
    const reciclables = categoria("e5", "Venta de reciclables", false, true);
    mockedCashbox.listCashboxCategories.mockResolvedValue({
      payments: [HIELO],
      entries: [FONDO, reciclables],
      withdrawals: [A_LA_CAJA, prestamo],
    });
    const { user, dialogo } = await abrirConCatalogo();
    await within(dialogo).findByRole("option", { name: "Préstamo a un empleado" });

    await user.selectOptions(within(dialogo).getByLabelText("Motivo"), "Préstamo a un empleado");
    expect(
      within(dialogo).getByText("No queda como gasto, pero baja la utilidad."),
    ).toBeInTheDocument();

    await user.click(within(dialogo).getByRole("button", { name: "Entrada" }));
    expect(
      within(dialogo).getByText("Solo mete efectivo al cajón: no cambia la utilidad."),
    ).toBeInTheDocument();
    await user.selectOptions(within(dialogo).getByLabelText("Motivo"), "Venta de reciclables");
    expect(
      within(dialogo).getByText("No es una venta, pero sube la utilidad."),
    ).toBeInTheDocument();
    expect(
      within(dialogo).queryByText("Solo mete efectivo al cajón: no cambia la utilidad."),
    ).toBeNull();
  });

  it("la entrada trae solo las de entrada, dentro de «Categorías de entrada» y sin la lista fija", async () => {
    const { user, dialogo } = await abrirConCatalogo();
    await within(dialogo).findByRole("option", { name: "Bolsa al banco" });

    await user.click(within(dialogo).getByRole("button", { name: "Entrada" }));
    expect(grupos(dialogo)).toEqual([
      ["Categorías de entrada", ["Fondo para cambio", "Abono de un cliente", "Otro"]],
    ]);
    expect(motivos(dialogo)).toEqual(["Fondo para cambio", "Abono de un cliente", "Otro"]);
    expect(elegido(dialogo)).toBe("Fondo para cambio");
    expect(
      within(dialogo).getByText("Solo mete efectivo al cajón: no cambia la utilidad."),
    ).toBeInTheDocument();
    expect(
      within(dialogo).queryByText("Queda registrado como gasto: baja la utilidad."),
    ).toBeNull();
  });

  it("al cambiar de tipo, el motivo pasa al primero del otro: cada categoría es de un solo tipo", async () => {
    const { user, dialogo } = await abrirConCatalogo();
    await within(dialogo).findByRole("option", { name: "Bolsa al banco" });

    await user.selectOptions(within(dialogo).getByLabelText("Motivo"), "Bolsa al banco");
    await user.click(within(dialogo).getByRole("button", { name: "Entrada" }));
    expect(elegido(dialogo)).toBe("Fondo para cambio");
    await user.click(within(dialogo).getByRole("button", { name: "Retiro" }));
    expect(elegido(dialogo)).toBe("A la caja fuerte");
  });

  it("un traslado manda POST /expenses/cashbox/withdrawals con el código, y no es un movimiento fijo ni un pago", async () => {
    mockedCashbox.createCashboxWithdrawal.mockResolvedValue(
      movimiento({ reason: "other", category: { id: "w2", name: "Bolsa al banco" } }),
    );
    const { user, dialogo } = await abrirConCatalogo();
    await within(dialogo).findByRole("option", { name: "Bolsa al banco" });

    await user.selectOptions(within(dialogo).getByLabelText("Motivo"), "Bolsa al banco");
    await user.type(within(dialogo).getByLabelText("Importe"), "500");
    // Una categoría sin `needsNote` deja la nota opcional.
    expect(within(dialogo).getByLabelText("Nota (opcional)")).toBeInTheDocument();
    await user.type(within(dialogo).getByLabelText("Código de autorización"), "1234");
    await user.click(within(dialogo).getByRole("button", { name: "Registrar retiro" }));

    await waitFor(() => expect(mockedCashbox.createCashboxWithdrawal).toHaveBeenCalledTimes(1));
    expect(mockedCashbox.createCashboxWithdrawal.mock.calls[0]?.[0]).toStrictEqual({
      categoryId: "w2",
      amount: 500,
      code: "1234",
    });
    expect(mocked.createCashMovement).not.toHaveBeenCalled();
    expect(mockedCashbox.createCashboxPayment).not.toHaveBeenCalled();
    expect(await within(dialogo).findByRole("status")).toHaveTextContent("Retiro registrado.");
  });

  it("un traslado que pide nota («Otro») no se registra sin ella, y la nota viaja", async () => {
    mockedCashbox.createCashboxWithdrawal.mockResolvedValue(
      movimiento({ reason: "other", note: "Pago de la tanda" }),
    );
    const { user, dialogo } = await abrirConCatalogo(null);
    await within(dialogo).findByRole("option", { name: "Bolsa al banco" });
    const registrar = () => within(dialogo).getByRole("button", { name: "Registrar retiro" });

    await user.type(within(dialogo).getByLabelText("Importe"), "100");
    expect(within(dialogo).getByLabelText("Nota (opcional)")).toBeInTheDocument();
    expect(registrar()).toBeEnabled();

    await user.selectOptions(within(dialogo).getByLabelText("Motivo"), "Otro");
    expect(within(dialogo).getByText("Con «Otro», escribe de qué se trata.")).toBeInTheDocument();
    expect(registrar()).toBeDisabled();
    await user.type(within(dialogo).getByLabelText("Nota"), "  Pago de la tanda ");
    expect(registrar()).toBeEnabled();
    await user.click(registrar());

    await waitFor(() => expect(mockedCashbox.createCashboxWithdrawal).toHaveBeenCalledTimes(1));
    // Sin código configurado, el código no viaja.
    expect(mockedCashbox.createCashboxWithdrawal.mock.calls[0]?.[0]).toStrictEqual({
      categoryId: "w9",
      amount: 100,
      note: "Pago de la tanda",
    });
  });

  it("una entrada que pide nota la exige con el nombre que le dio el dueño", async () => {
    mockedCashbox.listCashboxCategories.mockResolvedValue({
      ...CATALOGO,
      entries: [FONDO, categoria("e9", "Varios", true)],
    });
    mockedCashbox.createCashboxEntry.mockResolvedValue(movimiento({ type: "in", reason: "other" }));
    const { user, dialogo } = await abrirConCatalogo();
    await within(dialogo).findByRole("option", { name: "Bolsa al banco" });

    await user.click(within(dialogo).getByRole("button", { name: "Entrada" }));
    await user.selectOptions(within(dialogo).getByLabelText("Motivo"), "Varios");
    await user.type(within(dialogo).getByLabelText("Importe"), "50");
    expect(within(dialogo).getByText("Con «Varios», escribe de qué se trata.")).toBeInTheDocument();
    expect(within(dialogo).getByRole("button", { name: "Registrar entrada" })).toBeDisabled();

    await user.type(within(dialogo).getByLabelText("Nota"), "Cambio del vecino");
    await user.click(within(dialogo).getByRole("button", { name: "Registrar entrada" }));

    await waitFor(() => expect(mockedCashbox.createCashboxEntry).toHaveBeenCalledTimes(1));
    expect(mockedCashbox.createCashboxEntry.mock.calls[0]?.[0]).toStrictEqual({
      categoryId: "e9",
      amount: 50,
      note: "Cambio del vecino",
    });
  });

  it("una entrada del catálogo manda POST /expenses/cashbox/entries, sin código", async () => {
    mockedCashbox.createCashboxEntry.mockResolvedValue(
      movimiento({
        type: "in",
        reason: "other",
        amount: "200",
        category: { id: "k3", name: "Abono de un cliente" },
      }),
    );
    const { user, dialogo } = await abrirConCatalogo();
    await within(dialogo).findByRole("option", { name: "Bolsa al banco" });

    await user.click(within(dialogo).getByRole("button", { name: "Entrada" }));
    await user.selectOptions(within(dialogo).getByLabelText("Motivo"), "Abono de un cliente");
    await user.type(within(dialogo).getByLabelText("Importe"), "200");
    expect(within(dialogo).queryByLabelText("Código de autorización")).not.toBeInTheDocument();
    await user.click(within(dialogo).getByRole("button", { name: "Registrar entrada" }));

    await waitFor(() => expect(mockedCashbox.createCashboxEntry).toHaveBeenCalledTimes(1));
    expect(mockedCashbox.createCashboxEntry.mock.calls[0]?.[0]).toStrictEqual({
      categoryId: "k3",
      amount: 200,
    });
    expect(mocked.createCashMovement).not.toHaveBeenCalled();
    expect(mockedCashbox.createCashboxPayment).not.toHaveBeenCalled();
    expect(mockedCashbox.createCashboxWithdrawal).not.toHaveBeenCalled();
    expect(await within(dialogo).findByRole("status")).toHaveTextContent("Entrada registrada.");
  });

  it("sin motivos marcados en el tipo elegido, lo avisa y no deja registrar", async () => {
    mockedCashbox.listCashboxCategories.mockResolvedValue({
      payments: [],
      entries: [ABONO],
      withdrawals: [],
    });
    const { user, dialogo } = await abrirConCatalogo();

    expect(await within(dialogo).findByText(SIN_MOTIVOS)).toBeInTheDocument();
    expect(within(within(dialogo).getByLabelText("Motivo")).queryAllByRole("option")).toEqual([]);
    await user.type(within(dialogo).getByLabelText("Importe"), "100");
    await user.type(within(dialogo).getByLabelText("Código de autorización"), "1234");
    expect(within(dialogo).getByRole("button", { name: "Registrar retiro" })).toBeDisabled();

    // La entrada sí tiene: el aviso se va.
    await user.click(within(dialogo).getByRole("button", { name: "Entrada" }));
    expect(within(dialogo).queryByText(SIN_MOTIVOS)).toBeNull();
    expect(motivos(dialogo)).toEqual(["Abono de un cliente"]);
    expect(within(dialogo).getByRole("button", { name: "Registrar entrada" })).toBeEnabled();
    expect(mocked.createCashMovement).not.toHaveBeenCalled();
  });

  it("un grupo vacío no se pinta: sin categorías de retiro, el retiro solo trae «Tus gastos»", async () => {
    mockedCashbox.listCashboxCategories.mockResolvedValue({
      payments: [HIELO],
      entries: [],
      withdrawals: [],
    });
    const { dialogo } = await abrirConCatalogo();
    await within(dialogo).findByRole("option", { name: "Hielo" });

    expect(grupos(dialogo)).toEqual([["Tus gastos", ["Hielo"]]]);
    expect(within(dialogo).getByRole("button", { name: "Registrar gasto" })).toBeInTheDocument();
    expect(within(dialogo).queryByText(SIN_MOTIVOS)).toBeNull();
  });

  it("un grupo vacío no se pinta: sin gastos, el retiro solo trae «Categorías de retiro» y no la ayuda del gasto", async () => {
    mockedCashbox.listCashboxCategories.mockResolvedValue({
      payments: [],
      entries: [],
      withdrawals: [A_LA_CAJA],
    });
    const { dialogo } = await abrirConCatalogo();
    await within(dialogo).findByRole("option", { name: "A la caja fuerte" });

    expect(grupos(dialogo)).toEqual([["Categorías de retiro", ["A la caja fuerte"]]]);
    expect(
      within(dialogo).getByText("Solo saca efectivo del cajón: no cambia la utilidad."),
    ).toBeInTheDocument();
    expect(
      within(dialogo).queryByText("Queda registrado como gasto: baja la utilidad."),
    ).toBeNull();
  });

  it("en inglés los grupos son «Paid-out categories», «Your expenses» y «Paid-in categories», como «Paid in» y «Paid out»", async () => {
    const i18n = createI18n();
    await i18n.changeLanguage("en");
    const user = montar(<SessionBar session={TURNO} />, CODIGO_CONFIGURADO, CON_GASTOS, i18n);
    await user.click(
      within(screen.getByTestId("session-bar")).getByRole("button", { name: "Cash" }),
    );
    const dialogo = await screen.findByRole("dialog", { name: "Cash paid in and out" });
    await within(dialogo).findByRole("option", { name: "Bolsa al banco" });
    const gruposEn = () =>
      [...within(dialogo).getByLabelText("Reason").querySelectorAll("optgroup")].map(
        (grupo) => grupo.label,
      );

    expect(gruposEn()).toEqual(["Paid-out categories", "Your expenses"]);
    expect(
      within(dialogo).queryByText("It's recorded as an expense: it lowers your profit."),
    ).toBeNull();
    expect(
      within(dialogo).getByText(
        "It only takes cash out of the drawer: your profit doesn't change.",
      ),
    ).toBeInTheDocument();
    await user.selectOptions(within(dialogo).getByLabelText("Reason"), "Hielo");
    expect(
      within(dialogo).getByText("It's recorded as an expense: it lowers your profit."),
    ).toBeInTheDocument();
    expect(within(dialogo).getByRole("button", { name: "Record expense" })).toBeInTheDocument();

    await user.click(within(dialogo).getByRole("button", { name: "Paid in" }));
    expect(gruposEn()).toEqual(["Paid-in categories"]);
  });

  it("si el catálogo no llega, lo dice y no ofrece la lista fija", async () => {
    mockedCashbox.listCashboxCategories.mockRejectedValue({
      statusCode: 500,
      error: "Internal Server Error",
      message: "",
    });
    const { user, dialogo } = await abrirConCatalogo(null);

    expect(
      await within(dialogo).findByText("No pudimos cargar los motivos de la caja."),
    ).toBeInTheDocument();
    expect(within(within(dialogo).getByLabelText("Motivo")).queryAllByRole("option")).toEqual([]);
    await user.type(within(dialogo).getByLabelText("Importe"), "100");
    expect(within(dialogo).getByRole("button", { name: "Registrar retiro" })).toBeDisabled();
    expect(within(dialogo).queryByText(SIN_MOTIVOS)).toBeNull();
  });

  it("un gasto manda POST /expenses/cashbox con su llave y el código, y no crea un movimiento", async () => {
    mockedCashbox.createCashboxPayment.mockResolvedValue(pago());
    const { user, dialogo } = await abrirConCatalogo();
    await within(dialogo).findByRole("option", { name: "Hielo" });

    await user.selectOptions(within(dialogo).getByLabelText("Motivo"), "Hielo");
    await user.type(within(dialogo).getByLabelText("Importe"), "80");
    // Una categoría ya dice de qué se trata: la nota sigue siendo opcional.
    expect(within(dialogo).getByLabelText("Nota (opcional)")).toBeInTheDocument();
    await user.type(within(dialogo).getByLabelText("Código de autorización"), "1234");
    await user.click(within(dialogo).getByRole("button", { name: "Registrar gasto" }));

    await waitFor(() => expect(mockedCashbox.createCashboxPayment).toHaveBeenCalledTimes(1));
    const [cuerpo, llave] = mockedCashbox.createCashboxPayment.mock.calls[0] ?? [];
    expect(cuerpo).toStrictEqual({ categoryId: "k1", amount: 80, code: "1234" });
    expect(llave).toMatch(LLAVE);
    expect(mocked.createCashMovement).not.toHaveBeenCalled();
    expect(mockedCashbox.createCashboxWithdrawal).not.toHaveBeenCalled();
    expect(await within(dialogo).findByRole("status")).toHaveTextContent(
      "Gasto registrado: queda en Gastos.",
    );

    // El siguiente es OTRO pago: con la misma llave el API devolvería el primero.
    await user.selectOptions(within(dialogo).getByLabelText("Motivo"), "Hielo");
    await user.type(within(dialogo).getByLabelText("Importe"), "40");
    await user.type(within(dialogo).getByLabelText("Código de autorización"), "1234");
    await user.click(within(dialogo).getByRole("button", { name: "Registrar gasto" }));
    await waitFor(() => expect(mockedCashbox.createCashboxPayment).toHaveBeenCalledTimes(2));
    expect(mockedCashbox.createCashboxPayment.mock.calls[1]?.[1]).toMatch(LLAVE);
    expect(mockedCashbox.createCashboxPayment.mock.calls[1]?.[1]).not.toBe(llave);
  });

  it("si el cajón no alcanza, el 422 se ve con las palabras del API", async () => {
    mockedCashbox.createCashboxPayment.mockRejectedValue({
      statusCode: 422,
      error: "Unprocessable Entity",
      message: "El efectivo del cajón no puede quedar debajo de cero: hay $840.50.",
    });
    const { user, dialogo } = await abrirConCatalogo(null);
    await within(dialogo).findByRole("option", { name: "Hielo" });

    await user.selectOptions(within(dialogo).getByLabelText("Motivo"), "Hielo");
    await user.type(within(dialogo).getByLabelText("Importe"), "10000");
    await user.click(within(dialogo).getByRole("button", { name: "Registrar gasto" }));

    expect(await within(dialogo).findByRole("alert")).toHaveTextContent(
      "El efectivo del cajón no puede quedar debajo de cero: hay $840.50.",
    );
  });

  it("mientras el gasto está pendiente, el botón no se puede tocar otra vez", async () => {
    mockedCashbox.createCashboxPayment.mockReturnValue(new Promise(() => {}));
    const { user, dialogo } = await abrirConCatalogo(null);
    await within(dialogo).findByRole("option", { name: "Hielo" });

    await user.selectOptions(within(dialogo).getByLabelText("Motivo"), "Hielo");
    await user.type(within(dialogo).getByLabelText("Importe"), "80");
    const boton = within(dialogo).getByRole("button", { name: "Registrar gasto" });
    await user.click(boton);
    await user.click(boton);

    expect(boton).toBeDisabled();
    expect(mockedCashbox.createCashboxPayment).toHaveBeenCalledTimes(1);
  });

  it("la lista pinta «Gasto · Hielo · −$80.00» (nunca «Pago»), y «Anular» solo en los gastos propios", async () => {
    mocked.listCashMovements.mockResolvedValue({
      movements: [movimiento({ id: "m1" })],
      payments: [
        pago(),
        pago({
          id: "p2",
          folio: "GAS-000079",
          amount: "45",
          description: "Garrafón para la cocina",
          category: { id: "k2", name: "Garrafón" },
          createdAt: "2026-11-23T16:00:00.000Z",
          createdBy: { id: "u2", name: "Ana Pérez" },
          cancelable: false,
        }),
      ],
    });
    mockedCashbox.cancelCashboxPayment.mockResolvedValue(
      pago({ status: "canceled", cancelable: false }),
    );
    const { user, dialogo } = await abrirConCatalogo();
    const lista = await within(dialogo).findByRole("list", { name: "Movimientos del turno" });

    // Los pagos y los movimientos, intercalados del más nuevo al más viejo.
    const [propio, retiro, ajeno] = within(lista).getAllByRole("listitem") as HTMLElement[];
    expect(propio).toHaveTextContent("Gasto");
    expect(propio).not.toHaveTextContent("Pago");
    expect(propio).toHaveTextContent("Hielo");
    expect(propio).toHaveTextContent("−$80.00");
    expect(propio).toHaveTextContent("12:30");
    expect(propio).toHaveTextContent("GAS-000080");
    expect(retiro).toHaveTextContent("A la caja fuerte");
    expect(ajeno).toHaveTextContent("Garrafón");
    expect(ajeno).toHaveTextContent("Garrafón para la cocina");
    expect(ajeno).toHaveTextContent("Registró Ana Pérez");
    expect(within(ajeno as HTMLElement).queryByRole("button", { name: "Anular" })).toBeNull();

    await user.click(within(propio as HTMLElement).getByRole("button", { name: "Anular" }));
    const confirmar = within(dialogo).getByRole("alertdialog");
    // Anular devuelve el dinero al esperado: no pide el código.
    expect(within(confirmar).queryByLabelText("Código de autorización")).toBeNull();
    expect(within(dialogo).getByRole("alertdialog", { name: "Anular el gasto de $80.00" })).toBe(
      confirmar,
    );
    await user.type(within(confirmar).getByLabelText("Por qué se anula"), "Se cobró dos veces");
    await user.click(within(confirmar).getByRole("button", { name: "Anular el gasto" }));

    await waitFor(() =>
      expect(mockedCashbox.cancelCashboxPayment).toHaveBeenCalledWith("p1", "Se cobró dos veces"),
    );
    expect(mocked.cancelCashMovement).not.toHaveBeenCalled();
  });

  it("una entrada con categoría dice su nombre en lugar de «Otro»", async () => {
    mocked.listCashMovements.mockResolvedValue({
      movements: [
        movimiento({
          type: "in",
          reason: "other",
          amount: "200",
          category: { id: "k3", name: "Abono de un cliente" },
        }),
      ],
    });
    const user = montar(<SessionBar session={TURNO} />);
    const dialogo = await abrirDialogo(user);
    const lista = await within(dialogo).findByRole("list", { name: "Movimientos del turno" });

    const entrada = within(lista).getByRole("listitem");
    expect(entrada).toHaveTextContent("Abono de un cliente");
    expect(entrada).not.toHaveTextContent("Otro");
  });

  it("un retiro con categoría dice su nombre, no el del motivo fijo que guarda", async () => {
    mocked.listCashMovements.mockResolvedValue({
      movements: [
        movimiento({ reason: "bank_deposit", category: { id: "w2", name: "Bolsa al banco" } }),
      ],
    });
    const user = montar(<SessionBar session={TURNO} />);
    const dialogo = await abrirDialogo(user);
    const lista = await within(dialogo).findByRole("list", { name: "Movimientos del turno" });

    const retiro = within(lista).getByRole("listitem");
    expect(retiro).toHaveTextContent("Retiro");
    expect(retiro).toHaveTextContent("Bolsa al banco");
    expect(retiro).not.toHaveTextContent("Depósito al banco");
  });
});

/**
 * F10-CASHREASON-09 — las entradas ganan el espejo de los traslados: el
 * efectivo que vuelve de la caja fuerte y el que pone el dueño. Son el mismo
 * motivo de la base (`safe`, `owner`) con su nombre por tipo: «De la caja
 * fuerte» en una entrada, «A la caja fuerte» en un retiro.
 */
describe("las entradas espejo de los traslados (F10-CASHREASON-09)", () => {
  it("una entrada de la caja fuerte manda `safe`, sin código, y se lee con su nombre de entrada", async () => {
    mocked.createCashMovement.mockResolvedValue(
      movimiento({ type: "in", reason: "safe", amount: "1000" }),
    );
    const user = montar(<SessionBar session={TURNO} />);
    const dialogo = await abrirDialogo(user);

    await user.click(within(dialogo).getByRole("button", { name: "Entrada" }));
    await user.selectOptions(within(dialogo).getByLabelText("Motivo"), "De la caja fuerte");
    await user.type(within(dialogo).getByLabelText("Importe"), "1000");
    await user.click(within(dialogo).getByRole("button", { name: "Registrar entrada" }));

    await waitFor(() => expect(mocked.createCashMovement).toHaveBeenCalledTimes(1));
    expect(mocked.createCashMovement.mock.calls[0]?.[0]).toStrictEqual({
      type: "in",
      reason: "safe",
      amount: 1000,
    });
  });

  it("al cambiar de tipo, la caja fuerte no pasa al otro lado: solo «Otro» se queda, con su nota", async () => {
    const user = montar(<SessionBar session={TURNO} />, null);
    const dialogo = await abrirDialogo(user);
    const motivo = () => within(dialogo).getByLabelText("Motivo") as HTMLSelectElement;
    const elegido = () => motivo().selectedOptions[0]?.textContent;

    expect(elegido()).toBe("A la caja fuerte");
    await user.click(within(dialogo).getByRole("button", { name: "Entrada" }));
    expect(elegido()).toBe("Fondo para cambio");

    await user.selectOptions(motivo(), "Otro");
    await user.type(within(dialogo).getByLabelText("Nota"), "Cambio del vecino");
    await user.click(within(dialogo).getByRole("button", { name: "Retiro" }));
    expect(elegido()).toBe("Otro");
    expect(within(dialogo).getByLabelText("Nota")).toHaveValue("Cambio del vecino");
  });

  it("en la lista, el mismo motivo dice «De la caja fuerte» en una entrada y «A la caja fuerte» en un retiro", async () => {
    mocked.listCashMovements.mockResolvedValue({
      movements: [
        movimiento({
          id: "m3",
          type: "in",
          reason: "owner",
          createdAt: "2026-11-23T19:00:00.000Z",
        }),
        movimiento({ id: "m2", type: "in", reason: "safe", createdAt: "2026-11-23T18:00:00.000Z" }),
        movimiento({ id: "m1", type: "out", reason: "safe" }),
      ],
    });
    const user = montar(<SessionBar session={TURNO} />);
    const dialogo = await abrirDialogo(user);
    const lista = await within(dialogo).findByRole("list", { name: "Movimientos del turno" });

    const [aportacion, deLaCaja, aLaCaja] = within(lista).getAllByRole("listitem");
    expect(aportacion).toHaveTextContent("Aportación del dueño");
    expect(deLaCaja).toHaveTextContent("De la caja fuerte");
    expect(aLaCaja).toHaveTextContent("A la caja fuerte");
  });
});

/**
 * F10-RESTO-CUENTAS — el diálogo de efectivo es un formulario (importe, motivo,
 * nota, código): un clic fuera o un Escape no lo cierran, solo la X o su botón
 * «Cerrar» (Carlos, 2026-12-01).
 */
describe("el diálogo de efectivo solo se cierra con la X o «Cerrar» (F10-RESTO-CUENTAS)", () => {
  it("ni el clic fuera ni Escape lo cierran", async () => {
    const user = montar(<SessionBar session={TURNO} />);
    const dialogo = await abrirDialogo(user);
    await within(dialogo).findByText("Todavía no hay entradas ni retiros en este turno.");
    await user.type(within(dialogo).getByLabelText("Importe"), "150");

    await user.click(screen.getByTestId("dialog-backdrop"));
    await user.keyboard("{Escape}");

    const sigue = screen.getByRole("dialog", { name: "Entradas y retiros de efectivo" });
    // Lo tecleado sigue ahí (con el formato que le da el campo al salir de él):
    // el diálogo no se cerró ni se volvió a abrir.
    expect(within(sigue).getByLabelText("Importe")).toHaveValue("150.00");
  });
});
