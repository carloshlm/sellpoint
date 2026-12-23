import { describe, expect, it } from "vitest";
import {
  addQuantities,
  formatQuantity,
  formatQuantityWithDecimals,
  formatQuantityWithUnit,
  formatSoldQuantity,
  multiplyQuantities,
  parseQuantity,
  quantityDecimals,
} from "./quantity";

/**
 * Reportado por Carlos mirando el kardex: `+12.0000` y saldo `262.0000` para
 * un producto que se cuenta en piezas. Cuatro dígitos que no pueden ser otra
 * cosa que cero.
 */
describe("formatQuantityWithDecimals (Carlos, 2026-09-15)", () => {
  it("una presentación que no se parte imprime enteros: «10», no «10.000»", () => {
    expect(formatQuantityWithDecimals("10.0000", 0)).toBe("10");
    expect(formatQuantityWithDecimals("5", 0)).toBe("5");
  });

  it("una que se parte conserva su precisión fija si tiene decimales", () => {
    expect(formatQuantityWithDecimals("2.5000", 3)).toBe("2.500");
  });

  it("y va entera si sus decimales son cero (Carlos, 2026-11-23)", () => {
    expect(formatQuantityWithDecimals("100.0000", 3)).toBe("100");
  });

  it("la válvula de seguridad sigue: un decimal que no encaja se ve", () => {
    expect(formatQuantityWithDecimals("2.5000", 0)).toBe("2.5");
  });

  it("formatQuantity es la misma regla con los decimales de la unidad", () => {
    expect(formatQuantity("12.0000", "unit")).toBe(formatQuantityWithDecimals("12.0000", 0));
  });
});

describe("formatQuantity", () => {
  describe("lo que se cuenta en piezas no tiene decimales", () => {
    it("un saldo entero se muestra entero", () => {
      expect(formatQuantity("262.0000", "unit")).toBe("262");
    });

    it("una cantidad de movimiento también", () => {
      expect(formatQuantity("12.0000", "unit")).toBe("12");
    });

    it("el signo negativo se conserva", () => {
      expect(formatQuantity("-30.0000", "unit")).toBe("-30");
    });
  });

  /**
   * Carlos (2026-11-23): «Podrías quitar los decimales y dejarlo entero cuando
   * los decimales sean cero. Si mantenlo en tres decimales como lo tenemos
   * cuando por lo menos tenga un decimal por ejemplo 1.2 Kg se muestra como
   * 1.200 Kg».
   */
  describe("lo que se pesa o se mide: entero si es redondo, tres decimales si no", () => {
    it("un valor redondo va entero: «0 → 100», no «0.000 → 100.000»", () => {
      expect(formatQuantity("0.0000", "kg")).toBe("0");
      expect(formatQuantity("100.0000", "kg")).toBe("100");
      expect(formatQuantity("2.0000", "kg")).toBe("2");
    });

    it("1.2 kg se muestra como 1.200", () => {
      expect(formatQuantity("1.2", "kg")).toBe("1.200");
      expect(formatQuantity("480.3000", "kg")).toBe("480.300");
    });

    it("el signo se conserva en los dos casos", () => {
      expect(formatQuantity("-0.5000", "kg")).toBe("-0.500");
      expect(formatQuantity("-33.0000", "kg")).toBe("-33");
    });

    it("2.5 kg se muestra con la precisión de la unidad", () => {
      expect(formatQuantity("2.5000", "kg")).toBe("2.500");
    });

    it("250 gramos", () => {
      expect(formatQuantity("250.0000", "gr")).toBe("250");
    });

    it("un litro y cuarto", () => {
      expect(formatQuantity("1.2500", "l")).toBe("1.250");
    });
  });

  /**
   * LA PARTE QUE IMPORTA. Un dato imposible tiene que verse imposible: en un
   * libro de inventario, un formato que tapa una inconsistencia es peor que
   * uno feo.
   */
  describe("nunca esconde un decimal que no encaja", () => {
    it("media pieza se MUESTRA, no se redondea a 263", () => {
      expect(formatQuantity("262.5000", "unit")).toBe("262.5");
    });

    it("un cuarto de pieza también", () => {
      expect(formatQuantity("10.2500", "unit")).toBe("10.25");
    });

    it("un peso con más precisión que su unidad se muestra entero", () => {
      expect(formatQuantity("0.1255", "kg")).toBe("0.1255");
    });
  });

  describe("bordes", () => {
    it("una unidad desconocida se trata como continua: mostrar de más no oculta", () => {
      expect(formatQuantity("5.0000", "codigo-viejo")).toBe("5");
      expect(formatQuantity("5.5000", "codigo-viejo")).toBe("5.500");
      expect(quantityDecimals("codigo-viejo")).toBe(3);
    });

    it("un valor sin punto decimal", () => {
      expect(formatQuantity("7", "unit")).toBe("7");
      expect(formatQuantity("7", "kg")).toBe("7");
    });

    it("acepta números además de strings", () => {
      expect(formatQuantity(12, "unit")).toBe("12");
    });

    it("cadena vacía no inventa un cero", () => {
      expect(formatQuantity("", "unit")).toBe("");
    });

    it("el cero se muestra como cero", () => {
      expect(formatQuantity("0.0000", "unit")).toBe("0");
      expect(formatQuantity("0.0000", "kg")).toBe("0");
    });
  });
});

