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
 *
 * Un turno CERRADO se queda con los números con los que cuadró (2026-12-17):
 * una venta que se canceló después de su cierre sigue contando en él, porque
 * al cerrar sí estaba; su efectivo salió del turno abierto de quien canceló
 * («Devolución de venta»). La segunda consulta trae solo esos pagos, que son
 * pocos; para un turno abierto no trae nada.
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
  const canceladas = await tx.salePayment.findMany({
    where: {
      tenantId,
      cashboxSessionId: { in: [...sessionIds] },
      sale: { status: "canceled" },
      session: { status: "closed" },
    },
    select: {
      cashboxSessionId: true,
      method: true,
      amount: true,
      sale: { select: { canceledAt: true } },
      session: { select: { closedAt: true } },
    },
  });
  const despuesDelCierre = canceladas.filter((c) =>
    canceladaDespuesDelCierre(c.sale.canceledAt, c.session.closedAt),
  );
  for (const id of sessionIds) {
    resultado.set(
      id,
      PAYMENT_METHODS.map((method) => {
        const fila = filas.find((f) => f.cashboxSessionId === id && f.method === method);
        const total = fila?._sum.amount ?? new Prisma.Decimal(0);
        const extra = despuesDelCierre.filter(
          (c) => c.cashboxSessionId === id && c.method === method,
        );
        return {
          method,
          // Sin canceladas después del cierre, el total sale tal cual de la
          // base, como siempre.
          total:
            extra.length === 0
              ? total.toString()
              : extra
                  .reduce((suma, c) => suma.plus(c.amount), new Prisma.Decimal(total))
                  .toString(),
          count: (fila?._count._all ?? 0) + extra.length,
        };
      }),
    );
  }
  return resultado;
}

/**
 * Si una venta cancelada contaba todavía al cerrar su turno: la cancelación
 * llegó después del cierre. Las dos fechas existen en una venta cancelada de
 * un turno cerrado; si faltara alguna, no cuenta, como antes.
 */
function canceladaDespuesDelCierre(canceledAt: Date | null, closedAt: Date | null): boolean {
  return canceledAt !== null && closedAt !== null && canceledAt > closedAt;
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
 *
 * Como en `totalesPorSesion`, un turno cerrado sigue contando la propina de
 * una venta que se canceló después de su cierre (2026-12-17).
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
  const canceladas = await tx.sale.findMany({
    where: {
      tenantId,
      cashboxSessionId: { in: [...sessionIds] },
      status: "canceled",
      tipAmount: { not: null },
      session: { status: "closed" },
    },
    select: {
      cashboxSessionId: true,
      tipMethod: true,
      tipAmount: true,
      canceledAt: true,
      session: { select: { closedAt: true } },
    },
  });
  const despuesDelCierre = canceladas.filter((c) =>
    canceladaDespuesDelCierre(c.canceledAt, c.session.closedAt),
  );
  for (const id of sessionIds) {
    resultado.set(
      id,
      PAYMENT_METHODS.flatMap((method) => {
        const fila = filas.find((f) => f.cashboxSessionId === id && f.tipMethod === method);
        const extra = despuesDelCierre.filter(
          (c) => c.cashboxSessionId === id && c.tipMethod === method,
        );
        if (fila === undefined && extra.length === 0) {
          return [];
        }
        const base = fila?._sum.tipAmount ?? new Prisma.Decimal(0);
        return [
          {
            method,
            amount:
              extra.length === 0
                ? base.toString()
                : extra
                    .reduce((suma, c) => suma.plus(c.tipAmount ?? 0), new Prisma.Decimal(base))
                    .toString(),
            count: (fila?._count._all ?? 0) + extra.length,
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
