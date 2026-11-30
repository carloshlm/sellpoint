import { z } from "zod";

/**
 * F9-EXP-01 — los contratos de Gastos.
 *
 * Dos hechos ORTOGONALES por gasto: si existe (`status`) y si ya se pagó
 * (`payment_status`). Un gasto anulado puede haber estado pagado; uno
 * pendiente puede anularse. Mezclarlos en un solo estado obligaría a
 * inventar «pagado_anulado» y a razonar con cuatro valores donde hay dos
 * preguntas.
 */
export const EXPENSE_STATUSES = ["active", "canceled"] as const;
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];
export const expenseStatusSchema = z.enum(EXPENSE_STATUSES);

export const EXPENSE_PAYMENT_STATUSES = ["pending", "paid"] as const;
export type ExpensePaymentStatus = (typeof EXPENSE_PAYMENT_STATUSES)[number];
export const expensePaymentStatusSchema = z.enum(EXPENSE_PAYMENT_STATUSES);

/**
 * F10-CASHREASON-01 y F10-CASHCAT-01 — las tres clases de una categoría, en
 * UNA tabla (`expense_categories.kind`, con su CHECK en la migración):
 *
 * · `expense` — de gasto: lo que existía. Un gasto solo usa estas.
 * · `cash_in` — de entrada de efectivo: el motivo de una entrada al cajón
 *   («Fondo para cambio», «Abono de un cliente»). No es un gasto ni toca la
 *   utilidad.
 * · `cash_out` — de retiro de efectivo: un traslado que saca efectivo del
 *   cajón sin que sea un gasto («A la caja fuerte», «Depósito al banco»).
 *   Tampoco toca la utilidad; un pago desde la caja es una de gasto.
 *
 * En las tres, `cashbox_enabled` («Desde la caja») decide si el cajero la ve.
 * La clase se elige al crear y no cambia después.
 */
export const EXPENSE_CATEGORY_KINDS = ["expense", "cash_in", "cash_out"] as const;
export type ExpenseCategoryKind = (typeof EXPENSE_CATEGORY_KINDS)[number];
export const expenseCategoryKindSchema = z.enum(EXPENSE_CATEGORY_KINDS);

export interface ExpenseCategorySeed {
  /** Clave estable en `snake_case`: es lo que identifica la categoría, no el nombre. */
  code: string;
  name: { es: string; en: string };
}

/**
 * Las 18 categorías con las que nace todo negocio (Carlos, 2026-09-10), en
 * este orden y con `sort_order = índice × 10` para que quepa una propia entre
 * dos. Se siembran en `provision()` (negocios nuevos) y por backfill en la
 * migración `f9_expense_categories` (los que ya existían), en el idioma del
 * negocio. La barrera `expense-categories-seed.spec.ts` exige que el SQL y
 * esta lista digan EXACTAMENTE lo mismo.
 */
export const EXPENSE_CATEGORY_SEED: readonly ExpenseCategorySeed[] = [
  { code: "rent", name: { es: "Renta", en: "Rent" } },
  { code: "electricity", name: { es: "Luz", en: "Electricity" } },
  { code: "water", name: { es: "Agua", en: "Water" } },
  { code: "internet", name: { es: "Internet", en: "Internet" } },
  { code: "phone", name: { es: "Teléfono", en: "Phone" } },
  { code: "cleaning", name: { es: "Limpieza", en: "Cleaning" } },
  { code: "stationery", name: { es: "Papelería", en: "Stationery" } },
  { code: "maintenance", name: { es: "Mantenimiento", en: "Maintenance" } },
  { code: "repairs", name: { es: "Reparaciones", en: "Repairs" } },
  { code: "advertising", name: { es: "Publicidad", en: "Advertising" } },
  { code: "transport", name: { es: "Transporte", en: "Transport" } },
  { code: "fuel", name: { es: "Combustible", en: "Fuel" } },
  { code: "bank_fees", name: { es: "Comisiones bancarias", en: "Bank fees" } },
  {
    code: "professional_services",
    name: { es: "Servicios profesionales", en: "Professional services" },
  },
  { code: "software", name: { es: "Software y suscripciones", en: "Software and subscriptions" } },
  { code: "insurance", name: { es: "Seguros", en: "Insurance" } },
  { code: "payroll", name: { es: "Nómina", en: "Payroll" } },
  { code: "other", name: { es: "Otros", en: "Other" } },
] as const;

