import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import {
  type DeleteTenantInput,
  deleteTenantSchema,
  type InternalAccountInput,
  internalAccountSchema,
  type PasskeyRescueInput,
  passkeyRescueSchema,
  type SuspendTenantInput,
  suspendTenantSchema,
  type ViewAsInput,
  viewAsSchema,
} from "@sellpoint/shared";
import type { Request, Response } from "express";
import { I18nService } from "nestjs-i18n";
import { UuidParam } from "../../common/http/uuid-param.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { getLocale, type RequestWithLocale } from "../../i18n/request-locale";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { type SignInsQueryDto, signInsQuerySchema } from "../auth/sign-ins/sign-ins.dto";
import { SignInsService } from "../auth/sign-ins/sign-ins.service";
import type { AuthUser } from "../auth/types/auth-user";
import { AllowedInFreeTier } from "../billing/decorators/allowed-in-free-tier.decorator";
import { PlatformAdminGuard } from "../billing/guards/platform-admin.guard";
import { DashboardControlService } from "../reports/dashboard-control.service";
import { DashboardInventoryService } from "../reports/dashboard-inventory.service";
import { DashboardKpisService } from "../reports/dashboard-kpis.service";
import { DashboardPaymentsService } from "../reports/dashboard-payments.service";
import { type DashboardPeriod, dashboardPeriodSchema } from "../reports/dashboard-period";
import { DashboardProductsService } from "../reports/dashboard-products.service";
import { DashboardSeriesService } from "../reports/dashboard-series.service";
import {
  type ItemsExportQueryDto,
  type ItemsReportQueryDto,
  itemsExportQuerySchema,
  itemsReportQuerySchema,
} from "../reports/dto/items-report.dto";
import {
  type SalesExportQueryDto,
  type SalesLinesExportQueryDto,
  type SalesLinesQueryDto,
  type SalesReportQueryDto,
  salesExportQuerySchema,
  salesLinesExportQuerySchema,
  salesLinesQuerySchema,
  salesReportQuerySchema,
} from "../reports/dto/sales-report.dto";
import {
  type ShiftsExportQueryDto,
  type ShiftsReportQueryDto,
  shiftsExportQuerySchema,
  shiftsReportQuerySchema,
} from "../reports/dto/shifts-report.dto";
import {
  type StockExportQueryDto,
  type StockReportQueryDto,
  stockExportQuerySchema,
  stockReportQuerySchema,
} from "../reports/dto/stock-report.dto";
import {
  type TaxExportQueryDto,
  type TaxReportQueryDto,
  taxExportQuerySchema,
  taxReportQuerySchema,
} from "../reports/dto/tax-report.dto";
import { ItemsReportService } from "../reports/items-report.service";
import { ItemsReportExportService } from "../reports/items-report-export.service";
import { SalesExportService } from "../reports/sales-export.service";
import { SalesLinesExportService } from "../reports/sales-lines-export.service";
import { type SaleLineKind, SalesLinesReportService } from "../reports/sales-lines-report.service";
import { SalesReportService } from "../reports/sales-report.service";
import { ShiftPdfService } from "../reports/shift-pdf.service";
import { ShiftsExportService } from "../reports/shifts-export.service";
import { ShiftsReportService } from "../reports/shifts-report.service";
import { StockExportService } from "../reports/stock-export.service";
import { StockReportService } from "../reports/stock-report.service";
import { TaxExportService } from "../reports/tax-export.service";
import { TaxReportService } from "../reports/tax-report.service";
import { UsersAdminService } from "../users/users-admin.service";
import { AdminTenantsService } from "./admin-tenants.service";
import { PasskeyRescueService } from "./passkey-rescue.service";
import { platformAdminActor, SCOPE_ALL } from "./platform-actor";
import { SupportUserService } from "./support-user.service";
import { ViewAsService } from "./view-as.service";

function metaFrom(request: Request) {
  return { ip: request.ip, userAgent: request.headers["user-agent"] };
}

