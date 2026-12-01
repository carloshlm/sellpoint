import type { Prisma } from "../../generated/prisma/client";
import type { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";

type Tx = Prisma.TransactionClient;

/**
 * F10-RESTO-CUENTAS — cómo queda la cuenta abierta después de cobrar,
 * cancelar o anular una cuenta a pagar. Lo leen el gancho de la venta
 * (`restaurant-sale.hook.ts`), para el ticket y para saber si se cierra, y
 * cancelar una cuenta a pagar (`check-corrections.service.ts`), para saber si
 * la cuenta se cierra o se cancela. Una sola regla de «¿se cierra?» para los
 * dos: no queda nada por cobrar (`pendingLines === 0`).
 */
export interface SaldoDeCuenta {
  /** El número más alto entre las cuentas a pagar vivas: el «de 3». */
  of: number;
  /** Las cuentas a pagar vivas: ni canceladas ni con la cotización cancelada. */
  liveChecks: number;
  /** De las vivas, las cobradas (su cotización `loaded`). */
  chargedChecks: number;
  /** Renglones ni anulados ni cobrados: lo que todavía falta pagar. */
  pendingLines: number;
  /**
   * Los nombres de las mesas unidas, sin la principal, en el orden del salón
   * (`sort_order`, nombre, id). Vacío si la cuenta ya no está abierta: un
   * puntero a una cuenta cerrada no une nada (F9-RESTO-36).
   */
  joinedTables: string[];
}

interface FilaDeSaldo {
  of: number;
  live_checks: number;
  charged_checks: number;
  pending_lines: number;
  joined_tables: string[];
}

/**
 * El saldo de la cuenta en UNA consulta: las cuentas a pagar vivas con sus
 * `count(*) FILTER`, los renglones pendientes y los nombres de las mesas
 * unidas (`ARRAY(SELECT name …)`). El gancho corre en cada venta que cobra una
 * cuenta a pagar: una consulta más por anotación no se paga.
 *
 * Quien llama ya tiene la cuenta abierta tomada (`FOR UPDATE`): lo que lee
 * aquí no cambia hasta que termine.
 */
export async function saldoDeCuenta(
  tx: Tx,
  tenantId: string,
  orderId: string,
): Promise<SaldoDeCuenta> {
  const [fila] = await tx.$queryRaw<FilaDeSaldo[]>`
    SELECT COALESCE(max(c.check_no), 0)::int AS of,
           count(c.id)::int AS live_checks,
           (count(c.id) FILTER (WHERE q.status = 'loaded'))::int AS charged_checks,
           (SELECT count(*)::int
              FROM restaurant_order_lines l
              LEFT JOIN restaurant_checks lc ON lc.id = l.check_id
              LEFT JOIN quotes lq ON lq.id = lc.quote_id
             WHERE l.order_id = ${orderId}::uuid
               AND l.voided_at IS NULL
               AND lq.status IS DISTINCT FROM 'loaded') AS pending_lines,
           ARRAY(SELECT t.name
                   FROM restaurant_tables t
                   JOIN restaurant_orders o ON o.id = t.joined_to_order_id
                  WHERE t.joined_to_order_id = ${orderId}::uuid
                    AND t.tenant_id = ${tenantId}::uuid
                    AND o.status = 'open'
                  ORDER BY t.sort_order, t.name, t.id) AS joined_tables
      FROM restaurant_checks c
      JOIN quotes q ON q.id = c.quote_id
     WHERE c.order_id = ${orderId}::uuid
       AND c.tenant_id = ${tenantId}::uuid
       AND c.canceled_at IS NULL
       AND q.status <> 'canceled'`;
  return {
    of: fila?.of ?? 0,
    liveChecks: fila?.live_checks ?? 0,
    chargedChecks: fila?.charged_checks ?? 0,
    pendingLines: fila?.pending_lines ?? 0,
    joinedTables: fila?.joined_tables ?? [],
  };
}

/** Lo que el cierre deja en la bitácora y con qué instante. */
export interface DatosDelCierre {
  tenantId: string;
  userId: string;
  orderId: string;
  folio: string;
  closedAt: Date;
  /** Lo que se suma al `after` de la bitácora («qué la cerró»). */
  after: Record<string, Prisma.InputJsonValue>;
  meta?: RequestMeta;
}

/**
 * Cierra la cuenta abierta: ya no queda nada por cobrar y la mesa queda
 * libre (la ocupación se deriva del estado). Si ya no estaba abierta no hace
 * nada y devuelve `false`; si la cerró, deja `restaurant.order.close` en la
 * bitácora y devuelve `true`.
 */
export async function cerrarCuentaAbierta(
  tx: Tx,
  auditService: AuditService,
  datos: DatosDelCierre,
): Promise<boolean> {
  const cerrada = await tx.restaurantOrder.updateMany({
    where: { id: datos.orderId, tenantId: datos.tenantId, status: "open" },
    data: { status: "closed", closedAt: datos.closedAt },
  });
  if (cerrada.count !== 1) return false;
  await auditService.record(tx, {
    tenantId: datos.tenantId,
    userId: datos.userId,
    action: "restaurant.order.close",
    resourceType: "restaurant_order",
    resourceId: datos.orderId,
    before: { folio: datos.folio, status: "open" },
    after: { status: "closed", ...datos.after },
    ...(datos.meta !== undefined && { ip: datos.meta.ip, userAgent: datos.meta.userAgent }),
  });
  return true;
}

/** La cuenta abierta que se cancela, con su motivo y lo que se canceló con ella. */
export interface DatosDeLaCancelacion {
  tenantId: string;
  userId: string;
  orderId: string;
  folio: string;
  canceledAt: Date;
  /** El motivo, ya sin espacios de sobra. */
  reason: string;
  /** Las cotizaciones de cuentas a pagar que se cancelaron con ella. */
  quotesCanceled: string[];
  meta: RequestMeta;
}

/**
 * Cancela la cuenta abierta con su motivo y deja `restaurant.order.cancel` en
 * la bitácora; la mesa queda libre (la ocupación se deriva del estado). Quien
 * llama la tiene tomada y abierta (`bloquearCuenta` + `assertAbierta`) y ya se
 * ocupó de sus cuentas a pagar. La usan «Cancelar la mesa» (`OrdersService`)
 * y cancelar la última cuenta por cobrar sin nada cobrado.
 */
export async function cancelarCuentaAbierta(
  tx: Tx,
  auditService: AuditService,
  datos: DatosDeLaCancelacion,
): Promise<void> {
  await tx.restaurantOrder.update({
    where: { id: datos.orderId },
    data: {
      status: "canceled",
      canceledAt: datos.canceledAt,
      canceledBy: datos.userId,
      cancelReason: datos.reason,
    },
  });
  await auditService.record(tx, {
    tenantId: datos.tenantId,
    userId: datos.userId,
    action: "restaurant.order.cancel",
    resourceType: "restaurant_order",
    resourceId: datos.orderId,
    before: { folio: datos.folio, status: "open" },
    after: { status: "canceled", reason: datos.reason, quotesCanceled: datos.quotesCanceled },
    ip: datos.meta.ip,
    userAgent: datos.meta.userAgent,
  });
}
