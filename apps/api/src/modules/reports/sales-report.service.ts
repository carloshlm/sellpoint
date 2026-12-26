import { Injectable } from "@nestjs/common";
import {
  PAYMENT_METHODS,
  type PaymentMethod,
  type SaleChannelBrief,
  shortName,
} from "@sellpoint/shared";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import type { AuthUser } from "../auth/types/auth-user";
import { assertWarehouseInScope } from "../inventory/warehouse-scope.helpers";
import { channelsById } from "../pos/sale-channels.service";
import { buildSalesWhere } from "../pos/sales-where";
import type { SalesReportQueryDto } from "./dto/sales-report.dto";

/** F10-SPLITPAY — un pago de la venta como lo devuelven los reportes: el importe en texto. */
export interface SalePaymentBrief {
  method: PaymentMethod;
  amount: string;
}

/**
 * F10-SPLITPAY — los pagos de una venta como los leen los reportes: solo el
 * método y el importe, en el orden del catálogo (efectivo, tarjeta,
 * transferencia: Postgres ordena un enum por su declaración), el mismo orden
 * con que la venta los devuelve en el POS.
 */
export const PAYMENTS_SELECT = {
  select: { method: true, amount: true },
  orderBy: { method: "asc" },
} as const satisfies Prisma.Sale$paymentsArgs;

/** F10-SPLITPAY — los pagos de la base, con el importe como texto (igual que `total`). */
export function paymentBriefs(
  payments: readonly { method: PaymentMethod; amount: Prisma.Decimal }[],
): SalePaymentBrief[] {
  return payments.map((p) => ({ method: p.method, amount: p.amount.toString() }));
}

/**
 * F10-SPLITPAY — el rótulo del método de una venta, por sus pagos: con uno,
 * ese método; con más de uno, `multiple` («Varios métodos»). Los reportes
 * rotulan con esto y no con `sales.payment_method`, que en una venta con
 * varios métodos va en null. `null` solo si la venta no tuviera pagos (toda
 * venta tiene al menos uno: el cobro lo escribe y la migración los copió).
 */
export function paymentLabel(
  payments: readonly { method: PaymentMethod }[],
): PaymentMethod | "multiple" | null {
  if (payments.length > 1) {
    return "multiple";
  }
  return payments[0]?.method ?? null;
}

export interface SalesReportRow {
  id: string;
  folio: string;
  barcode: string | null;
  createdAt: string;
  status: string;
  /**
   * La columna de la venta, tal cual. F10-SPLITPAY: en una venta con varios
   * métodos va en null; el método se lee de `payments` (o de `paymentLabel`).
   */
  paymentMethod: PaymentMethod | null;
  total: string;
  /** F4-TAX-21: el impuesto que viaja dentro del total (0 en ventas de antes del módulo). */
  taxTotal: string;
  warehouseId: string;
  warehouse: { id: string; name: string };
  seller: { id: string; name: string };
  /**
   * F10-KPI-11: el descuento TOTAL de la venta —el de sus líneas más el del
   * ticket, que es lo que `sales.discount` ya guarda—, con dos decimales.
   * «0.00» si no hubo descuento: es un cero real, no un dato que falta.
   */
  discount: string;
  /** Por qué se descontó, en palabras del cajero; `null` si no lo dijo. */
  discountReason: string | null;
  /** Por qué se canceló; `null` en las cobradas. */
  cancelReason: string | null;
  canceledAt: string | null;
  canceledBy: { id: string; name: string } | null;
  /**
   * F10-CHANNEL-07 — por dónde llegó la venta; `null` = sin canal. Un canal
   * desactivado sigue saliendo con su nombre: el historial no se reescribe.
   */
  channel: SaleChannelBrief | null;
  /** El número de pedido de la aplicación; `null` si no lo hubo. */
  channelRef: string | null;
  /**
   * F10-SPLITPAY — cómo se pagó: uno por método, en el orden del catálogo.
   * Al final: un campo nuevo no mueve los de siempre.
   */
  payments: SalePaymentBrief[];
}

/** F10-CHANNEL-07 — lo cobrado por canal en el periodo; `channel: null` = sin canal. */
export interface SalesChannelTotal {
  channel: SaleChannelBrief | null;
  total: string;
}

