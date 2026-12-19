import { Global, Inject, Logger, Module, type OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Redis } from "ioredis";
import { Env } from "../../config/env.schema";
import { PermEpochService } from "./perm-epoch.service";
import { REDIS_CLIENT } from "./redis.tokens";

// Re-exportado para no romper a ningún consumidor existente (ver
// redis.tokens.ts para el porqué del archivo separado).
export { REDIS_CLIENT };

/**
 * El cliente de Redis del API. Exportado para que las pruebas usen el mismo.
 *
 * F10-SEC2-05 (2026-12-19): si Redis se detiene, se sigue vendiendo. Redis solo
 * guarda lo que se puede reconstruir (el plan en caché, contadores de intentos,
 * la versión de los permisos), y cada lugar que lo usa sabe seguir sin él. Con
 * los valores por omisión de ioredis eso no servía: cada consulta a un Redis
 * caído esperaba hasta 20 reintentos, una ruta tardó más de un minuto y la
 * siguiente respondió 500. Ahora:
 *
 * - Mientras conecta por primera vez, una consulta espera en la cola, pero
 *   nunca más de `commandTimeout`.
 * - En cuanto la conexión quedó lista, o falló una vez, la cola se apaga: sin
 *   conexión, cada consulta falla al instante y quien la hizo sigue sin Redis.
 *   ioredis lee `enableOfflineQueue` en cada consulta, así que basta cambiarlo.
 * - Si Redis se queda colgado sin cortar la conexión, cada consulta esperaría
 *   el `commandTimeout` completo, y una venta hace varias. `socketTimeout`
 *   cierra la conexión cuando Redis deja de contestar: a partir de ahí las
 *   consultas fallan al instante hasta que vuelva.
 * - El registro avisa una vez cuando Redis se cae y otra cuando vuelve, no en
 *   cada reintento.
 */
/**
 * El motivo legible de un error de conexión. Cuando `localhost` resuelve a
 * IPv4 e IPv6 y las dos fallan, Node lanza un AggregateError SIN mensaje: el
 * aviso quedaría en «…: ». Su `code` (ECONNREFUSED) sí dice qué pasó.
 */
function motivo(error: Error): string {
  return error.message || (error as NodeJS.ErrnoException).code || error.name;
}

export function createRedisClient(url: string): Redis {
  const client = new Redis(url, {
    connectTimeout: 2_000,
    commandTimeout: 500,
    socketTimeout: 1_000,
    maxRetriesPerRequest: 1,
  });
  const logger = new Logger("Redis");
  let caido = false;
  const sinCola = () => {
    client.options.enableOfflineQueue = false;
  };
  client.once("ready", sinCola);
  client.on("error", (error: Error) => {
    sinCola();
    if (!caido) {
      caido = true;
      logger.warn(
        `Redis inalcanzable, el API sigue sin él (caché, contadores e intentos en pausa): ${motivo(error)}`,
      );
    }
  });
  client.on("ready", () => {
    if (caido) {
      caido = false;
      logger.log("Redis disponible de nuevo");
    }
  });
  return client;
}

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      useFactory: (configService: ConfigService<Env, true>) =>
        createRedisClient(configService.get("REDIS_URL", { infer: true })),
      inject: [ConfigService],
    },
    PermEpochService,
  ],
  exports: [REDIS_CLIENT, PermEpochService],
})
export class RedisModule implements OnModuleDestroy {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  // Sin esto, el proceso (y el harness e2e de f1-auth, U1-13) nunca cierra
  // limpio: ioredis mantiene el socket abierto indefinidamente si nadie
  // llama a quit()/disconnect().
  async onModuleDestroy(): Promise<void> {
    // Sin conexión y sin cola, `quit` rechaza: entonces basta con cortar.
    try {
      await this.redis.quit();
    } catch {
      this.redis.disconnect();
    }
  }
}
