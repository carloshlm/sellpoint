import { scaledInteger } from "./decimal-text";
import type { Locale } from "./i18n";
import { getUnit, isMeasuredUnit, unitName } from "./units";

/**
 * Cuántos decimales corresponden a cada categoría de unidad.
 *
 * **La precisión es una propiedad de lo que se MIDE, no del número que salió
 * hoy.** Un producto que se cuenta en piezas no puede tener medias piezas, así
 * que sus decimales son siempre cero: pintarlos es agregar cuatro dígitos que
 * no pueden significar nada. Uno que se pesa sí puede tener 0.250, y ahí los
 * decimales llevan información.
 *
 * Un valor REDONDO va entero en cualquier unidad (Carlos, 2026-11-23: «Podrías
 * quitar los decimales y dejarlo entero cuando los decimales sean cero. Si
 * mantenlo en tres decimales como lo tenemos cuando por lo menos tenga un
 * decimal por ejemplo 1.2 Kg se muestra como 1.200 Kg»): «0 → 100 kilogramos»
 * y no «0.000 → 100.000». Antes los tres decimales iban fijos para que una
 * columna de kardex se leyera en vertical; los ceros de relleno pesaban más
 * que esa alineación. Lo que sí tiene decimales los lleva completos (1.200,
 * nunca 1.2), así que una columna con fracciones sigue alineada.
 */
const DECIMALES_POR_CATEGORIA = {
  count: 0,
  weight: 3,
  volume: 3,
  length: 3,
} as const;

/** Los decimales que le tocan a esta unidad base. */
export function quantityDecimals(baseUnit: string): number {
  const unidad = getUnit(baseUnit);
  // Una unidad desconocida —un producto viejo con un código que ya no está en
  // el catálogo— se trata como continua: mostrar de más nunca oculta nada.
  return unidad === undefined ? 3 : DECIMALES_POR_CATEGORIA[unidad.category];
}

/**
 * Formatea una cantidad para MOSTRARLA, según la unidad que la mide.
 *
 * ── La válvula de seguridad ─────────────────────────────────────────────
 *
 * Si el valor trae decimales que NO caben en la precisión de su unidad, se
 * muestran igual. Un `262.5` en piezas es un dato imposible —una importación
 * torcida, un bug, una migración a medias— y redondearlo a `263` lo
 * **escondería**. En un libro de inventario, un formato que tapa una
 * inconsistencia es peor que uno feo: el número raro TIENE que verse raro.
 *
 * ── Por qué aritmética de strings y no `Number` ──────────────────────────
 *
 * Es la misma razón por la que el ledger entero usa `Prisma.Decimal`: los
 * valores llegan como texto desde `numeric(_,4)` y pasarlos por coma flotante
 * para volver a texto puede correr un dígito. Acá no hay cuentas que hacer,
 * solo mirar dónde está el punto — así que no se hacen.
 */
export function formatQuantity(value: string | number, baseUnit: string): string {
  return formatQuantityWithDecimals(value, quantityDecimals(baseUnit));
}

/**
 * La misma regla que `formatQuantity`, cuando los decimales NO los decide la
 * unidad base sino la PRESENTACIÓN (Carlos, 2026-09-15): en una orden o una
 * compra se piden 10 «Caja ×12», y si esa presentación no se parte, «10.000»
 * es ruido. La válvula de seguridad no cambia: un decimal que no encaja se
 * muestra igual. Y un valor redondo va entero aunque la presentación se parta
 * (2026-11-23).
 */
export function formatQuantityWithDecimals(value: string | number, decimales: number): string {
  const texto = typeof value === "number" ? String(value) : value.trim();
  if (texto === "") {
    return "";
  }

  const negativo = texto.startsWith("-");
  const sinSigno = negativo ? texto.slice(1) : texto;
  const [entero = "0", fraccion = ""] = sinSigno.split(".");

  // Los ceros de la derecha no son información: `2.5000` y `2.5` son el mismo
  // peso. Lo que importa es cuántos dígitos SIGNIFICATIVOS hay.
  const significativa = fraccion.replace(/0+$/, "");

  // Sin decimales significativos, entero en cualquier unidad (Carlos,
  // 2026-11-23); con alguno, la precisión de la unidad completa: 1.200.
  const cuerpo =
    significativa === ""
      ? entero
      : significativa.length > decimales
        ? `${entero}.${significativa}`
        : `${entero}.${significativa.padEnd(decimales, "0")}`;

  return negativo ? `-${cuerpo}` : cuerpo;
}