/** La respuesta de `GET /reports/sales`: una página, su conteo y los totales del periodo. */
export interface SalesReportPage {
  rows: SalesReportRow[];
  totals: { paymentMethod: string; total: string }[];
  total: number;
  page: number;
  pageSize: number;
  discountTotal: string;
  channelTotals: SalesChannelTotal[];
}

/**
 * Lo que se lee de cada venta: la pantalla y el Excel leen lo mismo. Solo las columnas que el
 * renglón usa: la venta tiene más (entre ellas `annotations`, un JSON), y leerlas todas para el
 * Excel de un mes le costaba al API cerca de un 30 % más de procesador.
 */
const ROW_SELECT = {
  id: true,
  folio: true,
  barcode: true,
  createdAt: true,
  status: true,
  paymentMethod: true,
  total: true,
  taxTotal: true,
  warehouseId: true,
  discount: true,
  discountReason: true,
  cancelReason: true,
  canceledAt: true,
  // F10-CHANNEL-07: el id y no la relación. Prisma manda una relación como
  // OTRA consulta aunque ninguna venta tenga canal; `channelsById` lee los
  // nombres una vez por página o por tanda, y solo si hace falta.
  channelId: true,
  channelRef: true,
  warehouse: { select: { id: true, name: true } },
  seller: { select: { id: true, firstName: true, lastName: true } },
  // Quién canceló viaja en la MISMA consulta (la relación `canceler`):
  // nunca una consulta por fila.
  canceler: { select: { id: true, firstName: true, lastName: true } },
  // F10-SPLITPAY: los pagos de la venta. Prisma los trae en UNA consulta más
  // por página o por tanda (con un `IN` de las ventas), nunca una por fila.
  payments: PAYMENTS_SELECT,
} satisfies Prisma.SaleSelect;

/**
 * El orden de la pantalla, y el del Excel. Desempate por `id`: dos ventas del MISMO instante
 * quedarían en un orden que Postgres decide y que cambia entre consultas — una fila podría salir
 * en dos páginas o en ninguna.
 */
const ROW_ORDER: Prisma.SaleOrderByWithRelationInput[] = [{ createdAt: "desc" }, { id: "desc" }];

/**
 * Cuántas ventas lee el Excel en cada consulta (`exportRows`). Con 200, convertir una tanda en
 * renglones ocupa al API unos milisegundos antes de volver a atender a las cajas.
 */
export const EXPORT_BATCH = 200;

function toReportRow(
  sale: Prisma.SaleGetPayload<{ select: typeof ROW_SELECT }>,
  canales: ReadonlyMap<string, SaleChannelBrief>,
): SalesReportRow {
  return {
    id: sale.id,
    folio: sale.folio,
    barcode: sale.barcode,
    createdAt: sale.createdAt.toISOString(),
    status: sale.status,
    paymentMethod: sale.paymentMethod,
    total: sale.total.toString(),
    taxTotal: sale.taxTotal.toString(),
    warehouseId: sale.warehouseId,
    warehouse: sale.warehouse,
    seller: {
      id: sale.seller.id,
      name: shortName(sale.seller),
    },
    discount: sale.discount.toFixed(2),
    discountReason: sale.discountReason,
    cancelReason: sale.cancelReason,
    canceledAt: sale.canceledAt?.toISOString() ?? null,
    canceledBy:
      sale.canceler === null ? null : { id: sale.canceler.id, name: shortName(sale.canceler) },
    channel: sale.channelId === null ? null : (canales.get(sale.channelId) ?? null),
    channelRef: sale.channelRef,
    payments: paymentBriefs(sale.payments),
  };
}

/**
 * F5-SALES-01 — las ventas por período, para ANALIZAR.
 *
 * Endpoint propio y no `GET /pos/sales` porque son dos contratos distintos
 * sobre los mismos datos:
 *
 *  · El del POS es el MOSTRADOR (`pos:view`): no aplica alcance, porque la
 *    cajera necesita encontrar el ticket que el cliente trae en la mano sin
 *    importar de qué caja salió.
 *  · Este es el ANÁLISIS (`reports:read`): aplica alcance, porque un Manager
 *    de una bodega no puede enterarse de lo que vendieron las otras.
 *
 * El armado del `where` sí se comparte (`buildSalesWhere`), con las dos
 * semánticas que ese builder arrastra: días del calendario del negocio y
 * folio-o-código-de-barras.
 */
