import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client";
import { CLOCK, type ClockPort } from "../../infrastructure/clock/clock.port";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import type { AuthUser } from "../auth/types/auth-user";
import { assertWarehouseInScope } from "../inventory/warehouse-scope.helpers";
import type { OutOfStockReportQueryDto } from "./dto/out-of-stock-report.dto";
import { likePattern } from "./like-pattern";

/** La ventana de «vendido en los últimos 30 días» (S7.2). */
const SOLD_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export interface OutOfStockReportRow {
  productId: string;
  sku: string;
  name: string;
  baseUnit: string;
  /** El día de su última venta, en la hora del negocio; `null` si nunca se vendió. */
  lastSaleOn: string | null;
  /** En unidad base, dentro de las sucursales que se miran. */
  soldLast30Days: string;
  /** `0` es «no llevo control», como en todo el sistema. */
  stockMin: string;
}

export interface OutOfStockReportPage {
  rows: OutOfStockReportRow[];
  total: number;
  page: number;
  pageSize: number;
}

export type OutOfStockReportFilters = Pick<OutOfStockReportQueryDto, "warehouseId" | "search">;

/**
 * S7.1 y S7.2 — «Agotados»: lo que está en el catálogo y no tiene existencias,
 * con lo que hace falta para decidir si se resurte o se retira.
 *
 * ── No es el filtro «Agotados» de «Stock por sucursal» ──────────────────
 *
 * Aquel, igual que el mosaico del panel, es una alarma de reposición: solo
 * cuenta lo que tiene un mínimo mayor que cero (`StockReportService`). Este
 * sirve también para limpiar el catálogo, y lo que se retira suele ser lo que
 * nadie controla: aquí sale todo lo activo sin existencias, tenga mínimo o no,
 * y también lo que nunca se surtió y no tiene ni fila en
 * `stock_by_warehouse` —por eso se parte de `products`—.
 *
 * Un compuesto no sale: no tiene existencias propias, se arma al venderlo.
 *
 * ── De dónde sale lo vendido ────────────────────────────────────────────
 *
 * Del kardex y no de los renglones de la venta: así cuenta también lo que
 * salió como COMPONENTE de un compuesto. Una harina que solo se vende dentro
 * del pan se sigue usando, y sin eso parecería que nadie la compra. Una venta
 * cancelada no cuenta: esa mercancía volvió.
 */
@Injectable()
export class OutOfStockReportService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK) private readonly clock: ClockPort,
  ) {}

  async list(
    user: AuthUser,
    scope: UserScope,
    query: OutOfStockReportQueryDto,
  ): Promise<OutOfStockReportPage> {
    const { page, pageSize } = query;
    const [total, rows] = await Promise.all([
      this.count(user, scope, query),
      this.read(user, scope, query, pageSize, (page - 1) * pageSize),
    ]);
    return { rows, total, page, pageSize };
  }

  /** Cuántos dejan los filtros. Lo consume también el tope del export. */
  async count(user: AuthUser, scope: UserScope, filters: OutOfStockReportFilters): Promise<number> {
    const fromWhere = outOfStockFromWhere(user.tenantId, scope, filters);
    const [counted] = await this.prisma.withTenantContext(
      user.tenantId,
      (tx) => tx.$queryRaw<{ total: number }[]>`SELECT COUNT(*)::int AS total ${fromWhere}`,
    );
    return counted?.total ?? 0;
  }

  /** Todos los renglones, sin paginar: para el Excel, que ya contó (`exportWithLimit`). */
  async all(
    user: AuthUser,
    scope: UserScope,
    filters: OutOfStockReportFilters,
  ): Promise<OutOfStockReportRow[]> {
    return this.read(user, scope, filters, null, 0);
  }

  /**
   * Las ventas se buscan DESPUÉS de cortar la página, producto por producto y
   * por el índice `(tenant, product, created_at)`: el kardex es la tabla más
   * grande del negocio y no se recorre entera para pintar veinte renglones.
   */
  private async read(
    user: AuthUser,
    scope: UserScope,
    filters: OutOfStockReportFilters,
    limit: number | null,
    offset: number,
  ): Promise<OutOfStockReportRow[]> {
    const { tenantId } = user;
    const fromWhere = outOfStockFromWhere(tenantId, scope, filters);
    const salesFromWhere = Prisma.sql`
      FROM stock_movements m
      JOIN sales s ON s.id = m.sale_id AND s.status = 'completed'
     WHERE m.tenant_id = ${tenantId}::uuid
       AND m.product_id = page.id
       AND m.reason_code = 'sale'
       ${inWarehouses(Prisma.sql`m.warehouse_id`, scope, filters)}`;

    const records = await this.prisma.withTenantContext(
      tenantId,
      (tx) => tx.$queryRaw<
        {
          id: string;
          sku: string;
          name: string;
          base_unit: string;
          stock_min: string;
          last_sale_on: string | null;
          sold: string;
        }[]
      >`
      WITH page AS (
        SELECT p.id, p.sku, p.name, p.base_unit, p.stock_min
        ${fromWhere}
        -- El desempate por id no es estético: sin él, dos productos con el
        -- mismo nombre pueden salir en dos páginas o en ninguna.
        ORDER BY p.name ASC, p.id ASC
        LIMIT ${limit}::int OFFSET ${offset}::int
      )
      SELECT page.id, page.sku, page.name, page.base_unit,
             page.stock_min::text AS stock_min,
             to_char(last_sale.created_at AT TIME ZONE t.timezone, 'YYYY-MM-DD') AS last_sale_on,
             COALESCE(recent.sold, 0)::text AS sold
        FROM page
        JOIN tenants t ON t.id = ${tenantId}::uuid
        LEFT JOIN LATERAL (
          SELECT m.created_at ${salesFromWhere}
           ORDER BY m.created_at DESC, m.seq DESC
           LIMIT 1
        ) last_sale ON TRUE
        LEFT JOIN LATERAL (
          SELECT SUM(m.quantity) AS sold ${salesFromWhere}
             AND m.created_at >= ${new Date(this.clock.now().getTime() - SOLD_WINDOW_MS)}
        ) recent ON TRUE
       ORDER BY page.name ASC, page.id ASC`,
    );

    return records.map((record) => ({
      productId: record.id,
      sku: record.sku,
      name: record.name,
      baseUnit: record.base_unit,
      lastSaleOn: record.last_sale_on,
      // Por `Decimal` para que salga «7» y no el «7.0000» de la columna.
      soldLast30Days: new Prisma.Decimal(record.sold).toString(),
      stockMin: new Prisma.Decimal(record.stock_min).toString(),
    }));
  }
}