/** Los decimales que admite una cantidad en la base: `DECIMAL(14,4)`. */
export const QUANTITY_SCALE = 4;

/**
 * F4-CART-02 — suma dos cantidades escritas como texto.
 *
 * Escanear dos veces el mismo código suma sobre el renglón que ya está, y esa
 * suma no puede pasar por `Number`: `0.1 + 0.2` da `0.30000000000000004`, que
 * en un producto que se pesa es una cantidad imposible impresa en el ticket.
 * Se suma en enteros y se vuelve a texto.
 */
export function addQuantities(a: string | number, b: string | number): string {
  const total = scaledInteger(a, QUANTITY_SCALE) + scaledInteger(b, QUANTITY_SCALE);
  const negativo = total < 0;
  const absoluto = String(Math.abs(total)).padStart(QUANTITY_SCALE + 1, "0");

  const entero = absoluto.slice(0, -QUANTITY_SCALE);
  // Los ceros de la derecha no son información: `2.5000` y `2.5` son la misma
  // cantidad. Los significativos, sí.
  const fraccion = absoluto.slice(-QUANTITY_SCALE).replace(/0+$/, "");
  const cuerpo = fraccion === "" ? entero : `${entero}.${fraccion}`;

  return negativo ? `-${cuerpo}` : cuerpo;
}

/**
 * El texto del numpad → el número que viaja en el POST.
 *
 * **Un solo lugar donde ocurre la conversión.** Devuelve `0` en vez de `NaN`
 * ante un estado intermedio, y eso importa por lo que pasa después: un `NaN`
 * en el cuerpo del cobro se serializa a `null` en JSON, y el API contesta un
 * 422 sobre un campo faltante que nadie va a poder explicar mirando la
 * pantalla.
 */
export function parseQuantity(value: string | number): number {
  return scaledInteger(value, QUANTITY_SCALE) / 10 ** QUANTITY_SCALE;
}

/**
 * La cantidad CON su unidad, ya pluralizada según el número.
 *
 * ── Por qué existe, y por qué es una sola función ───────────────────────
 *
 * Nació de un defecto que la prueba de punta a punta destapó en producción: el
 * carrito decía **«1 piezas»**. Tres lugares —el carrito, el PDF de documentos
 * y el ticket— llamaban a `unitName(..., { plural: true })` por su cuenta, y
 * los tres pluralizaban sin mirar la cantidad.
 *
 * Mientras la decisión esté repetida, el próximo lugar que imprima una cantidad
 * va a repetir el error. Acá está una vez.
 *
 * ── El singular lo decide el VALOR, no el texto ─────────────────────────
 *
 * `"1.0000"` que viene de un `numeric(14,4)` ES uno. Comparar la cadena contra
 * `"1"` diría que no, y el ticket saldría con «1.0000 piezas».
 *
 * Un decimal va en plural incluso siendo menos que uno: «0.500 kilogramos», no
 * «0.500 kilogramo». Solo el uno exacto es singular.
 */
export function formatQuantityWithUnit(
  quantity: string | number,
  baseUnit: string,
  locale: Locale,
): string {
  return `${formatQuantity(quantity, baseUnit)} ${unitLabelFor(quantity, baseUnit, locale)}`;
}

/**
 * Solo el NOMBRE de la unidad, pluralizado según la cantidad.
 *
 * La misma decisión que `formatQuantityWithUnit`, en la otra forma que hace
 * falta: hay mensajes de i18n que interpolan la cantidad y la unidad por
 * separado (`"Disponible: {{quantity}} {{unit}}"`) y no pueden recibir el
 * texto ya armado sin reescribir la clave.
 *
 * Para una etiqueta SUELTA —«las equivalencias se expresan en piezas»— esto no
 * aplica: ahí el plural es correcto siempre porque no acompaña a ningún
 * número. Usar `unitName(..., { plural: true })` sigue siendo lo correcto en
 * ese caso.
 */
