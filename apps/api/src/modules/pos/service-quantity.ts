import { UnprocessableEntityException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client";

/**
 * F10-SEC2-04 — un servicio se vende y se cotiza en ENTEROS.
 *
 * La pantalla ya lo hacía desde el 2026-08-24 (Carlos, `cart-panel.tsx`): un
 * servicio no tiene unidad, solo código, nombre y precio, y Carlos vio 1.7
 * impresiones en el carrito. Pero esconder el punto del teclado no es validar:
 * con una petición propia, 0.01 de un servicio de $200 cobraba $2 sin dejar
 * rastro en el inventario, que es lo único que delata una cantidad mal puesta
 * en un producto. El día que un servicio se cobre por fracción, la respuesta
 * es un campo SUYO, como `allowFractionalInput` en las presentaciones.
 *
 * La excepción es lo que ya viene cotizado: el restaurante y el consultorio
 * cotizan por dentro con sus propias reglas (el restaurante admite hasta
 * cuatro decimales), y la caja cobra esa cotización tal cual. Una fracción
 * pasa solo si es la cantidad EXACTA de la línea cotizada (`quoted`); la
 * caja no puede inventar una nueva.
 */
export function assertServiceWholeUnits(
  serviceName: string,
  quantity: number,
  lineIndex: number,
  quoted?: Prisma.Decimal,
): void {
  const esLaCotizada = quoted?.equals(quantity) === true;
  if (!Number.isInteger(quantity) && !esLaCotizada) {
    throw new UnprocessableEntityException({
      message: "pos.integer_only_service",
      args: { serviceName, lineIndex },
    });
  }
}
