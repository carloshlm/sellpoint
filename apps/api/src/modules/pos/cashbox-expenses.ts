import { shortName } from "@sellpoint/shared";
import { Prisma } from "../../generated/prisma/client";

export interface SessionCashExpenses {
  /** Σ total de los gastos en efectivo pagados del cajón, como texto decimal. */
  total: string;
  count: number;
}

/** Un gasto que salió del cajón, como lo ve el cajero en su arqueo. */
export interface SessionCashExpenseItem {
  id: string;
  folio: string;
  description: string;
  /** El total del gasto, como texto decimal. */
  total: string;
  createdBy: { id: string; name: string };
  /**
   * F10-CASHREASON-07 — la categoría del gasto, con su id y su nombre: el cierre
   * y el PDF del turno la muestran. Todo gasto tiene una (la columna es NOT
   * NULL), así que siempre viene.
   */
  category: { id: string; name: string };
}

/** Los gastos del cajón de UN turno: el total, la cuenta y cada uno. */
export interface SessionCashExpensesDetail extends SessionCashExpenses {
  items: SessionCashExpenseItem[];
}

type Tx = Pick<Prisma.TransactionClient, "expense">;

/** Lo que salió del cajón: activo, pagado y en efectivo. */
const DEL_CAJON = { status: "active", paymentStatus: "paid", paymentMethod: "cash" } as const;

/**
 * F9-EXP-09 — los gastos en EFECTIVO que salieron del cajón de uno o varios
 * turnos, en UNA consulta. El cierre los resta del efectivo esperado
 * (decisión de Carlos, 2026-09-10): si no, el arqueo acusaría al cajero de
 * un faltante que no hizo.
 *
 * ── Por qué vive aquí y no en dos lugares donde podría ─────────────────
 *
 * · NO en `ExpensesModule`: el POS lo necesita y `ExpensesModule` es un
 *   módulo de plan que el POS no debe importar (un ciclo Pos → Expenses, y
 *   el POS existe en negocios sin Gastos). Leer la TABLA con un `Pick` del
 *   TransactionClient no importa nada.
 * · NO dentro de `SessionTotal[]` (`totalesPorSesion`): esa lista alimenta la
 *   columna «Efectivo» del cierre, del reporte de turnos y del XLSX con su
 *   `count` de VENTAS. Restar ahí cambiaría el significado de «Efectivo» sin
 *   cambiar el encabezado. La resta es un renglón aparte: `expectedCash`.
 *
 * Solo gastos ACTIVOS, PAGADOS y en `cash`: un anulado ya no salió del
 * cajón; un pendiente todavía no; una transferencia nunca estuvo en él.
 */
export async function gastosEnEfectivoPorSesion(
  tx: Tx,
  tenantId: string,
  sessionIds: readonly string[],
): Promise<Map<string, SessionCashExpenses>> {
  const resultado = new Map<string, SessionCashExpenses>();
  if (sessionIds.length === 0) {
    return resultado;
  }
  const filas = await tx.expense.groupBy({
    by: ["cashboxSessionId"],
    where: {
      tenantId,
      cashboxSessionId: { in: [...sessionIds] },
      ...DEL_CAJON,
    },
    _sum: { total: true },
    _count: { _all: true },
  });
  for (const id of sessionIds) {
    const fila = filas.find((f) => f.cashboxSessionId === id);
    resultado.set(id, {
      total: (fila?._sum.total ?? new Prisma.Decimal(0)).toString(),
      count: fila?._count._all ?? 0,
    });
  }
  return resultado;
}

/**
 * Cada gasto en efectivo que salió del cajón de UN turno, con quién lo
 * registró (Carlos, 2026-11-01). El Encargado puede cargarle un gasto al
 * turno de otro cajero; ese cajero tiene que poder reconocerlo al cerrar, y un
 * total suelto no le dice cuál es ni quién lo puso. El mismo filtro que el
 * total, del más viejo al más nuevo.
 *
 * F10-CASHREASON-07: con su categoría, leída como relación de la tabla (el POS
 * no importa Gastos) y para todas las filas en una sola consulta.
 */
export async function gastosDelCajon(
  tx: Tx,
  tenantId: string,
  sessionId: string,
): Promise<SessionCashExpenseItem[]> {
  const filas = await tx.expense.findMany({
    where: { tenantId, cashboxSessionId: sessionId, ...DEL_CAJON },
    orderBy: [{ createdAt: "asc" }, { folio: "asc" }],
    select: {
      id: true,
      folio: true,
      description: true,
      total: true,
      creator: { select: { id: true, firstName: true, lastName: true } },
      category: { select: { id: true, name: true } },
    },
  });
  return filas.map((f) => ({
    id: f.id,
    folio: f.folio,
    description: f.description,
    total: f.total.toString(),
    createdBy: { id: f.creator.id, name: shortName(f.creator) },
    category: { id: f.category.id, name: f.category.name },
  }));
}

/** Una persona en un pago desde la caja: su id y su nombre corto. */
export interface CashboxPaymentPerson {
  id: string;
  name: string;
}