export function unitLabelFor(quantity: string | number, baseUnit: string, locale: Locale): string {
  return unitName(baseUnit, locale, { plural: parseQuantity(quantity) !== 1 }).toLowerCase();
}

/**
 * `a × b` con la misma aritmética entera de `addQuantities`: cantidad por
 * factor de presentación (`0.3 × 10 = 3.0000`), sin que la coma flotante
 * corra un dígito. Redondea a los cuatro decimales de la columna.
 */
export function multiplyQuantities(a: string | number, b: string | number): string {
  const producto = Math.round(
    (scaledInteger(a, QUANTITY_SCALE) * scaledInteger(b, QUANTITY_SCALE)) / 10 ** QUANTITY_SCALE,
  );
  const negativo = producto < 0;
  const absoluto = String(Math.abs(producto)).padStart(QUANTITY_SCALE + 1, "0");
  const entero = absoluto.slice(0, -QUANTITY_SCALE);
  const fraccion = absoluto.slice(-QUANTITY_SCALE);
  return `${negativo ? "-" : ""}${entero}.${fraccion}`;
}

/**
 * ¿Es un empaque (caja, bolsa, costal)? Toda presentación que no es la BASE del
 * producto, la que nació con él.
 *
 * No basta con mirar el factor: «Bolsa 1 Kg» vale justo un kilo y es un empaque
 * con su propio código de barras. Mientras se miró, 5 bolsas contaban como una
 * sola cosa a granel (2026-12-23). El factor decide solo si falta la marca: un
 * carrito guardado en el navegador desde antes de que el API la mandara.
 */
export function isPackagePresentation(
  presentation: { factor: string | number; isBase?: boolean | undefined } | null | undefined,
): boolean {
  if (presentation == null) {
    return false;
  }
  return presentation.isBase === undefined
    ? addQuantities("0", presentation.factor) !== "1"
    : !presentation.isBase;
}

/**
 * La cantidad de una línea VENDIDA, en la presentación que se vendió.
 *
 * Lo destapó Carlos en producción (2026-09-12): vendió «1 Bolsa 10Kg» y el
 * carrito y el ticket decían «1.000 kilogramo» — la cantidad tecleada (en
 * bolsas) con la unidad BASE (kilos). El stock sí descontó 10 kg, porque el
 * factor vive en el servidor; el papel mentía.
 *
 * Regla: si la presentación es la base o no hay presentación, se imprime como
 * siempre («0.300 kilogramos»). Si no, la cantidad va con el NOMBRE de la
 * presentación y, entre paréntesis, su equivalencia en la unidad base:
 * «1 Bolsa 10Kg (10 kilogramos)», «5 Caja ×12 (60 piezas)».
 *
 * Un empaque que vale 1 también se nombra si se pesa o se mide: «5 Bolsa 1 Kg
 * (5 kilogramos)», porque 5 bolsas no son 5 kilos a granel (Carlos,
 * 2026-12-23). Si vale una pieza no: «3 Paquete (3 piezas)» lo dice dos veces.
 * La cantidad de presentaciones se pinta como piezas (sin ceros de relleno).
 */
export function formatSoldQuantity(
  quantity: string | number,
  baseUnit: string,
  presentation:
    | { name: string; factor: string | number; isBase?: boolean | undefined }
    | null
    | undefined,
  locale: Locale,
): string {
  if (
    presentation === null ||
    presentation === undefined ||
    (parseQuantity(presentation.factor) === 1 &&
      !(isPackagePresentation(presentation) && isMeasuredUnit(baseUnit)))
  ) {
    return formatQuantityWithUnit(quantity, baseUnit, locale);
  }
  const enBase = multiplyQuantities(quantity, presentation.factor);
  return `${formatQuantity(quantity, "unit")} ${presentation.name} (${formatQuantityWithUnit(enBase, baseUnit, locale)})`;
}
