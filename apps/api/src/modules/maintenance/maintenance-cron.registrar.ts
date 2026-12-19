import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { SchedulerRegistry } from "@nestjs/schedule";
import { CronJob } from "cron";
import type { Env } from "../../config/env.schema";
import { CLOCK, type ClockPort } from "../../infrastructure/clock/clock.port";
import { ExpiredDataRetentionJob } from "./expired-data-retention.job";

/**
 * A qué hora corre la limpieza: 4:30 de CDMX, después del barrido de billing
 * (3:00) y del de prospectos (4:00), para que tres borrados no compitan por
 * la misma base. Constantes, igual que en `site-cron.registrar.ts`.
 */
export const MAINTENANCE_CRON_HOUR = 4;
export const MAINTENANCE_CRON_MINUTE = 30;
export const MAINTENANCE_CRON_TZ = "America/Mexico_City";

/**
 * F10-SEC2-21 — registra la limpieza diaria, y nada más. Con
 * `DATA_RETENTION_ENABLED=false`, que es el default, el cron NO SE REGISTRA:
 * un barrido que BORRA filas es opt-in explícito de cada ambiente.
 */
@Injectable()
export class MaintenanceCronRegistrar implements OnModuleInit {
  private readonly logger = new Logger(MaintenanceCronRegistrar.name);

  constructor(
    private readonly configService: ConfigService<Env, true>,
    private readonly registry: SchedulerRegistry,
    private readonly job: ExpiredDataRetentionJob,
    @Inject(CLOCK) private readonly clock: ClockPort,
  ) {}

  onModuleInit(): void {
    if (!this.configService.get("DATA_RETENTION_ENABLED", { infer: true })) {
      this.logger.log("Limpieza diaria APAGADA (DATA_RETENTION_ENABLED=false)");
      return;
    }

    const cronJob = new CronJob(
      `0 ${MAINTENANCE_CRON_MINUTE} ${MAINTENANCE_CRON_HOUR} * * *`,
      () => {
        this.job.run(this.clock.now()).catch((error: unknown) => {
          this.logger.error(
            `La limpieza diaria falló: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
      },
      null,
      true,
      MAINTENANCE_CRON_TZ,
    );
    this.registry.addCronJob("expired-data-retention", cronJob);
    this.logger.log(
      `Limpieza diaria registrada: ${MAINTENANCE_CRON_HOUR}:${MAINTENANCE_CRON_MINUTE} ${MAINTENANCE_CRON_TZ}`,
    );
  }
}
