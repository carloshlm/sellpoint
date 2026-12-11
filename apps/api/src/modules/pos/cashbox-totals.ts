import { PAYMENT_METHODS, type PaymentMethod } from "@sellpoint/shared";
import { Prisma } from "../../generated/prisma/client";

export interface SessionTotal {
  method: PaymentMethod;
  total: string;
  count: number;
}

type Tx = Pick<Prisma.TransactionClient, "sale" | "salePayment">;

/**
 * F5-SHIFT-01 — los totales por forma de pago de uno o varios turnos, en UNA
 * consulta. Es la MISMA función para el papel del cierre
 * (`CashboxService.totals`) y para el reporte de cierres: si el reporte
 * dijera otra cosa que el papel, alguien tendría que decidir a quién creerle.
 *
 * F4-TAX-20: la caja cuenta el `total` BRUTO, con el impuesto adentro — es lo
 * que entró al cajón (decisión de Carlos, 2026-09-06). La base sin impuesto
 * vive en la utilidad y en el reporte de impuestos, no acá.
 *
 * Solo ventas `completed`: una anulada es plata que no entró. Cada turno
 * vuelve con los tres métodos, en el orden del catálogo y en cero cuando no
 * vendió con ese: la tabla siempre tiene las mismas columnas.
 *
 * F10-SPLITPAY: suma los PAGOS (`sale_payments`), no las ventas. Una venta de
 * $500 pagada con $300 en efectivo y $200 con tarjeta suma 300 al efectivo y
 * 200 a la tarjeta: al cajón solo entró lo del efectivo. `count` son las
 * ventas que usaron el método, así que esa venta cuenta en los dos.
 */
export async function totalesPorSesion(
  tx: Tx,
  tenantId: string,
  sessionIds: readonly string[],
): Promise<Map<string, SessionTotal[]>> {
  const resultado = new Map<string, SessionTotal[]>();
  if (sessionIds.length === 0) {
    return resultado;
  }
  const filas = await tx.salePayment.groupBy({
    by: ["cashboxSessionId", "method"],
    where: {
      tenantId,
      cashboxSessionId: { in: [...sessionIds] },
      sale: { status: "completed" },
    },
    _sum: { amount: true },
    _count: { _all: true },
  });
  for (const id of sessionIds) {
    resultado.set(
      id,
      PAYMENT_METHODS.map((method) => {
        const fila = filas.find((f) => f.cashboxSessionId === id && f.method === method);
        return {
          method,
          total: (fila?._sum.amount ?? new Prisma.Decimal(0)).toString(),
          count: fila?._count._all ?? 0,
        };
      }),
    );
  }
  return resultado;
}

/** F10-TIPS-REG — las propinas de un turno por cómo se dieron. */
export interface SessionTip {
  method: PaymentMethod;
  amount: string;
  count: number;
}

/**
 * F10-TIPS-REG — las propinas de uno o varios turnos, agrupadas por cómo se
 * dieron, en UNA consulta y APARTE de `totalesPorSesion`: la propina no es
 * venta, así que no viaja dentro de `SessionTotal[]` (esa lista alimenta el
 * efectivo esperado y la utilidad). Solo ventas `completed` —anular una venta
 * saca su propina— y solo los métodos que tuvieron propinas, en el orden del
 * catálogo. Un turno sin propinas vuelve con la lista vacía.
 */
export async function propinasPorSesion(
  tx: Tx,
  tenantId: string,
  sessionIds: readonly string[],
): Promise<Map<string, SessionTip[]>> {
  const resultado = new Map<string, SessionTip[]>();
  for (const id of sessionIds) {
    resultado.set(id, []);
  }
  if (sessionIds.length === 0) {
    return resultado;
  }
  const filas = await tx.sale.groupBy({
    by: ["cashboxSessionId", "tipMethod"],
    where: {
      tenantId,
      cashboxSessionId: { in: [...sessionIds] },
      status: "completed",
      tipAmount: { not: null },
    },
    _sum: { tipAmount: true },
    _count: { _all: true },
  });
  for (const id of sessionIds) {
    resultado.set(
      id,
      PAYMENT_METHODS.flatMap((method) => {
        const fila = filas.find((f) => f.cashboxSessionId === id && f.tipMethod === method);
        return fila === undefined
          ? []
          : [
              {
                method,
                amount: (fila._sum.tipAmount ?? new Prisma.Decimal(0)).toString(),
                count: fila._count._all,
              },
            ];
      }),
    );
  }
  return resultado;
}

/** Los tres métodos en cero: lo que devuelve un turno sin ventas. */
export function totalesEnCero(): SessionTotal[] {
  return PAYMENT_METHODS.map((method) => ({ method, total: "0", count: 0 }));
}
