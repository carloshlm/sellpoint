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

/** Las de entrada del negocio demo: el dueño ya dio de alta «Préstamo». */
const ENTRADAS = [
  categoria({
    id: "e1",
    code: "prestamo",
    name: "Préstamo",
    kind: "cash_in",
    cashboxEnabled: true,
  }),
];

beforeEach(() => {
  // Como el API: sin `kind`, las de gasto; con `cash_in`, las de entrada.
  mocked.listExpenseCategories.mockImplementation(async (params = {}) => {
    const rows =
      params.kind === "cash_in"
        ? ENTRADAS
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
 * F10-CASHREASON-02 — un solo catálogo con dos clases. Las de gasto ganan «Se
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
    // Sin la marca: el API deja siempre de la caja a una de entrada.
    expect(mocked.createExpenseCategory.mock.calls[0]?.[0]).toStrictEqual({
      name: "Abono de un cliente",
      kind: "cash_in",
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

  it("una de entrada no tiene la casilla ni la columna de la caja", async () => {
    await renderCategorias(["expenses:read", "expenses:manage"]);
    const user = userEvent.setup();
    await abrirEntradas(user);

    expect(screen.queryByRole("columnheader", { name: "Desde la caja" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Nueva categoría" }));
    expect(
      screen.queryByRole("checkbox", { name: "Se puede pagar desde la caja" }),
    ).not.toBeInTheDocument();
    await user.click(
      within(screen.getByTestId("expense-category-e1")).getByRole("button", { name: "Editar" }),
    );
    expect(
      screen.queryByRole("checkbox", { name: "Se puede pagar desde la caja" }),
    ).not.toBeInTheDocument();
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
