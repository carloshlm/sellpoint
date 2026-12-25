/**
 * F6-WATCH-02 — Sentry del front, SOLO errores y SOLO en producción real.
 *
 * La MISMA imagen sirve en prod y sandbox, así que el DSN viaja bakeado en
 * ambas (un DSN de Sentry es público por diseño: vive en el JS del cliente).
 * El gate es el HOSTNAME en runtime — mismo criterio que el banner de
 * sandbox: sin él, cada experimento del sandbox ensuciaría el proyecto con
 * errores que nadie debe atender.
 *
 * El SDK se importa DINÁMICO: cuando Sentry está apagado (dev, sandbox, DSN
 * ausente), sus ~30 KB gzip ni siquiera se descargan.
 *
 * Tracing, replay y profiling APAGADOS a propósito (LEY de la Fase 6): con
 * 2-3 clientes, saber QUÉ error ocurrió vale la cuota free; medir cuánto
 * tarda cada request es peso sin retorno todavía.
 */

import type { Breadcrumb, BrowserOptions, ErrorEvent } from "@sentry/react";
import type { ErrorInfo } from "react";

const PRODUCTION_HOSTNAME = "app.sellpointy.com";

export function shouldEnableSentry(hostname: string, dsn: string | undefined): boolean {
  return Boolean(dsn) && hostname === PRODUCTION_HOSTNAME;
}

/**
 * Las integraciones de fábrica SIN la de sesiones (Carlos, 2026-09-14).
 *
 * `@sentry/browser` 10 trae `BrowserSession` encendida por defecto: manda un
 * aviso de sesión en CADA carga de página, haya error o no. La LEY de esta
 * integración es «solo errores», y ese aviso nadie lo pidió — fue el que
 * delató en la consola que la CSP bloqueaba a Sentry, porque salía en el
 * panel sin que nada fallara. Se filtra por NOMBRE para conservar todo lo
 * demás que captura errores (handlers globales, errores enlazados, dedupe…).
 */
export function sinSesiones<T extends { name: string }>(integraciones: T[]): T[] {
  return integraciones.filter((integracion) => integracion.name !== "BrowserSession");
}

/**
 * Lo que se busca viaja en la query (`/reception/customers?query=5512345678`,
 * el nombre de un paciente) y ahí lo buscado ES el dato personal (2026-12-20).
 * Se corta en el primer `?` o `#`: la ruta basta para saber qué pantalla falló.
 */
function urlSinQuery(url: string): string {
  const corte = url.search(/[?#]/);
  return corte === -1 ? url : url.slice(0, corte);
}

/** El Referer repite la URL de la página anterior, con su query; la sesión no sale nunca. */
const CABECERAS_QUE_NO_SALEN = new Set(["referer", "referrer", "cookie", "authorization"]);

/** Navegación (`from`, `to`) y peticiones `fetch`/`xhr` (`url`) guardan URLs con su query. */
const CAMPOS_CON_URL = ["url", "from", "to"] as const;

function migaSinQuery(miga: Breadcrumb): Breadcrumb {
  if (!miga.data) {
    return miga;
  }
  const data = { ...miga.data };
  for (const campo of CAMPOS_CON_URL) {
    const valor = data[campo];
    if (typeof valor === "string") {
      data[campo] = urlSinQuery(valor);
    }
  }
  return { ...miga, data };
}

/**
 * El mismo filtro que el API (`scrubSentryEvent`), más las migas que solo
 * existen en el navegador (2026-12-20). Antes de esto, cada error llevaba a
 * Sentry la URL de la página, el Referer y las últimas navegaciones y
 * peticiones, todas con lo que la persona había buscado.
 */
export function scrubBrowserEvent(event: ErrorEvent): ErrorEvent {
  const limpio: ErrorEvent = { ...event };
  if (event.request) {
    const { data: _data, query_string: _query, cookies: _cookies, ...request } = event.request;
    if (request.url) {
      request.url = urlSinQuery(request.url);
    }
    if (request.headers) {
      request.headers = Object.fromEntries(
        Object.entries(request.headers).filter(
          ([nombre]) => !CABECERAS_QUE_NO_SALEN.has(nombre.toLowerCase()),
        ),
      );
    }
    limpio.request = request;
  }
  if (event.breadcrumbs) {
    limpio.breadcrumbs = event.breadcrumbs.map(migaSinQuery);
  }
  return limpio;
}

/** Las opciones de `Sentry.init`, aparte para que la prueba vea que el filtro va puesto. */
export function sentryWebOptions(dsn: string | undefined, version: string): BrowserOptions {
  return {
    dsn,
    // Solo captura de errores: nada de transacciones.
    tracesSampleRate: 0,
    // Ni avisos de sesión en cada carga de página: ver `sinSesiones`.
    integrations: sinSesiones,
    // F6-RELEASE-04: los errores se agrupan por versión desplegada.
    release: `sellpoint@${version}`,
    // Sin lo que se buscó, ni cookies, ni Referer: ver `scrubBrowserEvent`.
    beforeSend: scrubBrowserEvent,
  };
}

type SentrySdk = typeof import("@sentry/react");

/** El SDK ya iniciado; `null` mientras Sentry está apagado o si no bajó. */
let sdk: Promise<SentrySdk | null> = Promise.resolve(null);

export function installSentry(): void {
  const dsn = import.meta.env.VITE_SENTRY_DSN as string | undefined;
  if (!shouldEnableSentry(window.location.hostname, dsn)) {
    return;
  }

  sdk = import("@sentry/react").then(
    (Sentry) => {
      Sentry.init(sentryWebOptions(dsn, import.meta.env.VITE_APP_VERSION ?? "0.0.0"));
      return Sentry;
    },
    // Sin red o bloqueado por el navegador: la app sigue, sin registro.
    () => null,
  );
}

/**
 * F10-SCREENERR — manda al registro lo que atrapó una pantalla de error. Un
 * error atrapado por React no llega a los oyentes globales de Sentry: sin
 * esto, la falla solo se sabe si el cliente manda foto. Pasa por el mismo
 * filtro que lo demás (`scrubBrowserEvent`) y con Sentry apagado no hace nada.
 */
export function reportError(error: unknown, info: ErrorInfo): void {
  void sdk.then((Sentry) => Sentry?.captureReactException(error, info));
}
