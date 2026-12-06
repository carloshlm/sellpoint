import {
  type Locale,
  PRODUCT_MODEL_CODE_MAX,
  PRODUCT_MODEL_MAX_VARIANTS,
  PRODUCT_MODEL_NAME_MAX,
  productModelSchema,
  productSkuSchema,
  VARIANT_AXIS_NAME_MAX,
  VARIANT_VALUE_MAX,
  variantAxisSchema,
  variantIdentity,
  variantValueKey,
  variantValueSchema,
} from "@sellpoint/shared";
import { axisNameKey } from "../product-models.service";

/**
 * F10-VARIANT-07 — las columnas del modelo en la planilla de productos.
 *
 * Solo existen con el módulo encendido: el plan trae `variants` y el dueño
 * encendió «Usar modelos con tallas y colores». Sin él, ni la plantilla ni la
 * importación las conocen: una columna de más se ignora, como siempre.
 *
 * Cada renglón con modelo es UNA variante, es decir, un producto completo
 * con su precio, su código de barras y su existencia. Los renglones con el
 * mismo código de modelo se agrupan en él: lo crean si no existe, con los
 * ejes de su primer renglón, o le agregan sus combinaciones si ya existe.
 *
 * Las claves van en español, como las demás columnas de la plantilla; en
 * inglés se escribe su etiqueta, y la importación entiende las dos.
 */
export const MODEL_COLUMNS = [
  "codigo_de_modelo",
  "nombre_de_modelo",
  "eje_1",
  "valor_1",
  "eje_2",
  "valor_2",
] as const;
export type ModelColumn = (typeof MODEL_COLUMNS)[number];

const ENGLISH_LABELS: Record<ModelColumn, string> = {
  codigo_de_modelo: "model_code",
  nombre_de_modelo: "model_name",
  eje_1: "axis_1",
  valor_1: "value_1",
  eje_2: "axis_2",
  valor_2: "value_2",
};

/** Cualquier forma de escribir el encabezado (clave o etiqueta, en cualquier caja) → la clave. */
const KEY_BY_HEADER = new Map<string, ModelColumn>(
  MODEL_COLUMNS.flatMap((key) => [
    [key, key],
    [ENGLISH_LABELS[key], key],
  ]),
);

/** Los encabezados del modelo en el idioma pedido; en español son las claves mismas. */
export function modelHeaderLabels(locale: Locale): string[] {
  return MODEL_COLUMNS.map((key) => (locale === "en" ? ENGLISH_LABELS[key] : key));
}

/** Un encabezado del archivo → la clave interna si es una columna del modelo; si no, tal cual. */
export function canonicalModelHeader(cell: string): string {
  return KEY_BY_HEADER.get(cell.trim().toLowerCase()) ?? cell;
}

/** Lo que el producto guarda de su modelo, tal como lo lee la plantilla. */
export interface ProductModelLink {
  variantValue1: string | null;
  variantValue2: string | null;
  model: { code: string; name: string; axis1Name: string; axis2Name: string | null } | null;
}

/** Las seis celdas del modelo de un producto, en el orden de `MODEL_COLUMNS`; vacías si no es variante. */
export function modelCellsOf(product: ProductModelLink): string[] {
  const { model } = product;
  if (model === null) {
    return MODEL_COLUMNS.map(() => "");
  }
  return [
    model.code,
    model.name,
    model.axis1Name,
    product.variantValue1 ?? "",
    model.axis2Name ?? "",
    product.variantValue2 ?? "",
  ];
}

/**
 * El renglón de EJEMPLO de una variante, para la plantilla de un negocio sin
 * productos (la del producto suelto ya existe). Enseña que el código interno
 * y el nombre salen del modelo y sus valores.
 */
export function modelExample(locale: Locale): {
  sku: string;
  name: string;
  cells: string[];
} {
  const ejemplo =
    locale === "en"
      ? { code: "TSHIRT", name: "Basic T-shirt", axes: ["Size", "Color"], values: ["M", "Black"] }
      : {
          code: "PLAYERA",
          name: "Playera básica",
          axes: ["Talla", "Color"],
          values: ["M", "Negro"],
        };
  const { sku, name } = variantIdentity(ejemplo, ejemplo.values);
  return {
    sku,
    name,
    cells: [
      ejemplo.code,
      ejemplo.name,
      ejemplo.axes[0] ?? "",
      ejemplo.values[0] ?? "",
      ejemplo.axes[1] ?? "",
      ejemplo.values[1] ?? "",
    ],
  };
}

/** Lo que trae un renglón en las columnas del modelo, ya recortado. */
export interface ModelCells {
  code: string;
  name: string;
  axis1: string;
  value1: string;
  axis2: string;
  value2: string;
}

/** Las celdas del modelo de un renglón, o `null` si vienen todas vacías: un renglón sin modelo. */
export function readModelCells(value: (column: ModelColumn) => string): ModelCells | null {
  const cells: ModelCells = {
    code: value("codigo_de_modelo"),
    name: value("nombre_de_modelo"),
    axis1: value("eje_1"),
    value1: value("valor_1"),
    axis2: value("eje_2"),
    value2: value("valor_2"),
  };
  return Object.values(cells).every((cell) => cell === "") ? null : cells;
}

