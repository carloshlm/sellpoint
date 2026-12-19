import { Logger } from "@nestjs/common";
import {
  MAINTENANCE_CRON_HOUR,
  MAINTENANCE_CRON_MINUTE,
  MAINTENANCE_CRON_TZ,
  MaintenanceCronRegistrar,
} from "./maintenance-cron.registrar";

/**
 * F10-SEC2-21 — el registrador de la limpieza diaria, calcado de
 * `site-cron.registrar.ts`. Lo que más importa es el caso apagado: con la
 * bandera en false el cron NO SE REGISTRA, porque esto BORRA filas.
 */
describe("MaintenanceCronRegistrar (F10-SEC2-21)", () => {
  let registry: { addCronJob: jest.Mock };
  let job: { run: jest.Mock };
  const clock = { now: () => new Date("2026-12-19T20:00:00.000Z") };

  const config = (enabled: boolean) =>
    ({ get: () => enabled }) as unknown as ConstructorParameters<
      typeof MaintenanceCronRegistrar
    >[0];

  function build(enabled: boolean): MaintenanceCronRegistrar {
    return new MaintenanceCronRegistrar(
      config(enabled),
      // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
      registry as any,
      // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
      job as any,
      clock,
    );
  }

  beforeEach(() => {
    registry = { addCronJob: jest.fn() };
    job = { run: jest.fn().mockResolvedValue({}) };
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("con la bandera apagada NO registra nada y lo dice", () => {
    const logSpy = jest.spyOn(Logger.prototype, "log").mockImplementation();

    build(false).onModuleInit();

    expect(registry.addCronJob).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("DATA_RETENTION_ENABLED"));
  });

  it("con la bandera prendida registra la limpieza con su nombre", () => {
    jest.spyOn(Logger.prototype, "log").mockImplementation();

    build(true).onModuleInit();

    expect(registry.addCronJob).toHaveBeenCalledWith("expired-data-retention", expect.anything());
    (registry.addCronJob.mock.calls[0][1] as { stop: () => void }).stop();
  });

  it("corre a las 4:30 de CDMX, después de billing y de los prospectos", () => {
    expect(MAINTENANCE_CRON_HOUR).toBe(4);
    expect(MAINTENANCE_CRON_MINUTE).toBe(30);
    expect(MAINTENANCE_CRON_TZ).toBe("America/Mexico_City");
  });
});
