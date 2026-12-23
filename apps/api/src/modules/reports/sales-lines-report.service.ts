import { Injectable } from "@nestjs/common";
import { shortName } from "@sellpoint/shared";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import type { AuthUser } from "../auth/types/auth-user";
import { descripcionDeFila } from "../pos/ticket.service";
import { basePresentationIds } from "../products/base-unit";
import type { SalesLinesQueryDto } from "./dto/sales-report.dto";
import { SalesReportService } from "./sales-report.service";

/**
 * Qué líneas lee el reporte: las de PRODUCTO («Ventas por producto») o las de
 * SERVICIO («Ventas por servicio»). Es la única diferencia entre los dos; el
 * resto —filtros, alcance, orden, pie, Excel— es uno solo.
 */
export type SaleLineKind = "product" | "service";

/** Una línea de ticket, con lo que la pantalla y el Excel necesitan de su venta. */
export interface SalesLineRow {
  id: string;
  saleId: string;
  folio: string;
  createdAt: string;
  warehouseId: string;
  warehouse: { id: string; name: string };
  seller: { id: string; name: string };
  /** El código interno del producto (`sku`) o el código del servicio. */
  code: string | null;
  /**
   * El código de barras de la PRESENTACIÓN vendida, el que lee el escáner.
   * La línea no guarda el que se escaneó: es el vigente de esa presentación.
   * Null en servicios y en presentaciones sin código.
   */
  barcode: string | null;
  name: string;
  /** En la presentación vendida, como la tecleó el cajero: «1» caja, no «12» piezas. */
  quantity: string;
  /** Null en un servicio: no sale del anaquel, como en el ticket. */
  baseUnit: string | null;
  /**
   * `isBase` distingue la «Bolsa 1 Kg» de la presentación base, que también
   * vale 1: sin él, 5 bolsas se leían «5 kilogramos» (Carlos, 2026-12-23).
   */
  presentation: {
    name: string;
    factor: string;
    allowFractionalInput: boolean;
    isBase: boolean;
  } | null;
  unitPrice: string;
  /** El impuesto de la línea: lo que el motor le repartió de cada componente. */
  taxAmount: string;
  /** Lo que cobró la línea, después de su descuento y de su parte del del ticket. */
  lineTotal: string;
}

export interface SalesLinesPage {
  rows: SalesLineRow[];
  /** Del PERÍODO entero; null si no hay nada cobrado. */
  totals: { tax: string; total: string } | null;
  total: number;
  page: number;
  pageSize: number;
  /**
   * F10-RPT-02 — el artículo del filtro `itemId`, con su nombre vigente: la
   * pantalla dice qué filtra aunque en esas fechas no haya renglones. Null si
   * el id no es un artículo de ese tipo en este negocio. Solo viaja con
   * `itemId`: sin él, la respuesta es la de siempre.
   */
  item?: { id: string; name: string } | null;
}

const COLUMNAS = {
  id: true,
  quantity: true,
  unitPrice: true,
  taxAmount: true,
  lineTotal: true,
  conceptDescription: true,
  sale: {
    select: {
      id: true,
      folio: true,
      createdAt: true,
      warehouseId: true,
      warehouse: { select: { id: true, name: true } },
      seller: { select: { id: true, firstName: true, lastName: true } },
    },
  },
  product: { select: { sku: true, name: true, baseUnit: true } },
  service: { select: { code: true, name: true } },
  presentation: {
    select: {
      id: true,
      productId: true,
      name: true,
      factor: true,
      barcode: true,
      allowFractionalInput: true,
    },
  },
} satisfies Prisma.SaleItemSelect;

/**
 * El orden de Ventas —la más nueva primero, con el `id` de desempate para que
 * una fila no salga en dos páginas— y, dentro de cada venta, el orden del
 * ticket.
 */
const ORDEN = [
  { sale: { createdAt: "desc" } },
  { sale: { id: "desc" } },
  { lineNo: "asc" },
] satisfies Prisma.SaleItemOrderByWithRelationInput[];