/** Un modelo que ya existe, con todas sus variantes (también las archivadas). */
export interface ExistingModel {
  id: string;
  code: string;
  name: string;
  axisNames: string[];
  variants: { sku: string; values: string[] }[];
}

/** El error de un renglón, con la columna que lo explica. */
export interface ModelRowError {
  field: ModelColumn | "sku";
  message: string;
  args?: Record<string, unknown>;
  /** El código interno que salió del modelo, para encontrar el renglón aunque su celda esté vacía. */
  itemCode?: string;
}

/** Un renglón con modelo que pasó sus reglas: la variante que describe. */
export interface ModelRow {
  /** El código interno escrito o, si vino vacío, el que sale del modelo y sus valores. */
  sku: string;
  /** El nombre escrito o, si vino vacío, «Modelo · valor · valor». */
  name: string;
  modelCode: string;
  /** Sus valores en el orden de los ejes, con la escritura que ya tenía el modelo. */
  values: string[];
  /**
   * `false` si la combinación ya es del modelo con ese mismo código interno:
   * el renglón actualiza esa variante, como cualquier producto que ya existe.
   */
  isNew: boolean;
}

/** Lo que un renglón válido le deja al modelo; se guarda con `commit` cuando pasa TODAS sus reglas. */
export interface PendingModelRow {
  state: ModelState;
  comboKey: string;
  values: string[];
  isNew: boolean;
  sku: string;
}

export type ModelRowResolution =
  | { ok: true; row: ModelRow; pending: PendingModelRow }
  | { ok: false; error: ModelRowError };

/** Un modelo mientras se leen los renglones: el de la base o el que nace en el archivo. */
export interface ModelState {
  code: string;
  name: string;
  axisNames: string[];
  /** La combinación (sus claves) → el código interno de la variante que ya la tiene. */
  combos: Map<string, { sku: string; existing: boolean }>;
  /** Por eje: la clave de un valor → la primera forma en que se escribió. */
  spellings: Map<string, string>[];
  variantCount: number;
}

/** Lo que el modelo necesita para nacer o crecer al escribir. */
export interface ModelDefinition {
  code: string;
  name: string;
  axisNames: string[];
}

const axisNameSchema = variantAxisSchema.shape.name;
const modelCodeSchema = productModelSchema.shape.code;
const modelNameSchema = productModelSchema.shape.name;

/** La clave de una combinación: dos valores que darían el mismo SKU son el mismo. */
function comboKeyOf(values: readonly string[]): string {
  return JSON.stringify(values.map(variantValueKey));
}

/**
 * Agrupa los renglones con modelo en su modelo, uno tras otro y en el orden
 * del archivo, con las reglas del API de modelos (`productModelSchema` y sus
 * límites): un renglón por combinación, los mismos ejes que el modelo y hasta
 * `PRODUCT_MODEL_MAX_VARIANTS` variantes.
 *
 * `resolve` no cambia nada: el renglón todavía puede caer por otra regla de
 * la planilla (su precio, su impuesto…). Solo cuando pasa todas, `commit`
 * deja su combinación en el modelo, y un renglón con error no le reserva a
 * nadie su combinación ni define los ejes de un modelo nuevo.
 */
export class ModelRowResolver {
  private readonly models = new Map<string, ModelState>();

  constructor(existing: readonly ExistingModel[]) {
    for (const model of existing) {
      const spellings = model.axisNames.map(() => new Map<string, string>());
      const combos = new Map<string, { sku: string; existing: boolean }>();
      for (const variant of model.variants) {
        combos.set(comboKeyOf(variant.values), { sku: variant.sku, existing: true });
        variant.values.forEach((value, axis) => {
          const key = variantValueKey(value);
          if (!spellings[axis]?.has(key)) spellings[axis]?.set(key, value);
        });
      }
      this.models.set(model.code, {
        code: model.code,
        name: model.name,
        axisNames: model.axisNames,
        combos,
        spellings,
        variantCount: model.variants.length,
      });
    }
  }

  /** El modelo de un código, como quedó con los renglones que pasaron: el de la base o el del archivo. */
  definition(code: string): ModelDefinition | undefined {
    const state = this.models.get(code);
    return state === undefined
      ? undefined
      : { code: state.code, name: state.name, axisNames: state.axisNames };
  }

