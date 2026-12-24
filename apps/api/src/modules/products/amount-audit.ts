import type { Prisma } from "../../generated/prisma/client";

interface Amounts {
  price: Prisma.Decimal | null;
  cost: Prisma.Decimal | null;
}

type AuditedAmounts = { price?: string | null; cost?: string | null };

/**
 * El precio y el costo que CAMBIARON, para la bitácora: de cuánto a cuánto. Lo
 * que quedó igual no se anota, aunque el guardado lo haya reenviado.
 */
export function changedAmounts(
  before: Amounts,
  after: Amounts,
): { before: AuditedAmounts; after: AuditedAmounts } {
  const changes = { before: {} as AuditedAmounts, after: {} as AuditedAmounts };
  for (const field of ["price", "cost"] as const) {
    const previous = before[field]?.toFixed(2) ?? null;
    const current = after[field]?.toFixed(2) ?? null;
    if (previous !== current) {
      changes.before[field] = previous;
      changes.after[field] = current;
    }
  }
  return changes;
}
