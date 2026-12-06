import { z } from "zod";
import { normalizeCode } from "./code";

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

/** La regla del nombre de un PRODUCTO: se recorta, de 1 a 200 caracteres (la del API). */
export const productNameSchema = z.string().trim().min(1).max(200);

/**
 * Los límites del modelo están hechos para que la variante más larga quepa en
 * un producto, sin truncar nada:
 * - SKU: 20 del código + 2 × (guion + 20 del valor) = 62 ≤ 64;
 * - nombre: 150 del modelo + 2 × (« · » + 20 del valor) = 196 ≤ 200.
 */
export const PRODUCT_MODEL_MAX_AXES = 2;
export const PRODUCT_MODEL_CODE_MAX = 20;
export const PRODUCT_MODEL_NAME_MAX = 150;
export const VARIANT_AXIS_NAME_MAX = 30;
export const VARIANT_VALUE_MAX = 20;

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
const variantValueSchema = z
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
  return combos.map((values) => ({
    values,
    name: [model.name, ...values].join(NAME_SEPARATOR),
    sku: [model.code, ...values].map(skuFragment).join("-"),
  }));
}

/**
 * El modelo: un código (normalizado como cualquier código de catálogo), un
 * nombre y de uno a dos ejes. Además de cada campo, revisa la matriz que
 * saldría: dos combinaciones con el mismo SKU («B-C» con «D» y «B» con «C-D»)
 * o un SKU que ya no pasa la regla del producto (una «ß» sube a «SS» y crece)
 * se rechazan aquí, antes de crear ningún producto.
 */
export const productModelSchema = z
  .object({
    code: z.string().trim().min(1).max(PRODUCT_MODEL_CODE_MAX).transform(normalizeCode),
    name: z.string().trim().min(1).max(PRODUCT_MODEL_NAME_MAX),
    axes: z
      .array(variantAxisSchema)
      .min(1)
      .max(PRODUCT_MODEL_MAX_AXES, { message: "products.model_too_many_axes" }),
  })
  .superRefine((model, ctx) => {
    // Un valor repetido ya lo reporta su eje, en su renglón; aquí repetiría el
    // mismo error sin decir dónde.
    if (model.axes.some((axis) => repeatedValueIndexes(axis.values).length > 0)) return;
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
  });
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
