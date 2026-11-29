import type { QuoteForSale } from "@/lib/pos/api";
import { useCartStore } from "@/stores/cart.store";

/**
 * F4-QUOTE-04 — los renglones que pasan al carrito: los que todavía se venden
 * desde el almacén del turno. Un renglón que ya no se vende se queda afuera.
 */
export function loadableLines(quote: QuoteForSale) {
  return quote.lines.filter((linea) => !linea.unavailable && linea.item !== null);
}

/**
 * Cobro directo (2026-11-28) — la cotización pasa ENTERA: cada renglón se vende
 * y alcanza. Es la condición para volcarla sin la confirmación; si un renglón
 * ya no se vende o no alcanza, la caja muestra el panel de siempre, que es
 * donde eso se ve y se explica.
 */
export function loadsCompletely(quote: QuoteForSale): boolean {
  return (
    quote.lines.length > 0 &&
    quote.lines.every(
      (linea) => !linea.unavailable && linea.item !== null && linea.shortfall === null,
    )
  );
}

/** Por qué una cotización no se puede volcar al carrito (F9-RESTO-40). */
export type QuoteLoadBlock = "cartLocked" | "asIsNeedsWhole" | "asIsIncomplete";

/**
 * F9-RESTO-40 — por qué la cotización no se puede volcar ahora, o `null` si
 * sí. Un carrito atado a una cotización tal cual no recibe otra encima
 * (`cartLocked`); y una cotización tal cual solo entra completa y a un carrito
 * vacío: mezclada o a medias, el cobro la rechazaría.
 *
 * Los dos casos de la tal cual se dicen distinto: con el carrito ocupado
 * (`asIsNeedsWhole`), pedir «completa y en un carrito vacío» es lo que hay que
 * hacer; con el carrito YA vacío y un renglón que no se carga
 * (`asIsIncomplete`), la caja no puede arreglarlo y se corrige en su origen.
 */
export function quoteLoadBlock(
  quote: QuoteForSale,
  carrito: { chargeAsIs: boolean; lines: readonly unknown[] } = useCartStore.getState(),
): QuoteLoadBlock | null {
  if (carrito.chargeAsIs) {
    return "cartLocked";
  }
  if (quote.chargeAsIs !== true) {
    return null;
  }
  if (carrito.lines.length > 0) {
    return "asIsNeedsWhole";
  }
  if (loadableLines(quote).length < quote.lines.length) {
    return "asIsIncomplete";
  }
  return null;
}

/**
 * Vuelca la cotización al carrito: lo que hace «Cargar al carrito» y lo que
 * hace el cobro directo, en un solo lugar. Si no se puede (`quoteLoadBlock`),
 * no toca nada.
 */
export function loadQuoteIntoCart(quote: QuoteForSale): void {
  if (quoteLoadBlock(quote) !== null) {
    return;
  }
  const carrito = useCartStore.getState();
  for (const linea of loadableLines(quote)) {
    if (linea.item === null) {
      continue;
    }
    carrito.add(linea.item, {
      ...(linea.presentationId !== null && { presentationId: linea.presentationId }),
      quantity: linea.quantity,
    });
  }
  // El vínculo con el folio viaja al cobro: es lo que marca la cotización como
  // `loaded` y deja rastro de dónde salió la venta. La marca «tal cual» va
  // DESPUÉS de los renglones: puesta, el carrito ya no recibe nada.
  carrito.setQuote({ id: quote.id, folio: quote.folio, chargeAsIs: quote.chargeAsIs === true });
  // F10-CHANNEL-09: la cuenta trae su canal («En mesa»): el cobro lo deja
  // elegido. Sin canal, el cobro propone el por omisión.
  carrito.setChannel(quote.channel?.id ?? null);
}
