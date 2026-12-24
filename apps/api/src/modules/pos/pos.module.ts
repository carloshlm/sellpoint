import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { BillingModule } from "../billing/billing.module";
import { CostModule } from "../cost/cost.module";
import { InventoryModule } from "../inventory/inventory.module";
import { ReportsModule } from "../reports/reports.module";
import { TenantsModule } from "../tenants/tenants.module";
import { WarehousesModule } from "../warehouses/warehouses.module";
import { AuthorizationCodeService } from "./authorization-code.service";
import { CashDrawerGuardService } from "./cash-drawer-guard.service";
import { CashMovementsService } from "./cash-movements.service";
import { CashboxService } from "./cashbox.service";
import { LookupService } from "./lookup.service";
import { PosController } from "./pos.controller";
import { PriceSnapshotService } from "./price-snapshot.service";
import { QuotesService } from "./quotes.service";
import { SaleChannelsController } from "./sale-channels.controller";
import { SaleChannelsService } from "./sale-channels.service";
import { SaleHooksRegistry } from "./sale-hooks";
import { SalesService } from "./sales.service";
import { TicketService } from "./ticket.service";

/**
 * El punto de venta (Fase 4). Arranca con el TURNO — sin él no hay venta que
 * pueda saber de qué almacén descuenta.
 *
 * `WarehousesModule` le presta `listScoped` a la lista de sucursales de la
 * caja (F10-MANFIX-08): la misma consulta, detrás de `pos:sell`.
 *
 * `AuditModule` por las entradas y los retiros de efectivo (F10-CASHMOV-02):
 * su alta y su anulación quedan en la bitácora, como los gastos. Es el mismo
 * módulo que importa Gastos; el POS no importa `ExpensesModule`.
 *
 * `CashDrawerGuardService` se EXPORTA (F10-CASHREASON-03): el pago desde la
 * caja de Gastos usa las mismas protecciones que un retiro (el código del
 * negocio, el turno con `FOR UPDATE` y no dejar el cajón debajo de cero).
 * Gastos importa al POS; el POS sigue sin importar Gastos.
 *
 * `CashMovementsService` también se exporta (F10-CASHREASON-05): la entrada
 * con motivo del catálogo la valida Gastos y la registra el POS, con
 * `createCategorizedEntry`; el retiro (F10-CASHCAT-01), con su hermano
 * `createCategorizedWithdrawal`.
 */
@Module({
  // ReportsModule por el PDF del cierre (Carlos, 2026-11-16): sale del mismo
  // detalle que el reporte de cierres.
  imports: [
    InventoryModule,
    BillingModule,
    CostModule,
    TenantsModule,
    WarehousesModule,
    ReportsModule,
    AuditModule,
  ],
  controllers: [PosController, SaleChannelsController],
  // `SaleHooksRegistry` se EXPORTA para que un módulo vertical registre su
  // gancho de venta (ley 31): el módulo importa el POS, el POS no lo importa.
  providers: [
    CashboxService,
    CashMovementsService,
    CashDrawerGuardService,
    AuthorizationCodeService,
    SalesService,
    LookupService,
    PriceSnapshotService,
    QuotesService,
    TicketService,
    SaleHooksRegistry,
    SaleChannelsService,
  ],
  exports: [
    CashboxService,
    CashDrawerGuardService,
    CashMovementsService,
    SalesService,
    LookupService,
    QuotesService,
    TicketService,
    SaleHooksRegistry,
    SaleChannelsService,
  ],
})
export class PosModule {}