/** El `sort_order` de una categoría sembrada: su lugar en la lista × 10. */
export function expenseCategorySortOrder(index: number): number {
  return index * 10;
}

/**
 * F10-CASHCAT-01 — los motivos fijos de un movimiento de efectivo: el enum
 * `CashMovementReason` de Prisma, con su CHECK motivo×tipo en `cash_movements`.
 */
export const CASH_MOVEMENT_REASONS = [
  "change_fund",
  "safe",
  "bank_deposit",
  "owner",
  "other",
] as const;
export type CashMovementReasonCode = (typeof CASH_MOVEMENT_REASONS)[number];

export interface CashCategorySeed {
  /** Clave estable en `snake_case`: es lo que identifica la categoría, no el nombre. */
  code: string;
  kind: "cash_in" | "cash_out";
  /**
   * El motivo fijo que guarda el movimiento hecho con esta categoría
   * (`expense_categories.cash_reason`). Una categoría propia no lo lleva y su
   * movimiento guarda `other`.
   */
  cashReason: CashMovementReasonCode;
  sortOrder: number;
  name: { es: string; en: string };
}

/**
 * F10-CASHCAT-01 — los motivos con que todo negocio nace en las clases de
 * entrada y de retiro de efectivo (Carlos, 2026-11-29: «los elementos que
 * pusiste y aparecen por defecto los agregues al catálogo y queden activos para
 * todos los negocios desde un inicio»). Son los de la lista fija de la caja,
 * con sus mismas etiquetas, activos y con «Desde la caja». Se siembran en
 * `provision()` (negocios nuevos) y por backfill en la migración
 * `f10_cashcat_cash_out_and_seed` (los que ya existían), en el idioma del
 * negocio. La barrera `cash-categories-seed.spec.ts` exige que el SQL y esta
 * lista digan EXACTAMENTE lo mismo.
 */
export const CASH_CATEGORY_SEED: readonly CashCategorySeed[] = [
  {
    code: "cash_in_change_fund",
    kind: "cash_in",
    cashReason: "change_fund",
    sortOrder: 0,
    name: { es: "Fondo para cambio", en: "Change for the drawer" },
  },
  {
    code: "cash_in_safe",
    kind: "cash_in",
    cashReason: "safe",
    sortOrder: 10,
    name: { es: "De la caja fuerte", en: "From the safe" },
  },
  {
    code: "cash_in_owner",
    kind: "cash_in",
    cashReason: "owner",
    sortOrder: 20,
    name: { es: "Aportación del dueño", en: "Owner contribution" },
  },
  {
    code: "cash_in_other",
    kind: "cash_in",
    cashReason: "other",
    sortOrder: 30,
    name: { es: "Otro", en: "Other" },
  },
  {
    code: "cash_out_safe",
    kind: "cash_out",
    cashReason: "safe",
    sortOrder: 0,
    name: { es: "A la caja fuerte", en: "To the safe" },
  },
  {
    code: "cash_out_bank_deposit",
    kind: "cash_out",
    cashReason: "bank_deposit",
    sortOrder: 10,
    name: { es: "Depósito al banco", en: "Bank deposit" },
  },
  {
    code: "cash_out_owner",
    kind: "cash_out",
    cashReason: "owner",
    sortOrder: 20,
    name: { es: "Retiro del dueño", en: "Owner withdrawal" },
  },
  {
    code: "cash_out_other",
    kind: "cash_out",
    cashReason: "other",
    sortOrder: 30,
    name: { es: "Otro", en: "Other" },
  },
] as const;
