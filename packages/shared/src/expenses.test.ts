import { describe, expect, it } from "vitest";
import {
  CASH_CATEGORY_SEED,
  CASH_MOVEMENT_REASONS,
  EXPENSE_CATEGORY_KINDS,
  EXPENSE_CATEGORY_SEED,
  EXPENSE_PAYMENT_STATUSES,
  EXPENSE_STATUSES,
  expenseCategoryKindSchema,
  expenseCategorySortOrder,
  expensePaymentStatusSchema,
  expenseStatusSchema,
} from "./expenses";

/** F9-EXP-01 — dos hechos ortogonales y 18 categorías de fábrica con nombre en los dos idiomas. */
describe("contratos de Gastos (F9-EXP-01)", () => {
  it("el estado y el estado de pago son dos preguntas distintas", () => {
    expect(EXPENSE_STATUSES).toEqual(["active", "canceled"]);
    expect(EXPENSE_PAYMENT_STATUSES).toEqual(["pending", "paid"]);
    expect(expenseStatusSchema.parse("canceled")).toBe("canceled");
    expect(() => expenseStatusSchema.parse("paid")).toThrow();
    expect(expensePaymentStatusSchema.parse("paid")).toBe("paid");
    expect(() => expensePaymentStatusSchema.parse("active")).toThrow();
  });

  it("son 18 categorías, con código único en snake_case y nombre en es y en", () => {
    expect(EXPENSE_CATEGORY_SEED).toHaveLength(18);
    const codigos = EXPENSE_CATEGORY_SEED.map((c) => c.code);
    expect(new Set(codigos).size).toBe(18);
    for (const categoria of EXPENSE_CATEGORY_SEED) {
      expect(categoria.code).toMatch(/^[a-z]+(_[a-z]+)*$/);
      expect(categoria.name.es.trim()).not.toBe("");
      expect(categoria.name.en.trim()).not.toBe("");
    }
    expect(codigos[0]).toBe("rent");
    expect(codigos[17]).toBe("other");
  });

  it("el orden deja hueco: índice × 10", () => {
    expect(expenseCategorySortOrder(0)).toBe(0);
    expect(expenseCategorySortOrder(17)).toBe(170);
  });
});

/**
 * F10-CASHREASON-01 y F10-CASHCAT-01 — una categoría es de gasto, de entrada o
 * de retiro de efectivo: tres clases, una tabla.
 */
describe("clases de categoría (F10-CASHREASON-01, F10-CASHCAT-01)", () => {
  it("son tres, con la de gasto primero (la de siempre)", () => {
    expect(EXPENSE_CATEGORY_KINDS).toEqual(["expense", "cash_in", "cash_out"]);
    expect(expenseCategoryKindSchema.parse("cash_in")).toBe("cash_in");
    expect(expenseCategoryKindSchema.parse("cash_out")).toBe("cash_out");
    expect(() => expenseCategoryKindSchema.parse("income")).toThrow();
  });
});

/** F10-CASHCAT-01 — los motivos fijos de la caja nacen en el catálogo de todo negocio. */
describe("motivos sembrados de entrada y de retiro (F10-CASHCAT-01)", () => {
  it("son los ocho de la lista fija, cada uno con un motivo válido para su tipo", () => {
    const motivosDe = {
      cash_in: ["change_fund", "safe", "owner", "other"],
      cash_out: ["safe", "bank_deposit", "owner", "other"],
    };
    for (const kind of ["cash_in", "cash_out"] as const) {
      const deClase = CASH_CATEGORY_SEED.filter((c) => c.kind === kind);
      expect(deClase.map((c) => c.cashReason)).toEqual(motivosDe[kind]);
      expect(deClase.map((c) => c.sortOrder)).toEqual([0, 10, 20, 30]);
    }
    expect(CASH_CATEGORY_SEED.map((c) => c.name.es)).toEqual([
      "Fondo para cambio",
      "De la caja fuerte",
      "Aportación del dueño",
      "Otro",
      "A la caja fuerte",
      "Depósito al banco",
      "Retiro del dueño",
      "Otro",
    ]);
  });

  it("no repiten código entre sí ni con las categorías de gasto", () => {
    const codigos = [...EXPENSE_CATEGORY_SEED, ...CASH_CATEGORY_SEED].map((c) => c.code);
    expect(new Set(codigos).size).toBe(codigos.length);
    for (const c of CASH_CATEGORY_SEED) expect(CASH_MOVEMENT_REASONS).toContain(c.cashReason);
  });
});
