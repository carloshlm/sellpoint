import { BadRequestException, ConflictException } from "@nestjs/common";
import { getUnit, type Locale, SUPPORTED_LOCALES, unitName } from "@sellpoint/shared";
import type { Prisma } from "../../generated/prisma/client";

/**
 * La unidad base de un producto y la presentación que nace con ella. Lo usan
 * el formulario (`products.service.ts`) y la importación de Excel
 * (`import.service.ts`): una sola regla para los dos caminos que escriben
 * `products.base_unit`.
 */

/**
 * Nombre de la presentación base que se crea con cada producto. Es la que
 * lleva el precio y el costo que el usuario carga en el form del catálogo
 * (decisión de Carlos, 2026-08-16): el precio vive en `product_presentations`,
 * una sola fuente de verdad, pero se edita desde la misma pantalla.
 *
 * Se llama como la UNIDAD BASE, no "Unidad" a secas (corrección de Carlos,
 * 2026-08-17): un producto en gramos mostraba una presentación llamada
 * "Unidad" que en realidad valía 1 gramo, y eso confunde justo donde no
 * conviene. Va en el idioma de quien crea el producto porque es un dato del
 * tenant —editable, como cualquier otro nombre de presentación—, no una
 * etiqueta que se traduzca al vuelo.
 */
export function basePresentationName(baseUnit: string, locale: Locale): string {
  return unitName(baseUnit, locale);
}

/**
 * `count` (cosas que se cuentan de a una) no admite decimales; el resto sí.
 * El Admin puede sobrescribirlo por presentación (F2-PRESENT).
 */
export function derivesFractionalInput(baseUnit: string): boolean {
  return getUnit(baseUnit)?.category !== "count";
}

export type BaseUnitLockMessage =
  | "products.base_unit_locked_by_movements"
  | "products.base_unit_locked_by_stock"
  | "products.base_unit_locked_by_composition";

/**
 * Por qué NO se puede cambiar la unidad base de cada producto, o nada si se
 * puede. Cambiarla es ambiguo si ya hay existencias (¿los 500 que hay eran
 * gramos o kilos?) o si el producto es componente de otro (su composición
 * está expresada en la unidad vieja) — ARQUITECTURA § 3.5, validación #2.
 *
 * Con historia la unidad queda fija AUNQUE el saldo esté en cero: los
 * movimientos se escribieron EN esa unidad, y reinterpretarlos cambiaría
 * números ya registrados sin tocar una fila. Por eso el historial se reporta
 * primero, después el saldo y al final la composición.
 *
 * Va por lote de productos (F10-BULK-15): la importación revisa todas sus
 * filas con tres consultas, no con tres por fila.
 */
export async function baseUnitLocks(
  tx: Prisma.TransactionClient,
  productIds: readonly string[],
): Promise<Map<string, BaseUnitLockMessage>> {
  const ids = [...new Set(productIds)];
  if (ids.length === 0) {
    return new Map();
  }

  const [conMovimientos, conSaldo, comoComponente] = await Promise.all([
    tx.stockMovement.groupBy({ by: ["productId"], where: { productId: { in: ids } } }),
    tx.stockByWarehouse.groupBy({
      by: ["productId"],
      where: { productId: { in: ids }, quantity: { gt: 0 } },
    }),
    tx.productComposition.groupBy({
      by: ["componentProductId"],
      where: { componentProductId: { in: ids } },
    }),
  ]);

  const movimientos = new Set(conMovimientos.map((row) => row.productId));
  const saldo = new Set(conSaldo.map((row) => row.productId));
  const componente = new Set(comoComponente.map((row) => row.componentProductId));

  const candados = new Map<string, BaseUnitLockMessage>();
  for (const id of ids) {
    if (movimientos.has(id)) {
      candados.set(id, "products.base_unit_locked_by_movements");
    } else if (saldo.has(id)) {
      candados.set(id, "products.base_unit_locked_by_stock");
    } else if (componente.has(id)) {
      candados.set(id, "products.base_unit_locked_by_composition");
    }
  }
  return candados;
}

/**
 * Una unidad que no está en el catálogo de unidades. La FK de la DB también lo
 * rechazaría, pero con un error de constraint ilegible; acá se sabe qué unidad
 * pidió el cliente. Lo usan el alta, la edición y la corrección de la unidad.
 */
export function assertKnownUnit(code: string): void {
  if (!getUnit(code)) {
    throw new BadRequestException({ message: "products.unknown_unit" });
  }
}

/** Lo que la pantalla enseña antes de confirmar una corrección (F10-UNITFIX). */
export interface BaseUnitCorrectionPreview {
  from: string;
  to: string;
  /** Cuántos movimientos de inventario se van a leer en la unidad nueva. */
  movements: number;
  /** La existencia de todas las sucursales juntas, que se lee igual. */
  stock: string;
}

