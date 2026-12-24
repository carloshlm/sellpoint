import { Controller, Get, Query, Req, Res } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { I18nService } from "nestjs-i18n";
import { UuidParam } from "../../common/http/uuid-param.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { getLocale, type RequestWithLocale } from "../../i18n/request-locale";
import { CurrentUserScope } from "../../infrastructure/warehouse-scope/current-user-scope.decorator";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator";
import type { AuthUser } from "../auth/types/auth-user";
import { CatalogExportService } from "./catalog-export.service";
import { DashboardControlService } from "./dashboard-control.service";
import { DashboardInventoryService } from "./dashboard-inventory.service";
import { DashboardKpisService } from "./dashboard-kpis.service";
import { DashboardPaymentsService } from "./dashboard-payments.service";
import { type DashboardPeriod, dashboardPeriodSchema } from "./dashboard-period";
import { DashboardProductsService } from "./dashboard-products.service";
import { DashboardSeriesService } from "./dashboard-series.service";
import { type DirectExportQueryDto, directExportQuerySchema } from "./dto/direct-export.dto";
import {
  type ItemsExportQueryDto,
  type ItemsReportQueryDto,
  itemsExportQuerySchema,
  itemsReportQuerySchema,
} from "./dto/items-report.dto";
import { type KardexExportQueryDto, kardexExportQuerySchema } from "./dto/kardex-export.dto";
import {
  type MarginsExportQueryDto,
  type MarginsReportQueryDto,
  marginsExportQuerySchema,
  marginsReportQuerySchema,
} from "./dto/margins-report.dto";
import {
  type OutOfStockExportQueryDto,
  type OutOfStockReportQueryDto,
  outOfStockExportQuerySchema,
  outOfStockReportQuerySchema,
} from "./dto/out-of-stock-report.dto";
import {
  type SalesExportQueryDto,
  type SalesLinesExportQueryDto,
  type SalesLinesQueryDto,
  type SalesReportQueryDto,
  salesExportQuerySchema,
  salesLinesExportQuerySchema,
  salesLinesQuerySchema,
  salesReportQuerySchema,
} from "./dto/sales-report.dto";
import {
  type ShiftsExportQueryDto,
  type ShiftsReportQueryDto,
  shiftsExportQuerySchema,
  shiftsReportQuerySchema,
} from "./dto/shifts-report.dto";
import {
  type StockExportQueryDto,
  type StockReportQueryDto,
  stockExportQuerySchema,
  stockReportQuerySchema,
} from "./dto/stock-report.dto";
import {
  type TaxExportQueryDto,
  type TaxReportQueryDto,
  taxExportQuerySchema,
  taxReportQuerySchema,
} from "./dto/tax-report.dto";
import { ItemsReportService } from "./items-report.service";
import { ItemsReportExportService } from "./items-report-export.service";
import { KardexExportService } from "./kardex-export.service";
import { MarginsExportService } from "./margins-export.service";
import { MarginsReportService } from "./margins-report.service";
import { OutOfStockExportService } from "./out-of-stock-export.service";
import { OutOfStockReportService } from "./out-of-stock-report.service";
import { ReportsService } from "./reports.service";
import { SalesExportService } from "./sales-export.service";
import { SalesLinesExportService } from "./sales-lines-export.service";
import { type SaleLineKind, SalesLinesReportService } from "./sales-lines-report.service";
import { SalesReportService } from "./sales-report.service";
import { ShiftPdfService } from "./shift-pdf.service";
import { ShiftsExportService } from "./shifts-export.service";
import { ShiftsReportService } from "./shifts-report.service";
import { StockExportService } from "./stock-export.service";
import { StockReportService } from "./stock-report.service";
import { TaxExportService } from "./tax-export.service";
import { TaxReportService } from "./tax-report.service";

