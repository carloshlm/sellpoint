import type { Server } from "node:http";

/**
 * F10-SEC2-20 — un despliegue no corta una venta a la mitad.
 *
 * ── Por qué no basta `app.enableShutdownHooks()` ──
 * Nest, al cerrarse, corre primero `onModuleDestroy` (ahí Prisma y Redis se
 * desconectan) y RECIÉN DESPUÉS cierra el servidor HTTP. Una venta que
 * estuviera a medio cobrar se quedaría sin base de datos a la mitad. Además,
 * en el contenedor Node es el proceso 1, que ignora un SIGTERM sin manejador:
 * Docker esperaba su plazo y lo mataba con SIGKILL, cortara lo que cortara.
 *
 * ── El orden aquí ──
 * 1. Dejar de aceptar conexiones (`server.close`) y soltar las inactivas.
 * 2. Esperar a que terminen las peticiones en curso, con un tope.
 * 3. Cerrar Nest (`app.close`: desconecta la base y Redis) y salir.
 *
 * El tope (15 s) cabe en el `stop_grace_period` del contenedor (20 s): Docker
 * no manda el SIGKILL antes de que esto termine.
 */
export const SHUTDOWN_DRAIN_TIMEOUT_MS = 15_000;

export type DrainResult = "drained" | "timeout";

/** Deja de aceptar conexiones y espera a que terminen las que están en curso. */
export function drainHttpServer(server: Server, timeoutMs: number): Promise<DrainResult> {
  return new Promise((resolve) => {
    let terminado = false;
    // Una conexión keep-alive queda abierta al terminar su petición, y
    // `server.close` solo suelta las que ya estaban inactivas al llamarlo: se
    // barren las que van quedando inactivas mientras se drena.
    const barrido = setInterval(() => server.closeIdleConnections(), 100);
    barrido.unref();
    const terminar = (resultado: DrainResult) => {
      if (terminado) return;
      terminado = true;
      clearInterval(barrido);
      clearTimeout(tope);
      resolve(resultado);
    };
    const tope = setTimeout(() => {
      // Lo que siga abierto pasado el tope se corta: el contenedor ya no
      // puede esperar más.
      server.closeAllConnections();
      terminar("timeout");
    }, timeoutMs);
    tope.unref();

    server.close(() => terminar("drained"));
    server.closeIdleConnections();
  });
}

/** Lo que el apagado necesita de la app de Nest (y lo que una prueba simula). */
export interface ShutdownTarget {
  getHttpServer(): Server;
  close(): Promise<void>;
}

export interface GracefulShutdownOptions {
  log: (message: string) => void;
  timeoutMs?: number;
  /** Para las pruebas: por omisión, `process.exit`. */
  exit?: (code: number) => void;
  /** Para las pruebas: por omisión, `process`. */
  signals?: Pick<NodeJS.EventEmitter, "once">;
}

/**
 * Instala el apagado ordenado para SIGTERM (Docker) y SIGINT (Ctrl+C). Una
 * segunda señal mientras se apaga no repite nada.
 */
export function installGracefulShutdown(
  app: ShutdownTarget,
  options: GracefulShutdownOptions,
): void {
  const timeoutMs = options.timeoutMs ?? SHUTDOWN_DRAIN_TIMEOUT_MS;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const signals = options.signals ?? process;
  let apagando = false;

  const apagar = async (signal: NodeJS.Signals): Promise<void> => {
    if (apagando) return;
    apagando = true;
    options.log(`${signal}: no se aceptan peticiones nuevas; esperando las que están en curso`);
    const resultado = await drainHttpServer(app.getHttpServer(), timeoutMs);
    options.log(
      resultado === "drained"
        ? `${signal}: terminaron las peticiones en curso; cerrando`
        : `${signal}: pasaron ${timeoutMs} ms con peticiones abiertas; se cortan y se cierra`,
    );
    try {
      await app.close();
    } finally {
      exit(0);
    }
  };

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    signals.once(signal, () => {
      void apagar(signal);
    });
  }
}
