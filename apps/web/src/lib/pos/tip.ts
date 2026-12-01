/**
 * F10-TIPCALC (Carlos, 2026-12-01) — las cuentas de la calculadora de propina.
 *
 * La propina NO se registra: no es dinero del negocio, se reparte entre quienes
 * atienden. Estas funciones solo existen para decirle al cajero cuánto cambio
 * dar cuando la propina se da en efectivo. Todo va en centavos enteros, como el
 * cambio del cobro: un vuelto con `0.30000000000000004` es dinero que alguien
 * tiene que contar.
 */

/**
 * Los porcentajes sugeridos según el país del negocio. No se configuran: en
 * México se acostumbra 10–20 %; en Canadá y Estados Unidos, 15–20 %.
 */
export function tipPercentsFor(country: string | null | undefined): readonly number[] {
  return country === "CA" || country === "US" ? [15, 18, 20] : [10, 15, 20];
}

/** La propina de un porcentaje sobre el total de la cuenta, al centavo. */
export function tipCentsFor(totalCents: number, percent: number): number {
  return Math.round((totalCents * percent) / 100);
}

/**
 * Qué porcentaje del total es una propina tecleada a mano, con un decimal
 * cuando no es exacto («12.5»). Sin total no hay porcentaje que decir.
 */
export function tipPercentLabel(tipCents: number, totalCents: number): string | null {
  if (totalCents <= 0) return null;
  const decimas = Math.round((tipCents * 1000) / totalCents) / 10;
  return Number.isInteger(decimas) ? String(decimas) : decimas.toFixed(1);
}
