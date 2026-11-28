import type { TaxMode } from "@sellpoint/shared";
import { Prisma } from "../../generated/prisma/client";
import { contextoFiscal, grupoDe } from "../pos/tax-resolver";
import { armarTotales } from "../pos/totals";

type Tx = Prisma.TransactionClient;

/** Lo que un renglón suma al estimado: el precio de hoy y su total (con impuesto si va aparte). */
export interface RenglonEstimado {
  unitPrice: Prisma.Decimal;
  lineTotal: Prisma.Decimal;
}

/** El estimado de una cuenta abierta: lo que falta cobrar, con los precios de hoy. */
export interface EstimadoDeCuenta {
  total: Prisma.Decimal;
  taxTotal: Prisma.Decimal;
  /** Solo los renglones que la caja vendería hoy; los demás no suman. */
  lines: Map<string, RenglonEstimado>;
}

export interface Estimados {
  mode: TaxMode;
  porCuenta: Map<string, EstimadoDeCuenta>;
}

interface FilaPorCobrar {
  order_id: string;
  line_id: string;
  quantity: string;
  unit_price: string | null;
  tax_group_id: string | null;
}

const CERO = new Prisma.Decimal(0);

/**
 * F9-RESTO-09 — el total ESTIMADO de varias cuentas abiertas, con el mismo
 * cálculo que la caja (invariante 4: lo definitivo es lo que cobre la caja).
 *
 * Qué entra: los renglones POR COBRAR, ni anulados ni cobrados (su cuenta a
 * pagar ya `loaded`); lo que espera en una cuenta a pagar pendiente sí entra,
 * porque todavía no se cobra. Cada uno con el precio que la caja leería HOY,
 * con sus mismas reglas (`sales.service#resolverPrecios`): un producto activo
 * con su presentación activa, vendible y con precio; un servicio activo (sin
 * precio cuenta 0, como en la caja). Lo que ya no se vende no suma.
 *
 * El impuesto sale de `contextoFiscal` + `grupoDe` + `armarTotales`, el mismo
 * motor que la venta y la cotización: cada cuenta es UN documento, así que el
 * reparto del impuesto y su redondeo son los de un ticket con todo lo que
 * falta cobrar.
 *
 * Cuesta lo mismo para una cuenta que para cien: UNA consulta trae los
 * renglones de todas con su precio vigente, y el contexto fiscal se lee una
 * vez (y ni eso si no hay renglones).
 */
export async function estimarCuentas(
  tx: Tx,
  tenantId: string,
  orderIds: readonly string[],
): Promise<Estimados> {
  const porCuenta = new Map<string, EstimadoDeCuenta>(
    orderIds.map((id) => [id, { total: CERO, taxTotal: CERO, lines: new Map() }]),
  );
  if (orderIds.length === 0) {
    return { mode: await modoFiscal(tx, tenantId), porCuenta };
  }

  const filas = await tx.$queryRaw<FilaPorCobrar[]>`
    SELECT l.order_id,
           l.id AS line_id,
           l.quantity::text AS quantity,
           (CASE
              WHEN l.kind = 'service' THEN
                CASE WHEN s.is_active THEN COALESCE(s.price, 0) END
              WHEN p.is_active AND pp.is_active AND pp.is_sellable THEN pp.price
            END)::text AS unit_price,
           COALESCE(p.tax_group_id, s.tax_group_id) AS tax_group_id
      FROM restaurant_order_lines l
      LEFT JOIN products p ON p.id = l.product_id
      LEFT JOIN product_presentations pp ON pp.id = l.presentation_id
      LEFT JOIN services s ON s.id = l.service_id
      LEFT JOIN restaurant_checks c ON c.id = l.check_id
      LEFT JOIN quotes q ON q.id = c.quote_id
     WHERE l.tenant_id = ${tenantId}::uuid
       AND l.order_id = ANY(${[...orderIds]}::uuid[])
       AND l.voided_at IS NULL
       AND q.status IS DISTINCT FROM 'loaded'
     ORDER BY l.order_id, l.line_no`;

  const vendibles = filas.filter(
    (f): f is FilaPorCobrar & { unit_price: string } => f.unit_price !== null,
  );
  if (vendibles.length === 0) {
    return { mode: await modoFiscal(tx, tenantId), porCuenta };
  }

  const fiscal = await contextoFiscal(
    tx,
    tenantId,
    vendibles.map((f) => f.tax_group_id),
  );
  const porOrden = new Map<string, (FilaPorCobrar & { unit_price: string })[]>();
  for (const fila of vendibles) {
    const actual = porOrden.get(fila.order_id) ?? [];
    actual.push(fila);
    porOrden.set(fila.order_id, actual);
  }

  for (const [orderId, renglones] of porOrden) {
    const totales = armarTotales(
      renglones.map((r) => ({
        unitPrice: new Prisma.Decimal(r.unit_price),
        quantity: new Prisma.Decimal(r.quantity),
        discount: CERO,
        grupo: grupoDe(fiscal, r.tax_group_id),
      })),
      fiscal.mode,
    );
    porCuenta.set(orderId, {
      total: totales.total,
      taxTotal: totales.taxTotal,
      lines: new Map(
        renglones.map((r, i) => [
          r.line_id,
          {
            unitPrice: new Prisma.Decimal(r.unit_price),
            lineTotal: totales.lines[i]?.lineTotal ?? CERO,
          },
        ]),
      ),
    });
  }
  return { mode: fiscal.mode, porCuenta };
}

/** El modo fiscal del negocio, cuando no hace falta el contexto entero. */
async function modoFiscal(tx: Tx, tenantId: string): Promise<TaxMode> {
  const tenant = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { taxMode: true },
  });
  return tenant.taxMode as TaxMode;
}
