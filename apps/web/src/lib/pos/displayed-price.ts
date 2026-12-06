import type { LookupProductItem } from "./api";

/**
 * El precio que la caja muestra de un producto: el de su presentación
 * predeterminada, en texto decimal como lo manda el API. Sin presentación
 * predeterminada, `"0"`.
 *
 * F10-NOPRICE-02: `null` cuando la predeterminada no tiene precio; la pantalla
 * lo dice («Sin precio») en vez de «$0.00», y la caja no lo cobra. Lo usan los
 * resultados de la búsqueda y la tabla de tallas y colores (F10-VARIANT-12),
 * para que los dos digan lo mismo del mismo producto.
 */
export function displayedPrice(item: LookupProductItem): string | null {
  const defaultPresentation = item.presentations.find((p) => p.isDefaultSale);
  if (defaultPresentation !== undefined && defaultPresentation.price === null) {
    return null;
  }
  return defaultPresentation?.price ?? "0";
}
