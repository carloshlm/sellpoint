import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  type BusinessTypeFilter,
  businessTypeFilterSchema,
  type ModuleKey,
  moduleKeySchema,
} from "@sellpoint/shared";
import type { Request } from "express";
import { UuidParam } from "../../common/http/uuid-param.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import type { AuthUser } from "../auth/types/auth-user";
import { AdminBillingService } from "./admin-billing.service";
import { BillingService } from "./billing.service";
import { BillingDailyJob } from "./billing-daily.job";
import { AllowedInFreeTier } from "./decorators/allowed-in-free-tier.decorator";
import {
  type EnableModuleDto,
  enableModuleSchema,
  type GrantDiscountDto,
  grantDiscountSchema,
  type ModuleSwitchDto,
  moduleSwitchSchema,
  type PatchSubscriptionDto,
  type PaymentQuoteQueryDto,
  patchSubscriptionSchema,
  paymentQuoteQuerySchema,
  type ReasonDto,
  type RecordPaymentDto,
  reasonSchema,
  recordPaymentSchema,
  type UpdatePlanDto,
  updatePlanSchema,
  type VoidPaymentDto,
  voidPaymentSchema,
} from "./dto/admin-billing.dto";
import { PlatformAdminGuard } from "./guards/platform-admin.guard";
import {
  type RestaurantSwitchResult,
  TenantModulesService,
  type VariantsSwitchResult,
} from "./tenant-modules.service";

/** Lo que la bitácora guarda de la petición: desde dónde se hizo el cambio. */
function metaFrom(request: Request) {
  return { ip: request.ip, userAgent: request.headers["user-agent"] };
}

/**
 * F7-ADMIN — el backoffice del dueño de la plataforma.
 *
 * `PlatformAdminGuard` a nivel de CLASE: las cuatro llaves en AND en cada
 * request. `@AllowedInFreeTier()` también: administrar los planes no puede
 * depender de tener plan — si la propia suscripción del dueño venciera, el
 * backoffice es justo lo que no puede quedar afuera.
 */
@AllowedInFreeTier()
@UseGuards(PlatformAdminGuard)
@Controller("admin/billing")
export class AdminBillingController {
  constructor(
    private readonly adminBilling: AdminBillingService,
    private readonly billing: BillingService,
    private readonly dailyJob: BillingDailyJob,
    private readonly tenantModules: TenantModulesService,
  ) {}

  /** F10-BIZTYPE-04: `?businessType=<código>` o `?businessType=none` («sin tipo»). */
  @Get("tenants")
  listTenants(
    @Query(
      "businessType",
      new ZodValidationPipe(businessTypeFilterSchema.optional(), "billing.invalid_body"),
    )
    businessType: BusinessTypeFilter | undefined,
  ) {
    return this.adminBilling.listTenants({ businessType });
  }

  @Get("tenants/:tenantId")
  getTenant(@UuidParam("tenantId") tenantId: string) {
    return this.adminBilling.getTenantDetail(tenantId);
  }

  /**
   * «Debe pagar» y «Cubre del … al …» del diálogo: la misma cuenta que el
   * pago, sin registrar nada (Carlos, 2026-11-14).
   */
  @Get("tenants/:tenantId/payments/quote")
  quotePayment(
    @UuidParam("tenantId") tenantId: string,
    @Query(new ZodValidationPipe(paymentQuoteQuerySchema, "billing.invalid_query"))
    query: PaymentQuoteQueryDto,
  ) {
    return this.billing.quotePayment({ ...query, tenantId });
  }

  /** El corazón del cobro manual: registrar la transferencia recibida. */
  @Post("tenants/:tenantId/payments")
  recordPayment(
    @UuidParam("tenantId") tenantId: string,
    @Body(new ZodValidationPipe(recordPaymentSchema, "billing.invalid_body"))
    dto: RecordPaymentDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.billing.recordPayment({ ...dto, tenantId, recordedBy: user.userId });
  }

  @Post("tenants/:tenantId/payments/:paymentId/void")
  voidPayment(
    @UuidParam("tenantId") tenantId: string,
    @UuidParam("paymentId") paymentId: string,
    @Body(new ZodValidationPipe(voidPaymentSchema, "billing.invalid_body")) dto: VoidPaymentDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.billing.voidPayment(tenantId, paymentId, {
      reason: dto.reason,
      voidedBy: user.userId,
    });
  }

  /**
   * F7-ADMIN-06: al mover a un plan CON control de stock, la respuesta trae
   * `warnings.negativeStock` — la lista exacta de qué inventariar, cortesía
   * de los negativos que la venta sin existencias dejó documentados.
   */
  @Patch("tenants/:tenantId/subscription")
  async patchSubscription(
    @UuidParam("tenantId") tenantId: string,
    @Body(new ZodValidationPipe(patchSubscriptionSchema, "billing.invalid_body"))
    dto: PatchSubscriptionDto,
    @CurrentUser() user: AuthUser,
  ) {
    const subscription = await this.billing.changePlan(tenantId, {
      ...dto,
      changedBy: user.userId,
    });
    const plan = await this.adminBilling
      .listPlans()
      .then((planes) => planes.find((p) => p.id === subscription.planId));
    const negativeStock = plan?.stockControl
      ? await this.adminBilling.negativeStockWarnings(tenantId)
      : [];
    return { subscription, warnings: { negativeStock } };
  }

