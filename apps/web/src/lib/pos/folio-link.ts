/** Lo que el enlace le pide a la caja además del folio. */
export interface PosFolioLinkOptions {
  /** Cargar la cotización sola y abrir el cobro de inmediato. */
  charge?: boolean;
  /** La ruta INTERNA a la que «Volver» regresa después de cobrar. */
  back?: string;
  /** Cómo se nombra ese regreso: «Volver a {{backLabel}}». Hasta 40 caracteres. */
  backLabel?: string;
}

/**
 * F9-RESTO-26 — el enlace que abre la caja con un folio ya cargado.
 *
 * `/pos?folio=COT-000123` abre la confirmación de esa cotización, igual que
 * si el cajero hubiera tecleado el folio. Es del núcleo y no sabe quién lo
 * usa: el botón «Cobrar» de un módulo lo arma con su folio y lo muestra solo
 * a quien tiene `pos:sell`. Sin turno abierto, la caja pide abrirlo y el
 * folio espera en la dirección.
 *
 * Cobro directo (2026-11-28) — con `charge`, la caja vuelca la cotización al
 * carrito sola y abre el cobro, sin la confirmación; con `back`, cobrada la
 * venta ofrece «Volver a {{backLabel}}». El enlace pide el comportamiento: la
 * caja no sabe que quien llama es una mesa. Sin opciones, la dirección es la
 * de siempre.
 *
 * Se usa con `<Link {...posFolioLink(folio)}>` o con `navigate(...)`: así la
 * forma de la dirección vive en un solo lugar.
 */
export function posFolioLink(folio: string, options: PosFolioLinkOptions = {}) {
  return {
    to: "/pos",
    search: {
      folio,
      ...(options.charge === true && { charge: true }),
      ...(options.back !== undefined && { back: options.back }),
      ...(options.backLabel !== undefined && { backLabel: options.backLabel }),
    },
  } as const;
}
