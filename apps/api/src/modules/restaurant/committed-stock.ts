import { ConflictException, Logger, UnprocessableEntityException } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client";
import { expandComposition } from "../inventory/composition-expander";
import type { ResolvedLine } from "../inventory/line-resolver";
import { sellableStock } from "../pos/warehouse-availability";

type Tx = Prisma.TransactionClient;

const CERO = new Prisma.Decimal(0);
const UNO = new Prisma.Decimal(1);

const logger = new Logger("RestaurantCommittedStock");

/**
 * F9-RESTO-11 — lo COMPROMETIDO en cuentas abiertas.
 *
 * El inventario baja al cobrar, no al pedir (recomendación 1): la venta es
 * la única que escribe el kardex. Mientras una mesa no paga, sus platillos
 * siguen contando como existencias, así que este archivo lleva la cuenta de
 * lo pedido y aún no cobrado, por sucursal, y no deja pedir lo que ya no
 * alcanza. El inventario del núcleo no cambia.
 *
 * Qué compromete: un renglón de PRODUCTO de una cuenta ABIERTA de la
 * sucursal, ni anulado ni cobrado (su cuenta a pagar ya `loaded`: la venta ya
 * lo descontó). Lo que espera en una cuenta a pagar pendiente sí compromete.
 * Un servicio no tiene existencias.
 *
 * Los compuestos se explotan con `expandComposition`, la misma fórmula con
 * que la venta los descuenta (`cantidad × qty_componente × (1 + merma)`):
 * 80 órdenes de pollo asado comprometen 80 × 0.12 kg de pollo, no «80 pollos
 * asados». Lo que se compara es contra `sellableStock`, lo mismo que la caja
 * deja vender (sin vencidos).
 *
 * El costo no crece con el historial: primero se toman las cuentas ABIERTAS
 * de la sucursal por su índice parcial, y luego solo sus renglones por el de
 * `(order_id, line_no)`; las cuentas cerradas y canceladas no se leen.
 */

/** Un renglón que compromete existencias, en la unidad BASE del producto pedido. */
export interface RenglonComprometido {
  id: string;
  productId: string;
  isComposite: boolean;
  quantityBase: Prisma.Decimal;
}

/** Lo que una ronda (o una cantidad corregida) pide, en unidad base. */
export interface Pedido {
  productId: string;
  quantityBase: Prisma.Decimal;
}

interface FilaComprometida {
  id: string;
  product_id: string;
  is_composite: boolean;
  quantity_base: string;
}

/**
 * Las cuentas ABIERTAS de la sucursal: el índice parcial
 * `restaurant_orders_open_by_warehouse_idx`, sin tocar las cerradas ni las
 * canceladas. Exportada para que la prueba mida su plan de ejecución.
 */
export function openOrdersSql(tenantId: string, warehouseId: string): Prisma.Sql {
  return Prisma.sql`
    SELECT o.id
      FROM restaurant_orders o
     WHERE o.tenant_id = ${tenantId}::uuid
       AND o.warehouse_id = ${warehouseId}::uuid
       AND o.status = 'open'`;
}

/**
 * Los renglones que comprometen de ESAS cuentas, en el orden en que se
 * pidieron (el primero que pidió es el primero en alcanzar). `exceptLineIds`
 * deja fuera los que se están corrigiendo. Exportada para la prueba del plan.
 *
 * Va en dos consultas a propósito, y la segunda recibe los ids ya resueltos:
 * con la lista a la vista, Postgres busca solo esos renglones en el índice
 * `(order_id, line_no)`. Con un JOIN, o con la lista como subconsulta, el
 * planificador no sabe cuántas cuentas son, y con una tabla chica o sin
 * estadísticas prefería recorrer TODOS los renglones del negocio y filtrar
 * después: medido en la prueba, el historial entraba entero.
 */
export function committedLinesSql(
  orderIds: readonly string[],
  exceptLineIds: readonly string[] = [],
): Prisma.Sql {
  return Prisma.sql`
    SELECT l.id,
           l.product_id,
           p.is_composite,
           (l.quantity * COALESCE(pp.factor, 1))::text AS quantity_base
      FROM restaurant_order_lines l
      JOIN products p ON p.id = l.product_id
      LEFT JOIN product_presentations pp ON pp.id = l.presentation_id
      LEFT JOIN restaurant_checks c ON c.id = l.check_id
      LEFT JOIN quotes q ON q.id = c.quote_id
     WHERE l.order_id = ANY(${[...orderIds]}::uuid[])
       AND l.product_id IS NOT NULL
       AND l.voided_at IS NULL
       AND q.status IS DISTINCT FROM 'loaded'
       AND NOT (l.id = ANY(${[...exceptLineIds]}::uuid[]))
     ORDER BY l.created_at, l.order_id, l.line_no`;
}

