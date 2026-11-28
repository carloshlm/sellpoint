/**
 * F9-RESTO-26 — el enlace que abre la caja con un folio ya cargado.
 *
 * `/pos?folio=COT-000123` abre la confirmación de esa cotización, igual que
 * si el cajero hubiera tecleado el folio. Es del núcleo y no sabe quién lo
 * usa: el botón «Cobrar» de un módulo lo arma con su folio y lo muestra solo
 * a quien tiene `pos:sell`. Sin turno abierto, la caja pide abrirlo y el
 * folio espera en la dirección.
 *
 * Se usa con `<Link {...posFolioLink(folio)}>` o con `navigate(...)`: así la
 * forma de la dirección vive en un solo lugar.
 */
export function posFolioLink(folio: string) {
  return { to: "/pos", search: { folio } } as const;
}
