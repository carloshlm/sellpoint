import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as categoriesApi from "@/lib/expenses/categories-api";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { expectRowActionsColumn } from "@/test/row-actions";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";

/**
 * F9-EXP-03 — las categorías de gasto: listado con estado, alta inline en
 * tarjeta solo con `expenses:manage`, desactivar sin borrar, y el 409 de «en
 * uso» a la vista.
 */
vi.mock("@/lib/expenses/categories-api", () => ({
  listExpenseCategories: vi.fn(),
  listExpenseCategoryRoles: vi.fn(),
  createExpenseCategory: vi.fn(),
  updateExpenseCategory: vi.fn(),
  removeExpenseCategory: vi.fn(),
}));
const mocked = vi.mocked(categoriesApi);

const demoUser = (permissions: string[]): AuthUser =>
  buildAuthUser({ permissions, subscription: { ...SUBSCRIPTION_PLUS, modules: ["expenses"] } });

const categoria = (
  over: Partial<categoriesApi.ExpenseCategory> = {},
): categoriesApi.ExpenseCategory => ({
  id: "c1",
  code: "rent",
  name: "Renta",
  isActive: true,
  sortOrder: 0,
  kind: "expense",
  cashboxEnabled: false,
  cashboxAllRoles: true,
  cashboxRoles: [],
  createdAt: "2026-09-10T18:00:00.000Z",
  updatedAt: "2026-09-10T18:00:00.000Z",
  ...over,
});

/** F10-CASHCAT bloque 2 — los roles del negocio, por nombre, como los manda el API. */
const ROLES: categoriesApi.CashboxRole[] = [
  { id: "rol-admin", name: "Administrador" },
  { id: "rol-cajero", name: "Cajero" },
  { id: "rol-encargado", name: "Encargado" },
];