  /**
   * Las reglas del renglón, sin guardar nada. `given` es lo que trae en las
   * columnas `sku` y `nombre` (el sku ya normalizado); vacías, salen del
   * modelo y sus valores.
   */
  resolve(cells: ModelCells, given: { sku: string; name: string }): ModelRowResolution {
    const fail = (
      field: ModelRowError["field"],
      message: string,
      extra: Pick<ModelRowError, "args" | "itemCode"> = {},
    ): ModelRowResolution => ({ ok: false, error: { field, message, ...extra } });

    if (cells.code === "") {
      return fail("codigo_de_modelo", "products.import_model_code_missing");
    }
    const code = modelCodeSchema.safeParse(cells.code);
    if (!code.success) {
      return fail("codigo_de_modelo", "validation.max_length", {
        args: { max: PRODUCT_MODEL_CODE_MAX },
      });
    }
    const modelName = cells.name === "" ? null : modelNameSchema.safeParse(cells.name);
    if (modelName?.success === false) {
      return fail("nombre_de_modelo", "validation.max_length", {
        args: { max: PRODUCT_MODEL_NAME_MAX },
      });
    }

    // El primer eje siempre; el segundo, con su valor o sin nada.
    const pares = [
      { axis: cells.axis1, value: cells.value1, fields: ["eje_1", "valor_1"] as const },
      { axis: cells.axis2, value: cells.value2, fields: ["eje_2", "valor_2"] as const },
    ].filter((par, index) => index === 0 || par.axis !== "" || par.value !== "");
    const axes: { name: string; value: string }[] = [];
    for (const par of pares) {
      const [axisField, valueField] = par.fields;
      if (par.axis === "") return fail(axisField, "products.import_model_axis_missing");
      if (par.value === "") return fail(valueField, "products.import_model_axis_missing");
      const name = axisNameSchema.safeParse(par.axis);
      if (!name.success) {
        return fail(axisField, "validation.max_length", { args: { max: VARIANT_AXIS_NAME_MAX } });
      }
      const value = variantValueSchema.safeParse(par.value);
      if (!value.success) {
        return fail(valueField, "validation.max_length", { args: { max: VARIANT_VALUE_MAX } });
      }
      axes.push({ name: name.data, value: value.data });
    }
    const axisNames = axes.map((axis) => axis.name);

    const known = this.models.get(code.data);
    if (known === undefined) {
      // Un modelo nuevo nace con el nombre y los ejes de su primer renglón válido.
      if (modelName === null) {
        return fail("nombre_de_modelo", "products.import_model_name_missing");
      }
      if (axisNames.length === 2 && axisNameKey(axisNames[0]) === axisNameKey(axisNames[1])) {
        return fail("eje_2", "products.model_axis_repeated");
      }
    } else {
      const largo = Math.max(known.axisNames.length, axisNames.length);
      for (let axis = 0; axis < largo; axis += 1) {
        if (axisNameKey(known.axisNames[axis]) !== axisNameKey(axisNames[axis])) {
          return fail(axis === 0 ? "eje_1" : "eje_2", "products.import_model_axis_mismatch", {
            args: { model: known.code, axes: known.axisNames.join(", ") },
          });
        }
      }
    }
    const state: ModelState = known ?? {
      code: code.data,
      name: modelName?.data ?? "",
      axisNames,
      combos: new Map(),
      spellings: axisNames.map(() => new Map()),
      variantCount: 0,
    };

    // «negro» en un modelo que ya tiene «Negro» es el mismo valor, con su escritura de siempre.
    const values = axes.map(
      (axis, index) => state.spellings[index]?.get(variantValueKey(axis.value)) ?? axis.value,
    );
    const derived = variantIdentity(state, values);
    const sku = given.sku || derived.sku;
    const name = given.name || derived.name;
    if (given.sku === "" && productSkuSchema.safeParse(derived.sku).data !== derived.sku) {
      return fail("sku", "products.model_variant_sku_invalid", { itemCode: derived.sku });
    }

    const comboKey = comboKeyOf(values);
    const ocupada = state.combos.get(comboKey);
    if (ocupada !== undefined) {
      // La misma variante con su mismo código interno: el renglón la actualiza.
      if (ocupada.existing && ocupada.sku === sku) {
        return {
          ok: true,
          row: { sku, name, modelCode: state.code, values, isNew: false },
          pending: { state, comboKey, values, isNew: false, sku },
        };
      }
      return fail("valor_1", "products.import_model_combination_repeated", {
        args: { model: state.code },
        itemCode: sku,
      });
    }
    if (state.variantCount >= PRODUCT_MODEL_MAX_VARIANTS) {
      return fail("valor_1", "products.model_too_many_variants", { itemCode: sku });
    }

    return {
      ok: true,
      row: { sku, name, modelCode: state.code, values, isNew: true },
      pending: { state, comboKey, values, isNew: true, sku },
    };
  }

  /** Deja en su modelo la combinación de un renglón que pasó todas las reglas de la planilla. */
  commit(pending: PendingModelRow): void {
    const { state } = pending;
    this.models.set(state.code, state);
    if (!pending.isNew) {
      return;
    }
    state.combos.set(pending.comboKey, { sku: pending.sku, existing: false });
    state.variantCount += 1;
    pending.values.forEach((value, axis) => {
      const key = variantValueKey(value);
      if (!state.spellings[axis]?.has(key)) state.spellings[axis]?.set(key, value);
    });
  }
}
