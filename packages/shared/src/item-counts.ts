import type { PosLineKind } from "./pos-lines";
import { addQuantities } from "./quantity";
import { getUnit } from "./units";

/** Lo que el conteo necesita de un renglón, venga del ticket o del carrito. */
export interface ItemCountLine {
  kind: PosLineKind;
  /** La cantidad TAL COMO SE VENDIÓ: en la presentación elegida. */
  quantity: string;
  /** La unidad base del producto; `null` en servicios y conceptos. */
  baseUnit: string | null;
  /** ¿Se vendió en un empaque y no en la unidad base? Ver `isPackagePresentation`. */
  isPackage: boolean;
}

/** Filas, unidades y servicios de una venta o una cotización. */
export interface ItemCounts {
  /** Los renglones, de cualquier tipo. */
  lines: number;
  /** Lo que el cliente se lleva en la bolsa, contado como se vendió. */
  units: string;
  /** Servicios y conceptos, por su cantidad: no van en la bolsa. */
  services: string;
}

const ENTERO = /^\d+$/;

/**
 * ¿Es un empaque (caja, bolsa, costal)? Toda presentación que no es la BASE del
 * producto, la que nació con él.
 *
 * No basta con mirar el factor: «Bolsa 1 Kg» vale justo un kilo y es un empaque
 * con su propio código de barras. Mientras se miró, 5 bolsas contaban como una
 * sola cosa a granel (2026-12-23). El factor decide solo si falta la marca: un
 * carrito guardado en el navegador desde antes de que el API la mandara.
 */
export function isPackagePresentation(
  presentation: { factor: string; isBase?: boolean | undefined } | null | undefined,
): boolean {
  if (presentation == null) {
    return false;
  }
  return presentation.isBase === undefined
    ? addQuantities("0", presentation.factor) !== "1"
    : !presentation.isBase;
}

/**
 * Filas, unidades y servicios (Carlos, 2026-11-16). Lo imprime el ticket si el
 * negocio lo prende, y lo muestra el panel de cobro: la misma regla en los dos.
 *
 * Un cliente pidió el número de piezas, y la pregunta fue qué contar cuando la
 * venta mezcla piezas, cajas, kilos y servicios. Lo decidido:
 *
 * - Un producto que se vende por cosas enteras suma su cantidad TAL COMO SE
 *   VENDIÓ: «4 piezas» suma 4 y «2 Caja ×12» suma 2 —dos cajas en la bolsa,
 *   no 24 piezas sueltas—. Cuenta como cosas enteras si la cantidad es entera
 *   y la unidad base es de conteo, o si la presentación es un empaque («2 Bolsa
 *   10Kg», y también «5 Bolsa 1 Kg»).
 * - Lo de a granel suma 1 por renglón: 0.750 kg de jitomate es una bolsa.
 * - Servicios y conceptos (un flete, un anticipo, un estudio) van aparte.
 *
 * Las sumas van por `addQuantities` y no por `Number`, como en el carrito.
 */
export function countItems(lines: readonly ItemCountLine[]): ItemCounts {
  let units = "0";
  let services = "0";
  for (const line of lines) {
    if (line.kind !== "product") {
      services = addQuantities(services, line.quantity);
      continue;
    }
    units = addQuantities(units, sonCosasEnteras(line) ? line.quantity : "1");
  }
  return { lines: lines.length, units, services };
}

/** Un renglón de una compra, una orden, una recepción o un movimiento. */
export interface DocumentCountLine {
  /** Como se capturó, en su presentación; `null` si todavía no tiene. */
  quantity: string | null;
  baseUnit: string | null;
  /** Ver `isPackagePresentation`. */
  isPackage: boolean;
}

/** Los números al pie de un documento de mercancía. */
export interface DocumentCounts {
  lines: number;
  /** Piezas y empaques. `null` si todo va a granel: «Piezas: 0» no diría nada. */
  pieces: string | null;
  /** Lo de a granel, sumado por unidad base, en el orden en que aparece. */
  measures: { unit: string; quantity: string }[];
}

/**
 * Renglones, piezas y granel de un documento de mercancía (Carlos, 2026-12-23):
 * la factura del proveedor trae «Total de renglones» y «Total de piezas», y con
 * los mismos números aquí se coteja de un vistazo.
 *
 * Las piezas siguen la regla del ticket (`countItems`): una caja con 12 suma 1.
 * Hay dos diferencias:
 *
 * - Lo de a granel no suma 1 por renglón: va aparte, en su unidad. En el ticket
 *   0.750 kg es «una bolsa»; en una compra, 40 kg de queso como «1 pieza» no
 *   dice nada que se pueda cotejar.
 * - Un renglón sin cantidad no suma. En una venta no existe, pero en un borrador
 *   es lo que falta por capturar, y en un inventario físico, lo que no había.
 */
export function countDocumentLines(lines: readonly DocumentCountLine[]): DocumentCounts {
  const enPiezas: ItemCountLine[] = [];
  const aGranel = new Map<string, string>();
  for (const { quantity, baseUnit, isPackage } of lines) {
    if (quantity === null || addQuantities("0", quantity) === "0") {
      continue;
    }
    if (!isPackage && baseUnit !== null && seMide(baseUnit)) {
      aGranel.set(baseUnit, addQuantities(aGranel.get(baseUnit) ?? "0", quantity));
      continue;
    }
    enPiezas.push({ kind: "product", quantity, baseUnit, isPackage });
  }
  return {
    lines: lines.length,
    pieces: enPiezas.length === 0 && aGranel.size > 0 ? null : countItems(enPiezas).units,
    measures: [...aGranel].map(([unit, quantity]) => ({ unit, quantity })),
  };
}

/** ¿La unidad es de peso, volumen o longitud? Una desconocida no se sabe: no. */
function seMide(baseUnit: string): boolean {
  const category = getUnit(baseUnit)?.category;
  return category !== undefined && category !== "count";
}

function sonCosasEnteras(line: ItemCountLine): boolean {
  if (!ENTERO.test(addQuantities("0", line.quantity))) {
    return false;
  }
  const seCuenta = line.baseUnit !== null && getUnit(line.baseUnit)?.category === "count";
  return line.isPackage || seCuenta;
}