/**
 * «Ventas por producto» y «Ventas por servicio»: el reporte de Ventas con UNA
 * LÍNEA de ticket por renglón.
 *
 * Filtra las mismas ventas que Ventas (`SalesReportService.where`: alcance,
 * calendario del negocio y sucursal) y lee sus líneas, pero SOLO de las
 * cobradas (Carlos, 2026-11-02: «sólo debe mostrar las ventas cobradas»): una
 * anulada no aparece ni en los renglones, ni en el pie, ni en el Excel. Por
 * eso aquí no hay filtro de estado.
 *
 * ── Por qué el Total de la línea es `line_total` ────────────────────────
 *
 * Es lo que la línea cobró: su precio por su cantidad, menos su descuento y
 * menos la parte del descuento del TICKET que el cobro le prorrateó en
 * centavos exactos (F4-DISC). Por eso las líneas de una venta suman su total.
 * El ticket impreso, en cambio, pinta cada fila a precio de lista y el
 * descuento una vez en el pie (Carlos, 2026-09-09): acá no hay pie por ticket
 * donde ponerlo.
 *
 * Las líneas de CONCEPTO (texto libre de una cotización: sin producto ni
 * servicio) caen en «por producto», que lee las líneas SIN servicio.
 */
@Injectable()
export class SalesLinesReportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sales: SalesReportService,
  ) {}

  async list(
    user: AuthUser,
    scope: UserScope,
    query: SalesLinesQueryDto,
    kind: SaleLineKind,
  ): Promise<SalesLinesPage> {
    const where = await this.where(user, scope, query, kind);

    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const [total, filas, suma, articulo] = await Promise.all([
        tx.saleItem.count({ where }),
        tx.saleItem.findMany({
          where,
          orderBy: ORDEN,
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          select: COLUMNAS,
        }),
        // El pie es del PERÍODO, no de la página, con el MISMO `where` que
        // los renglones: suma exactamente lo que la tabla lista.
        tx.saleItem.aggregate({
          where,
          _sum: { taxAmount: true, lineTotal: true },
        }),
        query.itemId === undefined
          ? Promise.resolve(undefined)
          : leerArticulo(tx, user.tenantId, query.itemId, kind),
      ]);

      return {
        rows: await aFilas(tx, filas),
        totals:
          suma._sum.lineTotal === null
            ? null
            : {
                tax: new Prisma.Decimal(suma._sum.taxAmount ?? 0).toFixed(2),
                total: suma._sum.lineTotal.toFixed(2),
              },
        total,
        page: query.page,
        pageSize: query.pageSize,
        // Al final y solo con el filtro: sin `itemId`, la respuesta no cambia.
        ...(articulo !== undefined && { item: articulo }),
      };
    });
  }

  async count(
    user: AuthUser,
    scope: UserScope,
    query: SalesLinesQueryDto,
    kind: SaleLineKind,
  ): Promise<number> {
    const where = await this.where(user, scope, query, kind);
    return this.prisma.withTenantContext(user.tenantId, (tx) => tx.saleItem.count({ where }));
  }

  /**
   * Todas las líneas, sin paginar: para el Excel, que ya contó primero y no
   * llega acá si pasa del tope (`exportWithLimit`).
   */
  async all(
    user: AuthUser,
    scope: UserScope,
    query: SalesLinesQueryDto,
    kind: SaleLineKind,
  ): Promise<SalesLineRow[]> {
    const where = await this.where(user, scope, query, kind);
    return this.prisma.withTenantContext(user.tenantId, async (tx) =>
      aFilas(tx, await tx.saleItem.findMany({ where, orderBy: ORDEN, select: COLUMNAS })),
    );
  }

  /** La zona del negocio: la fecha del Excel se escribe en su hora. */
  async timeZone(user: AuthUser): Promise<string> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: user.tenantId },
      select: { timezone: true },
    });
    return tenant?.timezone ?? "UTC";
  }

  /**
   * Las ventas que filtra Ventas, con `completed` encima en un `AND`: así no
   * se pisa nada que el `where` compartido diga del estado (hoy nada, porque
   * el schema no deja pasar `status`, pero la regla no depende de eso).
   *
   * F10-RPT-02 — con `itemId`, solo las líneas de ese artículo: el
   * `productId` en «por producto» (que además sigue sin servicio, así que un
   * concepto nunca entra) y el `serviceId` en «por servicio». Un id del otro
   * tipo no trae nada.
   *
   * Con `search`, solo las líneas cuyo artículo tiene ese texto en el nombre o
   * en el código (SKU del producto, código del servicio). Se busca en el
   * catálogo y no en la línea: es el nombre que muestra el reporte.
   */
  private async where(
    user: AuthUser,
    scope: UserScope,
    query: SalesLinesQueryDto,
    kind: SaleLineKind,
  ): Promise<Prisma.SaleItemWhereInput> {
    const { itemId, search, ...filtrosDeVentas } = query;
    const ventas = await this.sales.where(user, scope, filtrosDeVentas);
    const texto = { contains: search, mode: "insensitive" as const };
    const articulo: Prisma.SaleItemWhereInput =
      kind === "service"
        ? {
            serviceId: itemId ?? { not: null },
            ...(search !== undefined && { service: { OR: [{ name: texto }, { code: texto }] } }),
          }
        : {
            serviceId: null,
            ...(itemId !== undefined && { productId: itemId }),
            ...(search !== undefined && { product: { OR: [{ name: texto }, { sku: texto }] } }),
          };
    return {
      tenantId: user.tenantId,
      ...articulo,
      sale: { AND: [ventas, { status: "completed" }] },
    };
  }
}

