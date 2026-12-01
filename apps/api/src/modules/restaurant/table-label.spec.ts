import { joinedTablesValue } from "./table-label";

/**
 * F10-RESTO-CUENTAS — «Unión de: Mesa 1, Mesa 2», el valor de la anotación de
 * las mesas unidas. Lo que fija:
 *  - con menos de dos mesas no hay unión que decir (null);
 *  - la principal primero y las demás en el orden en que llegan;
 *  - si no cabe, entran las que quepan y « +N» dice cuántas faltan;
 *  - un solo nombre largo se corta con «…»;
 *  - NUNCA pasa del máximo: una anotación de más de 40 caracteres hace que
 *    `runSaleHooks` rechace la venta entera.
 */
describe("joinedTablesValue (F10-RESTO-CUENTAS)", () => {
  it("con una sola mesa, o ninguna, no hay unión: null", () => {
    expect(joinedTablesValue([])).toBeNull();
    expect(joinedTablesValue(["Mesa 1"])).toBeNull();
  });

  it("dos o más mesas que caben van unidas con «, » en el orden recibido", () => {
    expect(joinedTablesValue(["Mesa 1", "Mesa 2"])).toBe("Mesa 1, Mesa 2");
    expect(joinedTablesValue(["Mesa 4", "Mesa 2", "Barra"])).toBe("Mesa 4, Mesa 2, Barra");
  });

  it("justo en el máximo cabe sin cortar", () => {
    const nombres = ["Mesa 1", "x".repeat(32)];
    expect(joinedTablesValue(nombres)).toBe(`Mesa 1, ${"x".repeat(32)}`);
    expect(joinedTablesValue(nombres)?.length).toBe(40);
  });

  it("si no caben todas, entran las que quepan y « +N» dice cuántas faltan", () => {
    const mesas = Array.from({ length: 9 }, (_, i) => `Mesa ${i + 1}`);

    const valor = joinedTablesValue(mesas);

    expect(valor).toBe("Mesa 1, Mesa 2, Mesa 3, Mesa 4 +5");
    expect(valor?.length).toBeLessThanOrEqual(40);
  });

  it("respeta un máximo distinto", () => {
    expect(joinedTablesValue(["Mesa 1", "Mesa 2", "Mesa 3"], 18)).toBe("Mesa 1, Mesa 2 +1");
  });

  it("un solo nombre largo se corta con «…» y conserva el « +N»", () => {
    const larga = "Terraza del jardín junto a la fuente mayor";

    const valor = joinedTablesValue([larga, "Mesa 2"]);

    expect(valor).toBe("Terraza del jardín junto a la fuente… +1");
    expect(valor?.length).toBe(40);
  });

  it("nunca pasa del máximo, con cualquier combinación de nombres", () => {
    const nombres = [
      "x".repeat(40),
      "Mesa 10",
      "y".repeat(39),
      "Patio",
      "z".repeat(25),
      "Barra",
      "Mesa 2",
    ];
    for (let desde = 0; desde < nombres.length; desde++) {
      for (let hasta = desde + 2; hasta <= nombres.length; hasta++) {
        const valor = joinedTablesValue(nombres.slice(desde, hasta));
        expect(valor).not.toBeNull();
        expect(valor?.length).toBeLessThanOrEqual(40);
        expect(valor?.length).toBeGreaterThan(0);
      }
    }
  });
});