/**
 * El `FROM … WHERE` de los agotados, el MISMO para contar y para traer la
 * página: si fueran dos, el paginador prometería filas que no llegan.
 *
 * Sin existencias es cero o menos: con «Vender sin existencias» el saldo queda
 * en negativo, y ahí tampoco hay nada en el estante.
 */
function outOfStockFromWhere(
  tenantId: string,
  scope: UserScope,
  filters: OutOfStockReportFilters,
): Prisma.Sql {
  if (filters.warehouseId !== undefined) {
    assertWarehouseInScope(scope, filters.warehouseId);
  }
  const searchFilter =
    filters.search === undefined
      ? Prisma.empty
      : Prisma.sql`AND (p.sku ILIKE ${likePattern(filters.search)}
                        OR p.name ILIKE ${likePattern(filters.search)})`;
  // Sin ninguna sucursal en el alcance no se ve ninguna existencia, y «no veo»
  // no es «no hay»: sin esto, el catálogo entero saldría como agotado.
  const emptyScopeFilter =
    scope.warehouseIds !== "all" && scope.warehouseIds.length === 0
      ? Prisma.sql`AND FALSE`
      : Prisma.empty;

  return Prisma.sql`
    FROM products p
    LEFT JOIN (
      SELECT sbw.product_id, SUM(sbw.quantity) AS quantity
        FROM stock_by_warehouse sbw
       WHERE sbw.tenant_id = ${tenantId}::uuid
         ${inWarehouses(Prisma.sql`sbw.warehouse_id`, scope, filters)}
       GROUP BY sbw.product_id
    ) balance ON balance.product_id = p.id
   WHERE p.tenant_id = ${tenantId}::uuid
     AND p.is_active
     AND NOT p.is_composite
     AND COALESCE(balance.quantity, 0) <= 0
     ${searchFilter} ${emptyScopeFilter}`;
}

/** La sucursal elegida o, sin elegir, las del alcance. */
function inWarehouses(
  column: Prisma.Sql,
  scope: UserScope,
  { warehouseId }: OutOfStockReportFilters,
): Prisma.Sql {
  if (warehouseId !== undefined) {
    return Prisma.sql`AND ${column} = ${warehouseId}::uuid`;
  }
  return scope.warehouseIds === "all"
    ? Prisma.empty
    : Prisma.sql`AND ${column} = ANY(${[...scope.warehouseIds]}::uuid[])`;
}
