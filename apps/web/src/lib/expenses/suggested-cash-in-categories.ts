/**
 * F10-CASHREASON-02 — los motivos de una entrada de efectivo que GASTOS ›
 * Categorías sugiere al dar de alta una categoría de entrada. Son DATO, no
 * regla (molde: `lib/pos/suggested-channels.ts`): el negocio escribe el nombre
 * que quiera, esta lista solo ahorra teclear los de siempre, y no se siembra
 * nada. Para sugerir otro, agrégalo aquí con su texto en
 * `expenses.categories.suggested.<clave>` de los dos idiomas.
 */
export const SUGGESTED_CASH_IN_CATEGORIES = [
  "customerPayment",
  "supplierRefund",
  "loan",
  "recyclables",
] as const;

export type SuggestedCashInCategory = (typeof SUGGESTED_CASH_IN_CATEGORIES)[number];

const comparable = (name: string) => name.trim().toLocaleLowerCase();

/**
 * Los nombres sugeridos, en el idioma de la pantalla, menos los que el
 * negocio ya tiene dados de alta (se comparan sin mayúsculas ni espacios de
 * más): sugerir «Préstamo» junto a un «Préstamo» que ya existe solo invita a
 * repetirlo.
 */
export function untakenCashInSuggestions(
  t: (key: string) => string,
  existing: readonly { name: string }[],
): string[] {
  const tomados = new Set(existing.map((category) => comparable(category.name)));
  return SUGGESTED_CASH_IN_CATEGORIES.map((key) =>
    t(`expenses.categories.suggested.${key}`),
  ).filter((name) => !tomados.has(comparable(name)));
}