/**
 * F9-ADMIN — el expediente de UN negocio en el backoffice: resumen, usuarios,
 * dashboard y reportes, espejo estructural de `/reports/*` bajo
 * `/admin/tenants/:tenantId/*` (por eso el web reusa sus hooks cambiando el
 * prefijo).
 *
 * `PlatformAdminGuard` y `@AllowedInFreeTier()` a nivel de CLASE, igual que
 * `AdminBillingController`. Todo lo que mira datos del negocio lo hace con
 * el actor sintético (`platformAdminActor`) y alcance total (`SCOPE_ALL`);
 * nunca con `@CurrentUserScope()`, que resolvería el alcance del admin en su
 * propio negocio.
 */
@ApiTags("admin")
@AllowedInFreeTier()
@UseGuards(PlatformAdminGuard)
@Controller("admin/tenants")
export class AdminTenantsController {
  constructor(
    private readonly tenants: AdminTenantsService,
    private readonly usersAdmin: UsersAdminService,
    private readonly dashboardKpis: DashboardKpisService,
    private readonly dashboardSeries: DashboardSeriesService,
    private readonly dashboardProducts: DashboardProductsService,
    private readonly dashboardInventory: DashboardInventoryService,
    private readonly dashboardPayments: DashboardPaymentsService,
    private readonly dashboardControl: DashboardControlService,
    private readonly salesReport: SalesReportService,
    private readonly stockReport: StockReportService,
    private readonly salesExport: SalesExportService,
    private readonly stockExport: StockExportService,
    private readonly shiftsReport: ShiftsReportService,
    private readonly shiftsExport: ShiftsExportService,
    private readonly taxReport: TaxReportService,
    private readonly taxExport: TaxExportService,
    private readonly salesLines: SalesLinesReportService,
    private readonly salesLinesExport: SalesLinesExportService,
    private readonly shiftPdf: ShiftPdfService,
    private readonly itemsReport: ItemsReportService,
    private readonly itemsExport: ItemsReportExportService,
    private readonly viewAsService: ViewAsService,
    private readonly passkeyRescue: PasskeyRescueService,
    private readonly supportUser: SupportUserService,
    private readonly signIns: SignInsService,
    private readonly i18n: I18nService,
  ) {}

  @Get(":tenantId/overview")
  overview(@UuidParam("tenantId") tenantId: string, @CurrentUser() admin: AuthUser) {
    return this.tenants.overview(tenantId, admin);
  }

  /** F7-LIFECYCLE-03 — desactivar: el negocio deja de entrar; reversible. */
  @Post(":tenantId/suspend")
  @HttpCode(200)
  suspend(
    @UuidParam("tenantId") tenantId: string,
    @Body(new ZodValidationPipe(suspendTenantSchema, "admin.invalid_body"))
    body: SuspendTenantInput,
    @CurrentUser() admin: AuthUser,
    @Req() request: Request,
  ) {
    return this.tenants.suspend(admin, tenantId, body, metaFrom(request));
  }

  @Post(":tenantId/reactivate")
  @HttpCode(200)
  reactivate(
    @UuidParam("tenantId") tenantId: string,
    @CurrentUser() admin: AuthUser,
    @Req() request: Request,
  ) {
    return this.tenants.reactivate(admin, tenantId, metaFrom(request));
  }

  /**
   * Cuenta interna (2026-12-20): sin vencimiento, sin correos de cobro y fuera
   * del MRR. Se permite en el propio negocio del administrador.
   */
  @Post(":tenantId/internal/mark")
  @HttpCode(200)
  markInternal(
    @UuidParam("tenantId") tenantId: string,
    @Body(new ZodValidationPipe(internalAccountSchema, "admin.invalid_body"))
    body: InternalAccountInput,
    @CurrentUser() admin: AuthUser,
    @Req() request: Request,
  ) {
    return this.tenants.markInternal(admin, tenantId, body, metaFrom(request));
  }

  @Post(":tenantId/internal/unmark")
  @HttpCode(200)
  unmarkInternal(
    @UuidParam("tenantId") tenantId: string,
    @Body(new ZodValidationPipe(internalAccountSchema, "admin.invalid_body"))
    body: InternalAccountInput,
    @CurrentUser() admin: AuthUser,
    @Req() request: Request,
  ) {
    return this.tenants.unmarkInternal(admin, tenantId, body, metaFrom(request));
  }