/**
 * F4-CART-02 — sumar cantidades en el carrito.
 *
 * Escanear el mismo código dos veces suma sobre el renglón que ya está. Si esa
 * suma se hiciera con `Number`, `0.1 + 0.2` daría `0.30000000000000004` y el
 * carrito mostraría una cantidad imposible en un producto que se pesa.
 */
describe("addQuantities", () => {
  it("suma enteros y decimales", () => {
    expect(addQuantities("1", "1")).toBe("2");
    expect(addQuantities("2.5", "0.5")).toBe("3");
    expect(addQuantities("0.250", "0.125")).toBe("0.375");
  });

  it("no arrastra el error de la coma flotante", () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(addQuantities("0.1", "0.2")).toBe("0.3");
  });

  it("conserva los cuatro decimales de la columna", () => {
    expect(addQuantities("0.0001", "0.0002")).toBe("0.0003");
  });

  it("un sumando a medio teclear vale cero, no NaN", () => {
    // El numpad produce "12." y "." mientras alguien escribe.
    expect(addQuantities("2", "")).toBe("2");
    expect(addQuantities("2", ".")).toBe("2");
    expect(addQuantities("2", "3.")).toBe("5");
  });
});

/**
 * El texto del numpad → el número que viaja en el POST. Un solo lugar donde
 * ocurre la conversión, y devuelve 0 en vez de NaN ante un estado intermedio:
 * un `NaN` en el cuerpo del cobro se vuelve `null` al serializar a JSON y el
 * API contesta un 422 que nadie sabe explicar.
 */
describe("parseQuantity", () => {
  it("convierte texto decimal a número", () => {
    expect(parseQuantity("2.5")).toBe(2.5);
    expect(parseQuantity("0.0001")).toBe(0.0001);
  });

  it("un valor a medio teclear vale cero, nunca NaN", () => {
    for (const texto of ["", ".", "12.", "abc", "-"]) {
      expect(Number.isNaN(parseQuantity(texto))).toBe(false);
    }
    expect(parseQuantity("12.")).toBe(12);
    expect(parseQuantity("abc")).toBe(0);
  });
});

/**
 * F4-TICKET — la cantidad con su unidad, en UNA sola función.
 *
 * Nació de un defecto que la prueba de punta a punta destapó en producción: el
 * carrito decía «1 piezas». Tres lugares distintos pluralizaban sin mirar la
 * cantidad —el carrito, el PDF de documentos y el ticket— porque cada uno
 * llamaba a `unitName(..., { plural: true })` por su cuenta.
 *
 * El arreglo vive acá y no en cada pantalla: mientras la decisión esté repetida,
 * el próximo lugar que imprima una cantidad va a repetir el error.
 */
