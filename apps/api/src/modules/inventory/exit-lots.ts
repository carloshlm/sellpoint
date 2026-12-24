import { Prisma } from "../../generated/prisma/client";
import {
  type ExitLotOption,
  type FefoLinePlan,
  listExitLots,
  planLotsFefo,
  sourceOfPlan,
  unlottedThatGoesFirst,
} from "./lot-fefo";

/**
 * «Un renglón, un lote» en una SALIDA (Carlos, 2026-12-23): «si pongo más
 * piezas de las que un lote tiene creo que debería marcar error, ¿no? para que
 * agregue otra línea con el siguiente lote».
 *
 * Aquí vive lo que esa regla necesita saber además del reparto: cuánto queda de
 * cada lote después de todos los renglones, cuál le toca a un renglón nuevo y
 * cuánto de un renglón pasa al siguiente. La previa y las acciones usan lo
 * mismo: lo que el botón anuncia es lo que hace.
 */

type ExitReason = Parameters<typeof planLotsFefo>[4];

/** Lo que queda de un lote después de todos los renglones. `null` es lo sin lote. */
export interface LotLeft {
  lotCode: string | null;
  left: Prisma.Decimal;
  expired: boolean;
}

/** Cómo se captura la cantidad: en qué empaque, y si se puede partir. */
export interface CaptureUnit {
  factor: Prisma.Decimal;
  allowFractionalInput: boolean;
}

/** Sin presentación, la cantidad ya está en la unidad base. */
export const BASE_CAPTURE: CaptureUnit = {
  factor: new Prisma.Decimal(1),
  allowFractionalInput: true,
};

/** Los decimales de `inventory_document_lines.quantity`. */
const QUANTITY_DECIMALS = 4;

/** En el orden en que saldrían: lo sin lote y después los lotes, por caducidad. */
export function lotsLeft(
  lots: readonly ExitLotOption[],
  unlotted: string | undefined,
  plans: readonly FefoLinePlan[],
): LotLeft[] {
  const taken = new Map<string | null, Prisma.Decimal>();
  const take = (lotCode: string | null, quantity: Prisma.Decimal) =>
    taken.set(lotCode, (taken.get(lotCode) ?? new Prisma.Decimal(0)).plus(quantity));
  for (const plan of plans) {
    take(null, plan.unlotted);
    for (const { lotCode, quantity } of plan.takes) {
      take(lotCode, quantity);
    }
  }
  return [
    ...(unlotted === undefined ? [] : [{ lotCode: null, quantity: unlotted, expired: false }]),
    ...lots,
  ].map(({ lotCode, quantity, expired }) => ({
    lotCode,
    left: new Prisma.Decimal(quantity).minus(taken.get(lotCode) ?? 0),
    expired,
  }));
}

/**
 * El primer lote donde cabe algo. En cajas, donde cabe una caja completa: abrir
 * un renglón en un lote al que le quedan 5 piezas nacería con el aviso puesto.
 */
export function nextLot(
  left: readonly LotLeft[],
  { factor, allowFractionalInput }: CaptureUnit,
  excluded: ReadonlySet<string | null>,
): LotLeft | undefined {
  return left.find(
    (lot) =>
      !excluded.has(lot.lotCode) &&
      lot.left.greaterThan(0) &&
      (allowFractionalInput || lot.left.greaterThanOrEqualTo(factor)),
  );
}

/**
 * A dónde pasa lo que no cabe en el lote de un renglón. En una salida por
 * caducado, solo a otro lote vencido: completar con mercancía buena lo que le
 * falta a un lote vencido la daría de baja por un número mal escrito.
 */
export function nextLotForExcess(
  left: readonly LotLeft[],
  capture: CaptureUnit,
  source: string | null,
  reasonCode: ExitReason,
): LotLeft | undefined {
  const candidates = reasonCode === "expired" ? left.filter((lot) => lot.expired) : left;
  return nextLot(candidates, capture, new Set([source]));
}

/** Lo que queda en los demás lotes, después de todos los renglones. */
export function leftElsewhere(left: readonly LotLeft[], source: string | null): Prisma.Decimal {
  return left
    .filter((lot) => lot.lotCode !== source)
    .reduce((sum, lot) => sum.plus(lot.left), new Prisma.Decimal(0));
}

/** Cuánto se queda en el renglón y cuánto pasa a otro, en su presentación. */
export function splitExcess(
  quantity: Prisma.Decimal,
  shortfall: Prisma.Decimal,
  { factor, allowFractionalInput }: CaptureUnit,
): { keep: Prisma.Decimal; move: Prisma.Decimal } {
  const fits = quantity.mul(factor).minus(shortfall);
  const keep = fits
    .div(factor)
    .toDecimalPlaces(allowFractionalInput ? QUANTITY_DECIMALS : 0, Prisma.Decimal.ROUND_DOWN);
  return { keep, move: quantity.minus(keep) };
}

/** Un renglón de la salida, con lo que se necesita para repartirlo. */
export interface ExitLine {
  id: string;
  presentationId: string | null;
  lotCode: string | null;
  location: string | null;
  quantity: Prisma.Decimal | null;
  presentation: CaptureUnit | null;
}

/**
 * Los renglones de UN producto en el borrador de una salida, con el lote del
 * que sale cada uno, y lo que queda de cada lote después de todos.
 */
export async function loadExitLots(
  tx: Prisma.TransactionClient,
  document: {
    id: string;
    tenantId: string;
    warehouseId: string;
    reasonCode: ExitReason;
  },
  productId: string,
): Promise<{
  lines: { line: ExitLine; source: string | null | undefined; shortfall: Prisma.Decimal }[];
  left: LotLeft[];
}> {
  const { tenantId, warehouseId, reasonCode } = document;
  const lines = await tx.inventoryDocumentLine.findMany({
    where: { documentId: document.id, productId },
    orderBy: { lineNo: "asc" },
    select: {
      id: true,
      presentationId: true,
      lotCode: true,
      location: true,
      quantity: true,
      presentation: { select: { factor: true, allowFractionalInput: true } },
    },
  });
  const codes = lines.flatMap((line) => (line.lotCode === null ? [] : [line.lotCode]));
  const lotIds = new Map(
    codes.length === 0
      ? []
      : (
          await tx.productLot.findMany({
            where: { tenantId, productId, lotCode: { in: codes } },
            select: { id: true, lotCode: true },
          })
        ).map((lot) => [lot.lotCode, lot.id]),
  );
  const plans = await planLotsFefo(
    tx,
    tenantId,
    warehouseId,
    lines.map((line, lineIndex) => ({
      lineIndex,
      productId,
      quantityBase: (line.quantity ?? new Prisma.Decimal(0)).mul(line.presentation?.factor ?? 1),
      singleLot: true,
      // Un código que no existe no tiene id: con el código mismo no coincide
      // con ningún lote, y todo lo pedido es faltante.
      ...(line.lotCode !== null && {
        lotId: lotIds.get(line.lotCode) ?? line.lotCode,
        location: line.location ?? "",
      }),
    })),
    reasonCode,
  );
  const lots = await listExitLots(tx, tenantId, warehouseId, [productId]);
  const unlotted = await unlottedThatGoesFirst(tx, tenantId, warehouseId, [productId], reasonCode);

  return {
    lines: lines.map((line, index) => {
      const plan = plans[index] as FefoLinePlan;
      return { line, source: line.lotCode ?? sourceOfPlan(plan), shortfall: plan.shortfall };
    }),
    left: lotsLeft(lots.get(productId) ?? [], unlotted.get(productId), plans),
  };
}