/**
 * F10-UNITFIX — corregir la unidad base cuando se eligió mal al dar de alta el
 * producto (Carlos, 2026-12-21: una farmacia dio de alta unos óvulos en Litro
 * y siempre registró cajas). NO es un cambio de unidad: ninguna cantidad se
 * convierte. Los movimientos guardan solo el número, así que corregir la
 * etiqueta cambia cómo se lee el historial, no lo que dice. Por eso tiene sus
 * propias reglas, distintas de `baseUnitLocks`:
 *
 * - El historial y las existencias NO la bloquean: son justo el caso.
 * - Ser componente de otro producto SÍ: la composición está escrita en la
 *   unidad vieja y la corrección no la toca.
 * - Hacia una unidad sin decimales (Pieza), cualquier decimal registrado la
 *   bloquea —en un movimiento, en una existencia o en la equivalencia de una
 *   presentación—: un 0.5 dice que de verdad se medía, y relabelarlo daría
 *   «media pieza».
 */
export async function assertBaseUnitCorrectable(
  tx: Prisma.TransactionClient,
  productId: string,
  change: { from: string; to: string },
): Promise<void> {
  assertKnownUnit(change.to);
  if (change.to === change.from) {
    throw new BadRequestException({ message: "products.base_unit_correction_same_unit" });
  }

  const comoComponente = await tx.productComposition.count({
    where: { componentProductId: productId },
  });
  if (comoComponente > 0) {
    throw new ConflictException({ message: "products.base_unit_locked_by_composition" });
  }

  if (!derivesFractionalInput(change.to) && (await hasFractionalQuantities(tx, productId))) {
    throw new ConflictException({ message: "products.base_unit_correction_has_fractions" });
  }
}

/**
 * Si alguna cantidad del producto lleva decimales. Una consulta con tres
 * `EXISTS`, no traer los movimientos: un producto de mucha venta tiene miles.
 */
async function hasFractionalQuantities(
  tx: Prisma.TransactionClient,
  productId: string,
): Promise<boolean> {
  const [fila] = await tx.$queryRaw<{ hay: boolean }[]>`
    SELECT
      EXISTS (
        SELECT 1 FROM stock_movements
        WHERE product_id = ${productId}::uuid AND quantity <> trunc(quantity)
      )
      OR EXISTS (
        SELECT 1 FROM stock_by_warehouse
        WHERE product_id = ${productId}::uuid AND quantity <> trunc(quantity)
      )
      OR EXISTS (
        SELECT 1 FROM product_presentations
        WHERE product_id = ${productId}::uuid AND factor <> trunc(factor)
      ) AS hay`;
  return fila?.hay === true;
}

/**
 * La vista previa de la corrección: las mismas reglas que la corrección y los
 * números del producto, para que la pantalla diga «tus 7 movimientos y tu
 * existencia de 3 se van a leer como piezas» antes de confirmar.
 */
export async function previewBaseUnitCorrection(
  tx: Prisma.TransactionClient,
  productId: string,
  change: { from: string; to: string },
): Promise<BaseUnitCorrectionPreview> {
  await assertBaseUnitCorrectable(tx, productId, change);
  const [movements, existencia] = await Promise.all([
    tx.stockMovement.count({ where: { productId } }),
    tx.stockByWarehouse.aggregate({ where: { productId }, _sum: { quantity: true } }),
  ]);
  return {
    from: change.from,
    to: change.to,
    movements,
    stock: existencia._sum.quantity?.toString() ?? "0",
  };
}

/**
 * El candado de UN producto: la misma regla y el mismo orden que
 * `baseUnitLocks` (historial, saldo, composición), con `findFirst` en vez de
 * agrupar. Agrupar recorre TODOS los movimientos del producto: con 40 000, el
 * detalle tardaba el doble (verificación de F10-UNITFIX), y el detalle lo
 * piden también las compras por cada renglón. `baseUnitLocks` sigue siendo
 * el camino por lote de la importación.
 */
export async function baseUnitLockOf(
  tx: Prisma.TransactionClient,
  productId: string,
): Promise<BaseUnitLockMessage | null> {
  const [movimiento, saldo, componente] = await Promise.all([
    tx.stockMovement.findFirst({ where: { productId }, select: { id: true } }),
    tx.stockByWarehouse.findFirst({
      where: { productId, quantity: { gt: 0 } },
      select: { productId: true },
    }),
    tx.productComposition.findFirst({
      where: { componentProductId: productId },
      select: { id: true },
    }),
  ]);
  if (movimiento) {
    return "products.base_unit_locked_by_movements";
  }
  if (saldo) {
    return "products.base_unit_locked_by_stock";
  }
  if (componente) {
    return "products.base_unit_locked_by_composition";
  }
  return null;
}

