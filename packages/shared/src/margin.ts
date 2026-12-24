/**
 * Qué le pasa a cada presentación al venderla HOY (S6.3), de peor a mejor y al
 * final lo que no se puede calcular:
 *  · `loss` — el precio sin impuesto es menor que el costo: «Pierdes».
 *  · `break-even` — son iguales: «Sin ganancia».
 *  · `low` — deja algo, pero menos de `lowMarginPct`: «Margen bajo».
 *  · `healthy` — de ahí para arriba: «Bien».
 *  · `no-cost` y `no-price` — falta un dato. Sin ninguno de los dos es
 *    `no-price`: sin precio no se puede vender, y es lo primero que falta.
 */
export const MARGIN_STATUSES = [
  "loss",
  "break-even",
  "low",
  "healthy",
  "no-cost",
  "no-price",
] as const;

export type MarginStatus = (typeof MARGIN_STATUSES)[number];

export interface Margin {
  profitCents: number | null;
  /** En %, con un decimal; null sin costo, sin precio o con precio en $0. */
  marginPct: number | null;
  status: MarginStatus;
}

/**
 * Cuánto deja vender una pieza o un empaque, con el precio y el costo SIN
 * impuesto. Es la cuenta del reporte «Costo contra precio», que el API hace en
 * SQL porque por ella ordena y pagina; la pantalla la necesita aquí para decir
 * el margen mientras se escribe. Que las dos den lo mismo lo vigila
 * `margins-report.service.integration.spec.ts`.
 *
 * El porcentaje sale de enteros (`bigint`): con los importes más grandes, el
 * producto se sale de lo que un `number` guarda exacto.
 */
export function calculateMargin({
  netPriceCents,
  netCostCents,
  lowMarginPct,
}: {
  netPriceCents: number | null;
  netCostCents: number | null;
  /** Por debajo de este porcentaje, el margen es bajo. */
  lowMarginPct: number;
}): Margin {
  if (netPriceCents === null) {
    return { profitCents: null, marginPct: null, status: "no-price" };
  }
  if (netCostCents === null) {
    return { profitCents: null, marginPct: null, status: "no-cost" };
  }

  const profitCents = netPriceCents - netCostCents;
  const marginPct = netPriceCents > 0 ? percentOf(profitCents, netPriceCents) : null;
  return { profitCents, marginPct, status: statusOf(profitCents, marginPct, lowMarginPct) };
}

function statusOf(
  profitCents: number,
  marginPct: number | null,
  lowMarginPct: number,
): MarginStatus {
  if (profitCents < 0) return "loss";
  if (profitCents === 0) return "break-even";
  return marginPct !== null && marginPct < lowMarginPct ? "low" : "healthy";
}

/** `part` ÷ `whole` en %, a un decimal y con el medio hacia afuera del cero, como `ROUND` en Postgres. */
function percentOf(part: number, whole: number): number {
  const numerator = BigInt(Math.abs(part)) * 1000n;
  const denominator = BigInt(whole);
  const tenths = Number((numerator * 2n + denominator) / (denominator * 2n));
  return tenths === 0 ? 0 : (Math.sign(part) * tenths) / 10;
}
