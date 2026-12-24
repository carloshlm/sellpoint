import { addQuantities } from "@sellpoint/shared";
import type { DocumentProduct, DocumentRow } from "./types";

/**
 * Los lotes que ofrece un renglón de SALIDA. «Un renglón, un lote» (Carlos,
 * 2026-12-23): el que se ve elegido es el único del que sale.
 *
 * En todo el archivo, `null` es lo que no tiene lote.
 */
export interface LotLeft {
  /** En unidad base; nunca negativo, aunque los demás pidan de más. */
  quantity: string;
  /** Otro renglón ya tomó una parte: «quedan» y no «hay». */
  taken: boolean;
}

export interface ExitLotChoice {
  /** De dónde sale el renglón. `undefined`: de ningún lado, porque no hay. */
  source: string | null | undefined;
  /** El que abriría un renglón nuevo: el que vence primero de los que no tienen el suyo. */
  recommended: string | null | undefined;
  /** Lo que queda de un lote para este renglón, que es el número de su aviso. */
  leftFor(lotCode: string | null): LotLeft;
  /**
   * El número del renglón que ya tiene ese lote, y por eso no se elige aquí: dos
   * renglones iguales son uno solo con la suma (Carlos, 2026-12-23). En otra
   * presentación no se suman sin convertir, y uno con ubicación solo toma lo de
   * ahí: esos no cuentan.
   */
  lineWith(lotCode: string | null): number | undefined;
}

/** Lo que un renglón toma, y de dónde. */
interface Taken {
  lineNo: number;
  presentationId: string | null;
  location: string | null;
  /**
   * ¿El lote está escrito en el renglón? Los que no —lo sin lote y los
   * borradores de antes— se reparten DESPUÉS de los que sí (`allocateFefo`).
   */
  chosen: boolean;
  source: string | null | undefined;
  quantity: string;
}

/** Las opciones de cada renglón, por id. Solo los productos que llevan lote. */
export function exitLotChoices(
  rows: readonly DocumentRow[],
  products: readonly DocumentProduct[],
): Map<string, ExitLotChoice> {
  const choices = new Map<string, ExitLotChoice>();
  for (const product of products) {
    if (product.tracksLots) {
      const own = rows.filter((row) => row.productId === product.id);
      const taken = own.map(takenBy);
      for (const [index, row] of own.entries()) {
        choices.set(row.id, choiceOf(index, taken, product));
      }
    }
  }
  return choices;
}

function takenBy(row: DocumentRow): Taken {
  const plan = row.lotPlan ?? [];
  const chosen = row.lotCode !== null;
  return {
    lineNo: row.lineNo,
    presentationId: row.presentationId,
    location: row.location || null,
    chosen,
    source: row.lotCode ?? plan[0]?.lotCode,
    quantity: chosen
      ? (row.quantityBase ?? "0")
      : plan.reduce((sum, take) => addQuantities(sum, take.quantity), "0"),
  };
}

function choiceOf(
  index: number,
  taken: readonly Taken[],
  { lots = [], unlotted = "0", presentations }: DocumentProduct,
): ExitLotChoice {
  const own = taken[index] as Taken;
  const others = taken.filter((_, position) => position !== index);
  const above = taken.slice(0, index);
  // En el orden en que saldrían: lo sin lote va primero.
  const onHand = new Map<string | null, string>([
    ...(unlotted === "0" ? [] : [[null, unlotted] as const]),
    ...lots.map((lot) => [lot.lotCode, lot.quantity] as const),
  ]);
  const left = (lotCode: string | null, by: readonly Taken[]): LotLeft => {
    const sum = by
      .filter((one) => one.source === lotCode)
      .reduce((total, one) => addQuantities(total, one.quantity), "0");
    const rest = addQuantities(onHand.get(lotCode) ?? "0", `-${sum}`);
    return { quantity: isNegative(rest) ? "0" : rest, taken: sum !== "0" };
  };

  // La misma regla con que el API le pone lote a un renglón nuevo
  // (`nextLot`): que no tenga ya su renglón y que quepa un empaque completo.
  const presentation = presentations.find((one) => one.id === own.presentationId);
  const smallest =
    presentation !== undefined && !presentation.allowFractionalInput ? presentation.factor : null;
  const fits = (lotCode: string | null) => {
    const { quantity } = left(lotCode, others);
    return (
      quantity !== "0" &&
      (smallest === null || !isNegative(addQuantities(quantity, `-${smallest}`)))
    );
  };
  const lineWith = (lotCode: string | null) => {
    // En un borrador que ya lo repetía, lo dice el renglón de abajo: el primero
    // que tiene el lote es el que se queda con él.
    const current = lotCode === own.source;
    return (current ? above : others).find(
      (one) =>
        one.source === lotCode &&
        one.presentationId === own.presentationId &&
        // Elegir otro lote suelta la ubicación, que era del anterior.
        one.location === (current ? own.location : null),
    )?.lineNo;
  };
  const free = [...onHand.keys()].filter(fits);
  const recommended =
    free.find(
      (lotCode) =>
        !others.some((one) => one.presentationId === own.presentationId && one.source === lotCode),
    ) ?? free.find((lotCode) => lineWith(lotCode) === undefined);

  return {
    source: own.source === undefined ? (recommended ?? free[0]) : own.source,
    recommended,
    lineWith,
    leftFor: (lotCode) =>
      left(
        lotCode,
        own.chosen || lotCode !== own.source
          ? above.filter((one) => one.chosen || lotCode === null)
          : // Sin lote escrito, este renglón va después de todos los que lo tienen.
            [...others.filter((one) => one.chosen), ...above.filter((one) => !one.chosen)],
      ),
  };
}

const isNegative = (quantity: string) => quantity.startsWith("-");