/**
 * El nombre vigente del artículo filtrado, del tipo del reporte: un servicio
 * en «por producto» es null, igual que un id que no es de este negocio (el
 * `tenantId` va explícito además del RLS, como en el `where`).
 */
async function leerArticulo(
  tx: Prisma.TransactionClient,
  tenantId: string,
  itemId: string,
  kind: SaleLineKind,
): Promise<{ id: string; name: string } | null> {
  const where = { id: itemId, tenantId };
  const select = { id: true, name: true } as const;
  return kind === "service"
    ? tx.service.findFirst({ where, select })
    : tx.product.findFirst({ where, select });
}

type LineaLeida = Prisma.SaleItemGetPayload<{ select: typeof COLUMNAS }>;

async function aFilas(
  tx: Prisma.TransactionClient,
  lineas: readonly LineaLeida[],
): Promise<SalesLineRow[]> {
  const bases = await basePresentationIds(
    tx,
    lineas.flatMap((linea) => (linea.presentation === null ? [] : [linea.presentation.productId])),
  );
  return lineas.map((linea) => aFila(linea, bases));
}

function aFila(linea: LineaLeida, bases: ReadonlySet<string>): SalesLineRow {
  const { sale, product, service, presentation } = linea;
  return {
    id: linea.id,
    saleId: sale.id,
    folio: sale.folio,
    createdAt: sale.createdAt.toISOString(),
    warehouseId: sale.warehouseId,
    warehouse: sale.warehouse,
    seller: { id: sale.seller.id, name: shortName(sale.seller) },
    code: product?.sku ?? service?.code ?? null,
    barcode: presentation?.barcode ?? null,
    // El MISMO texto que el ticket: el nombre vigente del producto o del
    // servicio, o la descripción del concepto.
    name: descripcionDeFila(linea, product ?? undefined, service ?? undefined),
    quantity: linea.quantity.toString(),
    baseUnit: product?.baseUnit ?? null,
    presentation:
      presentation === null
        ? null
        : {
            name: presentation.name,
            factor: presentation.factor.toString(),
            allowFractionalInput: presentation.allowFractionalInput,
            isBase: bases.has(presentation.id),
          },
    unitPrice: linea.unitPrice.toFixed(2),
    taxAmount: linea.taxAmount.toFixed(2),
    lineTotal: linea.lineTotal.toFixed(2),
  };
}