@Injectable()
export class SalesReportService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    user: AuthUser,
    scope: UserScope,
    query: SalesReportQueryDto,
  ): Promise<SalesReportPage> {
    const where = await this.where(user, scope, query);

    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const cobradas: Prisma.SaleWhereInput = { AND: [where, { status: "completed" }] };
      const [total, rows, porMetodo, porCanal, descuentos] = await Promise.all([
        tx.sale.count({ where }),
        tx.sale.findMany({
          where,
          orderBy: ROW_ORDER,
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          select: ROW_SELECT,
        }),
        // Los totales son del PERÍODO entero, no de la página: es el pie de la
        // tabla, y un pie que solo sumara lo visible sería un número inútil.
        // Las ANULADAS quedan fuera: revertida es plata que no entró, y
        // sumarla haría que el reporte no cuadre contra la caja. `AND` y no
        // `{ ...where, status }`: el spread PISABA el filtro de Estado, y con
        // «Cancelada» el pie sumaba las cobradas que la tabla no lista
        // (Carlos, 2026-11-02). Ahora con «Cancelada» no hay nada que sumar.
        //
        // F10-SPLITPAY: el pie por forma de pago suma los PAGOS, no las
        // ventas: una venta de $500 pagada con $300 en efectivo y $200 con
        // tarjeta suma 300 a «Efectivo» y 200 a «Tarjeta». Por eso ya no sale
        // de la misma agrupación que el pie por canal (F10-CHANNEL-07), que
        // sigue sumando el total de cada venta: los dos pies suman lo mismo,
        // porque los pagos de una venta suman su total.
        tx.salePayment.groupBy({
          by: ["method"],
          where: { sale: cobradas },
          _sum: { amount: true },
        }),
        tx.sale.groupBy({
          by: ["channelId"],
          where: cobradas,
          _sum: { total: true },
        }),
        // F10-KPI-11: lo que se fue en descuentos, con la misma regla que el
        // pie: del periodo filtrado entero y solo de las cobradas. Una venta
        // cancelada no le costó nada al negocio.
        tx.sale.aggregate({ where: cobradas, _sum: { discount: true } }),
      ]);

      const canales = await channelsById(tx, user.tenantId, [
        ...rows.map((r) => r.channelId),
        ...porCanal.map((t) => t.channelId),
      ]);

      return {
        rows: rows.map((r) => toReportRow(r, canales)),
        // Solo los métodos que se usaron, en el orden del catálogo.
        totals: PAYMENT_METHODS.flatMap((paymentMethod) => {
          const grupo = porMetodo.find((g) => g.method === paymentMethod);
          return grupo === undefined
            ? []
            : [{ paymentMethod, total: (grupo._sum.amount ?? new Prisma.Decimal(0)).toFixed(2) }];
        }),
        total,
        page: query.page,
        pageSize: query.pageSize,
        // Al final: un campo nuevo no mueve los de siempre. Suma de un periodo
        // sin descuentos = «0.00», un cero real.
        discountTotal: new Prisma.Decimal((descuentos._sum.discount ?? 0).toString()).toFixed(2),
        channelTotals: totalesPorCanal(porCanal, canales),
      };
    });
  }

  /**
   * Todas las ventas del filtro, para el Excel: en el orden de la pantalla y con lo mismo que
   * ella, pero sin su conteo ni sus totales (Carlos, 2026-11-28: «arregla el Excel de ventas para
   * que no frene a las cajas»). Antes el Excel pedía `list` página por página, y cada página
   * repetía el conteo, los totales por forma de pago, los descuentos del periodo y la zona del
   * negocio: con 3,301 ventas, 170 consultas. Ahora el `where` se arma una vez y las ventas llegan
   * por tandas; entre una y otra, el API atiende lo que esté esperando.
   *
   * Cada tanda arranca después de la última venta de la anterior con el CURSOR de Prisma, que
   * compara en la base: `created_at` guarda microsegundos y una fecha de JavaScript solo
   * milisegundos, así que un «después de esta fecha» armado aquí perdería o repetiría ventas del
   * mismo milisegundo.
   */
  async exportRows(
    user: AuthUser,
    scope: UserScope,
    query: SalesReportQueryDto,
    batchSize = EXPORT_BATCH,
  ): Promise<SalesReportRow[]> {
    const where = await this.where(user, scope, query);
    const rows: SalesReportRow[] = [];
    let lastId: string | undefined;
    while (true) {
      const { batch, canales } = await this.prisma.withTenantContext(user.tenantId, async (tx) => {
        const ventas = await tx.sale.findMany({
          where,
          orderBy: ROW_ORDER,
          take: batchSize,
          ...(lastId !== undefined && { cursor: { id: lastId }, skip: 1 }),
          select: ROW_SELECT,
        });
        // F10-CHANNEL-07: los nombres de los canales de la TANDA, en una
        // consulta y solo si alguna venta tiene canal.
        return {
          batch: ventas,
          canales: await channelsById(
            tx,
            user.tenantId,
            ventas.map((v) => v.channelId),
          ),
        };
      });
      rows.push(...batch.map((v) => toReportRow(v, canales)));
      const last = batch.at(-1);
      if (batch.length < batchSize || last === undefined) {
        return rows;
      }
      lastId = last.id;
    }
  }

  async count(user: AuthUser, scope: UserScope, query: SalesReportQueryDto): Promise<number> {
    const where = await this.where(user, scope, query);
    return this.prisma.withTenantContext(user.tenantId, (tx) => tx.sale.count({ where }));
  }

  /** La zona del negocio: con ella se filtran los días y se escribe la fecha del Excel. */
  async timeZone(user: AuthUser): Promise<string> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: user.tenantId },
      select: { timezone: true },
    });
    return tenant?.timezone ?? "UTC";
  }

  /**
   * El `where` de las ventas con el alcance encima. Público porque «Ventas por
   * producto» y «Ventas por servicio» (`SalesLinesReportService`) filtran las
   * MISMAS ventas: una segunda copia del alcance y de la zona del negocio
   * diría otra cosa el día que una de las dos cambie.
   */
  async where(
    user: AuthUser,
    scope: UserScope,
    query: SalesReportQueryDto,
  ): Promise<Prisma.SaleWhereInput> {
    if (query.warehouseId !== undefined) {
      // 403 y no una lista vacía: «ese almacén no vendió nada» sería mentira.
      assertWarehouseInScope(scope, query.warehouseId);
    }

    const { discounted, ...filtros } = query;
    const ventas = buildSalesWhere({
      ...filtros,
      tenantId: user.tenantId,
      timeZone: await this.timeZone(user),
      // A diferencia del POS, acá el alcance SIEMPRE viaja.
      ...(scope.warehouseIds !== "all" && { warehouseIds: scope.warehouseIds }),
    });
    // F10-KPI-11 — «Solo con descuento» se resuelve AQUÍ y no en
    // `buildSalesWhere`: ese builder también arma el historial del POS, que no
    // tiene este filtro, y su contrato no se toca. `AND` y no un spread, para
    // no pisar nada de lo que el builder diga.
    return discounted === true ? { AND: [ventas, { discount: { gt: 0 } }] } : ventas;
  }
}

