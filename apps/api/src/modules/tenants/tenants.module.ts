import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { BillingModule } from "../billing/billing.module";
import { TenantCurrencyChangeableGuard } from "./guards/tenant-currency-changeable.guard";
import { TaxSettingsController } from "./tax-settings.controller";
import { TaxSettingsService } from "./tax-settings.service";
import { TenantProfileService } from "./tenant-profile.service";
import { TenantTransactionsGate } from "./tenant-transactions.gate";
import { TenantsController } from "./tenants.controller";
import { TenantsService } from "./tenants.service";
import { TicketSettingsController } from "./ticket-settings.controller";
import { TicketSettingsService } from "./ticket-settings.service";

@Module({
  // `BillingModule` desde F9-RESTO-32: encender las mesas pregunta si el
  // negocio tiene el módulo (`EntitlementsService`). Billing no importa
  // Tenants, así que no hay ciclo.
  imports: [AuditModule, BillingModule],
  controllers: [TenantsController, TicketSettingsController, TaxSettingsController],
  // F1-LOCALE-06: TenantTransactionsGate/TenantCurrencyChangeableGuard viven
  // acá porque son infra del dominio "tenants". F1-WEB-ONBOARD-01 los cablea
  // en `TenantsController` (PATCH /tenants/me).
  providers: [
    TenantsService,
    TenantProfileService,
    TenantTransactionsGate,
    TenantCurrencyChangeableGuard,
    TicketSettingsService,
    TaxSettingsService,
  ],
  // F4-TICKETCFG: los tres papeles (ticket, turno, orden médica) leen la
  // configuración dentro de su propia transacción.
  exports: [
    TenantsService,
    TenantTransactionsGate,
    TenantCurrencyChangeableGuard,
    TicketSettingsService,
    // F4-TAX-19: la siembra corre dentro de la transacción del onboarding.
    TaxSettingsService,
  ],
})
export class TenantsModule {}