  /**
   * F7-LIFECYCLE-05 — eliminar un negocio desactivado hace ≥ 30 días. El
   * cuerpo lleva el nombre exacto y la contraseña del PROPIO administrador.
   */
  @Delete(":tenantId")
  @HttpCode(200)
  purge(
    @UuidParam("tenantId") tenantId: string,
    @Body(new ZodValidationPipe(deleteTenantSchema, "admin.invalid_body")) body: DeleteTenantInput,
    @CurrentUser() admin: AuthUser,
    @Req() request: Request,
  ) {
    return this.tenants.purge(admin, tenantId, body, metaFrom(request));
  }

  // ── Usuarios (F9-ADMIN-03) ──────────────────────────────────────────────

  @Get(":tenantId/users")
  users(@UuidParam("tenantId") tenantId: string, @CurrentUser() admin: AuthUser) {
    return this.usersAdmin.list(platformAdminActor(tenantId, admin));
  }

  /**
   * Las invariantes de `UsersAdminService` siguen mandando: el último admin
   * activo del negocio no se suspende (409). El audit del negocio registra al
   * dueño de la plataforma como actor — un usuario de OTRO tenant.
   */
  @Post(":tenantId/users/:userId/suspend")
  @HttpCode(200)
  suspendUser(
    @UuidParam("tenantId") tenantId: string,
    @UuidParam("userId") userId: string,
    @CurrentUser() admin: AuthUser,
    @Req() request: Request,
  ) {
    return this.usersAdmin.suspend(platformAdminActor(tenantId, admin), userId, metaFrom(request));
  }

  @Post(":tenantId/users/:userId/reactivate")
  @HttpCode(200)
  reactivateUser(
    @UuidParam("tenantId") tenantId: string,
    @UuidParam("userId") userId: string,
    @CurrentUser() admin: AuthUser,
    @Req() request: Request,
  ) {
    return this.usersAdmin.reactivate(
      platformAdminActor(tenantId, admin),
      userId,
      metaFrom(request),
      { omitPlanLimit: true },
    );
  }

  /** «Ver como este usuario» (2026-12-20): solo lectura, 30 minutos y con motivo. */
  @Post(":tenantId/users/:userId/view-as")
  @HttpCode(200)
  viewAs(
    @UuidParam("tenantId") tenantId: string,
    @UuidParam("userId") userId: string,
    @Body(new ZodValidationPipe(viewAsSchema, "admin.invalid_body")) body: ViewAsInput,
    @CurrentUser() admin: AuthUser,
    @Req() request: Request,
  ) {
    return this.viewAsService.start(admin, tenantId, userId, body, metaFrom(request));
  }

  /** F10-PASSKEY: quitarle las passkeys a quien se quedó sin ellas y sin códigos. */
  @Post(":tenantId/users/:userId/passkeys/reset")
  @HttpCode(200)
  resetPasskeys(
    @UuidParam("tenantId") tenantId: string,
    @UuidParam("userId") userId: string,
    @Body(new ZodValidationPipe(passkeyRescueSchema, "admin.invalid_body"))
    body: PasskeyRescueInput,
    @CurrentUser() admin: AuthUser,
    @Req() request: Request,
  ) {
    return this.passkeyRescue.reset(admin, tenantId, userId, body, metaFrom(request));
  }

  /** F10-SIGNINS-02: el negocio deja de ver los accesos de este usuario. */
  @Post(":tenantId/users/:userId/support/mark")
  @HttpCode(200)
  markSupport(
    @UuidParam("tenantId") tenantId: string,
    @UuidParam("userId") userId: string,
    @CurrentUser() admin: AuthUser,
    @Req() request: Request,
  ) {
    return this.supportUser.set(admin, tenantId, userId, true, metaFrom(request));
  }

  @Post(":tenantId/users/:userId/support/unmark")
  @HttpCode(200)
  unmarkSupport(
    @UuidParam("tenantId") tenantId: string,
    @UuidParam("userId") userId: string,
    @CurrentUser() admin: AuthUser,
    @Req() request: Request,
  ) {
    return this.supportUser.set(admin, tenantId, userId, false, metaFrom(request));
  }

