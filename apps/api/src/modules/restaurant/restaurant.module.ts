import { Module } from "@nestjs/common";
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
 * importará `PosModule` para emitir sus cotizaciones y registrar su gancho de
 * venta; la caja nunca lo importa a él (`pos/no-vertical-imports.spec.ts`).
 */
@Module({
  controllers: [TablesController],
  providers: [TablesService, TableOccupancyService],
})
export class RestaurantModule {}
