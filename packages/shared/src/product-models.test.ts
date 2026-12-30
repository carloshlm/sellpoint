import { describe, expect, it } from "vitest";
import {
  addProductModelValueSchema,
  createProductModelSchema,
  listProductModelsQuerySchema,
  PRODUCT_MODEL_CODE_MAX,
  PRODUCT_MODEL_MAX_VARIANTS,
  PRODUCT_MODEL_NAME_MAX,
  PRODUCT_NAME_MAX,
  productAmountSchema,
  productModelSchema,
  productModelStockQuerySchema,
  productNameSchema,
  productSkuSchema,
  removeProductModelValueQuerySchema,
  updateProductModelPricesSchema,
  VARIANT_NAME_MAX,
  VARIANT_VALUE_MAX,
  variantIdentity,
  variantMatrix,
  variantValueKey,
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

  it("el nombre se recorta, de 1 a 120 caracteres", () => {
    expect(PRODUCT_NAME_MAX).toBe(120);
    expect(productNameSchema.parse("  Tenis Runner ")).toBe("Tenis Runner");
    expect(productNameSchema.safeParse("").success).toBe(false);
    expect(productNameSchema.safeParse("a".repeat(120)).success).toBe(true);
    expect(productNameSchema.safeParse("a".repeat(121)).success).toBe(false);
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
    // El nombre de una variante suma los valores de sus ejes: tiene su propio
    // tope, más alto que el de un producto suelto.
    expect(variant?.name.length).toBeGreaterThan(PRODUCT_NAME_MAX);
    expect(variant?.name.length).toBeLessThanOrEqual(VARIANT_NAME_MAX);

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

describe("los ejes y el tope del modelo (F10-VARIANT-03)", () => {
  it("dos ejes con el mismo nombre se rechazan, sin distinguir mayúsculas ni espacios de los extremos", () => {
    const conEjes = (names: string[]) => ({
      ...tenis,
      axes: names.map((name, index) => ({ name, values: [`V${index}`] })),
    });

    expect(issuesOf(conEjes(["Talla", " talla "]))).toEqual([
      { path: "axes.1.name", message: "products.model_axis_repeated" },
    ]);
    expect(issuesOf(conEjes(["Color", "COLOR"]))).toEqual([
      { path: "axes.1.name", message: "products.model_axis_repeated" },
    ]);
    expect(productModelSchema.safeParse(conEjes(["Talla", "Color"])).success).toBe(true);
  });

  it(`un modelo lleva hasta ${PRODUCT_MODEL_MAX_VARIANTS} variantes: 10 × 20 pasa y 201 no`, () => {
    const valores = (n: number) => Array.from({ length: n }, (_, i) => `V${i + 1}`);
    const conMatriz = (tallas: number, colores: number) => ({
      code: "M",
      name: "Modelo",
      axes: [
        { name: "Talla", values: valores(tallas) },
        { name: "Color", values: valores(colores) },
      ],
    });

    expect(PRODUCT_MODEL_MAX_VARIANTS).toBe(200);
    expect(variantMatrix(conMatriz(10, 20))).toHaveLength(200);
    expect(issuesOf(conMatriz(201, 1))).toEqual([
      { path: "axes", message: "products.model_too_many_variants" },
    ]);
    expect(issuesOf(conMatriz(15, 14))).toEqual([
      { path: "axes", message: "products.model_too_many_variants" },
    ]);
  });
});

describe("el nombre y el SKU de una sola variante", () => {
  it("variantIdentity da el mismo nombre y SKU que la matriz", () => {
    const matrix = variantMatrix(tenis);
    const modelo = productModelSchema.parse(tenis);

    for (const variant of matrix) {
      expect(variantIdentity(modelo, variant.values)).toEqual({
        name: variant.name,
        sku: variant.sku,
      });
    }
  });

  it("variantValueKey iguala los valores que darían el mismo SKU", () => {
    expect(variantValueKey("Azul marino")).toBe(variantValueKey("AZUL  MARINO"));
    expect(variantValueKey("negro")).toBe(variantValueKey("Negro"));
    expect(variantValueKey("Negro")).not.toBe(variantValueKey("Blanco"));
  });
});

describe("las peticiones de los modelos (F10-VARIANT-03 a 06)", () => {
  it("el alta lleva el modelo y lo que comparten sus variantes, con los valores por omisión del producto", () => {
    const alta = createProductModelSchema.parse({ ...tenis, price: 899, cost: 450.5 });

    expect(alta).toMatchObject({
      code: "TENRUN",
      name: "Tenis Runner",
      baseUnit: "unit",
      stockMin: 0,
      tracksLots: false,
      attributes: {},
      price: 899,
      cost: 450.5,
    });
  });

  it("el alta revisa el modelo igual que productModelSchema", () => {
    const repetido = {
      ...tenis,
      axes: [
        { name: "Talla", values: ["24"] },
        { name: "talla", values: ["25"] },
      ],
    };
    const result = createProductModelSchema.safeParse(repetido);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toEqual([
      "products.model_axis_repeated",
    ]);
  });

  it("un precio o un costo con más de dos decimales se rechaza, como en el producto", () => {
    const precio = createProductModelSchema.safeParse({ ...tenis, price: 10.555 });
    const enBloque = updateProductModelPricesSchema.safeParse({ cost: 1.001 });

    expect(precio.error?.issues.map((issue) => issue.message)).toEqual([
      "products.too_many_decimals",
    ]);
    expect(enBloque.error?.issues.map((issue) => issue.message)).toEqual([
      "products.too_many_decimals",
    ]);
    expect(productAmountSchema.safeParse(-1).success).toBe(false);
    expect(productAmountSchema.safeParse(12.5).success).toBe(true);
  });

  it("el precio en bloque pide el precio o el costo, y las variantes elegidas son opcionales", () => {
    const id = "8b5f8a0e-6c1d-4c3a-9a7e-2f4b1c0d9e11";

    expect(updateProductModelPricesSchema.parse({ price: 499 })).toEqual({ price: 499 });
    expect(updateProductModelPricesSchema.parse({ cost: null, variantIds: [id] })).toEqual({
      cost: null,
      variantIds: [id],
    });
    expect(updateProductModelPricesSchema.safeParse({}).error?.issues[0]?.message).toBe(
      "products.empty_update",
    );
    expect(updateProductModelPricesSchema.safeParse({ price: 1, variantIds: [] }).success).toBe(
      false,
    );
  });

  it("agregar un valor pide el eje (1 o 2) y un valor válido, recortado", () => {
    expect(addProductModelValueSchema.parse({ axis: 2, value: "  Azul   marino " })).toEqual({
      axis: 2,
      value: "Azul marino",
    });
    expect(addProductModelValueSchema.safeParse({ axis: 3, value: "Rojo" }).success).toBe(false);
    expect(addProductModelValueSchema.safeParse({ axis: 1, value: "  " }).success).toBe(false);
  });

  it("quitar un valor lo lee de la consulta: el eje llega como texto", () => {
    expect(removeProductModelValueQuerySchema.parse({ axis: "1", value: "32/30" })).toEqual({
      axis: 1,
      value: "32/30",
    });
    expect(removeProductModelValueQuerySchema.safeParse({ axis: "0", value: "M" }).success).toBe(
      false,
    );
  });

  it("el listado busca por texto, sin archivados por omisión y paginado", () => {
    expect(listProductModelsQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
    expect(
      listProductModelsQuerySchema.parse({ query: " run ", includeArchived: "true", page: "2" }),
    ).toEqual({ query: "run", includeArchived: true, page: 2, pageSize: 20 });
    expect(listProductModelsQuerySchema.safeParse({ pageSize: "101" }).success).toBe(false);
  });

  it("la existencia por variante acepta una sucursal opcional", () => {
    expect(productModelStockQuerySchema.parse({})).toEqual({});
    expect(productModelStockQuerySchema.safeParse({ warehouseId: "norte" }).success).toBe(false);
  });
});