export async function renglonesComprometidos(
  tx: Tx,
  tenantId: string,
  warehouseId: string,
  exceptLineIds: readonly string[] = [],
): Promise<RenglonComprometido[]> {
  const abiertas = await tx.$queryRaw<{ id: string }[]>(openOrdersSql(tenantId, warehouseId));
  if (abiertas.length === 0) return [];
  const filas = await tx.$queryRaw<FilaComprometida[]>(
    committedLinesSql(
      abiertas.map((a) => a.id),
      exceptLineIds,
    ),
  );
  return filas.map((f) => ({
    id: f.id,
    productId: f.product_id,
    isComposite: f.is_composite,
    quantityBase: new Prisma.Decimal(f.quantity_base),
  }));
}

/**
 * Rechaza lo que ya no alcanza: para cada componente de lo pedido, lo pedido
 * más lo comprometido no puede pasar de lo vendible en la sucursal. 422
 * `restaurant.not_enough_stock` con el nombre del componente que falta. El
 * llamador no lo llama si el negocio vende sin existencias (`allowNegative`,
 * la misma regla que la venta).
 */
export async function assertAlcanza(
  tx: Tx,
  tenantId: string,
  warehouseId: string,
  pedidos: readonly Pedido[],
  exceptLineIds: readonly string[] = [],
): Promise<void> {
  if (pedidos.length === 0) return;
  const comprometidos = await renglonesComprometidos(tx, tenantId, warehouseId, exceptLineIds);

  const compuesto = new Map(comprometidos.map((r) => [r.productId, r.isComposite]));
  const faltan = [...new Set(pedidos.map((p) => p.productId))].filter((id) => !compuesto.has(id));
  if (faltan.length > 0) {
    const filas = await tx.product.findMany({
      where: { tenantId, id: { in: faltan } },
      select: { id: true, isComposite: true },
    });
    for (const f of filas) compuesto.set(f.id, f.isComposite);
  }
  const recetas = await recetasPorUnidad(
    tx,
    tenantId,
    compuesto,
    new Set(pedidos.map((p) => p.productId)),
  );

  const pide = porComponente(pedidos, recetas);
  const yaComprometido = porComponente(comprometidos, recetas);
  const vendible = await sellableStock(tx, tenantId, warehouseId, [...pide.keys()]);

  for (const [componentId, cantidad] of pide) {
    const total = cantidad.plus(yaComprometido.get(componentId) ?? CERO);
    const hay = vendible.get(componentId)?.available ?? CERO;
    if (total.greaterThan(hay)) {
      const componente = await tx.product.findFirst({
        where: { id: componentId, tenantId },
        select: { name: true },
      });
      throw new UnprocessableEntityException({
        message: "restaurant.not_enough_stock",
        args: { name: componente?.name ?? "" },
        // El componente culpable como DATO, como el error de existencias de la caja.
        productId: componentId,
      });
    }
  }
}

/**
 * Los renglones de las cuentas abiertas de la sucursal que ya no alcanzarían
 * con lo que hay hoy: se reparte lo vendible en el orden en que se pidió, y
 * el que ya no cabe se marca (y no toma nada, así el siguiente que sí cabe
 * no aparece como faltante). Lo pinta `GET /restaurant/orders/:id`.
 */
export async function shortLineIds(
  tx: Tx,
  tenantId: string,
  warehouseId: string,
): Promise<Set<string>> {
  const comprometidos = await renglonesComprometidos(tx, tenantId, warehouseId);
  if (comprometidos.length === 0) return new Set();

  const recetas = await recetasPorUnidad(
    tx,
    tenantId,
    new Map(comprometidos.map((r) => [r.productId, r.isComposite])),
  );
  const componentes = new Set<string>();
  for (const receta of recetas.values()) {
    for (const componentId of receta.keys()) componentes.add(componentId);
  }
  const vendible = await sellableStock(tx, tenantId, warehouseId, [...componentes]);
  const restante = new Map([...componentes].map((id) => [id, vendible.get(id)?.available ?? CERO]));

  const cortos = new Set<string>();
  for (const renglon of comprometidos) {
    const necesita = [...(recetas.get(renglon.productId) ?? new Map<string, Prisma.Decimal>())].map(
      ([componentId, porUnidad]) => [componentId, porUnidad.times(renglon.quantityBase)] as const,
    );
    const alcanza = necesita.every(([componentId, cantidad]) =>
      cantidad.lessThanOrEqualTo(restante.get(componentId) ?? CERO),
    );
    if (!alcanza) {
      cortos.add(renglon.id);
      continue;
    }
    for (const [componentId, cantidad] of necesita) {
      restante.set(componentId, (restante.get(componentId) ?? CERO).minus(cantidad));
    }
  }
  return cortos;
}