/**
 * F5-CORE-03 — la puerta de `reports:read`.
 *
 * El permiso vive en producción desde la migración `20260821180000` y hasta
 * hoy NINGÚN endpoint lo exigía: lo delató `permissions-catalog.spec.ts`
 * buscando huérfanos. Un permiso sin puerta no se puede ejercer ni probar, y
 * este controller es la primera.
 *
 * **Sin `UserScope` en el catálogo, a propósito.** El alcance por almacén
 * acota DATOS de almacén y acá no hay ninguno: la lista de reportes es la
 * misma para todo el tenant. Los endpoints que sí traen datos —`/reports/stock`
 * (F5-STK-01), `/reports/sales` (F5-SALES-01)— lo reciben y lo aplican; pedirlo
 * acá sería un parámetro decorativo que insinúa un filtrado que no ocurre.
 */
@ApiTags("reports")
@Controller("reports")
export class ReportsController {
  constructor(
    private readonly reportsService: ReportsService,
    private readonly stockReport: StockReportService,
    private readonly stockExport: StockExportService,
    private readonly salesReport: SalesReportService,
    private readonly shiftsReport: ShiftsReportService,
    private readonly shiftsExport: ShiftsExportService,
    private readonly taxReport: TaxReportService,
    private readonly taxExport: TaxExportService,
    private readonly salesExport: SalesExportService,
    private readonly salesLines: SalesLinesReportService,
    private readonly salesLinesExport: SalesLinesExportService,
    private readonly catalogExport: CatalogExportService,
    private readonly kardexExport: KardexExportService,
    private readonly shiftPdf: ShiftPdfService,
    private readonly i18n: I18nService,
    private readonly dashboardKpis: DashboardKpisService,
    private readonly dashboardSeries: DashboardSeriesService,
    private readonly dashboardProducts: DashboardProductsService,
    private readonly dashboardInventory: DashboardInventoryService,
    private readonly dashboardPayments: DashboardPaymentsService,
    private readonly dashboardControl: DashboardControlService,
    private readonly itemsReport: ItemsReportService,
    private readonly itemsExport: ItemsReportExportService,
    private readonly marginsReport: MarginsReportService,
    private readonly marginsExport: MarginsExportService,
    private readonly outOfStockReport: OutOfStockReportService,
    private readonly outOfStockExport: OutOfStockExportService,
  ) {}

  @Get()
  @RequirePermissions("reports:read")
  catalog() {
    return this.reportsService.catalog();
  }

