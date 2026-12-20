import type { ErrorEvent, NodeOptions } from "@sentry/node";
import * as Sentry from "@sentry/node";
import { urlWithoutQuery } from "./url-without-query";

/**
 * Las cabeceras que no salen a Sentry: las mismas que el log del API tapa con
 * su `redact` (`pino-http.options.ts`). La autorización y la cookie son
 * credenciales (la cookie lleva el refresh token); el Referer trae la URL de
 * la pantalla, con lo que se buscó en ella.
 */
const HEADERS_NOT_SENT = new Set(["authorization", "cookie", "referer", "referrer"]);

/**
 * El `beforeSend` del API: lo último que ve un evento antes de salir.
 *
 * F10-SEC2 lote 6 (S1, r1-5 y r2-2). Quita de la petición el cuerpo, la query
 * string (suelta y dentro de la URL), las cookies y las cabeceras de
 * `HEADERS_NOT_SENT`. Deja lo que sirve para encontrar el error: el método,
 * la ruta, las demás cabeceras y todo lo que no es la petición.
 *
 * Es la segunda red: la primera es que el SDK ni siquiera guarde el cuerpo
 * (`maxIncomingRequestBodySize: "none"`, abajo). Hace falta también esta
 * porque el SDK adjunta la query, las cookies y las cabeceras aunque
 * `sendDefaultPii` esté apagado, y la URL completa la manda siempre, con la
 * query adentro.
 */
export function scrubSentryEvent(event: ErrorEvent): ErrorEvent {
  if (!event.request) {
    return event;
  }

  const { data: _data, query_string: _query, cookies: _cookies, ...request } = event.request;
  if (request.url) {
    request.url = urlWithoutQuery(request.url);
  }
  if (request.headers) {
    request.headers = Object.fromEntries(
      Object.entries(request.headers).filter(([name]) => !HEADERS_NOT_SENT.has(name.toLowerCase())),
    );
  }
  return { ...event, request };
}

/**
 * Las opciones de `Sentry.init` del API (las usa `main.ts`).
 *
 * F10-SEC2 lote 6 (S1): `@sentry/node` 10.71 guarda el cuerpo de cada
 * petición entrante hasta 10 KB por omisión (`maxRequestBodySize ?? "medium"`
 * en `@sentry/node-core`), sin mirar `sendDefaultPii`, y lo adjunta a cada
 * evento. Con el SDK tal cual, un 500 en una orden médica mandaba fuera de
 * México el diagnóstico (lo reproduce `sentry-options.spec.ts`).
 */
export function buildSentryOptions(env: { dsn: string; appVersion?: string }): NodeOptions {
  return {
    dsn: env.dsn,
    tracesSampleRate: 0,
    // F6-RELEASE-04: los errores se agrupan por versión desplegada.
    release: `sellpoint@${env.appVersion ?? "0.0.0"}`,
    // Reemplaza a la integración `Http` por omisión (mismo nombre); solo
    // cambia que no guarde el cuerpo de las peticiones entrantes.
    integrations: [Sentry.httpIntegration({ maxIncomingRequestBodySize: "none" })],
    beforeSend: scrubSentryEvent,
  };
}
