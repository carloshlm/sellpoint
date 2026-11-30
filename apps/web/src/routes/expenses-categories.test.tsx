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
  createdAt: "2026-09-10T18:00:00.000Z",
  updatedAt: "2026-09-10T18:00:00.000Z",
  ...over,
});

async function renderCategorias(permissions: string[]) {
  useAuthStore.getState().setAuth("jwt-demo", demoUser(permissions));
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/expenses/categories"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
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
