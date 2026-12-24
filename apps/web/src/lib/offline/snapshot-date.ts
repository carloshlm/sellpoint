import { formatBusinessTime } from "@/lib/inventory/format-date";

/**
 * «22 dic, 10:30»: de cuándo son los precios guardados, en la hora del negocio.
 * Con el mes en letras, porque «12/10» se lee distinto en cada país.
 */
export function formatSnapshotDate(syncedAt: number, locale: string, timeZone: string): string {
  const instant = new Date(syncedAt);
  const options: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" };
  let day: string;
  try {
    day = new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(instant);
  } catch {
    // Una zona que este navegador no conoce: la suya es mejor que una pantalla rota.
    day = new Intl.DateTimeFormat(locale, options).format(instant);
  }
  return `${day}, ${formatBusinessTime(instant.toISOString(), locale, timeZone)}`;
}