  // ── Inicios de sesión (F10-SIGNINS-02) ──────────────────────────────────

  /** Todos, también los de soporte, que el negocio no ve. En cualquier plan. */
  @Get(":tenantId/sign-ins")
  signInHistory(
    @UuidParam("tenantId") tenantId: string,
    @Query(new ZodValidationPipe(signInsQuerySchema, "admin.invalid_body"))
    query: SignInsQueryDto,
  ) {
    return this.signIns.list({ tenantId }, query, { withSupport: true });
  }

  // ── Dashboard (F9-ADMIN-04) ─────────────────────────────────────────────

  @Get(":tenantId/dashboard/kpis")
  kpis(@UuidParam("tenantId") tenantId: string, @CurrentUser() admin: AuthUser) {
    return this.dashboardKpis.kpis(platformAdminActor(tenantId, admin), SCOPE_ALL);
  }

  @Get(":tenantId/dashboard/series")
  series(@UuidParam("tenantId") tenantId: string, @CurrentUser() admin: AuthUser) {
    return this.dashboardSeries.series(platformAdminActor(tenantId, admin), SCOPE_ALL);
  }

  @Get(":tenantId/dashboard/products")
  products(
    @UuidParam("tenantId") tenantId: string,
    @CurrentUser() admin: AuthUser,
    @Query("period", new ZodValidationPipe(dashboardPeriodSchema, "reports.invalid_query"))
    period: DashboardPeriod,
  ) {
    return this.dashboardProducts.products(platformAdminActor(tenantId, admin), SCOPE_ALL, period);
  }

  @Get(":tenantId/dashboard/inventory")
  inventory(@UuidParam("tenantId") tenantId: string, @CurrentUser() admin: AuthUser) {
    return this.dashboardInventory.inventory(platformAdminActor(tenantId, admin), SCOPE_ALL);
  }

  @Get(":tenantId/dashboard/payment-methods")
  paymentMethods(
    @UuidParam("tenantId") tenantId: string,
    @CurrentUser() admin: AuthUser,
    @Query("period", new ZodValidationPipe(dashboardPeriodSchema, "reports.invalid_query"))
    period: DashboardPeriod,
  ) {
    return this.dashboardPayments.paymentMethods(
      platformAdminActor(tenantId, admin),
      SCOPE_ALL,
      period,
    );
  }

  /** F10-KPI-14 — «Control» del negocio mirado; el servicio no lee `user.userId`. */
  @Get(":tenantId/dashboard/control")
  control(
    @UuidParam("tenantId") tenantId: string,
    @CurrentUser() admin: AuthUser,
    @Query("period", new ZodValidationPipe(dashboardPeriodSchema, "reports.invalid_query"))
    period: DashboardPeriod,
  ) {
    return this.dashboardControl.control(platformAdminActor(tenantId, admin), SCOPE_ALL, period);
  }

  // ── Reportes (F9-ADMIN-05) ──────────────────────────────────────────────

  @Get(":tenantId/reports/sales")
  sales(
    @UuidParam("tenantId") tenantId: string,
    @CurrentUser() admin: AuthUser,
    @Query(new ZodValidationPipe(salesReportQuerySchema, "reports.invalid_query"))
    query: SalesReportQueryDto,
  ) {
    return this.salesReport.list(platformAdminActor(tenantId, admin), SCOPE_ALL, query);
  }

  @Get(":tenantId/reports/stock")
  stock(
    @UuidParam("tenantId") tenantId: string,
    @CurrentUser() admin: AuthUser,
    @Query(new ZodValidationPipe(stockReportQuerySchema, "reports.invalid_query"))
    query: StockReportQueryDto,
  ) {
    const actor = platformAdminActor(tenantId, admin);
    return query.detail === "lots"
      ? this.stockReport.listLots(actor, SCOPE_ALL, query)
      : this.stockReport.list(actor, SCOPE_ALL, query);
  }

  // ── Cierres de turno (F5-SHIFT-05) ──────────────────────────────────────
  // El export va ANTES de `shifts/:shiftId`: si no, «export» sería un id.

