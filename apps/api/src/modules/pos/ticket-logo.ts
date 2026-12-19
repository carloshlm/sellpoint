import { TICKET_LOGO_PRINT_HEIGHT, TICKET_LOGO_PRINT_WIDTH } from "@sellpoint/shared";
import type { TicketLogoRender } from "../tenants/ticket-settings.service";

/** Los dibujos de fábrica conservan su tamaño de siempre: 40 % del ancho útil. */
const PRESET_WIDTH = 0.4;

/**
 * F4-TICKETCFG-05 — el logotipo arriba del papel, en pdfmake.
 *
 * El mismo nodo para el ticket de venta, la cotización y el turno: un preset
 * es un `svg` (el nodo con el que ya se dibuja el código de barras) y una
 * imagen propia es un `image` con su data URL. Las medidas se DERIVAN del
 * ancho útil del papel:
 *  - preset: 40 % del ancho (17.6 mm en 58 mm, 27.2 mm en 80 mm);
 *  - imagen propia (2026-12-19): cabe en un espacio de hasta el 70 % del
 *    ancho y 12 mm de alto en 80 mm (30.8 × 7.8 mm en 58 mm). `fit` conserva
 *    la proporción: un logotipo cuadrado lo limita el alto y no le roba media
 *    tira al contenido; uno horizontal aprovecha el ancho, que no gasta papel.
 */
export function ticketLogoNodes(logo: TicketLogoRender, anchoUtilPt: number): object[] {
  if (logo === null) {
    return [];
  }
  const comun = { alignment: "center" as const, margin: [0, 0, 0, 6] };
  if ("svg" in logo) {
    return [{ svg: logo.svg, width: Math.round(anchoUtilPt * PRESET_WIDTH), ...comun }];
  }
  const fit = [anchoUtilPt * TICKET_LOGO_PRINT_WIDTH, anchoUtilPt * TICKET_LOGO_PRINT_HEIGHT];
  return [{ image: logo.dataUrl, fit, ...comun }];
}
