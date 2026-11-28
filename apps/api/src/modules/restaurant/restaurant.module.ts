import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { BillingModule } from "../billing/billing.module";
import { PosModule } from "../pos/pos.module";
import { ChecksService } from "./checks.service";
import { OrderLinesService } from "./order-lines.service";
import { OrdersController } from "./orders.controller";
import { OrdersService } from "./orders.service";
import { RestaurantSettingsController } from "./settings.controller";
import { RestaurantSettingsService } from "./settings.service";
import { TableOccupancyService } from "./table-occupancy.service";
import { TablesController } from "./tables.controller";
import { TablesService } from "./tables.service";

/**
 * F9-RESTO — Restaurante: mesas, cuentas abiertas y cuentas separadas.
 *
 * Es un módulo DE PLAN desde Plus (`MODULE_MIN_PLAN.restaurant`), y como lo
 * recibe todo negocio en Plus —también una farmacia—, además se enciende por
 * negocio en Mi perfil (`tenants.uses_restaurant`, F9-RESTO-32). Sin el
 * módulo, sus controllers responden 402 también en las lecturas (ley 5).
 *
 * La dirección de dependencia es siempre módulo → caja (ley 16): este módulo
 * importa `PosModule` para resolver lo que se pide con las reglas de la caja
 * (y, en el bloque E, para emitir sus cotizaciones y registrar su gancho de
 * venta); la caja nunca lo importa a él (`pos/no-vertical-imports.spec.ts`).
 */
@Module({
  // El POS presta su resolución de renglones (`QuotesService`) y, en el
  // bloque E, sus cotizaciones y su gancho de venta.
  // Billing: la regla de vender sin existencias (`allowNegativeStock`) lee el plan.
  imports: [AuditModule, PosModule, BillingModule],
  controllers: [TablesController, RestaurantSettingsController, OrdersController],
  providers: [
    TablesService,
    TableOccupancyService,
    RestaurantSettingsService,
    OrdersService,
    OrderLinesService,
    ChecksService,
  ],
  // F9-RESTO-14 lee el canal de mesa dentro de su propia transacción.
  exports: [RestaurantSettingsService],
})
export class RestaurantModule {}
