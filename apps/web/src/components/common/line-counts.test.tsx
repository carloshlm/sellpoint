import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/i18n";
import { type CountedLine, LineCounts } from "./line-counts";

/**
 * El pie de compras, órdenes, recepciones y movimientos (Carlos, 2026-12-23).
 * La regla se prueba en `@sellpoint/shared`; aquí, qué filas salen.
 */
describe("LineCounts", () => {
  const QUESO: CountedLine["product"] = {
    baseUnit: "kg",
    presentations: [
      { id: "kilo", factor: "1", isBase: true },
      { id: "bolsa-1", factor: "1", isBase: false },
      { id: "bolsa-10", factor: "10", isBase: false },
    ],
  };
  const queso = (quantity: string | null, presentationId: string | null): CountedLine => ({
    quantity,
    presentationId,
    product: QUESO,
  });
  const LECHE: CountedLine = {
    quantity: "20",
    presentationId: null,
    product: { baseUnit: "l", presentations: [] },
  };
  /** Cada fila como «etiqueta valor», en el orden en que se lee. */
  const filas = () =>
    [...screen.getByTestId("line-counts").children].map((fila) =>
      [...fila.children].map((celda) => celda.textContent).join(" "),
    );

  beforeEach(async () => {
    await i18n.changeLanguage("es");
  });
  afterEach(cleanup);

  it("los empaques son piezas; los kilos y los litros llevan su propia fila", () => {
    render(
      <LineCounts
        lines={[queso("5", "bolsa-1"), queso("2", "bolsa-10"), queso("2.5", "kilo"), LECHE]}
      />,
    );
    expect(filas()).toEqual(["Renglones 4", "Piezas 7", "Kilogramos 2.500", "Litros 20"]);
  });

  it("si todo va a granel no dice «Piezas»", () => {
    render(<LineCounts lines={[queso("40", "kilo")]} />);
    expect(filas()).toEqual(["Renglones 1", "Kilogramos 40"]);
  });

  it("un renglón sin cantidad todavía dice «Piezas 0»", () => {
    render(<LineCounts lines={[queso(null, "kilo")]} />);
    expect(filas()).toEqual(["Renglones 1", "Piezas 0"]);
  });

  it("en inglés, la unidad también", async () => {
    await i18n.changeLanguage("en");
    render(<LineCounts lines={[queso("5", "bolsa-1"), queso("2.5", "kilo")]} />);
    expect(filas()).toEqual(["Lines 2", "Pieces 5", "Kilograms 2.500"]);
  });
});
