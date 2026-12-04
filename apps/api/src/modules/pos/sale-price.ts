import { UnprocessableEntityException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client";

/**
 * F10-NOPRICE (Carlos, 2026-11-24): lo que no tiene precio no se vende ni se
 * cotiza. Antes la caja lo cobraba en $0.00 y aun así descontaba el stock: una
 * bolsa de 10 kg salía regalada porque nadie le puso precio. Vale también para
 * el producto sin precio, que es su presentación base sin precio («si,
 * aplícala también al producto»).
 *
 * Un cero ESCRITO sí es precio: es una decisión, no un olvido.
 */
export function assertHasSalePrice<P extends { name: string; price: Prisma.Decimal | null }>(
  product: { name: string; sku: string },
  presentation: P,
  lineIndex: number,
): asserts presentation is P & { price: Prisma.Decimal } {
  if (presentation.price === null) {
    throw withoutPrice(product, presentation.name, lineIndex);
  }
}

function withoutPrice(
  product: { name: string; sku: string },
  presentationName: string,
  lineIndex: number,
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message: "pos.presentation_without_price",
    args: { productName: product.name, presentationName, lineIndex },
    // El renglón culpable como DATO, como el error de existencias: la caja
    // lo marca con «El servidor rechazó esta línea».
    sku: product.sku,
  });
}

/**
 * Por qué un renglón no tiene presentación vendible. Desde que el producto sin
 * precio nace solo para compras (`products/first-price.ts`), la razón de siempre
 * es que le falta el precio, y eso es lo que el aviso tiene que decir: «Ponle
 * precio en Productos para venderlo.».
 */
export async function notSellable(
  tx: Prisma.TransactionClient,
  product: { id: string; name: string; sku: string },
  presentationId: string | undefined,
  lineIndex: number,
): Promise<UnprocessableEntityException> {
  const presentation = await tx.productPresentation.findFirst({
    where: {
      productId: product.id,
      isActive: true,
      ...(presentationId === undefined ? { isDefaultSale: true } : { id: presentationId }),
    },
    select: { name: true, price: true },
  });
  return presentation !== null && presentation.price === null
    ? withoutPrice(product, presentation.name, lineIndex)
    : new UnprocessableEntityException({
        message: "pos.presentation_not_sellable",
        args: { sku: product.sku, lineIndex },
      });
}
