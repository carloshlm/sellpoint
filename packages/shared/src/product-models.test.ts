import { describe, expect, it } from "vitest";
import {
  PRODUCT_MODEL_CODE_MAX,
  PRODUCT_MODEL_NAME_MAX,
  productModelSchema,
  productNameSchema,
  productSkuSchema,
  VARIANT_VALUE_MAX,
  variantMatrix,
} from "./product-models";

/**
 * F10-VARIANT-01 — el contrato del modelo con variantes. Cada variante es un
 * producto completo y el modelo solo las agrupa: por eso cada combinación
 * sale con el nombre y el SKU con que se dará de alta su producto, y ese SKU
 * tiene que pasar la MISMA regla que el SKU de cualquier producto.
 */
const tenis = {
  code: "tenrun",
  name: "Tenis Runner",
  axes: [
    { name: "Talla", values: ["24", "25", "26"] },
    { name: "Color", values: ["Negro", "Blanco"] },
  ],
};

/** Los mensajes de un rechazo, con la ruta del campo que lo causó. */
function issuesOf(input: unknown): { path: string; message: string }[] {
  const result = productModelSchema.safeParse(input);
  if (result.success) return [];
  return result.error.issues.map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
  }));
}

describe("la regla del SKU y del nombre de un producto", () => {
  it("el SKU se recorta y sube a MAYÚSCULAS, de 1 a 64 caracteres, con punto y diagonal", () => {
    expect(productSkuSchema.parse("  ref.1234/a ")).toBe("REF.1234/A");
    expect(productSkuSchema.safeParse("   ").success).toBe(false);
    expect(productSkuSchema.safeParse("A".repeat(64)).success).toBe(true);
    expect(productSkuSchema.safeParse("A".repeat(65)).success).toBe(false);
  });

  it("el nombre se recorta, de 1 a 200 caracteres", () => {
    expect(productNameSchema.parse("  Tenis Runner ")).toBe("Tenis Runner");
    expect(productNameSchema.safeParse("").success).toBe(false);
    expect(productNameSchema.safeParse("a".repeat(200)).success).toBe(true);
    expect(productNameSchema.safeParse("a".repeat(201)).success).toBe(false);
  });
});

