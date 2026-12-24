import { addQuantities } from "@sellpoint/shared";
import type { DocumentProduct, DocumentRow, ExitLotOption, LotPlanTake } from "./types";

/**
 * Lo que un renglón de SALIDA puede tomar de cada lote (Carlos, 2026-12-23).
 *
 * El API reparte primero los renglones con lote ELEGIDO, en el orden del
 * documento, y después los que van en el recomendado (`allocateFefo`). Por eso
 * lo que queda no es igual para los dos:
 *  · quien ELIGE un lote cuenta lo que ya eligieron los de ARRIBA, que es el
 *    número del aviso «El lote «ST1» tiene 100»;
 *  · el RECOMENDADO cede su lote a cualquiera que lo elija, vaya donde vaya, y
 *    a los recomendados de arriba.
 */
export interface LotLeft {
  /** En unidad base; nunca negativo, aunque los demás pidan de más. */
  quantity: string;
  /** Otro renglón ya tomó una parte: «quedan» y no «hay». */
  taken: boolean;
}

export interface ExitLotChoice {
  /** De dónde sale si nadie elige. `lot: null` es lo que no tiene lote. */
  recommended: ({ lot: ExitLotOption | null } & LotLeft) | null;
  /** Lo que queda de un lote para quien lo ELIGE en este renglón. */
  leftFor(lot: ExitLotOption): LotLeft;
}

/** Cantidades por código de lote; la llave `null` es lo que no tiene lote. */
type Taken = Map<string | null, string>;

const add = (taken: Taken, lotCode: string | null, quantity: string) =>
  taken.set(lotCode, addQuantities(taken.get(lotCode) ?? "0", quantity));

function left(onHand: string, ...takenByOthers: (string | undefined)[]): LotLeft {
  const taken = takenByOthers.reduce<string>((sum, one) => addQuantities(sum, one ?? "0"), "0");
  const rest = addQuantities(onHand, `-${taken}`);
  return { quantity: rest.startsWith("-") ? "0" : rest, taken: taken !== "0" };
}

/** Las opciones de cada renglón, por id. Solo los productos que llevan lote. */
export function exitLotChoices(
  rows: readonly DocumentRow[],
  products: readonly DocumentProduct[],
): Map<string, ExitLotChoice> {
  const choices = new Map<string, ExitLotChoice>();
  for (const product of products) {
    if (product.tracksLots === true) {
      const own = rows.filter((row) => row.productId === product.id);
      for (const [rowId, choice] of choicesOfProduct(own, product)) {
        choices.set(rowId, choice);
      }
    }
  }
  return choices;
}

function choicesOfProduct(rows: readonly DocumentRow[], product: DocumentProduct) {
  const lots = product.lots ?? [];
  const chosen: Taken = new Map();
  for (const row of rows) {
    if (row.lotCode !== null) {
      add(chosen, row.lotCode, row.quantityBase ?? "0");
    }
  }

  const choices: [string, ExitLotChoice][] = [];
  const chosenAbove: Taken = new Map();
  const recommendedAbove: Taken = new Map();
  for (const row of rows) {
    const chosenByOthers = new Map(chosen);
    if (row.lotCode !== null) {
      add(chosenByOthers, row.lotCode, `-${row.quantityBase ?? "0"}`);
    }
    const above = new Map(chosenAbove);

    choices.push([
      row.id,
      {
        recommended: recommend(row, product, (lotCode, onHand) =>
          left(onHand, chosenByOthers.get(lotCode), recommendedAbove.get(lotCode)),
        ),
        leftFor: (lot) => left(lot.quantity, above.get(lot.lotCode)),
      },
    ]);

    if (row.lotCode !== null) {
      add(chosenAbove, row.lotCode, row.quantityBase ?? "0");
    } else {
      for (const take of row.lotPlan ?? []) {
        add(recommendedAbove, take.lotCode, take.quantity);
      }
    }
  }
  return choices;

  function recommend(
    row: DocumentRow,
    { unlotted = "0" }: DocumentProduct,
    leftOf: (lotCode: string | null, onHand: string) => LotLeft,
  ): ExitLotChoice["recommended"] {
    const options = [
      ...(unlotted === "0" ? [] : [{ lot: null, ...leftOf(null, unlotted) }]),
      ...lots.map((lot) => ({ lot, ...leftOf(lot.lotCode, lot.quantity) })),
    ];
    // El reparto del servidor manda. Sin él —falta la cantidad, o el renglón
    // tiene un lote elegido— es lo primero de lo que quede algo.
    const first = row.lotPlan?.[0];
    const planned =
      first === undefined
        ? undefined
        : options.find((option) => (option.lot?.lotCode ?? null) === first.lotCode);
    return planned ?? options.find((option) => option.quantity !== "0") ?? options[0] ?? null;
  }
}

/** Las tomas del reparto por LOTE: el mismo lote en dos ubicaciones es uno solo. */
export function takesByLot(
  plan: readonly LotPlanTake[],
): { lotCode: string | null; quantity: string }[] {
  const taken: Taken = new Map();
  for (const take of plan) {
    add(taken, take.lotCode, take.quantity);
  }
  return [...taken].map(([lotCode, quantity]) => ({ lotCode, quantity }));
}
