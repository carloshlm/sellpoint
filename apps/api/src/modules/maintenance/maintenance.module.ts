import { Module } from "@nestjs/common";
import { ScheduleModule } from "@nestjs/schedule";
import { ExpiredDataRetentionJob } from "./expired-data-retention.job";
import { MaintenanceCronRegistrar } from "./maintenance-cron.registrar";

/**
 * F10-SEC2-21 — tareas de mantenimiento de la base que no son de ningún
 * módulo de negocio: hoy, la limpieza diaria de lo que ya venció (sesiones,
 * enlaces de correo y visitas del sitio).
 */
@Module({
  imports: [ScheduleModule.forRoot()],
  providers: [ExpiredDataRetentionJob, MaintenanceCronRegistrar],
})
export class MaintenanceModule {}