/**
 * Lo que UNA unidad base de cada producto saca del almacén: un compuesto, sus
 * componentes (con la merma, explotados hasta el fondo por
 * `expandComposition`); uno simple, él mismo. Se pide una unidad por
 * producto, y no los renglones tal cual, porque el expansor junta los
 * renglones del mismo compuesto y aquí hace falta saber cuánto pide cada uno.
 *
 * R2 (2026-11-28) — un compuesto sin receta (se la quitaron con la cuenta
 * abierta) hace que el expansor responda 409
 * `inventory.composite_without_composition`. Ese error es de la ronda que lo
 * PIDE (`pedidos`): la venta lo rechazaría igual. Si el roto es uno ya
 * comprometido en otra cuenta, no frena a nadie: lo comprometido lo omite y lo
 * avisa en el log. El camino normal cuesta lo de siempre, una explosión; solo
 * con un dato roto se explota lo pedido aparte y lo comprometido uno por uno.
 */
async function recetasPorUnidad(
  tx: Tx,
  tenantId: string,
  productos: ReadonlyMap<string, boolean>,
  pedidos: ReadonlySet<string> = new Set(),
): Promise<Map<string, Map<string, Prisma.Decimal>>> {
  const recetas = new Map<string, Map<string, Prisma.Decimal>>();
  const compuestos: string[] = [];
  for (const [productId, esCompuesto] of productos) {
    if (esCompuesto) compuestos.push(productId);
    else recetas.set(productId, new Map([[productId, UNO]]));
  }
  if (compuestos.length === 0) return recetas;

  try {
    await explotar(tx, tenantId, compuestos, recetas);
  } catch (error) {
    if (!sinReceta(error)) throw error;
    const propios = compuestos.filter((id) => pedidos.has(id));
    if (propios.length > 0) {
      await explotar(tx, tenantId, propios, recetas);
    }
    for (const productId of compuestos.filter((id) => !pedidos.has(id))) {
      try {
        await explotar(tx, tenantId, [productId], recetas);
      } catch (otro) {
        if (!sinReceta(otro)) throw otro;
        logger.warn(
          `El compuesto ${productId} está en una cuenta abierta y no tiene receta: lo comprometido lo omite`,
        );
        recetas.set(productId, new Map());
      }
    }
  }
  return recetas;
}

/** ¿Es el 409 del expansor por un compuesto sin receta? */
function sinReceta(error: unknown): boolean {
  if (!(error instanceof ConflictException)) return false;
  const cuerpo = error.getResponse();
  return (
    typeof cuerpo === "object" &&
    cuerpo !== null &&
    (cuerpo as { message?: unknown }).message === "inventory.composite_without_composition"
  );
}

/** Explota una unidad de cada compuesto y suma lo que saca a su receta. */
async function explotar(
  tx: Tx,
  tenantId: string,
  compuestos: readonly string[],
  recetas: Map<string, Map<string, Prisma.Decimal>>,
): Promise<void> {
  const unidades: ResolvedLine[] = compuestos.map((productId, lineIndex) => ({
    lineIndex,
    productId,
    sku: "",
    presentationId: null,
    quantityBase: UNO,
    quantityInput: UNO,
    unitCost: null,
    expand: true,
  }));
  for (const linea of await expandComposition(tx, tenantId, unidades)) {
    const padre = linea.parentProductId ?? linea.productId;
    const receta = recetas.get(padre) ?? new Map<string, Prisma.Decimal>();
    receta.set(linea.productId, (receta.get(linea.productId) ?? CERO).plus(linea.quantityBase));
    recetas.set(padre, receta);
  }
}

/** Cuánto de cada componente piden unos renglones, según sus recetas por unidad. */
function porComponente(
  renglones: readonly Pedido[],
  recetas: ReadonlyMap<string, ReadonlyMap<string, Prisma.Decimal>>,
): Map<string, Prisma.Decimal> {
  const suma = new Map<string, Prisma.Decimal>();
  for (const renglon of renglones) {
    for (const [componentId, porUnidad] of recetas.get(renglon.productId) ?? []) {
      suma.set(
        componentId,
        (suma.get(componentId) ?? CERO).plus(porUnidad.times(renglon.quantityBase)),
      );
    }
  }
  return suma;
}