  @Get(":tenantId/reports/shifts")
  shifts(
    @UuidParam("tenantId") tenantId: string,
    @CurrentUser() admin: AuthUser,
    @Query(new ZodValidationPipe(shiftsReportQuerySchema, "reports.invalid_query"))
    query: ShiftsReportQueryDto,
  ) {
    return this.shiftsReport.list(platformAdminActor(tenantId, admin), SCOPE_ALL, query);
  }

  @Get(":tenantId/reports/shifts/export")
  async shiftsExportFile(
    @UuidParam("tenantId") tenantId: string,
    @CurrentUser() admin: AuthUser,
    @Query(new ZodValidationPipe(shiftsExportQuerySchema, "reports.invalid_query"))
    query: ShiftsExportQueryDto,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    const file = await this.shiftsExport.build(
      platformAdminActor(tenantId, admin),
      SCOPE_ALL,
      query,
      getLocale(request as Request & RequestWithLocale),
    );
    await this.descargar(response, tenantId, file);
  }

  /** El cierre en PDF carta, como desde el reporte del negocio (Carlos, 2026-11-16). */
  @Get(":tenantId/reports/shifts/:shiftId/pdf")
  async shiftPdfFile(
    @UuidParam("tenantId") tenantId: string,
    @UuidParam("shiftId") shiftId: string,
    @CurrentUser() admin: AuthUser,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    const locale = getLocale(request as Request & RequestWithLocale);
    const file = await this.shiftPdf.build(
      platformAdminActor(tenantId, admin),
      SCOPE_ALL,
      shiftId,
      locale,
      (key) => this.i18n.translate(key, { lang: locale }),
    );
    await this.descargar(response, tenantId, { ...file, contentType: "application/pdf" });
  }

  @Get(":tenantId/reports/shifts/:shiftId")
  shiftDetail(
    @UuidParam("tenantId") tenantId: string,
    @UuidParam("shiftId") shiftId: string,
    @CurrentUser() admin: AuthUser,
  ) {
    return this.shiftsReport.detail(platformAdminActor(tenantId, admin), SCOPE_ALL, shiftId);
  }

  // ── Impuestos cobrados (F4-TAX-21) ───────────────────────────────────────

  @Get(":tenantId/reports/taxes")
  taxes(
    @UuidParam("tenantId") tenantId: string,
    @CurrentUser() admin: AuthUser,
    @Query(new ZodValidationPipe(taxReportQuerySchema, "reports.invalid_query"))
    query: TaxReportQueryDto,
  ) {
    return this.taxReport.report(platformAdminActor(tenantId, admin), SCOPE_ALL, query);
  }

  @Get(":tenantId/reports/taxes/export")
  async taxesExportFile(
    @UuidParam("tenantId") tenantId: string,
    @CurrentUser() admin: AuthUser,
    @Query(new ZodValidationPipe(taxExportQuerySchema, "reports.invalid_query"))
    query: TaxExportQueryDto,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    const file = await this.taxExport.build(
      platformAdminActor(tenantId, admin),
      SCOPE_ALL,
      query,
      getLocale(request as Request & RequestWithLocale),
    );
    await this.descargar(response, tenantId, file);
  }

  // ── Exportaciones (F9-ADMIN-13) ─────────────────────────────────────────

  @Get(":tenantId/reports/sales/export")
  async salesExportFile(
    @UuidParam("tenantId") tenantId: string,
    @CurrentUser() admin: AuthUser,
    @Query(new ZodValidationPipe(salesExportQuerySchema, "reports.invalid_query"))
    query: SalesExportQueryDto,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    const file = await this.salesExport.build(
      platformAdminActor(tenantId, admin),
      SCOPE_ALL,
      query,
      getLocale(request as Request & RequestWithLocale),
    );
    await this.descargar(response, tenantId, file);
  }

  // ── Ventas por producto y por servicio (Carlos, 2026-11-02) ─────────────
  // Los filtros del cliente, sin Estado: los dos listan solo lo cobrado.

