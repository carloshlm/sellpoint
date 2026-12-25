import { Prisma } from "../../generated/prisma/client";

/** Una salida sin confirmar que ya lleva un lote. */
export interface ExitDraft {
  id: string;
  folio: string;
}

/** Un saldo de lote: qué lote de qué producto, y en qué sucursal y ubicación. */
export interface LotPlace {
  productId: string;
  lotCode: string;
  warehouseId: string;
  location: string;
}

const lotKey = (place: Omit<LotPlace, "location">) =>
  JSON.stringify([place.warehouseId, place.productId, place.lotCode]);

/**
 * En qué salida SIN CONFIRMAR está ya cada lote (F10-EXPIRED, Carlos,
 * 2026-12-25). «Próximos a vencer» lo dice en el renglón, y el alta de varias
 * salidas lo usa para no dar de baja dos veces las mismas piezas.
 *
 * Cuenta cualquier salida en borrador y no solo las de caducados: una merma
 * abierta con ese lote ya tiene apartadas esas piezas.
 *
 * Un renglón sin ubicación toma del lote en el orden de `fetchCandidates`
 * (`lot-fefo.ts`): por eso aparta solo los lugares que su cantidad alcanza a
 * tocar, y no el lote entero. Lo que sí dice su lugar va primero, para que el
 * otro no cuente con esas piezas.
 */
export async function findExitDrafts(
  tx: Prisma.TransactionClient,
  tenantId: string,
  places: readonly LotPlace[],
): Promise<(place: LotPlace) => ExitDraft | null> {
  if (places.length === 0) {
    return () => null;
  }
  const productIds = [...new Set(places.map((place) => place.productId))];
  const lotCodes = [...new Set(places.map((place) => place.lotCode))];
  const warehouseIds = [...new Set(places.map((place) => place.warehouseId))];
  const lines = await tx.inventoryDocumentLine.findMany({
    where: {
      tenantId,
      productId: { in: productIds },
      lotCode: { in: lotCodes },
      document: { type: "exit", status: "draft", warehouseId: { in: warehouseIds } },
    },
    select: {
      productId: true,
      lotCode: true,
      location: true,
      quantity: true,
      presentation: { select: { factor: true } },
      document: { select: { id: true, folio: true, warehouseId: true } },
    },
    orderBy: [{ document: { createdAt: "asc" } }, { lineNo: "asc" }],
  });
  if (lines.length === 0) {
    return () => null;
  }

  // El saldo se lee aquí y no se le pide a quien llama: el reparto necesita
  // TODOS los lugares del lote, también los que la pantalla no mostró.
  const stock = await tx.stockLot.findMany({
    where: {
      tenantId,
      quantity: { gt: 0 },
      warehouseId: { in: warehouseIds },
      lot: { productId: { in: productIds }, lotCode: { in: lotCodes } },
    },
    select: {
      warehouseId: true,
      location: true,
      quantity: true,
      lot: { select: { productId: true, lotCode: true } },
    },
    orderBy: { location: "asc" },
  });
  const shelves = new Map<
    string,
    { location: string; left: Prisma.Decimal; draft: ExitDraft | null }[]
  >();
  for (const { warehouseId, location, quantity, lot } of stock) {
    const key = lotKey({ warehouseId, ...lot });
    shelves.set(key, [...(shelves.get(key) ?? []), { location, left: quantity, draft: null }]);
  }

  const inTurn = [
    ...lines.filter((line) => line.location),
    ...lines.filter((line) => !line.location),
  ];
  for (const { productId, lotCode, location, quantity, presentation, document } of inTurn) {
    const key = lotKey({ warehouseId: document.warehouseId, productId, lotCode: lotCode ?? "" });
    let pending = (quantity ?? new Prisma.Decimal(0)).times(presentation?.factor ?? 1);
    for (const shelf of shelves.get(key) ?? []) {
      if (location ? shelf.location !== location : shelf.left.lte(0)) {
        continue;
      }
      const taken = Prisma.Decimal.min(shelf.left, pending);
      shelf.draft ??= { id: document.id, folio: document.folio };
      shelf.left = shelf.left.minus(taken);
      pending = pending.minus(taken);
      // Un renglón todavía sin cantidad aparta el primer lugar y ya.
      if (pending.lte(0)) {
        break;
      }
    }
  }

  return (place) =>
    shelves.get(lotKey(place))?.find((shelf) => shelf.location === place.location)?.draft ?? null;
}
