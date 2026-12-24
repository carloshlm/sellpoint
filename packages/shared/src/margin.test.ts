import { describe, expect, it } from "vitest";
import { calculateMargin } from "./margin";

const margin = (netPriceCents: number | null, netCostCents: number | null) =>
  calculateMargin({ netPriceCents, netCostCents, lowMarginPct: 10 });

describe("calculateMargin", () => {
  it.each([
    [10_000, 6_000, { profitCents: 4_000, marginPct: 40, status: "healthy" }],
    [10_000, 9_000, { profitCents: 1_000, marginPct: 10, status: "healthy" }],
    [10_000, 9_500, { profitCents: 500, marginPct: 5, status: "low" }],
    [20_000, 20_000, { profitCents: 0, marginPct: 0, status: "break-even" }],
    [1_000, 1_200, { profitCents: -200, marginPct: -20, status: "loss" }],
  ])("con precio %i y costo %i", (price, cost, expected) => {
    expect(margin(price, cost)).toEqual(expected);
  });

  it("redondea a un decimal y medio hacia afuera, también cuando se pierde", () => {
    expect(margin(18_000, 19_000).marginPct).toBe(-5.6);
    // 0.25% exacto, de los dos lados del cero.
    expect(margin(40_000, 39_900).marginPct).toBe(0.3);
    expect(margin(40_000, 40_100).marginPct).toBe(-0.3);
  });

  it("sin precio o sin costo dice qué falta, y no inventa un cero", () => {
    expect(margin(null, 1_000)).toEqual({ profitCents: null, marginPct: null, status: "no-price" });
    expect(margin(5_000, null)).toEqual({ profitCents: null, marginPct: null, status: "no-cost" });
    expect(margin(null, null).status).toBe("no-price");
  });

  it("regalado pierde todo su costo, pero sobre $0 no hay porcentaje", () => {
    expect(margin(0, 500)).toEqual({ profitCents: -500, marginPct: null, status: "loss" });
    expect(margin(0, 0)).toEqual({ profitCents: 0, marginPct: null, status: "break-even" });
  });

  it("no pierde precisión con los importes más grandes que acepta el sistema", () => {
    expect(margin(99_999_999_999_999, 33_333_333_333_333).marginPct).toBe(66.7);
  });
});