  /**
   * F5-STK-01 y F5-STK-05: el stock por almacén, y con `detail=lots` el
   * detalle por lote y ubicación. Un modo del mismo endpoint y no uno aparte
   * porque son los mismos filtros sobre el mismo stock, mirado con más
   * resolución.
   */
  @Get("stock")
  @RequirePermissions("reports:read")
  stock(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(stockReportQuerySchema, "reports.invalid_query"))
    query: StockReportQueryDto,
  ) {
    return query.detail === "lots"
      ? this.stockReport.listLots(user, scope, query)
      : this.stockReport.list(user, scope, query);
  }

  /**
   * F5-SALES-01: las ventas para ANALIZAR.
   *
   * No reemplaza a `GET /pos/sales`, que es el mostrador: aquel pide
   * `pos:view` y NO aplica alcance —la cajera busca el ticket que el cliente
   * trae en la mano—; éste pide `reports:read` y sí lo aplica.
   */
  /**
   * F5-DASH-03 — los cuatro números de arriba del dashboard. Sin query: el
   * período es SIEMPRE «hoy y este mes» del negocio; los widgets con filtro
   * de período tienen sus propios endpoints (F5-DASH-05/07).
   */
  @Get("dashboard/kpis")
  @RequirePermissions("reports:read")
  dashboardKpisEndpoint(@CurrentUser() user: AuthUser, @CurrentUserScope() scope: UserScope) {
    return this.dashboardKpis.kpis(user, scope);
  }

  @Get("dashboard/series")
  @RequirePermissions("reports:read")
  dashboardSeriesEndpoint(@CurrentUser() user: AuthUser, @CurrentUserScope() scope: UserScope) {
    return this.dashboardSeries.series(user, scope);
  }

  @Get("dashboard/products")
  @RequirePermissions("reports:read")
  dashboardProductsEndpoint(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query("period", new ZodValidationPipe(dashboardPeriodSchema, "reports.invalid_query"))
    period: DashboardPeriod,
  ) {
    return this.dashboardProducts.products(user, scope, period);
  }

  /**
   * F5-DASH-06: `inventory:read` y no `reports:read` — la salud del stock es
   * de quien opera el almacén. El VALOR del inventario (dinero) se omite del
   * cuerpo sin `reports:read`: gating por campo, dentro del service.
   */
  @Get("dashboard/inventory")
  @RequirePermissions("inventory:read")
  dashboardInventoryEndpoint(@CurrentUser() user: AuthUser, @CurrentUserScope() scope: UserScope) {
    return this.dashboardInventory.inventory(user, scope);
  }

  @Get("dashboard/payment-methods")
  @RequirePermissions("reports:read")
  dashboardPaymentsEndpoint(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query("period", new ZodValidationPipe(dashboardPeriodSchema, "reports.invalid_query"))
    period: DashboardPeriod,
  ) {
    return this.dashboardPayments.paymentMethods(user, scope, period);
  }

  /**
   * F10-KPI-14 — «Control»: faltantes de caja, descuentos y cancelaciones del
   * periodo de las pestañas. Es dinero: `reports:read`, como el resto.
   */
  @Get("dashboard/control")
  @RequirePermissions("reports:read")
  dashboardControlEndpoint(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query("period", new ZodValidationPipe(dashboardPeriodSchema, "reports.invalid_query"))
    period: DashboardPeriod,
  ) {
    return this.dashboardControl.control(user, scope, period);
  }

  /** F5-SHIFT-01 — los turnos con su arqueo; F5-SHIFT-02 — uno con sus ventas. */
  @Get("shifts")
  @RequirePermissions("reports:read")
  shifts(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(shiftsReportQuerySchema, "reports.invalid_query"))
    query: ShiftsReportQueryDto,
  ) {
    return this.shiftsReport.list(user, scope, query);
  }

  /** F5-SHIFT-03 — los cierres en Excel. Va ANTES de `shifts/:id`: «export» no es un id. */
  @Get("shifts/export")
  @RequirePermissions("reports:read")
  async shiftsExportFile(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(shiftsExportQuerySchema, "reports.invalid_query"))
    query: ShiftsExportQueryDto,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ) {
    const file = await this.shiftsExport.build(user, scope, query, getLocale(request));
    response
      .header("Content-Type", file.contentType)
      .header("Content-Disposition", `attachment; filename="${file.filename}"`)
      .send(file.body);
  }

  /** Carlos (2026-11-16): el cierre en PDF carta, «con su header y abajo el detalle». */
  @Get("shifts/:id/pdf")
  @RequirePermissions("reports:read")
  async shiftPdfFile(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @UuidParam("id") id: string,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ) {
    const locale = getLocale(request);
    const file = await this.shiftPdf.build(user, scope, id, locale, (key) =>
      this.i18n.translate(key, { lang: locale }),
    );
    response
      .header("Content-Type", "application/pdf")
      .header("Content-Disposition", `attachment; filename="${file.filename}"`)
      .send(file.body);
  }

  @Get("shifts/:id")
  @RequirePermissions("reports:read")
  shift(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @UuidParam("id") id: string,
  ) {
    return this.shiftsReport.detail(user, scope, id);
  }

  /** F4-TAX-21 — lo cobrado por componente y tasa: lo que el negocio declara. */
  @Get("taxes")
  @RequirePermissions("reports:read")
  taxes(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(taxReportQuerySchema, "reports.invalid_query"))
    query: TaxReportQueryDto,
  ) {
    return this.taxReport.report(user, scope, query);
  }

  @Get("taxes/export")
  @RequirePermissions("reports:read")
  async taxesExportFile(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(taxExportQuerySchema, "reports.invalid_query"))
    query: TaxExportQueryDto,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ) {
    const file = await this.taxExport.build(user, scope, query, getLocale(request));
    response
      .header("Content-Type", file.contentType)
      .header("Content-Disposition", `attachment; filename="${file.filename}"`)
      .send(file.body);
  }

  @Get("sales")
  @RequirePermissions("reports:read")
  sales(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(salesReportQuerySchema, "reports.invalid_query"))
    query: SalesReportQueryDto,
  ) {
    return this.salesReport.list(user, scope, query);
  }

  /** F5-SALES-02: las mismas ventas en Excel. */
  @Get("sales/export")
  @RequirePermissions("reports:read")
  async salesExportFile(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(salesExportQuerySchema, "reports.invalid_query"))
    query: SalesExportQueryDto,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ) {
    const file = await this.salesExport.build(user, scope, query, getLocale(request));
    response
      .header("Content-Type", file.contentType)
      .header("Content-Disposition", `attachment; filename="${file.filename}"`)
      .send(file.body);
  }

  /**
   * «Ventas por producto» y «Ventas por servicio»: el reporte de Ventas con una
   * línea de ticket por renglón. Mismo permiso y mismo alcance que
   * `/reports/sales` y sus filtros menos el estado: listan solo lo cobrado.
   * Dos rutas sobre UN service que solo cambia qué líneas lee.
   */
  @Get("sales-by-product")
  @RequirePermissions("reports:read")
  salesByProduct(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(salesLinesQuerySchema, "reports.invalid_query"))
    query: SalesLinesQueryDto,
  ) {
    return this.salesLines.list(user, scope, query, "product");
  }

  @Get("sales-by-product/export")
  @RequirePermissions("reports:read")
  async salesByProductExport(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(salesLinesExportQuerySchema, "reports.invalid_query"))
    query: SalesLinesExportQueryDto,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ) {
    await this.bajarLineas(user, scope, query, "product", request, response);
  }

  @Get("sales-by-service")
  @RequirePermissions("reports:read")
  salesByService(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(salesLinesQuerySchema, "reports.invalid_query"))
    query: SalesLinesQueryDto,
  ) {
    return this.salesLines.list(user, scope, query, "service");
  }

  @Get("sales-by-service/export")
  @RequirePermissions("reports:read")
  async salesByServiceExport(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(salesLinesExportQuerySchema, "reports.invalid_query"))
    query: SalesLinesExportQueryDto,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ) {
    await this.bajarLineas(user, scope, query, "service", request, response);
  }

  private async bajarLineas(
    user: AuthUser,
    scope: UserScope,
    query: SalesLinesExportQueryDto,
    kind: SaleLineKind,
    request: RequestWithLocale,
    response: Response,
  ) {
    this.descargar(
      response,
      await this.salesLinesExport.build(user, scope, query, kind, getLocale(request)),
    );
  }

  /**
   * F10-RPT-03 — el reporte por artículo: «Más vendidos», «Mayor utilidad» y
   * «Vendidos bajo su costo» (`view`), con sucursal, fechas y tipo. Es la
   * consulta del panel con filtros: mismo permiso y mismo alcance que Ventas.
   */
  @Get("items")
  @RequirePermissions("reports:read")
  items(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(itemsReportQuerySchema, "reports.invalid_query"))
    query: ItemsReportQueryDto,
  ) {
    return this.itemsReport.list(user, scope, query);
  }

  @Get("items/export")
  @RequirePermissions("reports:read")
  async itemsExportFile(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(itemsExportQuerySchema, "reports.invalid_query"))
    query: ItemsExportQueryDto,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ) {
    this.descargar(response, await this.itemsExport.build(user, scope, query, getLocale(request)));
  }

  /**
   * S6 — «Costo contra precio»: el margen de cada presentación con el precio y
   * el costo de HOY. Sin `UserScope`, como el catálogo: el precio y el costo son
   * del negocio y aquí no hay ningún dato de una sucursal.
   */
  @Get("margins")
  @RequirePermissions("reports:read")
  margins(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(marginsReportQuerySchema, "reports.invalid_query"))
    query: MarginsReportQueryDto,
  ) {
    return this.marginsReport.list(user, query);
  }

  @Get("margins/export")
  @RequirePermissions("reports:read")
  async marginsExportFile(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(marginsExportQuerySchema, "reports.invalid_query"))
    query: MarginsExportQueryDto,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ) {
    this.descargar(response, await this.marginsExport.build(user, query, getLocale(request)));
  }

  /**
   * S7 — «Agotados»: lo activo y sin existencias, con su última venta, para
   * resurtirlo o retirarlo. Desactivar NO vive aquí: es una edición del
   * catálogo (`POST /products/deactivate`, `products:manage`).
   */
  @Get("out-of-stock")
  @RequirePermissions("reports:read")
  outOfStock(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(outOfStockReportQuerySchema, "reports.invalid_query"))
    query: OutOfStockReportQueryDto,
  ) {
    return this.outOfStockReport.list(user, scope, query);
  }

  @Get("out-of-stock/export")
  @RequirePermissions("reports:read")
  async outOfStockExportFile(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(outOfStockExportQuerySchema, "reports.invalid_query"))
    query: OutOfStockExportQueryDto,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ) {
    this.descargar(
      response,
      await this.outOfStockExport.build(user, scope, query, getLocale(request)),
    );
  }

  /**
   * F5-CAT-01/02/03 — los tres exports DIRECTOS.
   *
   * Existen porque el permiso de sus listados es de EDICIÓN (`users:manage`,
   * `products:manage`) y un Viewer que solo lee se quedaba sin poder bajar su
   * propio catálogo. Exportar es leer.
   */
  @Get("users/export")
  @RequirePermissions("reports:read")
  async usersExportFile(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(directExportQuerySchema, "reports.invalid_query"))
    query: DirectExportQueryDto,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ) {
    this.descargar(
      response,
      await this.catalogExport.users(user, query.format, getLocale(request)),
    );
  }

  @Get("warehouses/export")
  @RequirePermissions("reports:read")
  async warehousesExportFile(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(directExportQuerySchema, "reports.invalid_query"))
    query: DirectExportQueryDto,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ) {
    this.descargar(
      response,
      await this.catalogExport.warehouses(user, scope, query.format, getLocale(request)),
    );
  }

  @Get("products/export")
  @RequirePermissions("reports:read")
  async productsExportFile(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(directExportQuerySchema, "reports.invalid_query"))
    query: DirectExportQueryDto,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ) {
    this.descargar(
      response,
      await this.catalogExport.products(user, query.format, getLocale(request)),
    );
  }

  /**
   * F5-KDX-01: el kardex de un producto en Excel.
   *
   * Reusa `kardex.service.list`, así que el saldo del archivo es EL MISMO que
   * el de la pantalla — no hay una segunda implementación de la window
   * function que un día diga otra cosa.
   */
  @Get("kardex/:productId/export")
  @RequirePermissions("reports:read")
  async kardexExportFile(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @UuidParam("productId") productId: string,
    @Query(new ZodValidationPipe(kardexExportQuerySchema, "reports.invalid_query"))
    query: KardexExportQueryDto,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ) {
    const { format, ...filtros } = query;
    const locale = getLocale(request);
    this.descargar(
      response,
      await this.kardexExport.build(user, scope, productId, filtros, format, locale, (key) =>
        this.i18n.translate(key, { lang: locale }),
      ),
    );
  }

  /** Un solo lugar arma la descarga: siete endpoints repitiéndola era ruido. */
  private descargar(
    response: Response,
    file: { body: Buffer; contentType: string; filename: string },
  ) {
    response
      .header("Content-Type", file.contentType)
      .header("Content-Disposition", `attachment; filename="${file.filename}"`)
      .send(file.body);
  }

  /** F5-STK-02: lo mismo en Excel, con los MISMOS filtros. */
  @Get("stock/export")
  @RequirePermissions("reports:read")
  async stockExportFile(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(stockExportQuerySchema, "reports.invalid_query"))
    query: StockExportQueryDto,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ) {
    const file = await this.stockExport.build(user, scope, query, getLocale(request));
    response
      .header("Content-Type", file.contentType)
      .header("Content-Disposition", `attachment; filename="${file.filename}"`)
      .send(file.body);
  }
}
