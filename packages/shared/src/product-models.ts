import { z } from "zod";
import { normalizeCode } from "./code";
import { hasValidMoneyScale, MONEY_MAX } from "./money";

/**
 * F10-VARIANT-01 — el contrato del MODELO con variantes (el módulo
 * `variants`, desde Plus).
 *
 * Cada variante es un producto COMPLETO, con su SKU, su código de barras, su
 * precio y su existencia; el modelo solo las agrupa (decisión de
 * F10-VARIANT-00, como Shopify). Por eso este archivo no inventa un segundo
 * producto: dice qué combinaciones salen de un modelo y con qué nombre y SKU
 * se dará de alta cada una, por la MISMA función que crea cualquier producto.
 *
 * El motor no sabe de ropa: los ejes se llaman como la tienda quiera
 * («Talla» y «Color» son la sugerencia; «Largo» o «Medida» también caben).
 * Hasta DOS ejes por modelo (Carlos, 2026-12-06: «hasta dos»); un pantalón
 * con cintura y largo los escribe como una sola talla («32/30»).
 */

/**
 * La regla del SKU de un PRODUCTO: se recorta, se colapsa el espacio interno y
 * sube a MAYÚSCULAS (`normalizeCode`, F9-SUPPCAT), de 1 a 64 caracteres. Es la
 * misma que `createProductSchema` y `updateProductSchema` del API; vive aquí
 * para que el SKU de cada variante pase exactamente esa regla.
 */
export const productSkuSchema = z.string().trim().min(1).max(64).transform(normalizeCode);

/**
 * El tope del nombre de un PRODUCTO (Carlos, 2026-12-30: eran 200). Con 120, un
 * ticket de 58 mm lo escribe en unos cuatro renglones.
 *
 * Se revisa al dar de alta y al CAMBIAR el nombre: los productos que ya tenían
 * uno más largo lo conservan, y se les puede editar todo lo demás.
 */
export const PRODUCT_NAME_MAX = 120;

/** La regla del nombre de un producto nuevo: se recorta, de 1 a `PRODUCT_NAME_MAX`. */
export const productNameSchema = z.string().trim().min(1).max(PRODUCT_NAME_MAX);

/**
 * La regla de un importe del catálogo (precio o costo): no negativo, que quepa
 * en `DECIMAL(14,2)` y con dos decimales a lo sumo. Los dos límites se revisan
 * por separado porque fallan por motivos distintos: «admite 2 decimales» sería
 * mentira si lo que se escribió fue un billón. El `moneyAmount()` del API es
 * este mismo esquema, así que el producto y el modelo no pueden divergir.
 */
export const productAmountSchema = z
  .number()
  .nonnegative()
  .max(MONEY_MAX, "products.amount_too_large")
  .refine(hasValidMoneyScale, { message: "products.too_many_decimals" });

/**
 * Los límites del modelo están hechos para que la variante más larga quepa sin
 * truncar nada:
 * - SKU: 20 del código + 2 × (guion + 20 del valor) = 62 ≤ 64;
 * - nombre: 150 del modelo + 2 × (« · » + 20 del valor) = 196 ≤ 200.
 *
 * El nombre de una variante lleva su propio tope, más alto que el de un
 * producto suelto, porque suma la talla y el color al nombre del modelo.
 */
export const PRODUCT_MODEL_MAX_AXES = 2;
export const PRODUCT_MODEL_CODE_MAX = 20;
export const PRODUCT_MODEL_NAME_MAX = 150;
export const VARIANT_NAME_MAX = 200;
export const VARIANT_AXIS_NAME_MAX = 30;
export const VARIANT_VALUE_MAX = 20;

/**
 * El tope de variantes de un modelo. 10 tallas × 8 colores ya son 80
 * productos: un modelo de cientos casi siempre es un error de captura, y
 * crearlo de una vez tardaría lo que dura una transacción.
 */
export const PRODUCT_MODEL_MAX_VARIANTS = 200;

/**
 * F10-VARIANT-14 — cuántos modelos ofrece la caja arriba de los productos al
 * buscar: son un atajo, no un catálogo. El API lo usa para saber de qué
 * modelos esconder las variantes en la lista (`groupModels`): el que no cabe
 * arriba deja sus variantes abajo, para que nada quede sin forma de venderse.
 */
export const POS_MODEL_RESULTS = 5;

/** Lo que separa el nombre del modelo de cada valor: «Tenis Runner · 26 · Negro». */
const NAME_SEPARATOR = " · ";