  @Post("tenants/:tenantId/cancel")
  cancel(
    @UuidParam("tenantId") tenantId: string,
    @Body(new ZodValidationPipe(reasonSchema, "billing.invalid_body")) dto: ReasonDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.billing.cancel(tenantId, { reason: dto.reason, canceledBy: user.userId });
  }

  @Post("tenants/:tenantId/reactivate")
  reactivate(
    @UuidParam("tenantId") tenantId: string,
    @Body(new ZodValidationPipe(reasonSchema, "billing.invalid_body")) dto: ReasonDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.billing.reactivate(tenantId, { reason: dto.reason, reactivatedBy: user.userId });
  }

  @Post("tenants/:tenantId/discounts")
  grantDiscount(
    @UuidParam("tenantId") tenantId: string,
    @Body(new ZodValidationPipe(grantDiscountSchema, "billing.invalid_body"))
    dto: GrantDiscountDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.billing.grantDiscount(tenantId, { ...dto, createdBy: user.userId });
  }

  @Delete("tenants/:tenantId/discounts/:discountId")
  revokeDiscount(
    @UuidParam("tenantId") tenantId: string,
    @UuidParam("discountId") discountId: string,
    @Body(new ZodValidationPipe(reasonSchema, "billing.invalid_body")) dto: ReasonDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.billing.revokeDiscount(tenantId, discountId, {
      reason: dto.reason,
      revokedBy: user.userId,
    });
  }

  /**
   * F7-CRON-01: el barrido a demanda — para el runbook ("córrelo a mano y
   * mira qué movió") y para los e2e. Idempotente por construcción: correrlo
   * dos veces no degrada ni avisa dos veces.
   */
  /**
   * F9-MOD-05 — los módulos avanzados del negocio. Activar uno lo vuelve
   * Premium con precio pactado (lo hace `changePlan`); desactivar NO degrada
   * el plan. Ambos responden con la lista de módulos vigente.
   */
  @Post("tenants/:tenantId/modules")
  enableModule(
    @UuidParam("tenantId") tenantId: string,
    @Body(new ZodValidationPipe(enableModuleSchema, "billing.invalid_body"))
    dto: EnableModuleDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.tenantModules.enable(tenantId, { ...dto, changedBy: user.userId });
  }

  @Delete("tenants/:tenantId/modules/:moduleKey")
  disableModule(
    @UuidParam("tenantId") tenantId: string,
    @Param("moduleKey", new ZodValidationPipe(moduleKeySchema, "billing.invalid_body"))
    moduleKey: ModuleKey,
    @Body(new ZodValidationPipe(reasonSchema, "billing.invalid_body")) dto: ReasonDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.tenantModules.disable(tenantId, {
      moduleKey,
      reason: dto.reason,
      changedBy: user.userId,
    });
  }

  /**
   * F9-RESTO-34 — encender o apagar las mesas de un negocio que tiene el
   * módulo (por plan o pactado), sin mirar su tipo de negocio. Sin el módulo,
   * 409 `billing.module_not_enabled`.
   */
  @Patch("tenants/:tenantId/modules/restaurant/switch")
  switchRestaurant(
    @UuidParam("tenantId") tenantId: string,
    @Body(new ZodValidationPipe(moduleSwitchSchema, "billing.invalid_body"))
    dto: ModuleSwitchDto,
    @CurrentUser() user: AuthUser,
  ): Promise<RestaurantSwitchResult> {
    return this.tenantModules.switchRestaurant(tenantId, { ...dto, changedBy: user.userId });
  }

  /**
   * F10-VARIANT-08 — encender o apagar los modelos con variantes de un negocio
   * que tiene el módulo (por plan o pactado), sin mirar su tipo de negocio.
   * Sin el módulo, 409 `billing.module_not_enabled`.
   */
  @Patch("tenants/:tenantId/modules/variants/switch")
  switchVariants(
    @UuidParam("tenantId") tenantId: string,
    @Body(new ZodValidationPipe(moduleSwitchSchema, "billing.invalid_body"))
    dto: ModuleSwitchDto,
    @CurrentUser() user: AuthUser,
  ): Promise<VariantsSwitchResult> {
    return this.tenantModules.switchVariants(tenantId, { ...dto, changedBy: user.userId });
  }

  @Post("jobs/run-daily")
  async runDaily() {
    await this.dailyJob.run(new Date());
    return { ok: true };
  }

  @Get("plans")
  listPlans() {
    return this.adminBilling.listPlans();
  }

  @Patch("plans/:code")
  updatePlan(
    @Param("code") code: string,
    @Body(new ZodValidationPipe(updatePlanSchema, "billing.invalid_body")) dto: UpdatePlanDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.adminBilling.updatePlan(code, dto, user, metaFrom(request));
  }
}
