import { describe, expect, it } from "vitest";
import { countDocumentLines, countItems, type ItemCountLine } from "./item-counts";
import { isPackagePresentation } from "./quantity";

/**
 * Filas, unidades y servicios (Carlos, 2026-11-16).
 *
 * Un cliente pidió el número de filas y de piezas. Lo que se decidió:
 * - **Filas**: los renglones, de cualquier tipo.
 * - **Unidades**: lo que el cliente se lleva en la bolsa, contado como se
 *   vendió. Cada pieza o caja cuenta 1; lo de a granel, 1 por renglón.
 * - **Servicios**: servicios y conceptos, por su cantidad. No van en la bolsa.
 *
 * La misma regla la usan el ticket (API) y el panel de cobro (web).
 */
describe("countItems", () => {
  const producto = (quantity: string, baseUnit: string): ItemCountLine => ({
    kind: "product",
    quantity,
    baseUnit,
    isPackage: false,
  });
  const empaque = (quantity: string, baseUnit: string): ItemCountLine => ({
    ...producto(quantity, baseUnit),
    isPackage: true,
  });
  const servicio = (quantity: string): ItemCountLine => ({
    kind: "service",
    quantity,
    baseUnit: null,
    isPackage: false,
  });
  const concepto = (quantity: string): ItemCountLine => ({
    ...servicio(quantity),
    kind: "concept",
  });

  it("la captura de Carlos: 4 Agua, 2 Advil y 1 consulta → 3 filas, 6 unidades, 1 servicio", () => {
    expect(countItems([producto("4", "unit"), producto("2", "unit"), servicio("1")])).toEqual({
      lines: 3,
      units: "6",
      services: "1",
    });
  });

  it("la venta mezclada: 4 Agua, 2 Advil, 2 Caja ×12, 0.750 kg jitomate, 1 consulta → 5, 9, 1", () => {
    expect(
      countItems([
        producto("4", "unit"),
        producto("2", "unit"),
        empaque("2", "unit"),
        producto("0.75", "kg"),
        servicio("1"),
      ]),
    ).toEqual({ lines: 5, units: "9", services: "1" });
  });

  it("una caja con 12 cuenta por cajas, no por piezas sueltas", () => {
    expect(countItems([empaque("2", "unit")]).units).toBe("2");
  });

  it("lo de a granel cuenta 1 por renglón, aunque sean 2 kg justos", () => {
    expect(
      countItems([producto("0.75", "kg"), producto("2", "kg"), producto("1.5", "m")]).units,
    ).toBe("3");
  });

  it("un paquete de algo que se pesa (2 Bolsa 10Kg) cuenta por bolsas", () => {
    expect(countItems([empaque("2", "kg")]).units).toBe("2");
  });

  it("una Bolsa 1 Kg también es un empaque: 5 bolsas suman 5, no 1 (Carlos, 2026-12-23)", () => {
    const isPackage = isPackagePresentation({ factor: "1", isBase: false });
    expect(countItems([{ ...producto("5", "kg"), isPackage }]).units).toBe("5");
  });

  it("una caja vendida en fracción cuenta 1", () => {
    expect(countItems([empaque("1.5", "unit")]).units).toBe("1");
  });

  it("la presentación base es la pieza de siempre", () => {
    const isPackage = isPackagePresentation({ factor: "1", isBase: true });
    expect(countItems([{ ...producto("3", "unit"), isPackage }]).units).toBe("3");
  });

  it("los conceptos cuentan como servicios, por su cantidad", () => {
    expect(countItems([servicio("2"), concepto("1")])).toEqual({
      lines: 2,
      units: "0",
      services: "3",
    });
  });

  it("una cantidad a medio escribir en el carrito no rompe la cuenta", () => {
    expect(countItems([producto("", "unit"), producto("1.", "unit")])).toEqual({
      lines: 2,
      units: "1",
      services: "0",
    });
  });

  it("sin renglones, todo en cero", () => {
    expect(countItems([])).toEqual({ lines: 0, units: "0", services: "0" });
  });
});

