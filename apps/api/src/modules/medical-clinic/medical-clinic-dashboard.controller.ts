import { Controller, Get, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { CurrentUserScope } from "../../infrastructure/warehouse-scope/current-user-scope.decorator";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator";
import type { AuthUser } from "../auth/types/auth-user";
import { RequiresModule } from "../billing/decorators/requires-module.decorator";
import { type DashboardPeriod, dashboardPeriodSchema } from "../reports/dashboard-period";
import { MedicalClinicDashboardService } from "./medical-clinic-dashboard.service";

/**
 * F9-CLINIC-30 — el tablero del consultorio.
 *
 * Con `medical_clinic:read`: quien puede ver los catálogos puede ver qué se
 * vendió de ellos. Respeta las sucursales asignadas (F10-SEC2-30): son ventas,
 * y quien solo trabaja en una no debe ver los ingresos de las demás.
 */
@ApiTags("medical-clinic")
@RequiresModule("medical_clinic")
@Controller("medical-clinic/dashboard")
export class MedicalClinicDashboardController {
  constructor(private readonly dashboard: MedicalClinicDashboardService) {}

  @Get("top")
  @RequirePermissions("medical_clinic:read")
  top(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query("period", new ZodValidationPipe(dashboardPeriodSchema, "medical_clinic.invalid_query"))
    period: DashboardPeriod,
  ) {
    return this.dashboard.top(user, scope, period);
  }
}
