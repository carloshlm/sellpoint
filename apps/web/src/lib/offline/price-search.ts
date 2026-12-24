import { barcodeSearchForms, type PriceSnapshotProduct } from "@sellpoint/shared";

/** Cuántos resultados se pintan: más que eso no lo recorre nadie, se escribe otra palabra. */
export const PRICE_RESULTS_LIMIT = 50;

/** Como en la caja: con una sola letra coincide medio catálogo. */
const MIN_LENGTH = 2;

/** El mismo reconocedor de la caja (`pareceCodigoDeBarras`). */
const BARCODE_PATTERN = /^\d{6,14}$/;

export interface PriceResult {
  product: PriceSnapshotProduct;
  /** La presentación del código que se escaneó, si fue por código. */
  matchedPresentationId: string | null;
}

export interface PriceSearch {
  /** Un código exacto: no hay nada que elegir. */
  exact: boolean;
  /** Cuántos coinciden, aunque solo se enseñen los primeros. */
  total: number;
  items: PriceResult[];
}

export interface PriceIndex {
  rows: { product: PriceSnapshotProduct; name: string; text: string }[];
  /** Todo lo que identifica a UN producto: SKU, código de barras y código interno. */
  codes: Map<string, PriceResult>;
}

/** Sin acentos ni mayúsculas: quien busca «jabon» quiere «Jabón». */
function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

/**
 * F10-OFFLINE-03 — prepara la copia para buscar en ella: se arma una vez y no
 * en cada tecla.
 */
export function buildPriceIndex(products: readonly PriceSnapshotProduct[]): PriceIndex {
  const codes = new Map<string, PriceResult>();
  const rows = products.map((product) => {
    codes.set(fold(product.sku), { product, matchedPresentationId: null });
    const words = [
      product.name,
      product.sku,
      product.model?.code,
      product.model?.name,
      ...product.variantValues,
    ];
    for (const { id, code, barcode } of product.presentations) {
      for (const value of [code, barcode]) {
        if (value === null) continue;
        codes.set(fold(value), { product, matchedPresentationId: id });
        words.push(value);
      }
    }
    return { product, name: fold(product.name), text: fold(words.filter(Boolean).join(" ")) };
  });
  // Un solo comparador para todos: `localeCompare` suelto se nota con miles de nombres.
  const { compare } = new Intl.Collator();
  rows.sort((a, b) => compare(a.product.name, b.product.name));
  return { rows, codes };
}

function nameRank(name: string, needle: string): number {
  if (name === needle) return 0;
  return name.startsWith(needle) ? 1 : 2;
}

/**
 * Busca como la caja (`lookup.strategies.ts`): si el texto ES un código, corta
 * ahí; si no, es una lista. El código de barras se prueba con todas sus
 * escrituras (`barcodeSearchForms`), porque cada lector entrega la que quiere.
 */
export function searchPrices(index: PriceIndex, text: string): PriceSearch {
  const needle = fold(text.trim());
  if (needle.length < MIN_LENGTH) return { exact: false, total: 0, items: [] };

  const forms = BARCODE_PATTERN.test(needle) ? barcodeSearchForms(needle) : [];
  for (const form of [needle, ...forms]) {
    const found = index.codes.get(form);
    if (found !== undefined) return { exact: true, total: 1, items: [found] };
  }

  const words = needle.split(/\s+/);
  const matches = index.rows
    .filter((row) => words.every((word) => row.text.includes(word)))
    // Quien escribió el nombre completo lo ve primero, aunque haya más de los
    // que se enseñan. Lo demás se queda en orden alfabético: `sort` es estable.
    .sort((a, b) => nameRank(a.name, needle) - nameRank(b.name, needle));
  return {
    exact: false,
    total: matches.length,
    items: matches
      .slice(0, PRICE_RESULTS_LIMIT)
      .map(({ product }) => ({ product, matchedPresentationId: null })),
  };
}
