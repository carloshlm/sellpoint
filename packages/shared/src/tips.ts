/**
 * F10-TIPCALC / F10-TIPS-REG (Carlos, 2026-12-01) — las cuentas de la propina.
 *
 * La propina se guarda APARTE de la venta (`sales.tip_amount`, `tip_method`):
 * no es dinero del negocio, se reparte entre quienes atienden, así que no entra
 * al total, ni a los impuestos, ni a la utilidad, ni al efectivo esperado. Viven
 * aquí porque las usan la pantalla de cobro y el ticket del API. Todo va en
 * centavos enteros, como el cambio del cobro: un vuelto con
 * `0.30000000000000004` es dinero que alguien tiene que contar.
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
