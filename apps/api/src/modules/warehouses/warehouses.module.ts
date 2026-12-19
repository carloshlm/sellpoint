import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { BillingModule } from "../billing/billing.module";
import { WarehousesController } from "./warehouses.controller";
import { WarehousesService } from "./warehouses.service";
import { WarehousesImportService } from "./warehouses-import.service";

@Module({
  imports: [AuditModule, BillingModule],
  controllers: [WarehousesController],
  providers: [WarehousesService, WarehousesImportService],
  exports: [WarehousesService],
})
export class WarehousesModule {}