/**
 * Lo que aporta un texto al SKU: el código normalizado como cualquier código
 * de catálogo y sin espacios («Azul marino» → `AZULMARINO`). El guion se
 * reserva para separar las partes, así que el espacio se quita en lugar de
 * cambiarse por guion. Nada más se limpia: la regla del producto acepta la
 * diagonal y el punto, y borrarlos haría de «32/30» otro código.
 */
function skuFragment(text: string): string {
  return normalizeCode(text).replaceAll(" ", "");
}

/**
 * La clave con que se comparan dos valores de un eje: dos valores son el mismo
 * si darían el mismo SKU («Negro» y «negro», «Azul marino» y «AZUL  MARINO»).
 * El API la usa para saber si un valor que se agrega ya está, o si es uno
 * archivado que vuelve.
 */
export function variantValueKey(value: string): string {
  return skuFragment(value);
}

/** Las posiciones de los valores que repiten el SKU de uno anterior del mismo eje. */
function repeatedValueIndexes(values: readonly string[]): number[] {
  const seen = new Set<string>();
  return values.flatMap((value, index) => {
    const fragment = skuFragment(value);
    if (seen.has(fragment)) return [index];
    seen.add(fragment);
    return [];
  });
}

/** Un valor de un eje: recortado, con el espacio interno colapsado y no vacío. */
export const variantValueSchema = z
  .string()
  .trim()
  .min(1)
  .max(VARIANT_VALUE_MAX)
  .transform((value) => value.replace(/\s+/g, " "));

/**
 * Un eje del modelo: su nombre libre y sus valores, sin repetir. Dos valores
 * se repiten si darían el mismo SKU: «Negro» y «negro», o «Azul marino» y
 * «AZUL  MARINO», serían dos variantes que nadie distingue en caja.
 */
export const variantAxisSchema = z
  .object({
    name: z.string().trim().min(1).max(VARIANT_AXIS_NAME_MAX),
    values: z.array(variantValueSchema).min(1),
  })
  .superRefine((axis, ctx) => {
    for (const index of repeatedValueIndexes(axis.values)) {
      ctx.addIssue({
        code: "custom",
        message: "products.model_value_repeated",
        path: ["values", index],
      });
    }
  });
export type VariantAxis = z.output<typeof variantAxisSchema>;

/** Una combinación del modelo: sus valores en el orden de los ejes, y el nombre y el SKU de su producto. */
export interface VariantCombination {
  values: string[];
  name: string;
  sku: string;
}

/**
 * El nombre y el SKU de UNA variante: «Tenis Runner · 26 · Negro» y
 * `TENRUN-26-NEGRO`. Es lo que usa la matriz para cada combinación, y lo que
 * usa el API cuando un valor nuevo agrega variantes a un modelo que ya existe.
 * Recibe el código y el nombre ya validados (`productModelSchema`).
 */
export function variantIdentity(
  model: { code: string; name: string },
  values: readonly string[],
): { name: string; sku: string } {
  return {
    name: [model.name, ...values].join(NAME_SEPARATOR),
    sku: [model.code, ...values].map(skuFragment).join("-"),
  };
}

/** El producto cartesiano de los ejes, con el primer eje por fuera. */
function buildMatrix(model: {
  code: string;
  name: string;
  axes: readonly VariantAxis[];
}): VariantCombination[] {
  let combos: string[][] = [[]];
  for (const axis of model.axes) {
    combos = combos.flatMap((combo) => axis.values.map((value) => [...combo, value]));
  }
  return combos.map((values) => ({ values, ...variantIdentity(model, values) }));
}

/** Cuántas variantes saldrían de unos ejes: el producto de sus valores. */
function variantCount(axes: readonly VariantAxis[]): number {
  return axes.reduce((total, axis) => total * axis.values.length, 1);
}

/** Las posiciones de los ejes que repiten el nombre de uno anterior. */
function repeatedAxisIndexes(axes: readonly VariantAxis[]): number[] {
  const seen = new Set<string>();
  return axes.flatMap((axis, index) => {
    const key = axis.name.trim().toLocaleLowerCase();
    if (seen.has(key)) return [index];
    seen.add(key);
    return [];
  });
}

/** Lo que define a un modelo, sin las reglas que cruzan campos. */
const productModelShape = {
  code: z.string().trim().min(1).max(PRODUCT_MODEL_CODE_MAX).transform(normalizeCode),
  name: z.string().trim().min(1).max(PRODUCT_MODEL_NAME_MAX),
  axes: z
    .array(variantAxisSchema)
    .min(1)
    .max(PRODUCT_MODEL_MAX_AXES, { message: "products.model_too_many_axes" }),
};

