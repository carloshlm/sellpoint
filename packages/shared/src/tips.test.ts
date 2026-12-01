import { describe, expect, it } from "vitest";
import { tipCentsFor, tipPercentLabel, tipPercentsFor } from "./tips";

describe("las cuentas de la propina (F10-TIPS-REG)", () => {
  it("los porcentajes sugeridos dependen del país", () => {
    expect(tipPercentsFor("MX")).toEqual([10, 15, 20]);
    expect(tipPercentsFor(null)).toEqual([10, 15, 20]);
    expect(tipPercentsFor("CA")).toEqual([15, 18, 20]);
    expect(tipPercentsFor("US")).toEqual([15, 18, 20]);
  });

  it("la propina de un porcentaje se redondea al centavo", () => {
    expect(tipCentsFor(11900, 15)).toBe(1785);
    expect(tipCentsFor(3333, 15)).toBe(500);
  });

  it("el porcentaje de una propina lleva un decimal solo cuando no es exacto", () => {
    expect(tipPercentLabel(1785, 11900)).toBe("15");
    expect(tipPercentLabel(1250, 10000)).toBe("12.5");
    expect(tipPercentLabel(500, 3333)).toBe("15");
    expect(tipPercentLabel(500, 0)).toBeNull();
  });
});
