import { Injectable } from "@nestjs/common";
import type { MarginStatus } from "@sellpoint/shared";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { AuthUser } from "../auth/types/auth-user";
import { purchaseAveragesSql } from "../cost/weighted-cost.service";
import type { MarginsReportQueryDto } from "./dto/margins-report.dto";
import { marginPct } from "./items-ranking.service";
import { likePattern } from "./like-pattern";

/**
 * Debajo de este margen, «Margen bajo». Viaja en la respuesta para que la
 * pantalla diga el número sin repetirlo por su cuenta.
 */
export const LOW_MARGIN_PCT = 10;

export interface MarginsReportRow {
  productId: string;
  presentationId: string;
  sku: string;
  name: string;
  /** Cómo se vende: «Pieza», «Caja», «Kilogramo». Los montos son de UNA de estas. */
  presentation: string;
  /** La que se vende por omisión: su precio y su costo son los de la ficha del producto. */
  isDefaultSale: boolean;
  /**
   * El costo y el precio como se capturaron, en la base del negocio
   * (`cost_tax_mode`, `tax_mode`), y la tasa que se les quita: con ellos abre
   * «Editar». El costo es null si la ficha no lo tiene, aunque `cost` diga el
   * promedio de las compras.
   */
  catalogCost: string | null;
  catalogPrice: string | null;
  /** En %, la suma de los impuestos del artículo: «16.0000», «0» si es exento. */
  taxRate: string;
  /** Sin impuesto; null si no se sabe cuánto cuesta. */
  cost: string | null;
  /** Sin impuesto; null si no tiene precio. */
  price: string | null;
  profit: string | null;
  /** En %, con un decimal; null sin costo, sin precio o con precio en $0. */
  margin: number | null;
  status: MarginStatus;
}

export interface MarginsReportSummary {
  /** Cuántas presentaciones se venden por menos de lo que cuestan. */
  losing: number;
  withoutCost: number;
  /**
   * El de vender UNA de cada una: utilidad total ÷ precio total, la misma
   * cuenta del pie de «Mayor utilidad». El promedio simple de los porcentajes lo
   * arruinaría un solo precio mal tecleado ($1 en vez de $100 es −9 900%).
   */
  averageMargin: number | null;
}

export interface MarginsReportPage {
  rows: MarginsReportRow[];
  /** De TODO lo filtrado, no de la página. */
  summary: MarginsReportSummary;
  lowMarginPct: number;
  total: number;
  page: number;
  pageSize: number;
}

/** Los filtros y el orden, sin paginar: lo que comparten la pantalla y el Excel. */
export type MarginsReportFilters = Omit<MarginsReportQueryDto, "page" | "pageSize">;

interface RawRow {
  total: number;
  losing: number;
  without_cost: number;
  total_price: string | null;
  total_profit: string | null;
  product_id: string | null;
  presentation_id: string;
  sku: string;
  name: string;
  presentation: string;
  is_default_sale: boolean;
  catalog_cost: string | null;
  catalog_price: string | null;
  tax_rate: string;
  cost: string | null;
  price: string | null;
  profit: string | null;
  margin: string | null;
  status: MarginStatus;
}

const SORT_COLUMNS: Record<MarginsReportFilters["sortBy"], Prisma.Sql> = {
  margin: Prisma.sql`margin`,
  profit: Prisma.sql`profit`,
  name: Prisma.sql`name`,
};

const SORT_DIRECTIONS: Record<MarginsReportFilters["sortDir"], Prisma.Sql> = {
  asc: Prisma.sql`ASC`,
  desc: Prisma.sql`DESC`,
};

/**
 * `amount` sin su impuesto, si lo trae adentro. Es la base de `splitLineTax`
 * (shared) en modo `included` —importe ÷ (1 + Σ tasas), medio centavo hacia
 * arriba— escrita en SQL, porque de ella sale el margen por el que se ORDENA y
 * se pagina. Los veinte decimales del 100 le dan a la división precisión de
 * sobra para que el redondeo caiga igual que en enteros; que las dos cuentas no
 * se separen lo vigila `margins-report.service.integration.spec.ts`.
 */
function netSql(amount: Prisma.Sql, mode: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`CASE WHEN ${mode} = 'included'
                         THEN ROUND(${amount} * 100.00000000000000000000 / (100 + tax_rate), 2)
                         ELSE ${amount} END`;
}

