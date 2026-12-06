import {
  canonicalModelHeader,
  type ExistingModel,
  type ModelCells,
  type ModelRowResolution,
  ModelRowResolver,
  modelCellsOf,
  modelHeaderLabels,
  readModelCells,
} from "./model-columns";

/**
 * F10-VARIANT-07 — las columnas del modelo en la planilla, sin base de datos.
 * Lo que toca la base (crear el modelo, sus variantes y el error del código
 * que ya es de otro producto) lo prueba `test/e2e/product-import-models`.
 */
describe("Columnas del modelo en la planilla (F10-VARIANT-07)", () => {
  const celdas = (parcial: Partial<ModelCells>): ModelCells => ({
    code: "",
    name: "",
    axis1: "",
    value1: "",
    axis2: "",
    value2: "",
    ...parcial,
  });

  const tenis: ExistingModel = {
    id: "m-1",
    code: "TENRUN",
    name: "Tenis Runner",
    axisNames: ["Talla", "Color"],
    variants: [
      { sku: "TENRUN-26-NEGRO", values: ["26", "Negro"] },
      { sku: "TENRUN-27-NEGRO", values: ["27", "Negro"] },
    ],
  };

  const gorra = (valor: string, extra: Partial<ModelCells> = {}) =>
    celdas({ code: "GORRA", name: "Gorra", axis1: "Color", value1: valor, ...extra });

  /** Resuelve y, si pasa, guarda: lo que hace la importación con un renglón sin otros errores. */
  const leer = (
    resolver: ModelRowResolver,
    cells: ModelCells,
    given = { sku: "", name: "" },
  ): ModelRowResolution => {
    const resuelto = resolver.resolve(cells, given);
    if (resuelto.ok) resolver.commit(resuelto.pending);
    return resuelto;
  };

  const errorDe = (resuelto: ModelRowResolution) => (resuelto.ok ? null : resuelto.error);

  describe("encabezados y celdas", () => {
    it("los encabezados van en español o en inglés, y cualquiera de los dos se lee como la clave", () => {
      expect(modelHeaderLabels("es")).toEqual([
        "codigo_de_modelo",
        "nombre_de_modelo",
        "eje_1",
        "valor_1",
        "eje_2",
        "valor_2",
      ]);
      expect(modelHeaderLabels("en")).toEqual([
        "model_code",
        "model_name",
        "axis_1",
        "value_1",
        "axis_2",
        "value_2",
      ]);
      expect(canonicalModelHeader(" Model_Code ")).toBe("codigo_de_modelo");
      expect(canonicalModelHeader("VALOR_2")).toBe("valor_2");
      expect(canonicalModelHeader("Talla")).toBe("Talla");
    });

    it("un producto sin modelo deja vacías sus seis celdas; una variante, su modelo y sus valores", () => {
      expect(modelCellsOf({ model: null, variantValue1: null, variantValue2: null })).toEqual([
        "",
        "",
        "",
        "",
        "",
        "",
      ]);
      expect(
        modelCellsOf({
          model: { code: "GORRA", name: "Gorra", axis1Name: "Color", axis2Name: null },
          variantValue1: "Rojo",
          variantValue2: null,
        }),
      ).toEqual(["GORRA", "Gorra", "Color", "Rojo", "", ""]);
    });

    it("un renglón con las seis celdas vacías no tiene modelo", () => {
      expect(readModelCells(() => "")).toBeNull();
      expect(readModelCells((column) => (column === "valor_1" ? "M" : ""))).toEqual(
        celdas({ value1: "M" }),
      );
    });
  });

  describe("cada renglón con modelo", () => {
    it("sin sku ni nombre, los saca del modelo y sus valores; escritos, se respetan", () => {
      const resolver = new ModelRowResolver([]);
      expect(leer(resolver, gorra("Azul marino"))).toMatchObject({
        ok: true,
        row: {
          sku: "GORRA-AZULMARINO",
          name: "Gorra · Azul marino",
          modelCode: "GORRA",
          values: ["Azul marino"],
          isNew: true,
        },
      });
      expect(leer(resolver, gorra("Rojo"), { sku: "GOR-R", name: "Gorra roja" })).toMatchObject({
        ok: true,
        row: { sku: "GOR-R", name: "Gorra roja", isNew: true },
      });
    });

    it("una combinación repetida en el archivo, aunque se escriba distinto, es error de su renglón", () => {
      const resolver = new ModelRowResolver([]);
      leer(resolver, gorra("Rojo"));
      expect(errorDe(leer(resolver, gorra(" ROJO ")))).toEqual({
        field: "valor_1",
        message: "products.import_model_combination_repeated",
        args: { model: "GORRA" },
        itemCode: "GORRA-ROJO",
      });
    });

    it("un renglón que cae por otra regla no le reserva su combinación a nadie", () => {
      const resolver = new ModelRowResolver([]);
      // Se resuelve, pero la importación lo descarta (su precio, su impuesto…): no hay `commit`.
      expect(resolver.resolve(gorra("Rojo"), { sku: "", name: "" }).ok).toBe(true);
      expect(leer(resolver, gorra("Rojo")).ok).toBe(true);
      expect(resolver.definition("GORRA")).toEqual({
        code: "GORRA",
        name: "Gorra",
        axisNames: ["Color"],
      });
    });

    it("la combinación que ya tiene el modelo con su mismo código la actualiza; con otro, es repetida", () => {
      const resolver = new ModelRowResolver([tenis]);
      const tenisCon = (talla: string, color: string) =>
        celdas({ code: "tenrun", axis1: "talla", value1: talla, axis2: "COLOR", value2: color });

      expect(leer(resolver, tenisCon("26", "negro"))).toMatchObject({
        ok: true,
        row: { sku: "TENRUN-26-NEGRO", values: ["26", "Negro"], isNew: false },
      });
      expect(
        errorDe(leer(resolver, tenisCon("27", "Negro"), { sku: "OTRO-27", name: "" })),
      ).toEqual({
        field: "valor_1",
        message: "products.import_model_combination_repeated",
        args: { model: "TENRUN" },
        itemCode: "OTRO-27",
      });
      // Un valor nuevo se agrega con la escritura que ya tenía el modelo en el otro eje.
      expect(leer(resolver, tenisCon("28", "NEGRO"))).toMatchObject({
        ok: true,
        row: { sku: "TENRUN-28-NEGRO", name: "Tenis Runner · 28 · Negro", isNew: true },
      });
    });

    it("los ejes tienen que ser los del modelo: ni otro nombre ni uno de más o de menos", () => {
      const resolver = new ModelRowResolver([tenis]);
      const mismatch = (field: string) => ({
        field,
        message: "products.import_model_axis_mismatch",
        args: { model: "TENRUN", axes: "Talla, Color" },
      });
      expect(
        errorDe(
          leer(
            resolver,
            celdas({
              code: "TENRUN",
              axis1: "Medida",
              value1: "30",
              axis2: "Color",
              value2: "Negro",
            }),
          ),
        ),
      ).toEqual(mismatch("eje_1"));
      expect(
        errorDe(leer(resolver, celdas({ code: "TENRUN", axis1: "Talla", value1: "29" }))),
      ).toEqual(mismatch("eje_2"));

      leer(resolver, gorra("Rojo"));
      expect(errorDe(leer(resolver, gorra("Rojo", { axis2: "Talla", value2: "Única" })))).toEqual({
        field: "eje_2",
        message: "products.import_model_axis_mismatch",
        args: { model: "GORRA", axes: "Color" },
      });
    });

    it("el eje y su valor van en pareja, y el primero es obligatorio", () => {
      const resolver = new ModelRowResolver([]);
      const falta = (field: string) => ({ field, message: "products.import_model_axis_missing" });
      expect(errorDe(leer(resolver, gorra("")))).toEqual(falta("valor_1"));
      expect(errorDe(leer(resolver, gorra("Rojo", { axis1: "" })))).toEqual(falta("eje_1"));
      expect(errorDe(leer(resolver, gorra("Rojo", { value2: "M" })))).toEqual(falta("eje_2"));
      expect(errorDe(leer(resolver, gorra("Rojo", { axis2: "Talla" })))).toEqual(falta("valor_2"));
    });

    it("un modelo nuevo necesita su código, su nombre y dos ejes con nombres distintos", () => {
      const resolver = new ModelRowResolver([]);
      expect(errorDe(leer(resolver, celdas({ axis1: "Talla", value1: "M" })))).toEqual({
        field: "codigo_de_modelo",
        message: "products.import_model_code_missing",
      });
      expect(errorDe(leer(resolver, gorra("Rojo", { name: "" })))).toEqual({
        field: "nombre_de_modelo",
        message: "products.import_model_name_missing",
      });
      expect(errorDe(leer(resolver, gorra("Rojo", { axis2: " color ", value2: "Azul" })))).toEqual({
        field: "eje_2",
        message: "products.model_axis_repeated",
      });
    });

    it("los límites del modelo valen también en la planilla", () => {
      const resolver = new ModelRowResolver([]);
      expect(errorDe(leer(resolver, gorra("Rojo", { code: "X".repeat(21) })))).toEqual({
        field: "codigo_de_modelo",
        message: "validation.max_length",
        args: { max: 20 },
      });
      expect(errorDe(leer(resolver, gorra("R".repeat(21))))).toEqual({
        field: "valor_1",
        message: "validation.max_length",
        args: { max: 20 },
      });
      expect(errorDe(leer(resolver, gorra("Rojo", { axis1: "E".repeat(31) })))).toEqual({
        field: "eje_1",
        message: "validation.max_length",
        args: { max: 30 },
      });
    });

    it("un modelo lleva hasta 200 variantes, contando las que ya tiene", () => {
      const casiLleno: ExistingModel = {
        id: "m-2",
        code: "CALC",
        name: "Calceta",
        axisNames: ["Talla"],
        variants: Array.from({ length: 199 }, (_, i) => ({
          sku: `CALC-${i}`,
          values: [String(i)],
        })),
      };
      const resolver = new ModelRowResolver([casiLleno]);
      const calceta = (talla: string) => celdas({ code: "CALC", axis1: "Talla", value1: talla });
      expect(leer(resolver, calceta("T-1")).ok).toBe(true);
      expect(errorDe(leer(resolver, calceta("T-2")))).toEqual({
        field: "valor_1",
        message: "products.model_too_many_variants",
        itemCode: "CALC-T-2",
      });
    });
  });
});
