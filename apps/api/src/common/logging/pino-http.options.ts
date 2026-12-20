import type { Options } from "pino-http";
import { serializeRequestForLog } from "./request-log-serializer";

/**
 * Las opciones de `pino-http` del log de cada petición (las monta
 * `LoggerModule.forRoot` en `app.module.ts`). Viven aparte para poder probar,
 * con el `pino-http` de verdad, qué queda escrito en el log.
 */
export const PINO_HTTP_OPTIONS: Options = {
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      "res.headers['set-cookie']",
      "*.password",
      "req.body.password",
      // W6 del re-verify de f1-web-auth, probado en producción: los
      // tokens de un solo uso viajaban en la query string
      // (/accept-invitation?token=...) y el navegador manda la URL
      // COMPLETA del documento como Referer en las subrequests
      // same-origin. pino loguea el objeto `headers` entero, así que el
      // secreto quedaba en texto plano en el log de la api. Es el mismo
      // vector que ya se tapó en los dos nginx con `map $http_referer`;
      // acá faltaba.
      //
      // D3 (#347, cierre en f1-web-onboard): los links NUEVOS ya usan
      // `#token=` (fragmento) — el fragmento NUNCA viaja en el Referer
      // ni al servidor. Este redact queda como defensa en profundidad
      // mientras vive el fallback a `?token=` de mails viejos (7 días
      // desde el deploy de D3, ver DEFER.1); no se retira solo porque
      // D3 cerró el vector principal.
      "req.headers.referer",
      "req.headers.referrer",
    ],
    censor: "[REDACTED]",
  },
  // F10-SEC2 lote 6 (S1): la ruta sin la query string y sin `req.query`; el
  // porqué, en `request-log-serializer.ts`.
  serializers: { req: serializeRequestForLog },
};