/**
 * S6 — «Costo contra precio» (Carlos, 2026-12-24): qué margen deja cada
 * presentación con el precio y el costo de HOY, y con cuáles se pierde.
 *
 * ── El mismo costo que congela la venta ─────────────────────────────────
 *
 * `sales.service` guarda en `sale_items.unit_cost` el costo del CATÁLOGO de la
 * presentación, sin su impuesto si el negocio lo captura con él
 * (`cost_tax_mode`); y, si la ficha no lo tiene, el promedio ponderado de las
 * compras por el factor. Aquí es igual, y el precio es lo que quedaría de
 * vender UNA: así, lo que este reporte llama «Pierdes» es lo que mañana saldría
 * en «Vendidos bajo su costo», con los mismos números. Lo que un compuesto
 * gasta en componentes no cuenta en ninguno de los dos: vale el costo de su
 * ficha.
 *
 * ── Qué presentaciones entran ───────────────────────────────────────────
 *
 * Las activas que se venden, de productos activos. Y la predeterminada sin
 * precio aunque no esté marcada «Se vende»: un producto sin precio nace solo
 * para compras (`products/first-price.ts`), y sin esto justo ese nunca saldría
 * como «Sin precio». Es la regla del buscador de la caja con
 * `includeUnpriced`.
 *
 * No lleva sucursal: el precio y el costo son del negocio, no de una bodega.
 *
 * Una sola ida a la base, como `ItemsRankingService`: el resumen sale de las
 * mismas filas que la página, y una página más allá del final lo conserva.
 */
@Injectable()
export class MarginsReportService {
  constructor(private readonly prisma: PrismaService) {}