/** El 409 del formulario: la misma regla que `baseUnitLocks`, para un producto. */
export async function assertBaseUnitChangeable(
  tx: Prisma.TransactionClient,
  productId: string,
): Promise<void> {
  const candado = await baseUnitLockOf(tx, productId);
  if (candado !== null) {
    throw new ConflictException({ message: candado });
  }
}

/**
 * Qué presentación es la BASE de un producto: la de factor 1 que nació con él,
 * la más antigua por `createdAt` y luego por `id` (el `id` desempata las que
 * se crearon en la misma transacción, como en la importación masiva). No
 * tiene por qué ser la predeterminada de venta: esa marca se puede pasar a un
 * empaque. Es UN criterio, y lo usan `followBaseUnitChange` y
 * `basePresentationIds`.
 */
const BASE_PRESENTATION_ORDER: Prisma.ProductPresentationOrderByWithRelationInput[] = [
  { createdAt: "asc" },
  { id: "asc" },
];

/**
 * Las presentaciones base de varios productos, en UNA consulta (no una por
 * producto). Lo usan las pantallas que ofrecen el botón de unidad («kg | g»):
 * la caja, las entradas, salidas y traspasos, y las compras, por el campo
 * `isBase` de cada presentación.
 *
 * Por qué no basta con «factor 1» (Carlos, 2026-11-25): el negocio crea
 * «Bolsa 1 Kg» con factor 1 y su propio código de barras. Si el botón saliera
 * ahí, con «g» recordado, escanear la bolsa y teclear «2» guardaría 2 g en vez
 * de 2 bolsas.
 *
 * Mira también las desactivadas: si la base se apaga, la marca no salta a otra
 * presentación de factor 1. Un producto sin presentación de factor 1 no
 * aporta nada al conjunto.
 */
export async function basePresentationIds(
  tx: Prisma.TransactionClient,
  productIds: readonly string[],
): Promise<Set<string>> {
  const ids = [...new Set(productIds)];
  if (ids.length === 0) {
    return new Set();
  }

  const candidatas = await tx.productPresentation.findMany({
    where: { productId: { in: ids }, factor: 1 },
    orderBy: BASE_PRESENTATION_ORDER,
    select: { id: true, productId: true },
  });

  // Vienen de la más antigua a la más nueva: la primera de cada producto gana.
  const basePorProducto = new Map<string, string>();
  for (const candidata of candidatas) {
    if (!basePorProducto.has(candidata.productId)) {
      basePorProducto.set(candidata.productId, candidata.id);
    }
  }
  return new Set(basePorProducto.values());
}

/**
 * ¿El renglón va en un empaque? `bases` es lo que devolvió
 * `basePresentationIds`. Sin presentación, va en la unidad base. Lo usan los
 * papeles para contar piezas (`countItems` y `countDocumentLines`).
 */
export function isPackageLine(bases: ReadonlySet<string>, presentationId: string | null): boolean {
  return presentationId !== null && !bases.has(presentationId);
}

/**
 * F10-BULK-14 — cuando la unidad base SÍ cambia (sin historial), la
 * presentación base la acompaña. Antes conservaba el nombre y el «Solo
 * enteros» de la unidad anterior: un producto pasado de pieza a kilogramo
 * seguía llamando «Pieza» a su kilo y rechazaba 0.250.
 *
 * La presentación base sale de `BASE_PRESENTATION_ORDER`: la de factor 1 que
 * nació con el producto, la misma que marca `basePresentationIds`.
 *
 * - El nombre cambia SOLO si todavía es el nombre por omisión de la unidad
 *   anterior, en cualquiera de los idiomas: uno que el negocio escribió no se
 *   pisa. El nombre nuevo va en el idioma de quien hace el cambio, igual que
 *   al crear el producto. Si otra presentación del producto ya se llama así,
 *   el nombre se queda: dos presentaciones no pueden llamarse igual.
 * - `allowFractionalInput` se recalcula siempre con `derivesFractionalInput`.
 */
export async function followBaseUnitChange(
  tx: Prisma.TransactionClient,
  productId: string,
  change: { from: string; to: string; locale: Locale },
): Promise<void> {
  const base = await tx.productPresentation.findFirst({
    where: { productId, factor: 1 },
    orderBy: BASE_PRESENTATION_ORDER,
    select: { id: true, name: true },
  });
  if (!base) {
    return;
  }

  const nombresPorOmision = SUPPORTED_LOCALES.map((locale) =>
    basePresentationName(change.from, locale),
  );
  const nombreNuevo = basePresentationName(change.to, change.locale);
  const renombrar =
    nombresPorOmision.includes(base.name) &&
    base.name !== nombreNuevo &&
    (await tx.productPresentation.count({
      where: { productId, name: nombreNuevo, NOT: { id: base.id } },
    })) === 0;

  await tx.productPresentation.update({
    where: { id: base.id },
    data: {
      allowFractionalInput: derivesFractionalInput(change.to),
      ...(renombrar ? { name: nombreNuevo } : {}),
    },
  });
}
