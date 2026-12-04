import type { Prisma } from "../../generated/prisma/client";

/**
 * El primer precio pone el producto a la venta (Carlos, 2026-12-04).
 *
 * Un producto sin precio nace solo para compras: así un insumo no sale al
 * buscar en la caja ni al pedir en una mesa. «Se vende» vive en la pestaña
 * «Presentaciones», y nadie la busca después de ponerle precio en la ficha:
 * sin esto, el producto seguiría sin salir en la caja.
 *
 * Solo el PRIMER precio y solo el de la presentación predeterminada, que es
 * «el precio del producto». A un producto con precio al que le quitaron «Se
 * vende» no se le regresa, y una bolsa que solo se compra sigue así.
 */
export function sellsFromFirstPrice(
  presentation: { isDefaultSale: boolean; price: Prisma.Decimal | null },
  price: number | null | undefined,
): { isSellable?: true } {
  const isFirstPrice = presentation.price === null && price !== null && price !== undefined;
  return presentation.isDefaultSale && isFirstPrice ? { isSellable: true } : {};
}