/**
 * F10-CASHREASON-04 — un PAGO DESDE LA CAJA como lo ve el web: el gasto que el
 * cajero registró con efectivo de su turno. Vive en el POS y no en Gastos
 * porque la lista del turno (`GET /pos/session/movements`, F10-CASHREASON-07)
 * también lo devuelve, y el POS no importa Gastos (ley 16). En el orden del
 * contrato; el dinero viaja como texto y `amount` es el TOTAL del gasto, que
 * en un pago desde la caja es el efectivo que salió.
 */
export interface CashboxPayment {
  id: string;
  folio: string;
  amount: string;
  description: string;
  category: { id: string; name: string };
  createdAt: string;
  createdBy: CashboxPaymentPerson;
  status: "active" | "canceled";
  /** Si quien mira lo puede anular: activo, suyo y con el turno abierto. */
  cancelable: boolean;
}

/** Lo que hay que leer de un gasto para armar su `CashboxPayment`. */
export const CASHBOX_PAYMENT_SELECT = {
  id: true,
  folio: true,
  total: true,
  description: true,
  status: true,
  createdAt: true,
  createdBy: true,
  category: { select: { id: true, name: true } },
  creator: { select: { id: true, firstName: true, lastName: true } },
} as const satisfies Prisma.ExpenseSelect;

export type CashboxPaymentRow = Prisma.ExpenseGetPayload<{ select: typeof CASHBOX_PAYMENT_SELECT }>;

/**
 * F10-CASHREASON-04 — la fila de un pago desde la caja, en UN solo lugar: la
 * arman el alta (Gastos) y la lista del turno (el POS). `cancelable` depende
 * de quién mira: solo quien lo registró, mientras su turno siga abierto.
 */
export function toCashboxPayment(
  row: CashboxPaymentRow,
  viewer: { userId: string; sessionOpen: boolean },
): CashboxPayment {
  const status = row.status as CashboxPayment["status"];
  return {
    id: row.id,
    folio: row.folio,
    amount: row.total.toString(),
    description: row.description,
    category: { id: row.category.id, name: row.category.name },
    createdAt: row.createdAt.toISOString(),
    createdBy: { id: row.creator.id, name: shortName(row.creator) },
    status,
    cancelable: status === "active" && row.createdBy === viewer.userId && viewer.sessionOpen,
  };
}

/**
 * F10-CASHREASON-07 — los PAGOS del cajón de UN turno, como la lista del turno
 * los muestra: todo gasto en efectivo pagado de ese turno, activo o anulado
 * (el anulado se ve tachado), del más nuevo al más viejo, en UNA consulta con
 * su categoría y quién lo registró. `viewer` decide `cancelable`: solo los de
 * quien mira, mientras su turno siga abierto.
 *
 * Lee la TABLA con un `Pick` del TransactionClient, como `gastosDelCajon`: el
 * POS no importa Gastos (ley 16).
 */
export async function pagosDelCajon(
  tx: Tx,
  tenantId: string,
  sessionId: string,
  viewer: { userId: string; sessionOpen: boolean },
): Promise<CashboxPayment[]> {
  const filas = await tx.expense.findMany({
    where: { tenantId, cashboxSessionId: sessionId, paymentStatus: "paid", paymentMethod: "cash" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: CASHBOX_PAYMENT_SELECT,
  });
  return filas.map((fila) => toCashboxPayment(fila, viewer));
}

/** Sin gastos: lo que devuelve un turno del que no salió nada. */
export function sinGastos(): SessionCashExpenses {
  return { total: "0", count: 0 };
}

/**
 * El efectivo que DEBE haber en el cajón: el fondo con que abrió, más lo
 * vendido en efectivo, más lo que entró, menos lo que salió.
 *
 * F10-MANFIX-10: el fondo entra aquí y en ningún otro lado. La pantalla del
 * cierre, el `calculated_cash` que se guarda y el reporte leen este número; si
 * cada uno sumara el fondo por su cuenta, un día dirían cosas distintas. Sin
 * fondo (`"0"`), la cuenta es la de F9-EXP-09 al centavo.
 *
 * F10-CASHMOV-03: las entradas y los retiros de efectivo del turno
 * (`movimientosPorSesion`), con la misma regla: viven aquí y en ningún otro
 * lado. Con los dos en `"0"`, la cuenta es la de antes al centavo. Son
 * obligatorios a propósito: quien calcule un esperado sin ellos no compila.
 *
 * Nombrados y no posicionales: son cinco cadenas decimales, y cambiar dos de
 * lugar compilaría y daría un arqueo equivocado.
 */
export function efectivoEsperado(importes: {
  fondo: string;
  ventas: string;
  entradas: string;
  retiros: string;
  gastos: string;
}): string {
  return new Prisma.Decimal(importes.fondo)
    .plus(new Prisma.Decimal(importes.ventas))
    .plus(new Prisma.Decimal(importes.entradas))
    .minus(new Prisma.Decimal(importes.retiros))
    .minus(new Prisma.Decimal(importes.gastos))
    .toString();
}
