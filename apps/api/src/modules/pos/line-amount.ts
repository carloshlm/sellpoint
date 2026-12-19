import { UnprocessableEntityException } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client";

/**
 * F10-SEC2 (2026-12-19, Carlos) — un renglón con precio no se cobra en $0.
 *
 * Cada renglón redondea precio × cantidad a centavos (`armarTotales`), y la
 * cantidad admite hasta cuatro decimales. Con 0.0001 de algo que cuesta menos
 * de $50, el importe da menos de medio centavo y se redondea a 0.00, pero el
 * inventario sí descuenta la salida. Por sí solo es una décima de gramo; con
 * cientos de renglones iguales en una petición propia, era mercancía que salía
 * sin cobrarse.
 *
 * Un producto o servicio con precio $0 (un regalo, una cortesía) sigue
 * pasando: la regla es para lo que SÍ tiene precio.
 *
 * Como en los servicios en enteros, lo ya cotizado se cobra tal cual: la caja
 * acepta la cantidad EXACTA de la línea cotizada (`quoted`), porque una
 * cotización o una cuenta del restaurante anterior a esta regla tiene que
 * poder cobrarse. Lo que no puede es inventar una cantidad nueva.
 *
 * `lineIndex` va cuando la cantidad viene de una lista (la venta, la
 * cotización, la ronda); al corregir un solo renglón no hay índice.
 */
export function assertLineAmountNotZero(
  description: string,
  unitPrice: Prisma.Decimal,
  quantity: number | string | Prisma.Decimal,
  lineIndex?: number,
  quoted?: Prisma.Decimal,
): void {
  if (unitPrice.lte(0)) return;
  const cantidad = new Prisma.Decimal(quantity);
  if (quoted?.equals(cantidad) === true) return;
  const importe = unitPrice.times(cantidad).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  if (importe.isZero()) {
    throw new UnprocessableEntityException({
      message: "pos.line_amount_rounds_to_zero",
      args: { description, ...(lineIndex !== undefined && { lineIndex }) },
    });
  }
}