type GrupoCobrado = {
  channelId: string | null;
  _sum: { total: Prisma.Decimal | null };
};

/** Suma los grupos de la agrupación por la llave que se pida, en el orden en que aparecen. */
function sumarPor<K>(grupos: GrupoCobrado[], llave: (g: GrupoCobrado) => K): [K, Prisma.Decimal][] {
  const sumas = new Map<K, Prisma.Decimal>();
  for (const grupo of grupos) {
    const k = llave(grupo);
    sumas.set(k, (sumas.get(k) ?? new Prisma.Decimal(0)).plus((grupo._sum.total ?? 0).toString()));
  }
  return [...sumas.entries()];
}

/**
 * F10-CHANNEL-07 — lo cobrado por canal: del que más vendió al que menos, con
 * «sin canal» al final. Suma el total de las ventas cobradas; las formas de
 * pago suman sus pagos (F10-SPLITPAY), que dan ese mismo total: las dos listas
 * suman lo mismo, el total general del periodo.
 */
function totalesPorCanal(
  grupos: GrupoCobrado[],
  canales: ReadonlyMap<string, SaleChannelBrief>,
): SalesChannelTotal[] {
  const sumas = sumarPor(grupos, (g) => g.channelId);
  const conCanal = sumas
    .filter((par): par is [string, Prisma.Decimal] => par[0] !== null)
    .sort(([, a], [, b]) => b.comparedTo(a));
  const sinCanal = sumas.filter(([id]) => id === null);
  return [
    ...conCanal.map(([id, suma]) => ({ channel: canales.get(id) ?? null, total: suma.toFixed(2) })),
    ...sinCanal.map(([, suma]) => ({ channel: null, total: suma.toFixed(2) })),
  ];
}