/** Empaque es toda presentación que no es la base, aunque valga 1. */
describe("isPackagePresentation", () => {
  it("una caja con 12 y una Bolsa 1 Kg son empaques; el Kilogramo de la base no", () => {
    expect(isPackagePresentation({ factor: "12", isBase: false })).toBe(true);
    expect(isPackagePresentation({ factor: "1", isBase: false })).toBe(true);
    expect(isPackagePresentation({ factor: "1.0000", isBase: true })).toBe(false);
  });

  it("sin presentación, el renglón va en la unidad base", () => {
    expect(isPackagePresentation(null)).toBe(false);
    expect(isPackagePresentation(undefined)).toBe(false);
  });

  it("sin la marca (un carrito guardado de antes) decide el factor", () => {
    expect(isPackagePresentation({ factor: "12.0000" })).toBe(true);
    expect(isPackagePresentation({ factor: "1.0000" })).toBe(false);
  });
});

/**
 * Renglones y piezas de una compra, una orden, una recepción o un movimiento
 * (Carlos, 2026-12-23): los números que trae al pie la factura del proveedor,
 * para cotejarla de un vistazo. Lo de a granel va aparte, en su unidad.
 */
describe("countDocumentLines", () => {
  const renglon = (quantity: string | null, baseUnit = "unit", isPackage = false) => ({
    quantity,
    baseUnit,
    isPackage,
  });

  it("la compra de Carlos: 10, 50, 50 y 100 piezas → 4 renglones, 210 piezas", () => {
    expect(
      countDocumentLines([renglon("10.0000"), renglon("50"), renglon("50"), renglon("100")]),
    ).toEqual({ lines: 4, pieces: "210", measures: [] });
  });

  it("la entrada de Carlos: 3 cajas, 50 piezas y 2.5 kg → 53 piezas y 2.5 kilogramos", () => {
    expect(
      countDocumentLines([renglon("3", "unit", true), renglon("50"), renglon("2.5", "kg")]),
    ).toEqual({ lines: 3, pieces: "53", measures: [{ unit: "kg", quantity: "2.5" }] });
  });

  it("suma lo de a granel por unidad, sin mezclar kilos con litros", () => {
    expect(
      countDocumentLines([
        renglon("20", "l"),
        renglon("0.1", "kg"),
        renglon("1", "unit"),
        renglon("0.2", "kg"),
      ]),
    ).toEqual({
      lines: 4,
      pieces: "1",
      measures: [
        { unit: "l", quantity: "20" },
        { unit: "kg", quantity: "0.3" },
      ],
    });
  });

  it("los empaques de algo que se pesa son piezas: 2 Bolsa 10 Kg y 5 Bolsa 1 Kg → 7", () => {
    expect(countDocumentLines([renglon("2", "kg", true), renglon("5", "kg", true)])).toEqual({
      lines: 2,
      pieces: "7",
      measures: [],
    });
  });

  it("si todo va a granel no hay piezas que decir", () => {
    expect(countDocumentLines([renglon("40", "kg"), renglon(null, "kg")])).toEqual({
      lines: 2,
      pieces: null,
      measures: [{ unit: "kg", quantity: "40" }],
    });
  });

  it("una caja en fracción cuenta 1, como en el ticket", () => {
    expect(countDocumentLines([renglon("1.5", "unit", true)]).pieces).toBe("1");
  });

  it("un renglón sin cantidad, o en cero, cuenta como renglón y no suma nada", () => {
    expect(
      countDocumentLines([renglon(null), renglon(""), renglon("0.0000", "kg"), renglon("4")]),
    ).toEqual({ lines: 4, pieces: "4", measures: [] });
  });

  it("sin renglones, o sin nada capturado, las piezas van en cero", () => {
    expect(countDocumentLines([])).toEqual({ lines: 0, pieces: "0", measures: [] });
    expect(countDocumentLines([renglon(null, "kg")])).toEqual({
      lines: 1,
      pieces: "0",
      measures: [],
    });
  });
});
