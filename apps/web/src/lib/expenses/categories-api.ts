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

/** F10-CASHCAT bloque 2 — un rol del negocio, por nombre: quién puede ver un motivo en la caja. */
export interface CashboxRole {
  id: string;
  name: string;
}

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
  /**
   * F10-CASHCAT bloque 2 — quién la ve en la caja (si tiene «Desde la caja»):
   * `true`, todos los roles; `false`, solo los de `cashboxRoles`. Opcionales
   * porque un API anterior no las manda: sin ellas es «todos los roles», lo
   * mismo que la base pone por omisión.
   */
  cashboxAllRoles?: boolean;
  /** Los roles que la ven, por nombre; vacía cuando la ven todos. */
  cashboxRoles?: CashboxRole[];
  /**
   * F10-CASHCAT bloque 4 — «Afecta la utilidad»: una entrada con esta marca
   * suma a la utilidad neta y un retiro la resta. Solo en las de entrada y de
   * retiro; una de gasto siempre cuenta y nunca la lleva. Cuenta desde que se
   * marca: el movimiento guarda la copia al registrarse.
   */
  affectsProfit?: boolean;
  /**
   * Si se puede marcar: `false` en las de gasto y en los traslados sembrados
   * (mover dinero del negocio nunca es ingreso ni egreso). Opcionales las dos
   * porque un API anterior no las manda: sin ellas, `false`.
   */
  canAffectProfit?: boolean;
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
  /** Sin ella, el API la deja para todos los roles. */
  cashboxAllRoles?: boolean;
  /** Solo con `cashboxAllRoles: false`: los roles que la ven (al menos uno). */
  cashboxRoleIds?: string[];
  /**
   * F10-CASHCAT bloque 4 — solo en una de entrada o de retiro; sin ella, el
   * API la deja apagada. En una de gasto, `true` rebota con 422.
   */
  affectsProfit?: boolean;
}

/** La clase no viaja: un `PATCH` con `kind` rebota con 400. */
export interface UpdateExpenseCategoryInput {
  name?: string;
  isActive?: boolean;
  sortOrder?: number;
  cashboxEnabled?: boolean;
  /** `true` borra la lista de roles; `false` exige `cashboxRoleIds` o una lista ya guardada. */
  cashboxAllRoles?: boolean;
  /** Reemplaza la lista completa de roles que la ven. */
  cashboxRoleIds?: string[];
  /** F10-CASHCAT bloque 4 — `true` rebota con 422 en una de gasto o en un traslado sembrado. */
  affectsProfit?: boolean;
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

/**
 * F10-CASHCAT bloque 2 — los roles del negocio, por nombre, para elegir quién
 * ve un motivo en la caja. Con `expenses:manage` basta: quien administra
 * categorías no necesita `roles:read`.
 */
export async function listExpenseCategoryRoles(): Promise<CashboxRole[]> {
  const { data } = await api.get<CashboxRole[]>("/expenses/categories/roles");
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
