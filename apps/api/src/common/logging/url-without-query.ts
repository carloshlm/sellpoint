/**
 * La URL sin su query string.
 *
 * F10-SEC2 lote 6 (S1, r1-5 y r2-2): lo que se busca viaja en la query
 * (`/reception/customers?query=+5255…`, el nombre de un paciente en el
 * buscador del Consultorio), y en esos módulos lo buscado ES el dato
 * personal. nginx ya la quita de su log (`infra/nginx/conf.d/01-noquery-log.conf`);
 * esta es la misma regla para lo que escribe el API: el log de cada petición,
 * el middleware de tenant, el filtro de excepciones y Sentry.
 *
 * Sirve igual para una ruta (`/a?b=c`) que para una URL completa
 * (`https://host/a?b=c`). El fragmento (`#…`) no hace falta quitarlo: el
 * navegador nunca lo manda al servidor.
 */
export function urlWithoutQuery(url: string): string {
  const queryStart = url.indexOf("?");
  return queryStart === -1 ? url : url.slice(0, queryStart);
}