describe("variantMatrix (F10-VARIANT-01)", () => {
  it("3 tallas × 2 colores dan 6 combinaciones, sin repetir", () => {
    const matrix = variantMatrix(tenis);

    expect(matrix.map((variant) => variant.values)).toEqual([
      ["24", "Negro"],
      ["24", "Blanco"],
      ["25", "Negro"],
      ["25", "Blanco"],
      ["26", "Negro"],
      ["26", "Blanco"],
    ]);
    expect(new Set(matrix.map((variant) => variant.sku)).size).toBe(6);
    expect(new Set(matrix.map((variant) => variant.name)).size).toBe(6);
    expect(matrix[4]).toEqual({
      values: ["26", "Negro"],
      name: "Tenis Runner · 26 · Negro",
      sku: "TENRUN-26-NEGRO",
    });
  });

  it("un solo eje funciona", () => {
    const matrix = variantMatrix({
      code: "PLB",
      name: "Playera Básica",
      axes: [{ name: "Talla", values: ["S", "M", "L"] }],
    });

    expect(matrix).toEqual([
      { values: ["S"], name: "Playera Básica · S", sku: "PLB-S" },
      { values: ["M"], name: "Playera Básica · M", sku: "PLB-M" },
      { values: ["L"], name: "Playera Básica · L", sku: "PLB-L" },
    ]);
  });

  it("el nombre del eje es libre («Largo», «Medida») y no puede ir vacío", () => {
    const conEjes = (names: string[]) => ({
      ...tenis,
      axes: names.map((name) => ({ name, values: ["1"] })),
    });

    expect(productModelSchema.safeParse(conEjes(["Medida", "Largo"])).success).toBe(true);
    expect(productModelSchema.parse(conEjes([" Medida "])).axes[0]?.name).toBe("Medida");
    expect(issuesOf(conEjes(["   "])).map((issue) => issue.path)).toEqual(["axes.0.name"]);
  });

  it("un valor repetido dentro del eje se rechaza, aunque cambien las mayúsculas o los espacios", () => {
    const conColores = (values: string[]) => ({
      ...tenis,
      axes: [tenis.axes[0], { name: "Color", values }],
    });

    expect(issuesOf(conColores(["Negro", "Blanco", "negro"]))).toEqual([
      { path: "axes.1.values.2", message: "products.model_value_repeated" },
    ]);
    expect(issuesOf(conColores(["Azul marino", "AZUL  MARINO"]))).toEqual([
      { path: "axes.1.values.1", message: "products.model_value_repeated" },
    ]);
    expect(() => variantMatrix(conColores(["Negro", "negro"]))).toThrow();
  });

  it("un valor vacío se rechaza, y un eje sin valores también", () => {
    const conColores = (values: string[]) => ({
      ...tenis,
      axes: [tenis.axes[0], { name: "Color", values }],
    });

    expect(issuesOf(conColores(["Negro", "   "])).map((issue) => issue.path)).toEqual([
      "axes.1.values.1",
    ]);
    expect(issuesOf(conColores([])).map((issue) => issue.path)).toEqual(["axes.1.values"]);
    expect(() => variantMatrix(conColores(["Negro", ""]))).toThrow();
  });

  it("los valores se recortan y su espacio interno se colapsa", () => {
    const matrix = variantMatrix({
      code: "PLB",
      name: "Playera",
      axes: [{ name: "Color", values: ["  Azul   marino "] }],
    });

    expect(matrix).toEqual([
      { values: ["Azul marino"], name: "Playera · Azul marino", sku: "PLB-AZULMARINO" },
    ]);
  });

  it("más de dos ejes se rechazan, y un modelo sin ejes también (S3)", () => {
    const tresEjes = { ...tenis, axes: [...tenis.axes, { name: "Largo", values: ["30"] }] };

    expect(issuesOf(tresEjes)).toEqual([{ path: "axes", message: "products.model_too_many_axes" }]);
    expect(() => variantMatrix(tresEjes)).toThrow();
    expect(issuesOf({ ...tenis, axes: [] }).map((issue) => issue.path)).toEqual(["axes"]);
  });

  it("el SKU sale en MAYÚSCULAS, sin espacios, y pasa la regla del SKU de producto", () => {
    const matrix = variantMatrix({
      code: " ten run ",
      name: "Tenis Runner",
      axes: [
        { name: "Talla", values: [" 26 ", "26.5"] },
        { name: "Color", values: ["Azul marino", "café"] },
      ],
    });

    expect(matrix.map((variant) => variant.sku)).toEqual([
      "TENRUN-26-AZULMARINO",
      "TENRUN-26-CAFÉ",
      "TENRUN-26.5-AZULMARINO",
      "TENRUN-26.5-CAFÉ",
    ]);
    for (const { sku } of matrix) {
      expect(sku).toBe(sku.toUpperCase());
      expect(sku).not.toMatch(/\s/);
      expect(productSkuSchema.parse(sku)).toBe(sku);
    }
  });

  it("la diagonal de «32/30» se queda en el SKU: la regla del producto la acepta", () => {
    const matrix = variantMatrix({
      code: "PAN-CL",
      name: "Pantalón Clásico",
      axes: [
        { name: "Talla", values: ["32/30", "34/32"] },
        { name: "Color", values: ["Azul"] },
      ],
    });

    expect(matrix.map((variant) => [variant.name, variant.sku])).toEqual([
      ["Pantalón Clásico · 32/30 · Azul", "PAN-CL-32/30-AZUL"],
      ["Pantalón Clásico · 34/32 · Azul", "PAN-CL-34/32-AZUL"],
    ]);
    for (const { sku } of matrix) expect(productSkuSchema.parse(sku)).toBe(sku);
  });

  it("el modelo más largo que se acepta da variantes que caben en un producto", () => {
    const largo = {
      code: "C".repeat(PRODUCT_MODEL_CODE_MAX),
      name: "N".repeat(PRODUCT_MODEL_NAME_MAX),
      axes: [
        { name: "Talla", values: ["T".repeat(VARIANT_VALUE_MAX)] },
        { name: "Color", values: ["c".repeat(VARIANT_VALUE_MAX)] },
      ],
    };

    const [variant] = variantMatrix(largo);
    expect(variant).toBeDefined();
    expect(productSkuSchema.parse(variant?.sku)).toBe(variant?.sku);
    expect(productNameSchema.parse(variant?.name)).toBe(variant?.name);

    expect(issuesOf({ ...largo, code: "C".repeat(PRODUCT_MODEL_CODE_MAX + 1) })).toHaveLength(1);
    expect(issuesOf({ ...largo, name: "N".repeat(PRODUCT_MODEL_NAME_MAX + 1) })).toHaveLength(1);
    expect(
      issuesOf({
        ...largo,
        axes: [{ name: "Talla", values: ["T".repeat(VARIANT_VALUE_MAX + 1)] }],
      }),
    ).toHaveLength(1);
  });

  it("dos combinaciones que darían el mismo SKU se rechazan", () => {
    // «B-C» con «D» y «B» con «C-D» dan los dos «M-B-C-D».
    const choque = {
      code: "M",
      name: "Modelo",
      axes: [
        { name: "Talla", values: ["B-C", "B"] },
        { name: "Color", values: ["D", "C-D"] },
      ],
    };

    expect(issuesOf(choque)).toEqual([
      { path: "axes", message: "products.model_variant_sku_repeated" },
    ]);
    expect(() => variantMatrix(choque)).toThrow();
  });

  it("un valor que al subir a MAYÚSCULAS ya no cabe en el SKU se rechaza", () => {
    // «ß» sube a «SS»: veinte caracteres escritos se vuelven cuarenta.
    const crece = {
      code: "C".repeat(PRODUCT_MODEL_CODE_MAX),
      name: "Modelo",
      axes: [
        { name: "Talla", values: ["ß".repeat(VARIANT_VALUE_MAX)] },
        { name: "Color", values: ["ß".repeat(VARIANT_VALUE_MAX)] },
      ],
    };

    expect(issuesOf(crece)).toEqual([
      { path: "axes", message: "products.model_variant_sku_invalid" },
    ]);
  });

  it("el código del modelo se normaliza como cualquier código de catálogo", () => {
    expect(productModelSchema.parse({ ...tenis, code: "  ten  run " }).code).toBe("TEN RUN");
  });
});
