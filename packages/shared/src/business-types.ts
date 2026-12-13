import { z } from "zod";

/**
 * F10-BIZTYPE-01 — el tipo de negocio (el giro), un dato del PERFIL del
 * negocio como su país.
 *
 * Excepción acotada a la ley de genericidad (Carlos, 2026-11-27): el MOTOR
 * (catálogos, productos, inventario, venta, reportes) sigue sin saber de
 * giros. El tipo se permite con tres candados:
 * 1. Vive en ESTE archivo y en los textos (`common.businessTypes.<código>`).
 * 2. El código nunca pregunta «¿es restaurante?»: pregunta por un RASGO del
 *    tipo («¿atiende en mesa?») con `businessTypeHasTrait`.
 * 3. Una prueba vigila que nadie compare `businessType` contra un código, ni
 *    lea `BUSINESS_TYPE_TRAITS`, fuera de este archivo (F10-BIZTYPE-07).
 *
 * Es CÓDIGO y no una tabla, como `MODULE_KEYS`: la base guarda el código sin
 * CHECK, y un valor guardado que ya no esté en la lista se lee como «sin
 * tipo». Las etiquetas viven en los textos de cada idioma.
 */
export const BUSINESS_TYPES = [
  "restaurant",
  "cafe",
  "bakery",
  "grocery",
  "convenience",
  "fresh_food",
  "pharmacy",
  "stationery",
  "hardware",
  "clothing",
  "cosmetics",
  "beauty",
  "other",
] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];
export const businessTypeSchema = z.enum(BUSINESS_TYPES);

/**
 * Los rasgos de cada tipo: lo ÚNICO que el resto del código puede preguntar.
 * - `tableService` («atiende en mesa») decide a quién se le ofrece el módulo
 *   de mesas (F9-RESTO-33). El bar va dentro de `restaurant`.
 * - `sellsVariants` («vende un mismo modelo en tallas, colores o medidas»)
 *   decide a quién se le ofrece el módulo de modelos con variantes
 *   (F10-VARIANT-01; Carlos, 2026-12-06: ropa y calzado, y ferretería;
 *   2026-12-13: cosméticos y perfumería, por sus tonos). El módulo es genérico (`variants`); el rasgo solo decide a quién se ofrece.
 *
 * Un tipo nuevo debe justificar un rasgo o un dato, no agregarse por completar.
 *
 * No lo leas fuera de este archivo: usa `businessTypeHasTrait`.
 */
export const BUSINESS_TYPE_TRAITS = {
  tableService: ["restaurant", "cafe"],
  sellsVariants: ["clothing", "hardware", "cosmetics"],
} as const satisfies Record<string, readonly BusinessType[]>;
export type BusinessTypeTrait = keyof typeof BUSINESS_TYPE_TRAITS;

/**
 * Qué tipos muestra cada país y en qué orden. Las listas solo ORDENAN y
 * FILTRAN lo que se ve: el API acepta cualquier código de la lista general.
 * Cada lista termina en `other`, que siempre está. Los países sin lista
 * propia usan la general (`BUSINESS_TYPES`).
 */
export const BUSINESS_TYPES_BY_COUNTRY: Readonly<Record<string, readonly BusinessType[]>> = {
  MX: [
    "grocery",
    "convenience",
    "restaurant",
    "cafe",
    "pharmacy",
    "stationery",
    "hardware",
    "bakery",
    "fresh_food",
    "clothing",
    "cosmetics",
    "beauty",
    "other",
  ],
  CA: [
    "restaurant",
    "cafe",
    "bakery",
    "convenience",
    "grocery",
    "pharmacy",
    "hardware",
    "clothing",
    "beauty",
    "other",
  ],
  US: [
    "restaurant",
    "cafe",
    "bakery",
    "convenience",
    "grocery",
    "pharmacy",
    "hardware",
    "clothing",
    "beauty",
    "other",
  ],
};

/** Las opciones que ve un negocio de ese país (ISO 3166-1 alpha-2); la lista general si no tiene propia. */
export function businessTypesFor(country: string | null | undefined): readonly BusinessType[] {
  if (!country) return BUSINESS_TYPES;
  return BUSINESS_TYPES_BY_COUNTRY[country.toUpperCase()] ?? BUSINESS_TYPES;
}

/**
 * ¿El tipo tiene ese rasgo? `false` para `null` (un negocio sin tipo se
 * comporta igual que hoy) y para un código que no está en la lista.
 */
export function businessTypeHasTrait(
  type: string | null | undefined,
  trait: BusinessTypeTrait,
): boolean {
  const parsed = businessTypeSchema.safeParse(type);
  if (!parsed.success) return false;
  const withTrait: readonly BusinessType[] = BUSINESS_TYPE_TRAITS[trait];
  return withTrait.includes(parsed.data);
}

/**
 * Lo que la base guarda, leído como tipo: un código de la lista sale tal
 * cual; `null`, `undefined` o un código que ya no existe salen como «sin
 * tipo» (`null`). Quien necesite avisar del valor raro lo hace aparte.
 */
export function toBusinessType(value: unknown): BusinessType | null {
  const parsed = businessTypeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * F10-BIZTYPE-04 — el filtro «sin tipo» del backoffice (`?businessType=none`).
 * No es un código de la lista: es la ausencia de uno, como `none` en el
 * estado de la suscripción.
 */
export const NO_BUSINESS_TYPE = "none" as const;
export const businessTypeFilterSchema = z.union([businessTypeSchema, z.literal(NO_BUSINESS_TYPE)]);
export type BusinessTypeFilter = z.infer<typeof businessTypeFilterSchema>;