/**
 * Las reglas que cruzan los ejes: dos ejes con el mismo nombre («Talla» y
 * « talla »), más de `PRODUCT_MODEL_MAX_VARIANTS` variantes, y la matriz que
 * saldría: dos combinaciones con el mismo SKU («B-C» con «D» y «B» con «C-D»)
 * o un SKU que ya no pasa la regla del producto (una «ß» sube a «SS» y crece).
 */
function refineModel(
  model: { code: string; name: string; axes: VariantAxis[] },
  ctx: z.RefinementCtx,
): void {
  for (const index of repeatedAxisIndexes(model.axes)) {
    ctx.addIssue({
      code: "custom",
      message: "products.model_axis_repeated",
      path: ["axes", index, "name"],
    });
  }
  // Un valor repetido ya lo reporta su eje, en su renglón; aquí repetiría el
  // mismo error sin decir dónde.
  if (model.axes.some((axis) => repeatedValueIndexes(axis.values).length > 0)) return;
  if (variantCount(model.axes) > PRODUCT_MODEL_MAX_VARIANTS) {
    ctx.addIssue({
      code: "custom",
      message: "products.model_too_many_variants",
      path: ["axes"],
    });
    return;
  }
  const skus = buildMatrix(model).map((variant) => variant.sku);
  if (skus.some((sku) => productSkuSchema.safeParse(sku).data !== sku)) {
    ctx.addIssue({
      code: "custom",
      message: "products.model_variant_sku_invalid",
      path: ["axes"],
    });
    return;
  }
  if (new Set(skus).size !== skus.length) {
    ctx.addIssue({
      code: "custom",
      message: "products.model_variant_sku_repeated",
      path: ["axes"],
    });
  }
}

/**
 * El modelo: un código (normalizado como cualquier código de catálogo), un
 * nombre y de uno a dos ejes. Además de cada campo, revisa lo que cruza los
 * ejes (`refineModel`) antes de crear ningún producto.
 */
export const productModelSchema = z.object(productModelShape).superRefine(refineModel);
export type ProductModelInput = z.input<typeof productModelSchema>;
export type ProductModel = z.output<typeof productModelSchema>;

/**
 * Las variantes de un modelo, en orden: el primer eje por fuera y el segundo
 * por dentro (24 Negro, 24 Blanco, 25 Negro…). Cada una con su nombre
 * («Tenis Runner · 26 · Negro») y su SKU (`TENRUN-26-NEGRO`). Valida el modelo
 * con `productModelSchema` y lanza su `ZodError` si no pasa: una matriz nunca
 * sale de un modelo inválido.
 */
export function variantMatrix(model: ProductModelInput): VariantCombination[] {
  return buildMatrix(productModelSchema.parse(model));
}

// ─────────────────────────────────────────────────────────────────────────
// F10-VARIANT-03 a 06 — las peticiones y las respuestas de `/product-models`
//
// Viven aquí para que el web arme sus formularios con las mismas reglas que
// el API revisa. Las rutas piden el módulo `variants` (402 sin él); leer pide
// `products:read` y escribir `products:manage`, como los productos.
// ─────────────────────────────────────────────────────────────────────────

/**
 * `POST /product-models`: el modelo y lo que comparten sus variantes. Cada
 * variante se da de alta por la MISMA función que cualquier producto, con
 * estos campos y su propio nombre y SKU; los valores por omisión son los del
 * alta de un producto. Sin código de barras: cada variante lleva el suyo y se
 * le pone después, como a cualquier producto.
 */
export const createProductModelSchema = z
  .object({
    ...productModelShape,
    baseUnit: z.string().trim().min(1).max(8).default("unit"),
    /** Dónde SUELE estar (pasillo, estante). Referencia: no parte el saldo. */
    location: z.string().trim().max(64).nullish(),
    stockMin: z.number().nonnegative().default(0),
    tracksLots: z.boolean().default(false),
    attributes: z.record(z.string(), z.unknown()).default({}),
    price: productAmountSchema.optional(),
    cost: productAmountSchema.optional(),
    /** El impuesto de las variantes; null o ausente = el default del negocio. */
    taxGroupId: z.uuid().nullable().optional(),
  })
  .superRefine(refineModel);
export type CreateProductModelInput = z.input<typeof createProductModelSchema>;
export type CreateProductModel = z.output<typeof createProductModelSchema>;

/** Los ejes de un modelo se nombran por su posición: 1 es el primero. */
const axisPositionSchema = z.union([z.literal(1), z.literal(2)]);

