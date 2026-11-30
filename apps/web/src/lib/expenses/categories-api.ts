import { api } from "@/lib/api";

/**
 * F10-CASHREASON-02 y F10-CASHCAT — la clase de una categoría: `expense` (de
 * gasto, lo que existía), `cash_in` (el motivo de una entrada de efectivo a la
 * caja) o `cash_out` (el de un retiro que no es un gasto: a la caja fuerte, al
 * banco, el dueño). Un solo catálogo con tres clases, en vez de tres catálogos
 * que se repiten. La clase se elige al crear y no cambia después.
 *
 * Espejo de `EXPENSE_CATEGORY_KINDS` de `@sellpoint/shared`, que agrega el
 * API; el web la declara aquí para no depender del orden de los commits. Solo
 * el TIPO: las pruebas de las rutas reemplazan este módulo con su mock, y una
 * constante de aquí llegaría `undefined` a la pantalla.
 */
export type ExpenseCategoryKind = "expense" | "cash_in" | "cash_out";

/** Espejo del `ExpenseCategorySummary` del API (F9-EXP-03). */
export interface ExpenseCategory {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  sortOrder: number;
  /** F10-CASHREASON-01 y F10-CASHCAT: de gasto, de entrada o de retiro de efectivo. */
  kind: ExpenseCategoryKind;
  /**
   * «Desde la caja»: el cajero la ve en el diálogo de efectivo (una de gasto,
   * entre los pagos; una de entrada o de retiro, entre sus motivos). Sin ella,
   * el cajero no la ve.
   */
  cashboxEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseCategoriesPage {
  rows: ExpenseCategory[];
  total: number;
  page: number;
  pageSize: number;
}

export interface CreateExpenseCategoryInput {
  name: string;
  code?: string;
  /** Sin ella, el API la da de alta de gasto. */
  kind?: ExpenseCategoryKind;
  /**
   * Sin ella, el API la deja apagada en una de gasto y prendida en una de
   * entrada o de retiro. La pantalla la manda siempre: la casilla ya dice cuál.
   */
  cashboxEnabled?: boolean;
}

/** La clase no viaja: un `PATCH` con `kind` rebota con 400. */
export interface UpdateExpenseCategoryInput {
  name?: string;
  isActive?: boolean;
  sortOrder?: number;
  cashboxEnabled?: boolean;
}

export interface ListExpenseCategoriesParams {
  query?: string;
  isActive?: boolean;
  /**
   * Sin ella, el API responde las de gasto. El formulario y los filtros de
   * gastos la mandan igual: una de entrada o de retiro nunca se ofrece para
   * un gasto.
   */
  kind?: ExpenseCategoryKind;
  page?: number;
  pageSize?: number;
}

export async function listExpenseCategories(
  params: ListExpenseCategoriesParams = {},
): Promise<ExpenseCategoriesPage> {
  const { data } = await api.get<ExpenseCategoriesPage>("/expenses/categories", {
    params: {
      ...(params.query ? { query: params.query } : {}),
      ...(params.isActive !== undefined ? { isActive: String(params.isActive) } : {}),
      ...(params.kind ? { kind: params.kind } : {}),
      ...(params.page ? { page: params.page } : {}),
      ...(params.pageSize ? { pageSize: params.pageSize } : {}),
    },
  });
  return data;
}

export async function createExpenseCategory(
  input: CreateExpenseCategoryInput,
): Promise<ExpenseCategory> {
  const { data } = await api.post<ExpenseCategory>("/expenses/categories", input);
  return data;
}

export async function updateExpenseCategory(
  id: string,
  input: UpdateExpenseCategoryInput,
): Promise<ExpenseCategory> {
  const { data } = await api.patch<ExpenseCategory>(`/expenses/categories/${id}`, input);
  return data;
}

export async function removeExpenseCategory(id: string): Promise<void> {
  await api.delete(`/expenses/categories/${id}`);
}
