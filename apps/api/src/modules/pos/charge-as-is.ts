import type { PosLineKind } from "@sellpoint/shared";
import type { Prisma } from "../../generated/prisma/client";

/**
 * F9-RESTO-39 — un renglón reducido a lo que compara la regla «se cobra tal
 * cual»: su tipo, qué se vende (producto o servicio, y su presentación) y
 * cuánto. El PRECIO no entra: la caja cobra el de hoy, como siempre.
 */
export interface ChargeAsIsLine {
  kind: PosLineKind;
  productId: string | null;
  serviceId: string | null;
  presentationId: string | null;
  /**
   * Solo en un concepto: el renglón de la cotización, que es su identidad (no
   * tiene catálogo). En un producto o un servicio va en `null`: ahí el renglón
   * de la cotización es solo el rastro y no decide la pareja.
   */
  conceptLineId: string | null;
  quantity: Prisma.Decimal;
}

/** La firma con la que se emparejan: la cantidad a la escala de la columna (4 decimales). */
function firma(linea: ChargeAsIsLine): string {
  return [
    linea.kind,
    linea.productId ?? "",
    linea.serviceId ?? "",
    linea.presentationId ?? "",
    linea.conceptLineId ?? "",
    linea.quantity.toFixed(4),
  ].join("|");
}

/**
 * ¿La venta trae exactamente los renglones de la cotización? El mismo número
 * y, emparejados uno a uno, la misma firma, en cualquier orden. Dos renglones
 * iguales en la cotización (la misma bebida en dos rondas) piden dos en la
 * venta: se cuentan, no se funden.
 */
export function sameLinesAsQuote(quoted: ChargeAsIsLine[], sold: ChargeAsIsLine[]): boolean {
  if (quoted.length !== sold.length) {
    return false;
  }
  const pendientes = new Map<string, number>();
  for (const linea of quoted) {
    const clave = firma(linea);
    pendientes.set(clave, (pendientes.get(clave) ?? 0) + 1);
  }
  for (const linea of sold) {
    const clave = firma(linea);
    const quedan = pendientes.get(clave) ?? 0;
    if (quedan === 0) {
      return false;
    }
    pendientes.set(clave, quedan - 1);
  }
  return true;
}