async function renderCategorias(permissions: string[], i18n = createI18n()) {
  useAuthStore.getState().setAuth("jwt-demo", demoUser(permissions));
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/expenses/categories"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

/**
 * Las de entrada del negocio demo: el dueño ya dio de alta «Préstamo» y le
 * quitó «Desde la caja» al «Fondo para cambio» sembrado.
 */
const ENTRADAS = [
  categoria({
    id: "e1",
    code: "prestamo",
    name: "Préstamo",
    kind: "cash_in",
    cashboxEnabled: true,
  }),
  categoria({
    id: "e2",
    code: "cash_in_change_fund",
    name: "Fondo para cambio",
    kind: "cash_in",
    cashboxEnabled: false,
  }),
];

/** F10-CASHCAT — las de retiro: dos sembradas, una apagada para la caja. */
const RETIROS = [
  categoria({
    id: "r1",
    code: "cash_out_safe",
    name: "A la caja fuerte",
    kind: "cash_out",
    cashboxEnabled: true,
  }),
  categoria({
    id: "r2",
    code: "cash_out_owner",
    name: "Retiro del dueño",
    kind: "cash_out",
    cashboxEnabled: false,
  }),
];

beforeEach(() => {
  // Como el API: sin `kind`, las de gasto; con `cash_in` o `cash_out`, las de esa clase.
  mocked.listExpenseCategories.mockImplementation(async (params = {}) => {
    const rows =
      params.kind === "cash_in"
        ? ENTRADAS
        : params.kind === "cash_out"
          ? RETIROS
          : [
              categoria(),
              categoria({ id: "c2", code: "water", name: "Agua", sortOrder: 20, isActive: false }),
            ];
    return { rows, total: rows.length, page: 1, pageSize: 100 };
  });
  mocked.createExpenseCategory.mockResolvedValue(
    categoria({ id: "c3", code: "mensajeria", name: "Mensajería" }),
  );
  mocked.updateExpenseCategory.mockResolvedValue(categoria({ isActive: false }));
  mocked.removeExpenseCategory.mockResolvedValue(undefined);
  mocked.listExpenseCategoryRoles.mockResolvedValue(ROLES);
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
  vi.clearAllMocks();
});

describe("Categorías de gasto (F9-EXP-03)", () => {
  /**
   * Carlos (2026-11-01): en Categorías el menú encendía «Gastos» Y
   * «Categorías». `/expenses` es prefijo de `/expenses/categories`; gana el
   * enlace más específico y se enciende uno solo.
   */
  it("el menú enciende solo «Categorías», no también «Gastos»", async () => {
    await renderCategorias(["expenses:read", "expenses:manage"]);
    await screen.findAllByTestId(/^expense-category-/);

    expect(screen.getByRole("link", { name: "Categorías" })).toHaveClass("active");
    expect(screen.getByRole("link", { name: "Gastos" })).not.toHaveClass("active");
  });

  it("lista las categorías con su estado, en el orden del API", async () => {
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const filas = await screen.findAllByTestId(/^expense-category-/);
    expect(filas.map((f) => f.getAttribute("data-testid"))).toEqual([
      "expense-category-c1",
      "expense-category-c2",
    ]);
    expect(within(filas[0] as HTMLElement).getByText("Activa")).toBeInTheDocument();
    expect(within(filas[1] as HTMLElement).getByText("Inactiva")).toBeInTheDocument();
  });

  // Carlos (2026-11-01): la columna de acciones lleva su título, como las demás.
  it("la última columna se titula «Acciones» y sus botones van en una línea", async () => {
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const fila = await screen.findByTestId("expense-category-c1");

    expectRowActionsColumn(within(fila).getByRole("button", { name: "Editar" }));
  });

  it("sin expenses:manage se lee pero no hay alta ni acciones", async () => {
    await renderCategorias(["expenses:read"]);
    await screen.findByTestId("expense-category-c1");
    expect(screen.queryByRole("button", { name: "Nueva categoría" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Desactivar" })).not.toBeInTheDocument();
  });

  it("crear abre el formulario en una tarjeta y manda el nombre, la clase y la marca", async () => {
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Nueva categoría" }));
    const campo = screen.getByLabelText("Nombre");
    expect(campo.closest('[data-slot="card"]')).not.toBeNull();
    await user.type(campo, "Mensajería");
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(mocked.createExpenseCategory).toHaveBeenCalledWith({
        name: "Mensajería",
        kind: "expense",
        cashboxEnabled: false,
      }),
    );
  });

  it("desactivar manda isActive:false y no borra nada", async () => {
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    const fila = await screen.findByTestId("expense-category-c1");
    await user.click(within(fila).getByRole("button", { name: "Desactivar" }));
    await waitFor(() =>
      expect(mocked.updateExpenseCategory).toHaveBeenCalledWith("c1", { isActive: false }),
    );
    expect(mocked.removeExpenseCategory).not.toHaveBeenCalled();
  });

  it("borrar pide confirmación, llama al API y el éxito se VE en verde", async () => {
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    const fila = await screen.findByTestId("expense-category-c1");
    await user.click(within(fila).getByRole("button", { name: "Eliminar" }));
    expect(mocked.removeExpenseCategory).not.toHaveBeenCalled();
    const dialogo = screen.getByRole("alertdialog", { name: /Eliminar «Renta»/ });
    await user.click(within(dialogo).getByRole("button", { name: "Eliminar categoría" }));
    await waitFor(() => expect(mocked.removeExpenseCategory).toHaveBeenCalledWith("c1"));
    // Carlos, 2026-09-12: verde y con el foco.
    const aviso = await screen.findByTestId("category-deleted");
    expect(aviso).toHaveTextContent("Se eliminó la categoría «Renta».");
    expect(aviso).toHaveFocus();
  });

  it("el 409 de «en uso» al borrar se muestra sin romper la tabla", async () => {
    mocked.removeExpenseCategory.mockRejectedValue({
      statusCode: 409,
      message: "Esta categoría ya tiene gastos registrados y no se puede borrar.",
      error: "Conflict",
    });
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    const fila = await screen.findByTestId("expense-category-c1");
    await user.click(within(fila).getByRole("button", { name: "Eliminar" }));
    const dialogo = screen.getByRole("alertdialog", { name: /Eliminar «Renta»/ });
    await user.click(within(dialogo).getByRole("button", { name: "Eliminar categoría" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("no se puede borrar");
    expect(screen.getByTestId("expense-category-c1")).toBeInTheDocument();
  });
});

/**
 * F10-CASHREASON-02 — un solo catálogo por clases. Las de gasto ganan «Se
 * puede pagar desde la caja» (el dueño decide qué paga el cajero con el
 * efectivo de su turno) y las de entrada son los motivos con que el cajero
 * registra el efectivo que entra sin una venta, con sugerencias de nombre.
 */
describe("Categorías: de gastos y de entradas de efectivo (F10-CASHREASON-02)", () => {
  /** Cambia de pestaña y espera las filas de esa clase. */
  async function abrirEntradas(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole("tab", { name: "De entradas de efectivo" }));
    await screen.findByTestId("expense-category-e1");
  }

  it("abre en «De gastos» y la otra pestaña pide y muestra solo las de entrada", async () => {
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    await screen.findByTestId("expense-category-c1");

    expect(screen.getByRole("heading", { name: "Categorías", level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "De gastos" })).toHaveAttribute("aria-selected", "true");
    expect(mocked.listExpenseCategories).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "expense" }),
    );

    await abrirEntradas(user);
    expect(screen.getByRole("tab", { name: "De entradas de efectivo" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(mocked.listExpenseCategories).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "cash_in" }),
    );
    expect(screen.queryByTestId("expense-category-c1")).not.toBeInTheDocument();
    expect(
      screen.getByText(/Los motivos con que tu cajero registra el efectivo/),
    ).toBeInTheDocument();
  });

  it("una entrada se da de alta desde una sugerencia, sin las que ya existen", async () => {
    mocked.createExpenseCategory.mockResolvedValue(
      categoria({ id: "e2", name: "Abono de un cliente", kind: "cash_in", cashboxEnabled: true }),
    );
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    await abrirEntradas(user);

    await user.click(screen.getByRole("button", { name: "Nueva categoría" }));
    const sugerencias = screen.getByRole("group", { name: "Sugerencias" });
    expect(
      within(sugerencias)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Abono de un cliente", "Devolución de un proveedor", "Venta de reciclables"]);

    await user.click(within(sugerencias).getByRole("button", { name: "Abono de un cliente" }));
    expect(screen.getByLabelText("Nombre")).toHaveValue("Abono de un cliente");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(mocked.createExpenseCategory).toHaveBeenCalledTimes(1));
    // F10-CASHCAT: la marca viaja, y en una de entrada nace puesta.
    expect(mocked.createExpenseCategory.mock.calls[0]?.[0]).toStrictEqual({
      name: "Abono de un cliente",
      kind: "cash_in",
      cashboxEnabled: true,
    });
  });

  it("marcar «Se puede pagar desde la caja» en una de gasto manda solo la marca", async () => {
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    const fila = await screen.findByTestId("expense-category-c1");
    expect(screen.getByRole("columnheader", { name: "Desde la caja" })).toBeInTheDocument();
    expect(within(fila).getByTestId("category-cashbox")).toHaveTextContent("No");

    await user.click(within(fila).getByRole("button", { name: "Editar" }));
    expect(
      screen.getByText(
        "El cajero podrá pagarla con efectivo de su turno. Queda registrada como gasto.",
      ),
    ).toBeInTheDocument();
    const casilla = screen.getByRole("checkbox", { name: "Se puede pagar desde la caja" });
    expect(casilla).not.toBeChecked();
    await user.click(casilla);
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(mocked.updateExpenseCategory).toHaveBeenCalledWith("c1", { cashboxEnabled: true }),
    );
  });

  it("sin expenses:manage las de entrada se leen pero no se editan", async () => {
    await renderCategorias(["expenses:read"]);
    const user = userEvent.setup();
    await abrirEntradas(user);

    expect(screen.queryByRole("button", { name: "Nueva categoría" })).not.toBeInTheDocument();
    expect(
      within(screen.getByTestId("expense-category-e1")).queryByRole("button", { name: "Editar" }),
    ).not.toBeInTheDocument();
  });

  it("borrar una de entrada en uso muestra el 409 con su mensaje", async () => {
    mocked.removeExpenseCategory.mockRejectedValue({
      statusCode: 409,
      message: "Esta categoría ya tiene entradas de efectivo registradas y no se puede borrar.",
      error: "Conflict",
    });
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    await abrirEntradas(user);

    await user.click(
      within(screen.getByTestId("expense-category-e1")).getByRole("button", { name: "Eliminar" }),
    );
    const dialogo = screen.getByRole("alertdialog", { name: /Eliminar «Préstamo»/ });
    expect(dialogo).toHaveTextContent("Si ya se registraron entradas de efectivo con ella");
    await user.click(within(dialogo).getByRole("button", { name: "Eliminar categoría" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Esta categoría ya tiene entradas de efectivo registradas y no se puede borrar.",
    );
    expect(screen.getByTestId("expense-category-e1")).toBeInTheDocument();
  });
});

/**
 * F10-CASHCAT — Carlos (2026-11-29): «la categoría de "De entradas de
 * efectivo" también tienes que ponerle esa opción Desde la caja» y «Tienes que
 * poder configurar que items del catálogo de Entrada y Retiro de efectivo
 * pueden ver los usuario de caja». Tres pestañas, y «Desde la caja» en las
 * tres: es lo que decide qué ve el cajero.
 */
describe("Categorías: tres clases con «Desde la caja» (F10-CASHCAT)", () => {
  const TEXTO_ENTRADAS =
    "Los motivos con que tu cajero registra el efectivo que entra a su cajón sin una venta, por ejemplo «Abono de un cliente». Tu cajero solo ve los que tienen «Desde la caja». Una entrada sube el efectivo esperado del turno y no cuenta en la utilidad.";
  const TEXTO_RETIROS =
    "Los motivos con que tu cajero saca efectivo de su cajón sin que sea un gasto: lo lleva a la caja fuerte o al banco, o se lo lleva el dueño. Tu cajero solo ve los que tienen «Desde la caja». Un retiro baja el efectivo esperado del turno y no cuenta en la utilidad. Los pagos desde la caja, como la nómina, se marcan en «De gastos».";

  /** Abre una pestaña y espera una fila suya. */
  async function abrir(user: ReturnType<typeof userEvent.setup>, pestaña: string, fila: string) {
    await user.click(await screen.findByRole("tab", { name: pestaña }));
    return screen.findByTestId(fila);
  }

  it("hay tres pestañas en orden y la de retiros pide y muestra solo las de retiro, con su texto", async () => {
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    await screen.findByTestId("expense-category-c1");

    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "De gastos",
      "De entradas de efectivo",
      "De retiros de efectivo",
    ]);

    await abrir(user, "De retiros de efectivo", "expense-category-r1");
    expect(screen.getByRole("tab", { name: "De retiros de efectivo" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(mocked.listExpenseCategories).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "cash_out" }),
    );
    expect(
      screen.getAllByTestId(/^expense-category-/).map((f) => f.getAttribute("data-testid")),
    ).toEqual(["expense-category-r1", "expense-category-r2"]);
    expect(screen.getByText(TEXTO_RETIROS)).toBeInTheDocument();

    await abrir(user, "De entradas de efectivo", "expense-category-e1");
    expect(screen.getByText(TEXTO_ENTRADAS)).toBeInTheDocument();
  });

  it("«Desde la caja» es columna en las tres pestañas, con «Sí» o «No» por fila", async () => {
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    const marca = (fila: string) =>
      within(screen.getByTestId(fila)).getByTestId("category-cashbox");

    await screen.findByTestId("expense-category-c1");
    expect(screen.getByRole("columnheader", { name: "Desde la caja" })).toBeInTheDocument();
    expect(marca("expense-category-c1")).toHaveTextContent("No");

    await abrir(user, "De entradas de efectivo", "expense-category-e1");
    expect(screen.getByRole("columnheader", { name: "Desde la caja" })).toBeInTheDocument();
    expect(marca("expense-category-e1")).toHaveTextContent("Sí");
    expect(marca("expense-category-e2")).toHaveTextContent("No");

    await abrir(user, "De retiros de efectivo", "expense-category-r1");
    expect(screen.getByRole("columnheader", { name: "Desde la caja" })).toBeInTheDocument();
    expect(marca("expense-category-r1")).toHaveTextContent("Sí");
    expect(marca("expense-category-r2")).toHaveTextContent("No");
  });

  it("al crear una de entrada, «Se puede usar desde la caja» nace marcada, con su ayuda, y desmarcada viaja así", async () => {
    mocked.createExpenseCategory.mockResolvedValue(
      categoria({ id: "e3", name: "Préstamo de socio", kind: "cash_in", cashboxEnabled: false }),
    );
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    await abrir(user, "De entradas de efectivo", "expense-category-e1");

    await user.click(screen.getByRole("button", { name: "Nueva categoría" }));
    const casilla = screen.getByRole("checkbox", { name: "Se puede usar desde la caja" });
    expect(casilla).toBeChecked();
    expect(screen.getByText("Tu cajero solo ve las que tienen esta marca.")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Se puede pagar desde la caja" })).toBeNull();

    await user.type(screen.getByLabelText("Nombre"), "Préstamo de socio");
    await user.click(casilla);
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(mocked.createExpenseCategory).toHaveBeenCalledTimes(1));
    expect(mocked.createExpenseCategory.mock.calls[0]?.[0]).toStrictEqual({
      name: "Préstamo de socio",
      kind: "cash_in",
      cashboxEnabled: false,
    });
  });

  it("al crear una de retiro no hay sugerencias, la casilla nace marcada y viaja con su clase", async () => {
    mocked.createExpenseCategory.mockResolvedValue(
      categoria({ id: "r3", name: "Bolsa al banco", kind: "cash_out", cashboxEnabled: true }),
    );
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    await abrir(user, "De retiros de efectivo", "expense-category-r1");

    await user.click(screen.getByRole("button", { name: "Nueva categoría" }));
    expect(screen.queryByRole("group", { name: "Sugerencias" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Se puede usar desde la caja" })).toBeChecked();
    expect(screen.getByText("Tu cajero solo ve las que tienen esta marca.")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Nombre"), "Bolsa al banco");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(mocked.createExpenseCategory).toHaveBeenCalledTimes(1));
    expect(mocked.createExpenseCategory.mock.calls[0]?.[0]).toStrictEqual({
      name: "Bolsa al banco",
      kind: "cash_out",
      cashboxEnabled: true,
    });
  });

  it("quitar «Desde la caja» a una de entrada manda solo la marca", async () => {
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    const fila = await abrir(user, "De entradas de efectivo", "expense-category-e1");

    await user.click(within(fila).getByRole("button", { name: "Editar" }));
    const casilla = screen.getByRole("checkbox", { name: "Se puede usar desde la caja" });
    expect(casilla).toBeChecked();
    await user.click(casilla);
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(mocked.updateExpenseCategory).toHaveBeenCalledWith("e1", { cashboxEnabled: false }),
    );
  });

  it("poner «Desde la caja» a una de retiro manda solo la marca", async () => {
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    await abrir(user, "De retiros de efectivo", "expense-category-r1");

    await user.click(
      within(screen.getByTestId("expense-category-r2")).getByRole("button", { name: "Editar" }),
    );
    const casilla = screen.getByRole("checkbox", { name: "Se puede usar desde la caja" });
    expect(casilla).not.toBeChecked();
    await user.click(casilla);
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(mocked.updateExpenseCategory).toHaveBeenCalledWith("r2", { cashboxEnabled: true }),
    );
  });

  it("borrar una de retiro avisa que una con retiros registrados no se borra", async () => {
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    const fila = await abrir(user, "De retiros de efectivo", "expense-category-r1");

    await user.click(within(fila).getByRole("button", { name: "Eliminar" }));
    const dialogo = screen.getByRole("alertdialog", { name: /Eliminar «A la caja fuerte»/ });
    expect(dialogo).toHaveTextContent(
      "La categoría se borra y no se puede recuperar. Si ya se registraron retiros de efectivo con ella no podrá borrarse: en ese caso desactívala.",
    );
    await user.click(within(dialogo).getByRole("button", { name: "Eliminar categoría" }));
    await waitFor(() => expect(mocked.removeExpenseCategory).toHaveBeenCalledWith("r1"));
  });

  it("sin categorías de retiro, lo dice con sus palabras", async () => {
    mocked.listExpenseCategories.mockImplementation(async (params = {}) => {
      const rows = params.kind === "cash_out" ? [] : [categoria()];
      return { rows, total: rows.length, page: 1, pageSize: 100 };
    });
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    await screen.findByTestId("expense-category-c1");

    await user.click(screen.getByRole("tab", { name: "De retiros de efectivo" }));
    expect(
      await screen.findByText(
        "Todavía no tienes categorías de retiro. Da de alta las que uses: tu cajero las elige al registrar un retiro de efectivo.",
      ),
    ).toBeInTheDocument();
  });
});

/**
 * F10-CASHCAT bloque 2 — Carlos (2026-11-30): «Que el Retiro o Entrada de
 * Efectivo sea dinámico por rol (En cada motivo eliges qué roles lo ven, por
 * ejemplo «Retiro del dueño» solo para Administrador y «Fondo para cambio»
 * para Administrador y Cajero)». Con «Desde la caja», el formulario dice quién
 * lo ve en la caja; la tabla lo muestra en «Quién lo ve».
 */
describe("Categorías: quién ve cada motivo en la caja (F10-CASHCAT bloque 2)", () => {
  const AYUDA_ROLES = "Solo los usuarios con alguno de estos roles lo ven en la caja.";
  const SIN_ROLES = "Elige al menos un rol.";

  /** Las de retiro de esta prueba, en lugar de las de siempre. */
  function conRetiros(rows: categoriesApi.ExpenseCategory[]) {
    const deSiempre = mocked.listExpenseCategories.getMockImplementation();
    mocked.listExpenseCategories.mockImplementation(async (params = {}) => {
      if (params.kind === "cash_out") return { rows, total: rows.length, page: 1, pageSize: 100 };
      if (deSiempre === undefined) throw new Error("el beforeEach no definió las de siempre");
      return deSiempre(params);
    });
  }

  /** «Retiro del dueño» solo para Administrador (el ejemplo de Carlos). */
  const DEL_DUEÑO = categoria({
    id: "r2",
    code: "cash_out_owner",
    name: "Retiro del dueño",
    kind: "cash_out",
    cashboxEnabled: true,
    cashboxAllRoles: false,
    cashboxRoles: [{ id: "rol-admin", name: "Administrador" }],
  });

  /** Abre una pestaña y espera una fila suya. */
  async function abrir(user: ReturnType<typeof userEvent.setup>, pestaña: string, fila: string) {
    await user.click(await screen.findByRole("tab", { name: pestaña }));
    return screen.findByTestId(fila);
  }

  /** Abre la edición de una fila. */
  async function editar(user: ReturnType<typeof userEvent.setup>, fila: string) {
    await user.click(within(screen.getByTestId(fila)).getByRole("button", { name: "Editar" }));
  }

  it("«Quién lo ve» es columna en las tres pestañas: todos, los nombres, «Ningún rol» o «—»", async () => {
    conRetiros([
      categoria({ id: "r1", name: "A la caja fuerte", kind: "cash_out", cashboxEnabled: true }),
      DEL_DUEÑO,
      categoria({
        id: "r3",
        name: "Depósito al banco",
        kind: "cash_out",
        cashboxEnabled: true,
        cashboxAllRoles: false,
        cashboxRoles: [
          { id: "rol-admin", name: "Administrador" },
          { id: "rol-encargado", name: "Encargado" },
        ],
      }),
      // Restringida y sin roles: le borraron su único rol.
      categoria({
        id: "r4",
        name: "Bolsa vieja",
        kind: "cash_out",
        cashboxEnabled: true,
        cashboxAllRoles: false,
        cashboxRoles: [],
      }),
      // Sin «Desde la caja», lo elegido no importa: no se ve en la caja.
      categoria({
        id: "r5",
        name: "Préstamo al socio",
        kind: "cash_out",
        cashboxEnabled: false,
        cashboxAllRoles: false,
        cashboxRoles: [{ id: "rol-admin", name: "Administrador" }],
      }),
    ]);
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    const quien = (fila: string) =>
      within(screen.getByTestId(fila)).getByTestId("category-cashbox-roles");

    await screen.findByTestId("expense-category-c1");
    expect(screen.getByRole("columnheader", { name: "Quién lo ve" })).toBeInTheDocument();
    expect(quien("expense-category-c1")).toHaveTextContent(/^—$/);

    await abrir(user, "De entradas de efectivo", "expense-category-e1");
    expect(screen.getByRole("columnheader", { name: "Quién lo ve" })).toBeInTheDocument();
    expect(quien("expense-category-e1")).toHaveTextContent(/^Todos los roles$/);

    await abrir(user, "De retiros de efectivo", "expense-category-r1");
    expect(screen.getByRole("columnheader", { name: "Quién lo ve" })).toBeInTheDocument();
    expect(quien("expense-category-r1")).toHaveTextContent(/^Todos los roles$/);
    expect(quien("expense-category-r2")).toHaveTextContent(/^Administrador$/);
    expect(quien("expense-category-r3")).toHaveTextContent(/^Administrador, Encargado$/);
    expect(quien("expense-category-r4")).toHaveTextContent(/^Ningún rol$/);
    expect(quien("expense-category-r5")).toHaveTextContent(/^—$/);
  });

  it("el grupo «Quién lo ve en la caja» sale con «Desde la caja» marcada, en las tres pestañas, con «Todos los roles» por omisión", async () => {
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    const grupo = () => screen.queryByRole("group", { name: "Quién lo ve en la caja" });
    await screen.findByTestId("expense-category-c1");

    // De gastos: nace sin «Desde la caja», así que sin el grupo.
    await user.click(screen.getByRole("button", { name: "Nueva categoría" }));
    expect(grupo()).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: "Se puede pagar desde la caja" }));
    expect(grupo()).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Todos los roles" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Solo estos roles" })).not.toBeChecked();
    expect(screen.queryByRole("checkbox", { name: "Administrador" })).toBeNull();
    expect(screen.queryByText(AYUDA_ROLES)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Cancelar" }));

    // De entradas: nace marcada; al desmarcarla, el grupo se va.
    await abrir(user, "De entradas de efectivo", "expense-category-e1");
    await user.click(screen.getByRole("button", { name: "Nueva categoría" }));
    expect(grupo()).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Todos los roles" })).toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: "Se puede usar desde la caja" }));
    expect(grupo()).toBeNull();
    await user.click(screen.getByRole("button", { name: "Cancelar" }));

    // De retiros: también.
    await abrir(user, "De retiros de efectivo", "expense-category-r1");
    await user.click(screen.getByRole("button", { name: "Nueva categoría" }));
    expect(grupo()).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Todos los roles" })).toBeChecked();
  });

  it("crear con «Solo estos roles» manda cashboxAllRoles: false con los roles elegidos", async () => {
    mocked.createExpenseCategory.mockResolvedValue(
      categoria({ id: "r9", name: "Retiro del socio", kind: "cash_out", cashboxEnabled: true }),
    );
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    await abrir(user, "De retiros de efectivo", "expense-category-r1");

    await user.click(screen.getByRole("button", { name: "Nueva categoría" }));
    await user.type(screen.getByLabelText("Nombre"), "Retiro del socio");
    await user.click(screen.getByRole("radio", { name: "Solo estos roles" }));
    // Una casilla por rol del negocio, en el orden del API, con su ayuda.
    const grupo = screen.getByRole("group", { name: "Quién lo ve en la caja" });
    await within(grupo).findByRole("checkbox", { name: "Administrador" });
    expect(within(grupo).getAllByRole("checkbox")).toHaveLength(3);
    for (const rol of ["Administrador", "Cajero", "Encargado"]) {
      expect(within(grupo).getByRole("checkbox", { name: rol })).not.toBeChecked();
    }
    expect(within(grupo).getByText(AYUDA_ROLES)).toBeInTheDocument();
    expect(mocked.listExpenseCategoryRoles).toHaveBeenCalled();

    await user.click(within(grupo).getByRole("checkbox", { name: "Administrador" }));
    await user.click(within(grupo).getByRole("checkbox", { name: "Encargado" }));
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(mocked.createExpenseCategory).toHaveBeenCalledTimes(1));
    expect(mocked.createExpenseCategory.mock.calls[0]?.[0]).toStrictEqual({
      name: "Retiro del socio",
      kind: "cash_out",
      cashboxEnabled: true,
      cashboxAllRoles: false,
      cashboxRoleIds: ["rol-admin", "rol-encargado"],
    });
  });

  it("«Solo estos roles» sin ninguno no deja guardar y lo dice; con uno, manda la lista", async () => {
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    await abrir(user, "De retiros de efectivo", "expense-category-r1");

    await editar(user, "expense-category-r1");
    expect(screen.getByRole("radio", { name: "Todos los roles" })).toBeChecked();
    await user.click(screen.getByRole("radio", { name: "Solo estos roles" }));
    await screen.findByRole("checkbox", { name: "Cajero" });

    expect(screen.getByText(SIN_ROLES)).toBeInTheDocument();
    const guardar = screen.getByRole("button", { name: "Guardar" });
    expect(guardar).toBeDisabled();
    await user.click(guardar);
    expect(mocked.updateExpenseCategory).not.toHaveBeenCalled();

    await user.click(screen.getByRole("checkbox", { name: "Cajero" }));
    expect(screen.queryByText(SIN_ROLES)).toBeNull();
    expect(guardar).toBeEnabled();
    await user.click(guardar);

    await waitFor(() => expect(mocked.updateExpenseCategory).toHaveBeenCalledTimes(1));
    expect(mocked.updateExpenseCategory.mock.calls[0]).toStrictEqual([
      "r1",
      { cashboxAllRoles: false, cashboxRoleIds: ["rol-cajero"] },
    ]);
  });

  it("una restringida abre con sus roles marcados, y volver a «Todos los roles» manda cashboxAllRoles: true sin roles", async () => {
    conRetiros([DEL_DUEÑO]);
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    await abrir(user, "De retiros de efectivo", "expense-category-r2");

    await editar(user, "expense-category-r2");
    expect(screen.getByRole("radio", { name: "Solo estos roles" })).toBeChecked();
    expect(await screen.findByRole("checkbox", { name: "Administrador" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Cajero" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Encargado" })).not.toBeChecked();

    await user.click(screen.getByRole("radio", { name: "Todos los roles" }));
    expect(screen.queryByRole("checkbox", { name: "Administrador" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(mocked.updateExpenseCategory).toHaveBeenCalledTimes(1));
    expect(mocked.updateExpenseCategory.mock.calls[0]).toStrictEqual([
      "r2",
      { cashboxAllRoles: true },
    ]);
  });

  it("en una restringida, cambiar solo el nombre manda solo el nombre: los roles no viajan", async () => {
    conRetiros([DEL_DUEÑO]);
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    await abrir(user, "De retiros de efectivo", "expense-category-r2");

    await editar(user, "expense-category-r2");
    const nombre = screen.getByLabelText("Nombre");
    await user.clear(nombre);
    await user.type(nombre, "Retiro de la dueña");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(mocked.updateExpenseCategory).toHaveBeenCalledTimes(1));
    expect(mocked.updateExpenseCategory.mock.calls[0]).toStrictEqual([
      "r2",
      { name: "Retiro de la dueña" },
    ]);
  });

  it("al quitar «Desde la caja», el grupo se esconde y lo elegido se conserva en el servidor", async () => {
    conRetiros([DEL_DUEÑO]);
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    await abrir(user, "De retiros de efectivo", "expense-category-r2");

    await editar(user, "expense-category-r2");
    await user.click(screen.getByRole("radio", { name: "Todos los roles" }));
    await user.click(screen.getByRole("checkbox", { name: "Se puede usar desde la caja" }));
    expect(screen.queryByRole("group", { name: "Quién lo ve en la caja" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(mocked.updateExpenseCategory).toHaveBeenCalledTimes(1));
    // Solo la marca: los roles del servidor quedan tal cual.
    expect(mocked.updateExpenseCategory.mock.calls[0]).toStrictEqual([
      "r2",
      { cashboxEnabled: false },
    ]);
  });

  it("si los roles no llegan, lo dice y no deja guardar «Solo estos roles»", async () => {
    // Un 4xx: el cliente no lo reintenta, así que el aviso sale sin esperar
    // el segundo intento que sí tendría un 500 (un segundo después).
    mocked.listExpenseCategoryRoles.mockRejectedValue({
      statusCode: 403,
      error: "Forbidden",
      message: "No tienes permiso para esta acción.",
    });
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    await abrir(user, "De retiros de efectivo", "expense-category-r1");

    await editar(user, "expense-category-r1");
    await user.click(screen.getByRole("radio", { name: "Solo estos roles" }));

    expect(await screen.findByText("No pudimos cargar los roles.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
  });

  it("en inglés, la columna y el grupo tienen su texto", async () => {
    const i18n = createI18n();
    await i18n.changeLanguage("en");
    conRetiros([DEL_DUEÑO]);
    await renderCategorias(["expenses:read", "expenses:manage"], i18n);
    const user = userEvent.setup();
    await abrir(user, "For cash paid out", "expense-category-r2");

    expect(screen.getByRole("columnheader", { name: "Who sees it" })).toBeInTheDocument();
    expect(
      within(screen.getByTestId("expense-category-r2")).getByTestId("category-cashbox-roles"),
    ).toHaveTextContent(/^Administrador$/);
    await user.click(
      within(screen.getByTestId("expense-category-r2")).getByRole("button", { name: "Edit" }),
    );
    expect(screen.getByRole("group", { name: "Who sees it at the drawer" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "All roles" })).not.toBeChecked();
    expect(screen.getByRole("radio", { name: "Only these roles" })).toBeChecked();
    expect(
      screen.getByText("Only users with at least one of these roles see it at the drawer."),
    ).toBeInTheDocument();
  });
});