  @Get(":tenantId/reports/sales-by-product")
  salesByProduct(
    @UuidParam("tenantId") tenantId: string,
    @CurrentUser() admin: AuthUser,
    @Query(new ZodValidationPipe(salesLinesQuerySchema, "reports.invalid_query"))
    query: SalesLinesQueryDto,
  ) {
    return this.salesLines.list(platformAdminActor(tenantId, admin), SCOPE_ALL, query, "product");
  }

  @Get(":tenantId/reports/sales-by-product/export")
  async salesByProductExport(
    @UuidParam("tenantId") tenantId: string,
    @CurrentUser() admin: AuthUser,
    @Query(new ZodValidationPipe(salesLinesExportQuerySchema, "reports.invalid_query"))
    query: SalesLinesExportQueryDto,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    await this.bajarLineas(tenantId, admin, query, "product", request, response);
  }

  @Get(":tenantId/reports/sales-by-service")
  salesByService(
    @UuidParam("tenantId") tenantId: string,
    @CurrentUser() admin: AuthUser,
    @Query(new ZodValidationPipe(salesLinesQuerySchema, "reports.invalid_query"))
    query: SalesLinesQueryDto,
  ) {
    return this.salesLines.list(platformAdminActor(tenantId, admin), SCOPE_ALL, query, "service");
  }

  @Get(":tenantId/reports/sales-by-service/export")
  async salesByServiceExport(
    @UuidParam("tenantId") tenantId: string,
    @CurrentUser() admin: AuthUser,
    @Query(new ZodValidationPipe(salesLinesExportQuerySchema, "reports.invalid_query"))
    query: SalesLinesExportQueryDto,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    await this.bajarLineas(tenantId, admin, query, "service", request, response);
  }

  // ── Por artículo: más vendidos, mayor utilidad y bajo su costo (F10-RPT-04) ─
  // Los filtros del reporte del negocio, con el mismo DTO `.strict()`.

  @Get(":tenantId/reports/items")
  items(
    @UuidParam("tenantId") tenantId: string,
    @CurrentUser() admin: AuthUser,
    @Query(new ZodValidationPipe(itemsReportQuerySchema, "reports.invalid_query"))
    query: ItemsReportQueryDto,
  ) {
    return this.itemsReport.list(platformAdminActor(tenantId, admin), SCOPE_ALL, query);
  }

  @Get(":tenantId/reports/items/export")
  async itemsExportFile(
    @UuidParam("tenantId") tenantId: string,
    @CurrentUser() admin: AuthUser,
    @Query(new ZodValidationPipe(itemsExportQuerySchema, "reports.invalid_query"))
    query: ItemsExportQueryDto,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    const file = await this.itemsExport.build(
      platformAdminActor(tenantId, admin),
      SCOPE_ALL,
      query,
      getLocale(request as Request & RequestWithLocale),
    );
    await this.descargar(response, tenantId, file);
  }

  @Get(":tenantId/reports/stock/export")
  async stockExportFile(
    @UuidParam("tenantId") tenantId: string,
    @CurrentUser() admin: AuthUser,
    @Query(new ZodValidationPipe(stockExportQuerySchema, "reports.invalid_query"))
    query: StockExportQueryDto,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    const file = await this.stockExport.build(
      platformAdminActor(tenantId, admin),
      SCOPE_ALL,
      query,
      getLocale(request as Request & RequestWithLocale),
    );
    await this.descargar(response, tenantId, file);
  }

  /** El archivo lleva el nombre del NEGOCIO, no el del admin que lo bajó. */
  private async bajarLineas(
    tenantId: string,
    admin: AuthUser,
    query: SalesLinesExportQueryDto,
    kind: SaleLineKind,
    request: Request,
    response: Response,
  ) {
    const file = await this.salesLinesExport.build(
      platformAdminActor(tenantId, admin),
      SCOPE_ALL,
      query,
      kind,
      getLocale(request as Request & RequestWithLocale),
    );
    await this.descargar(response, tenantId, file);
  }

  private async descargar(
    response: Response,
    tenantId: string,
    file: { body: Buffer | string; contentType: string; filename: string },
  ) {
    const slug = await this.tenants.fileSlug(tenantId);
    response
      .header("Content-Type", file.contentType)
      .header("Content-Disposition", `attachment; filename="${slug}-${file.filename}"`)
      .send(file.body);
  }
}
