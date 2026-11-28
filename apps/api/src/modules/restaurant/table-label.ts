import { type Locale, SUPPORTED_LOCALES } from "@sellpoint/shared";
import type { I18nService } from "nestjs-i18n";

/** La clave de la etiqueta con que el papel nombra la mesa («Mesa», «Table»). */
export const TABLE_LABEL_KEY = "restaurant.saleAnnotation.table";

/**
 * F9-RESTO-16/17 — el nombre de la mesa como va en el papel, tras la etiqueta
 * «Mesa». La etiqueta se traduce al imprimir y casi todas las mesas se llaman
 * «Mesa 4» (el prefijo del alta en serie): sin quitarle esa palabra, el papel
 * diría «MESA MESA 4». Se quita solo si es la etiqueta en algún idioma y queda
 * algo después; «Barra» queda «Barra».
 */
export function tableAnnotationValue(name: string, i18n: I18nService): string {
  const limpio = name.trim();
  for (const lang of SUPPORTED_LOCALES) {
    const prefijo = `${etiqueta(i18n, lang)} `;
    if (
      prefijo.trim() !== "" &&
      limpio.length > prefijo.length &&
      limpio.slice(0, prefijo.length).toLocaleLowerCase(lang) === prefijo.toLocaleLowerCase(lang)
    ) {
      return limpio.slice(prefijo.length).trim();
    }
  }
  return limpio;
}

function etiqueta(i18n: I18nService, lang: Locale): string {
  return (i18n.translate(TABLE_LABEL_KEY, { lang }) as string).trim();
}