  async list(user: AuthUser, query: MarginsReportQueryDto): Promise<MarginsReportPage> {
    const { rows, total, summary } = await this.read(
      user,
      query,
      query.pageSize,
      (query.page - 1) * query.pageSize,
    );
    return {
      rows,
      summary,
      lowMarginPct: LOW_MARGIN_PCT,
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** Cuántos renglones deja el filtro, sin traer ninguno: el `count` del Excel. */
  async count(user: AuthUser, filters: MarginsReportFilters): Promise<number> {
    return (await this.read(user, filters, 0, 0)).total;
  }

  /** Todos los renglones, sin paginar: para el Excel, que ya contó (`exportWithLimit`). */
  async all(user: AuthUser, filters: MarginsReportFilters): Promise<MarginsReportRow[]> {
    return (await this.read(user, filters, null, 0)).rows;
  }

  private async read(
    user: AuthUser,
    filters: MarginsReportFilters,
    limit: number | null,
    offset: number,
  ): Promise<Pick<MarginsReportPage, "rows" | "total" | "summary">> {
    const { tenantId } = user;
    const searchFilter =
      filters.search === undefined
        ? Prisma.empty
        : Prisma.sql`AND (p.sku ILIKE ${likePattern(filters.search)}
                          OR p.name ILIKE ${likePattern(filters.search)})`;
    const statusFilter =
      filters.status === undefined ? Prisma.empty : Prisma.sql`AND status = ${filters.status}`;
    // Compara el margen REDONDEADO, el que se lee en la tabla: «menor que 10»
    // no puede traer un renglón que dice 10%. Sin margen no pasa (NULL).
    const marginFilter =
      filters.maxMargin === undefined
        ? Prisma.empty
        : Prisma.sql`AND margin < ${filters.maxMargin}::numeric`;
    const limitClause = limit === null ? Prisma.empty : Prisma.sql`LIMIT ${limit}`;
    // Lo que no tiene margen va SIEMPRE al final, en cualquier orden (S6.5). El
    // nombre y el id desempatan: sin ellos, un renglón saldría en dos páginas.
    const ordering = Prisma.sql`(margin IS NULL), ${SORT_COLUMNS[filters.sortBy]} ${SORT_DIRECTIONS[filters.sortDir]} NULLS LAST, name, presentation, presentation_id`;
    const averages = purchaseAveragesSql(
      tenantId,
      Prisma.sql`IN (SELECT product_id FROM sellable WHERE catalog_cost IS NULL)`,
    );

    const records = await this.prisma.withTenantContext(
      tenantId,
      (tx) => tx.$queryRaw<RawRow[]>`
        WITH tax AS (
          SELECT g.id, g.is_default AND g.is_active AS is_fallback, COALESCE(SUM(r.rate), 0) AS rate
            FROM tax_groups g
            LEFT JOIN tax_rates r ON r.tax_group_id = g.id
           WHERE g.tenant_id = ${tenantId}::uuid
           GROUP BY g.id
        ), sellable AS (
          SELECT p.id AS product_id, p.sku, p.name, pp.id AS presentation_id,
                 pp.name AS presentation, pp.is_default_sale, pp.factor,
                 pp.price AS catalog_price,
                 pp.cost AS catalog_cost, t.tax_mode, t.cost_tax_mode,
                 -- El grupo del producto o, sin él, el del negocio: la regla de grupoDe().
                 COALESCE(own.rate, fallback.rate, 0) AS tax_rate
            FROM products p
            JOIN tenants t ON t.id = p.tenant_id
            JOIN product_presentations pp ON pp.product_id = p.id
            LEFT JOIN tax own ON own.id = p.tax_group_id
            LEFT JOIN tax fallback ON fallback.is_fallback
           WHERE p.tenant_id = ${tenantId}::uuid
             AND p.is_active
             AND pp.is_active
             AND (pp.is_sellable OR (pp.is_default_sale AND pp.price IS NULL))
             ${searchFilter}
        ), purchases AS (${averages}
        ), amounts AS (
          SELECT s.product_id, s.sku, s.name, s.presentation_id, s.presentation,
                 s.is_default_sale, s.catalog_cost, s.catalog_price, s.tax_rate,
                 ${netSql(Prisma.sql`s.catalog_price`, Prisma.sql`s.tax_mode`)} AS price,
                 COALESCE(
                   ${netSql(Prisma.sql`s.catalog_cost`, Prisma.sql`s.cost_tax_mode`)},
                   -- Cuatro decimales, los de sale_items.unit_cost.
                   ROUND(c.average * s.factor, 4)
                 ) AS cost
            FROM sellable s
            LEFT JOIN purchases c ON c.product_id = s.product_id
        ), profits AS (
          SELECT *, ROUND(price - cost, 2) AS profit FROM amounts
        ), margins AS (
          SELECT *, CASE WHEN price > 0 THEN ROUND(profit / price * 100, 1) END AS margin
            FROM profits
        ), rated AS (
          SELECT *, CASE WHEN price IS NULL THEN 'no-price'
                         WHEN cost IS NULL THEN 'no-cost'
                         WHEN profit < 0 THEN 'loss'
                         WHEN profit = 0 THEN 'break-even'
                         WHEN margin < ${LOW_MARGIN_PCT}::numeric THEN 'low'
                         ELSE 'healthy' END AS status
            FROM margins
        ), chosen AS (
          SELECT * FROM rated WHERE TRUE ${statusFilter} ${marginFilter}
        ), page AS (
          SELECT *, ROW_NUMBER() OVER (ORDER BY ${ordering}) AS position
            FROM chosen
           ORDER BY ${ordering}
           ${limitClause} OFFSET ${offset}
        ), summary AS (
          SELECT COUNT(*)::int AS total,
                 COUNT(*) FILTER (WHERE status = 'loss')::int AS losing,
                 COUNT(*) FILTER (WHERE status = 'no-cost')::int AS without_cost,
                 SUM(price) FILTER (WHERE margin IS NOT NULL)::text AS total_price,
                 SUM(profit) FILTER (WHERE margin IS NOT NULL)::text AS total_profit
            FROM chosen
        )
        SELECT r.total, r.losing, r.without_cost, r.total_price, r.total_profit,
               pg.product_id, pg.presentation_id, pg.sku, pg.name, pg.presentation,
               pg.is_default_sale, pg.catalog_cost::text AS catalog_cost,
               pg.catalog_price::text AS catalog_price, pg.tax_rate::text AS tax_rate,
               ROUND(pg.cost, 2)::text AS cost, pg.price::text AS price,
               pg.profit::text AS profit, pg.margin::text AS margin, pg.status
          FROM summary r
          LEFT JOIN page pg ON true
         ORDER BY pg.position`,
    );

    // El resumen viaja en TODOS los renglones (y en uno vacío si la página no trae nada).
    const summary = records[0];
    return {
      rows: records.flatMap((record) =>
        record.product_id === null
          ? []
          : [
              {
                productId: record.product_id,
                presentationId: record.presentation_id,
                sku: record.sku,
                name: record.name,
                presentation: record.presentation,
                isDefaultSale: record.is_default_sale,
                catalogCost: record.catalog_cost,
                catalogPrice: record.catalog_price,
                taxRate: record.tax_rate,
                cost: record.cost,
                price: record.price,
                profit: record.profit,
                margin: record.margin === null ? null : Number(record.margin),
                status: record.status,
              },
            ],
      ),
      total: summary?.total ?? 0,
      summary: {
        losing: summary?.losing ?? 0,
        withoutCost: summary?.without_cost ?? 0,
        averageMargin:
          summary === undefined || summary.total_price === null || summary.total_profit === null
            ? null
            : marginPct(summary.total_profit, summary.total_price),
      },
    };
  }
}
