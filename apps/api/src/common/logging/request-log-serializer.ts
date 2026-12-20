import type { StdSerializedResults } from "pino-http";
import { urlWithoutQuery } from "./url-without-query";

type SerializedRequest = StdSerializedResults["req"];

/**
 * El serializador de `req` del log de cada petición.
 *
 * F10-SEC2 lote 6 (S1, r1-5 y r2-2): el de `pino-std-serializers` guarda
 * `req.originalUrl` CON la query string y, además, `req.query` entero. Así
 * quedaban en el log el teléfono o el correo que Recepción buscaba y el
 * nombre de un paciente del Consultorio. nginx ya quita la query de su log; el
 * API la volvía a escribir.
 *
 * `pino-http` le pasa a este serializador la petición YA serializada por el
 * estándar, y de ahí se copia todo lo de siempre, en el mismo orden, salvo la
 * consulta. Las cabeceras viajan tal cual en `headers`: el `redact` de
 * `pino-http.options.ts` las tapa al escribir, por su ruta (`req.headers.…`),
 * así que no deben cambiar de lugar.
 */
export function serializeRequestForLog(req: SerializedRequest) {
  return {
    id: req.id,
    method: req.method,
    url: typeof req.url === "string" ? urlWithoutQuery(req.url) : req.url,
    params: req.params,
    headers: req.headers,
    remoteAddress: req.remoteAddress,
    remotePort: req.remotePort,
  };
}
