import { safeFormatter } from "./safe-formatter";

describe("safeFormatter", () => {
  it("inserta {nombre}, {a.b} y {0} como lo hacía string-format", () => {
    expect(safeFormatter("Hola {name}", { name: "Ana" })).toBe("Hola Ana");
    expect(safeFormatter("{a.b}", { a: { b: 3 } })).toBe("3");
    expect(safeFormatter("{0}-{1}", "x", "y")).toBe("x-y");
  });

  it("llaves dobles son llaves literales y un dato ausente queda vacío", () => {
    expect(safeFormatter("{{x}} {falta}.", { name: "Ana" })).toBe("{x} .");
  });

  it("un valor con $t( queda igual a la vista pero ya no coincide con la referencia", () => {
    const out = safeFormatter("Hola {n}", { n: "$t(a.b)" });

    expect(out.replace(/\u2060/g, "")).toBe("Hola $t(a.b)");
    expect(out).not.toContain("$t(");
  });

  it("no toca las referencias $t( de la plantilla", () => {
    expect(safeFormatter("$t(a.b) {n}", { n: "x" })).toBe("$t(a.b) x");
  });
});
