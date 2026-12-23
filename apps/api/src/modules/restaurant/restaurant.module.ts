import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { BillingModule } from "../billing/billing.module";
import { PosModule } from "../pos/pos.module";
import { WarehousesModule } from "../warehouses/warehouses.module";
import { CheckCorrectionsService } from "./check-corrections.service";
import { CheckTicketService } from "./check-ticket.service";
import { ChecksController } from "./checks.controller";
import { ChecksService } from "./checks.service";
import { FloorMemo } from "./floor-memo";
import { InvalidateFloorMemoInterceptor } from "./invalidate-floor-memo.interceptor";
import { JoinTablesService } from "./join-tables.service";
import { OrderLinesService } from "./order-lines.service";
import { OrderLookupService } from "./order-lookup.service";
import { OrdersController } from "./orders.controller";
import { OrdersService } from "./orders.service";
import { RestaurantSaleHook } from "./restaurant-sale.hook";
import { RestaurantSettingsController } from "./settings.controller";
import { RestaurantSettingsService } from "./settings.service";
import { TableOccupancyService } from "./table-occupancy.service";
import { TablesController } from "./tables.controller";
import { TablesService } from "./tables.service";
import { RestaurantWarehousesController } from "./warehouses.controller";

/**
 * F9-RESTO — Restaurante: mesas, cuentas abiertas y cuentas separadas.
 *
 * Es un módulo DE PLAN desde Plus (`MODULE_MIN_PLAN.restaurant`), y como lo
 * recibe todo negocio en Plus —también una farmacia—, además se enciende por
 * negocio en Mi perfil (`tenants.uses_restaurant`, F9-RESTO-32). Sin el
 * módulo, sus controllers responden 402 también en las lecturas (ley 5).
 *
 * La dirección de dependencia es siempre módulo → caja (ley 16): este módulo
 * importa `PosModule` para resolver lo que se pide con las reglas de la caja,
 * emitir sus cotizaciones y registrar su gancho de venta; la caja nunca lo
 * importa a él (`pos/no-vertical-imports.spec.ts`).
 */
@Module({
  // El POS presta su resolución de renglones (`QuotesService`), sus
  // cotizaciones, su ticket, el registro de ganchos de la venta y la
  // anulación de una venta (`SalesService.anularParaModulo`).
  // Billing: la regla de vender sin existencias (`allowNegativeStock`) lee el plan.
  // Warehouses: la lista de sucursales del salón (`listScoped`).
  imports: [AuditModule, PosModule, BillingModule, WarehousesModule],
  controllers: [
    TablesController,
    RestaurantSettingsController,
    RestaurantWarehousesController,
    OrdersController,
    ChecksController,
  ],
  providers: [
    TablesService,
    TableOccupancyService,
    RestaurantSettingsService,
    OrdersService,
    OrderLinesService,
    // F10-TIPS-REG: el buscador de la cuenta, con `restaurant:attend`.
    OrderLookupService,
    ChecksService,
    CheckTicketService,
    // F10-RESTO-CUENTAS: cancelar o anular el cobro de una cuenta a pagar.
    CheckCorrectionsService,
    // F9-RESTO-36: unir y separar mesas.
    JoinTablesService,
    // F9-RESTO-16: se registra en el punto de extensión de la venta (ley 31).
    RestaurantSaleHook,
    // F10-SEC2-17: la memoria de dos segundos del salón y quien la tira al escribir.
    FloorMemo,
    InvalidateFloorMemoInterceptor,
  ],
  // F9-RESTO-14 lee el canal de mesa dentro de su propia transacción.
  exports: [RestaurantSettingsService],
})
export class RestaurantModule {}