/**
 * `POST /product-models/:id/values`: agrega un valor a un eje y crea las
 * variantes que faltan. Un valor archivado que vuelve reactiva sus variantes
 * en lugar de duplicarlas.
 */
export const addProductModelValueSchema = z.object({
  axis: axisPositionSchema,
  value: variantValueSchema,
});
export type AddProductModelValue = z.output<typeof addProductModelValueSchema>;

/**
 * `DELETE /product-models/:id/values?axis=&value=`: quita un valor y archiva
 * sus variantes, si ninguna tiene existencia. Va en la consulta porque un
 * `DELETE` no lleva cuerpo; el eje llega como texto.
 */
export const removeProductModelValueQuerySchema = z.object({
  axis: z.coerce.number().pipe(axisPositionSchema),
  value: variantValueSchema,
});
export type RemoveProductModelValue = z.output<typeof removeProductModelValueQuerySchema>;

/**
 * `PATCH /product-models/:id/prices`: el mismo precio o costo para todas las
 * variantes del modelo, o solo para las elegidas (las tallas grandes, más
 * caras). `null` quita el precio o el costo, igual que en un producto.
 */
export const updateProductModelPricesSchema = z
  .object({
    price: productAmountSchema.nullable().optional(),
    cost: productAmountSchema.nullable().optional(),
    variantIds: z.array(z.uuid()).min(1).max(PRODUCT_MODEL_MAX_VARIANTS).optional(),
  })
  .refine((value) => value.price !== undefined || value.cost !== undefined, {
    message: "products.empty_update",
  });
export type UpdateProductModelPrices = z.output<typeof updateProductModelPricesSchema>;

/** `GET /product-models`: busca por nombre o código; sin archivados por omisión. */
export const listProductModelsQuerySchema = z.object({
  query: z.string().trim().max(200).optional(),
  includeArchived: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListProductModelsQuery = z.output<typeof listProductModelsQuerySchema>;

/** `GET /product-models/:id/stock`: sin sucursal, suma las del alcance del usuario. */
export const productModelStockQuerySchema = z.object({
  warehouseId: z.uuid().optional(),
});
export type ProductModelStockQuery = z.output<typeof productModelStockQuerySchema>;

/** Un modelo en el listado. */
export interface ProductModelSummary {
  id: string;
  code: string;
  name: string;
  /** Los nombres de sus ejes, en orden: «Talla», «Color». */
  axisNames: string[];
  /** Sus variantes sin archivar. */
  variantCount: number;
  archived: boolean;
}

/**
 * F10-VARIANT-11 — el modelo de una variante tal como lo trae cada producto de
 * `GET /products` (`model`, o `null` si el producto no es variante de nada).
 * Con `?modelId=` el listado deja solo las variantes de ese modelo.
 */
export interface ProductModelRef {
  id: string;
  code: string;
  name: string;
}

/** `GET /product-models`, paginado como el listado de productos. */
export interface ProductModelPage {
  total: number;
  page: number;
  pageSize: number;
  items: ProductModelSummary[];
}

/** Un eje con sus valores vigentes, en el orden en que se capturaron. */
export interface ProductModelAxis {
  name: string;
  values: string[];
}

/** Una variante: un producto completo, con su valor en cada eje. */
export interface ProductModelVariant {
  id: string;
  sku: string;
  name: string;
  /** Su valor en cada eje, en el orden de `axes`. */
  values: string[];
  /** Decimales en texto, como todo importe del API; los de la presentación predeterminada. */
  price: string | null;
  cost: string | null;
  barcode: string | null;
  /** Archivada = desactivada como producto: no se ofrece, pero conserva su historia. */
  archived: boolean;
}

/** `GET /product-models/:id`, y la respuesta de las escrituras del modelo. */
export interface ProductModelDetail {
  id: string;
  code: string;
  name: string;
  archived: boolean;
  /** Los ejes con sus valores vigentes (los de alguna variante sin archivar). */
  axes: ProductModelAxis[];
  /** Todas sus variantes, también las archivadas, en el orden de los ejes. */
  variants: ProductModelVariant[];
}

/** La existencia de una variante sin archivar. */
export interface ProductModelStockCell {
  id: string;
  sku: string;
  values: string[];
  /** Decimal en texto: la suma de las sucursales que se consultaron. */
  quantity: string;
}

/** `GET /product-models/:id/stock`: la tabla de ejes con la existencia de cada variante. */
export interface ProductModelStock {
  id: string;
  code: string;
  name: string;
  /** La sucursal pedida, o `null` si se sumaron todas las del alcance. */
  warehouseId: string | null;
  axes: ProductModelAxis[];
  variants: ProductModelStockCell[];
}
