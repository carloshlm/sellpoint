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

/** El valor más largo de una anotación de la venta (`saleAnnotationSchema`). */
const ANNOTATION_VALUE_MAX = 40;

/**
 * F10-RESTO-CUENTAS — el valor de «Unión de: Mesa 1, Mesa 2»: la mesa
 * principal primero y luego las unidas, en el orden en que llegan (el del
 * salón: `sort_order`, nombre, id). Con menos de dos mesas no hay unión: null.
 *
 * Si no caben todas en `max`, entran las que quepan y « +N» dice cuántas
 * faltan; si ni la primera cabe, se corta con «…». NUNCA pasa de `max`: una
 * anotación de más de 40 caracteres hace que `runSaleHooks` rechace la venta
 * entera, y el papel de la cuenta tampoco tiene más espacio.
 */
export function joinedTablesValue(
  names: readonly string[],
  max = ANNOTATION_VALUE_MAX,
): string | null {
  if (names.length < 2) return null;
  const todas = names.join(", ");
  if (todas.length <= max) return todas;
  for (let caben = names.length - 1; caben >= 1; caben--) {
    const texto = `${names.slice(0, caben).join(", ")} +${names.length - caben}`;
    if (texto.length <= max) return texto;
  }
  const resto = ` +${names.length - 1}`;
  return `${cortar(names[0] ?? "", max - resto.length)}${resto}`;
}

/** El texto cortado con «…» para que, con ella, mida a lo más `max`. */
function cortar(texto: string, max: number): string {
  if (texto.length <= max) return texto;
  let corto = "";
  // Por caracteres y no por unidades UTF-16: un emoji no se parte a la mitad.
  for (const caracter of texto) {
    if (corto.length + caracter.length + 1 > max) break;
    corto += caracter;
  }
  return `${corto.trimEnd()}…`;
}