describe("multiplyQuantities", () => {
  it("cantidad por factor sin coma flotante: 0.3 × 10 = 3.0000", () => {
    expect(multiplyQuantities("0.3", "10")).toBe("3.0000");
    expect(multiplyQuantities("5", "12")).toBe("60.0000");
    expect(multiplyQuantities("1.5", "0.25")).toBe("0.3750");
  });
});

/**
 * Lo destapó Carlos en producción (2026-09-12): «1 Bolsa 10Kg» salía como
 * «1.000 kilogramo». La cantidad va en la PRESENTACIÓN vendida, con su
 * equivalencia en la unidad base; la base (factor 1) se imprime como siempre.
 */
describe("formatSoldQuantity", () => {
  it("una presentación con factor lleva su nombre y la equivalencia en la unidad base", () => {
    expect(formatSoldQuantity("1", "kg", { name: "Bolsa 10Kg", factor: "10.0000" }, "es")).toBe(
      "1 Bolsa 10Kg (10 kilogramos)",
    );
    expect(formatSoldQuantity("5", "unit", { name: "Caja ×12", factor: "12" }, "es")).toBe(
      "5 Caja ×12 (60 piezas)",
    );
  });

  it("la base (factor 1) o sin presentación se imprime como siempre", () => {
    expect(formatSoldQuantity("0.3", "kg", { name: "Kilo", factor: "1" }, "es")).toBe(
      "0.300 kilogramos",
    );
    expect(formatSoldQuantity("2", "unit", null, "es")).toBe("2 piezas");
  });

  /** «Bolsa 1 Kg» vale justo un kilo: el ticket decía «5 kilogramos» (Carlos, 2026-12-23). */
  it("un empaque que vale 1 de algo que se pesa dice su nombre", () => {
    const bolsa = { name: "Bolsa 1 Kg", factor: "1.0000", isBase: false };
    expect(formatSoldQuantity("5", "kg", bolsa, "es")).toBe("5 Bolsa 1 Kg (5 kilogramos)");
    const kilo = { name: "Kilogramo", factor: "1.0000", isBase: true };
    expect(formatSoldQuantity("5", "kg", kilo, "es")).toBe("5 kilogramos");
  });

  it("si vale una pieza no se repite: «3 piezas», no «3 Paquete (3 piezas)»", () => {
    const paquete = { name: "Paquete", factor: "1", isBase: false };
    expect(formatSoldQuantity("3", "unit", paquete, "es")).toBe("3 piezas");
  });
});

describe("formatQuantityWithUnit", () => {
  it("usa el SINGULAR cuando hay exactamente uno", () => {
    expect(formatQuantityWithUnit("1", "unit", "es")).toBe("1 pieza");
    expect(formatQuantityWithUnit("1", "unit", "en")).toBe("1 piece");
  });

  it("usa el plural para todo lo demás, incluido el cero", () => {
    expect(formatQuantityWithUnit("2", "unit", "es")).toBe("2 piezas");
    // «0 pieza» no lo dice nadie.
    expect(formatQuantityWithUnit("0", "unit", "es")).toBe("0 piezas");
  });

  /**
   * Media pieza no existe, pero medio kilo sí — y en español un decimal va en
   * plural: «0.500 kilogramos», nunca «0.500 kilogramo».
   */
  it("un decimal va en plural y conserva la precisión de su unidad", () => {
    expect(formatQuantityWithUnit("0.5", "kg", "es")).toBe("0.500 kilogramos");
    expect(formatQuantityWithUnit("2.5", "kg", "en")).toBe("2.500 kilograms");
  });

  /**
   * `1.0000` ES uno: el singular lo decide el VALOR, no cuántos ceros trae el
   * texto que llegó de la base.
   */
  it("un uno con ceros de más sigue siendo singular", () => {
    expect(formatQuantityWithUnit("1.0000", "unit", "es")).toBe("1 pieza");
  });

  it("un kilo exacto también es singular, y va entero", () => {
    expect(formatQuantityWithUnit("1", "kg", "es")).toBe("1 kilogramo");
    expect(formatQuantityWithUnit("1.2", "kg", "es")).toBe("1.200 kilogramos");
  });
});
