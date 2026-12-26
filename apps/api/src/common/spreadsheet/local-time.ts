/**
 * Escribe un instante de la base como lo lee el NEGOCIO en su reloj.
 *
 * Los Excel cortaban el instante en hora universal (`toISOString().slice(0, 10)`):
 * en Ciudad de México, lo vendido después de las 6 de la tarde salía con la
 * fecha del día siguiente, y el archivo no cuadraba ni con la pantalla ni con el
 * filtro de fechas con que se bajó.
 *
 * Solo para instantes (`timestamptz`). Un día del calendario (`date`: la
 * caducidad, la fecha de la factura) NO pasa por aquí: no tiene hora, y
 * convertirlo lo movería al día anterior.
 */
export type LocalTime = {
  /** «2026-09-06». */
  date: (value: Date | string) => string;
  /** «2026-09-06 17:30». */
  dateTime: (value: Date | string) => string;
};

/**
 * Uno por ARCHIVO, no uno por fila: armar el `Intl.DateTimeFormat` cuesta unas
 * cuarenta veces más que usarlo, y un Excel llega a 10,000 filas. El locale
 * sueco escribe la fecha en formato ISO, que Excel ordena como texto.
 */
export function localTime(timeZone: string): LocalTime {
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const dateTime = (value: Date | string) => formatter.format(new Date(value));
  return { dateTime, date: (value) => dateTime(value).slice(0, 10) };
}
