/**
 * Los anchos de los importes en un renglón de compra o de orden (Carlos,
 * 2026-12-26: a su cliente la tabla de la factura no le cabía en el monitor).
 * También los usa la de movimientos (`document-detail.tsx`): en una entrada se
 * salían «Quitar línea» y el motivo del error.
 *
 * Un `MoneyInput` suelto en una celda pide el ancho que el navegador le da a
 * un campo de veinte letras: 245 px para escribir «9.88». Con dos por renglón,
 * en un monitor de 1366 px la tabla se salía y había que deslizarla para
 * llegar al lote. Aquí cada uno mide lo que ocupa un importe, y crece solo en
 * las pantallas donde sobra lugar.
 *
 * «Lo que ocupa un importe» es 1234567.89 completo: por debajo de 1536 px el
 * código de la moneda se esconde, porque con él un descuento de 12345.67 se
 * leía «12345.6» — y en una compra confirmada el campo ni siquiera se puede
 * recorrer. El símbolo se queda, el código sigue a la vista en «Total que dice
 * la factura», y el lector de pantalla lo sigue anunciando: `aria-describedby`
 * lee el texto aunque esté escondido. En el celular la letra del campo es más
 * grande y la tabla se desliza de todos modos, así que ahí mide un poco más.
 */
const HIDE_CODE_WHEN_NARROW = "max-2xl:*:data-[slot=currency-code]:hidden";
export const LINE_COST_FIELD = `ml-auto w-29 gap-1 px-2 max-md:w-36 2xl:w-40 ${HIDE_CODE_WHEN_NARROW}`;
export const LINE_DISCOUNT_FIELD = `ml-auto w-29 gap-1 px-2 max-md:w-36 2xl:w-36 ${HIDE_CODE_WHEN_NARROW}`;

/** La nota bajo el costo (el último con ese proveedor) se parte en renglones en vez de ensanchar la columna. */
export const LINE_COST_NOTE = "ml-auto block max-w-56 text-muted-foreground text-xs";

/**
 * La tabla completa, en un monitor de menos de 1536 px: menos aire entre
 * columnas y los encabezados sin el espaciado entre letras que les ponen
 * algunos temas. El de omisión («PRESENTACIÓN» en mayúsculas y separado) pedía
 * 50 px más que el claro, y en Windows la barra de desplazamiento quita otros
 * 17: en un monitor de 1280 la tabla se cortaba solo en algunos negocios.
 */
export const LINE_TABLE =
  "w-full text-sm max-2xl:[--skin-table-head-tracking:0] max-2xl:[&_:is(td,th)]:px-1";

/**
 * El nombre de una presentación es libre («Caja con 24 frascos de 120 ml»): el
 * selector no ensancha la columna, y abierto se lee completo. El tope deja ver
 * entero «Caja con 24» en los quince temas —con 100 px se leía «Caja con 2»— y
 * lo que no cabe termina en «…», para que un nombre a medias se note. En una
 * pantalla ancha también hay tope: en Windows, con la escala al 125 %, un
 * monitor común mide 1536 y la barra de desplazamiento le quita 17.
 */
export const LINE_PRESENTATION_LIMIT = "max-w-36 text-ellipsis max-2xl:max-w-27 max-2xl:px-1";
export const LINE_PRESENTATION_FIELD = `h-9 rounded-md border border-input bg-background px-2 text-sm ${LINE_PRESENTATION_LIMIT}`;

/** Un código de barras no tiene dónde partirse: sin esto, sus trece cifras mandan sobre el ancho del producto. */
export const LINE_SKU = "wrap-anywhere font-mono text-muted-foreground text-xs";
