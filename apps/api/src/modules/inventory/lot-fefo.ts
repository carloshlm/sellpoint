import { UnprocessableEntityException } from "@nestjs/common";
import { type MovementReason, rejectsExpiredLots } from "@sellpoint/shared";
import { hoyDeCaducidad } from "../../common/business-today";
import { Prisma } from "../../generated/prisma/client";
import type { ExpandedLine } from "./composition-expander";
import { loadUnlottedRemainder } from "./count-buckets";

/**
 * F3-CORE-08 — FEFO: *First Expired, First Out*.
 *
 * Nace de un pedido concreto de Carlos sobre un Excel real de cliente: el
 * producto con lotes st30 / st10 / st60 y el requisito **"al vender, tiene que
 * restar del que vence el 01/07"**. Lo que se despacha primero es lo que se
 * echa a perder primero, no lo que llegó primero.
 *
 * ── Por qué vive en el LEDGER y no en el POS ────────────────────────────
 *
 * Si esto estuviera en la pantalla de venta, una salida por merma o un
 * traspaso elegirían el lote de otra manera —o se lo pedirían al usuario— y el
 * inventario dejaría de tener una sola regla. Acá, **el POS de F4 lo hereda
 * sin escribir una línea** y sin preguntarle nada al cajero.
 *
 * ── El orden, y por qué los sin fecha van al final ──────────────────────
 *
 * `expires_at ASC NULLS LAST`, desempate por `lot_code` y `location`. Un lote
 * sin caducidad no es "el más urgente" sino lo contrario: no corre riesgo de
 * vencerse, así que sale cuando ya no queda nada que sí lo corra. El desempate
 * por código existe para que dos corridas con los mismos datos den el mismo
 * resultado — un reparto no determinista sería imposible de auditar.
 *
 * Se ejecuta DENTRO de la transacción del ledger y las filas elegidas entran
 * al mismo `FOR UPDATE` que el resto: si dos salidas compiten por el mismo
 * lote, el lock las ordena y la segunda relee el saldo ya descontado.
 *
 * ── Lo sin lote sale PRIMERO ────────────────────────────────────────────
 *
 * «que salga Lo sin lote primero» (Carlos, 2026-10-31). Un producto que
 * controla lotes puede tener saldo SIN lote: lo que había antes de prender el
 * control, o lo que entró sin capturarlo. Ese saldo no tiene fila propia; es
 * `stock_by_warehouse − Σ stock_lots`. FEFO lo ignoraba y rechazaba la venta
 * con el anaquel lleno. Ahora se toma antes que cualquier lote, como una
 * línea sin `lotId` (el ledger solo mueve el total, que es justo lo que baja
 * el residuo), y después siguen los lotes en su orden de siempre.
 *
 * ── El lote que ELIGE la persona ────────────────────────────────────────
 *
 * «que sí te recomiende el próximo a vencer pero que puedas elegir el lote que
 * pondrás en la salida» (Carlos, 2026-12-23). Una línea con `lotId` también
 * pasa por este reparto, por dos razones: el saldo de un lote vive por
 * UBICACIÓN y quien elige el lote no tiene por qué saber en cuál está, y lo
 * que esa línea aparta no lo puede tomar otra que va en automático. Por eso
 * las elegidas se reparten primero, aunque en el documento vayan después.
 *
 * ── «Un renglón, un lote» ───────────────────────────────────────────────
 *
 * En una salida de documento cada renglón sale de UN lote, y si no alcanza se
 * rechaza (Carlos, 2026-12-23): lo que se ve es exactamente lo que sale, y lo
 * que falta va en otro renglón. Es `singleLot`, y no aplica a la caja, donde
 * nadie elige lote, ni a los componentes de un compuesto, que no tienen
 * renglón propio donde elegirlo.
 */
/** Un lote candidato con su saldo, ya ordenado FEFO. */
interface LotCandidate {
  product_id: string;
  lot_id: string;
  lot_code: string;
  expires_at: Date | null;
  location: string;
  quantity: string;
}

/** Una línea por repartir. */
export interface FefoLineRequest {
  lineIndex: number;
  productId: string;
  quantityBase: Prisma.Decimal;
  /** El lote que eligió la persona. Sin él, decide FEFO. */
  lotId?: string;
  /** Solo con `lotId`: la ubicación de donde sale. Vacía es «de cualquiera». */
  location?: string;
  /**
   * La línea sale de UN solo lado —lo sin lote o un lote—: el primero en el que
   * quede algo. Lo que no quepa ahí es faltante, aunque el siguiente lote lo tenga.
   */
  singleLot?: boolean;
}

/** Lo que una línea toma de UN lote concreto. */
export interface FefoTake {
  lotId: string;
  lotCode: string;
  expiresAt: Date | null;
  location: string;
  quantity: Prisma.Decimal;
}

/** El reparto de una línea: de dónde sale, y cuánto faltó si no alcanzó. */
export interface FefoLinePlan {
  lineIndex: number;
  /**
   * Lo que sale del saldo SIN lote, ANTES que cualquier lote (Carlos,
   * 2026-10-31). `0` si el producto no tiene residuo positivo.
   */
  unlotted: Prisma.Decimal;
  /** Lo que sale de cada lote, en orden FEFO, después de lo sin lote. */
  takes: FefoTake[];
  /** `0` si el reparto se completó. */
  shortfall: Prisma.Decimal;
  /**
   * Cuánto había, pero VENCIDO, y por eso no se tomó.
   *
   * Sin este dato el faltante mentiría: diría "disponible 0" mientras el
   * anaquel tiene doce cajas a la vista. Quien lee eso concluye que el sistema
   * está roto. Con el dato, el mensaje puede decir la verdad —hay stock, está
   * vencido— y hacia dónde ir.
   */
  expiredSkipped: Prisma.Decimal;
}

/**
 * Los lotes con saldo de esos productos, en orden FEFO.
 *
 * `expires_at ASC NULLS LAST`, desempate por `lot_code` y `location`. Un lote
 * sin caducidad no es "el más urgente" sino lo contrario: no corre riesgo de
 * vencerse, así que sale cuando ya no queda nada que sí lo corra. El desempate
 * por código existe para que dos corridas con los mismos datos den el mismo
 * resultado — un reparto no determinista sería imposible de auditar.
 */
async function fetchCandidates(
  tx: Prisma.TransactionClient,
  tenantId: string,
  warehouseId: string,
  productIds: string[],
): Promise<Map<string, LotCandidate[]>> {
  const rows = await tx.$queryRaw<LotCandidate[]>`
    SELECT pl.product_id, sl.lot_id, pl.lot_code, pl.expires_at, sl.location,
           sl.quantity::text AS quantity
      FROM stock_lots sl
      JOIN product_lots pl ON pl.id = sl.lot_id
     WHERE sl.tenant_id = ${tenantId}::uuid
       AND sl.warehouse_id = ${warehouseId}::uuid
       AND pl.product_id = ANY(${productIds}::uuid[])
       AND sl.quantity > 0
     ORDER BY pl.expires_at ASC NULLS LAST, pl.lot_code ASC, sl.location ASC`;

  const porProducto = new Map<string, LotCandidate[]>();
  for (const row of rows) {
    const actual = porProducto.get(row.product_id) ?? [];
    actual.push(row);
    porProducto.set(row.product_id, actual);
  }
  return porProducto;
}

/**
 * **El reparto, y NADA más.** Función pura: no consulta, no tira excepciones,
 * no escribe. Devuelve de qué lote sale cada línea y cuánto faltó.
 *
 * Existe separada porque la usan DOS caminos con exigencias opuestas: el
 * `confirm`, que ante un faltante tiene que abortar el movimiento entero, y la
 * VISTA PREVIA, que tiene que juntar los problemas de todas las líneas sin
 * cortar en la primera. Si cada uno tuviera su propio reparto, lo que el
 * usuario ve antes de confirmar y lo que se asienta podrían diferir — que es
 * exactamente lo que la previa vino a evitar (mismo criterio que `resolveLines`
 * con su modo `preview`).
 */
export function allocateFefo(
  candidatesByProduct: Map<string, LotCandidate[]>,
  lines: readonly FefoLineRequest[],
  options: {
    /**
     * El «hoy» del negocio (`hoyDeCaducidad`). La comparación con `<` y no con
     * `<=` es deliberada: **el día que vence, el lote todavía sirve**. Un
     * producto que caduca hoy se puede vender hoy; recién mañana está vencido.
     * Mismo criterio que la pestaña de existencias.
     */
    today: Date;
    excludeExpired?: boolean;
    /** El residuo sin lote por producto (`loadUnlottedRemainder`); puede ser negativo. */
    unlottedByProduct?: ReadonlyMap<string, Prisma.Decimal>;
  },
): FefoLinePlan[] {
  // Lo ya comprometido por líneas anteriores del MISMO movimiento: dos líneas
  // del mismo producto no pueden repartirse el mismo saldo dos veces. Vale
  // para cada lote y también para el residuo sin lote de cada producto.
  const comprometido = new Map<string, Prisma.Decimal>();
  const residuoComprometido = new Map<string, Prisma.Decimal>();
  // En el orden de `lines`, aunque se repartan en otro: las que traen lote
  // elegido van primero, para que una automática no tome lo que ya apartaron.
  const planes = new Array<FefoLinePlan>(lines.length);
  const hoy = options.today;
  const posiciones = lines.map((_, position) => position);
  const turno = [
    ...posiciones.filter((position) => lines[position]?.lotId !== undefined),
    ...posiciones.filter((position) => lines[position]?.lotId === undefined),
  ];

  for (const position of turno) {
    const line = lines[position] as FefoLineRequest;
    const elegido = line.lotId !== undefined;
    // `todos` vs `candidatos` NO es una sutileza de estilo: el `shortfall` de
    // abajo distingue "este producto no lleva lotes" de "sí lleva, pero todos
    // están vencidos" mirando `todos`. Si el filtro se aplicara antes, un
    // producto con TODO su stock caducado se vería igual que uno sin lotes y
    // FEFO no reportaría faltante — la venta pasaría sin lote asignado.
    const todos = candidatesByProduct.get(line.productId) ?? [];
    // Un lote ELEGIDO no se filtra por vencido: si el motivo no lo admite,
    // `resolveLines` ya rechazó la línea nombrando el lote y su fecha.
    const candidatos = elegido
      ? todos.filter(
          (c) => c.lot_id === line.lotId && (!line.location || c.location === line.location),
        )
      : options.excludeExpired === true
        ? todos.filter((c) => c.expires_at === null || c.expires_at >= hoy)
        : todos;

    // Lo que había pero estaba vencido. Solo cuenta lo que aún no comprometió
    // otra línea del mismo movimiento.
    let vencidoOmitido = new Prisma.Decimal(0);
    if (options.excludeExpired === true) {
      for (const c of todos) {
        if (c.expires_at !== null && c.expires_at < hoy) {
          vencidoOmitido = vencidoOmitido.plus(new Prisma.Decimal(c.quantity));
        }
      }
    }

    const takes: FefoTake[] = [];
    let restante = line.quantityBase;
    let sinLote = new Prisma.Decimal(0);

    // ── Lo sin lote, primero (Carlos, 2026-10-31) ────────────────────────
    //
    // Solo si el producto tiene lotes con saldo: sin ellos no es asunto de
    // FEFO y la línea pasa entera, como siempre. Y solo el residuo POSITIVO:
    // si los lotes suman más que el producto, no hay nada sin lote que tomar.
    // Quien eligió un lote pidió ESE lote: no se le da lo que no tiene.
    if (todos.length > 0 && !elegido) {
      const residuo = options.unlottedByProduct?.get(line.productId) ?? new Prisma.Decimal(0);
      const usado = residuoComprometido.get(line.productId) ?? new Prisma.Decimal(0);
      const libre = Prisma.Decimal.max(residuo, 0).minus(usado);
      if (libre.greaterThan(0) && restante.greaterThan(0)) {
        sinLote = Prisma.Decimal.min(libre, restante);
        residuoComprometido.set(line.productId, usado.plus(sinLote));
        restante = restante.minus(sinLote);
      }
    }

    for (const candidato of candidatos) {
      if (restante.lessThanOrEqualTo(0)) {
        break;
      }
      // El mismo lote en otra ubicación sí: sigue siendo un solo lote.
      const yaTieneDeDonde =
        sinLote.greaterThan(0) || (takes[0] !== undefined && takes[0].lotId !== candidato.lot_id);
      if (line.singleLot === true && yaTieneDeDonde) {
        break;
      }
      const key = `${candidato.lot_id}|${candidato.location}`;
      const usado = comprometido.get(key) ?? new Prisma.Decimal(0);
      const libre = new Prisma.Decimal(candidato.quantity).minus(usado);
      if (libre.lessThanOrEqualTo(0)) {
        continue;
      }

      const toma = Prisma.Decimal.min(libre, restante);
      comprometido.set(key, usado.plus(toma));
      restante = restante.minus(toma);

      takes.push({
        lotId: candidato.lot_id,
        lotCode: candidato.lot_code,
        expiresAt: candidato.expires_at,
        location: candidato.location,
        quantity: toma,
      });
    }

    planes[position] = {
      lineIndex: line.lineIndex,
      unlotted: sinLote,
      takes,
      // Un producto SIN lotes no es un faltante: simplemente no es asunto de
      // FEFO. Si controla lotes y no hay saldo, lo rechaza el ledger al validar.
      // Se mira `todos` y no `candidatos` justamente para que "sí lleva lotes,
      // pero están todos vencidos" SÍ cuente como faltante. Con un lote
      // elegido lo que no cubre ese lote siempre es faltante.
      shortfall: todos.length === 0 && !elegido ? new Prisma.Decimal(0) : restante,
      expiredSkipped: vencidoOmitido,
    };
  }

  return planes;
}

/**
 * El reparto FEFO en modo PREVIA: qué lotes se usarían, sin escribir ni tirar.
 *
 * Es lo que la pantalla del documento muestra por línea ("saldrá 1 del lote
 * st10, vence 01/07/2026") para que quien confirma vea de dónde va a salir la
 * mercancía ANTES de que salga.
 */
/**
 * «Que salga lo sin lote primero» (Carlos, 2026-10-31) vale para vender y dar
 * salida, pero NO para dar de baja lo caducado: eso es sacar LOTES vencidos, y
 * lo sin lote no tiene caducidad. Con el residuo primero, una baja por
 * Caducado sin lote elegido se llevaba lo sin lote y dejaba el lote vencido.
 */
function residuoPrimero(
  reasonCode: MovementReason | null | undefined,
  residuos: Map<string, Prisma.Decimal>,
): Map<string, Prisma.Decimal> {
  return reasonCode === "expired" ? new Map() : residuos;
}

export async function planLotsFefo(
  tx: Prisma.TransactionClient,
  tenantId: string,
  warehouseId: string,
  lines: readonly FefoLineRequest[],
  reasonCode?: MovementReason | null,
): Promise<FefoLinePlan[]> {
  if (lines.length === 0) {
    return [];
  }
  const productIds = [...new Set(lines.map((l) => l.productId))];
  // La previa solo mira: sin candado. El confirm relee BLOQUEADO.
  const residuos = await loadUnlottedRemainder(tx, tenantId, warehouseId, productIds, false);
  const candidatos = await fetchCandidates(tx, tenantId, warehouseId, productIds);
  return allocateFefo(candidatos, lines, {
    today: await hoyDeCaducidad(tx, tenantId),
    excludeExpired: rejectsExpiredLots(reasonCode),
    unlottedByProduct: residuoPrimero(reasonCode, residuos),
  });
}

/**
 * Lo que hay SIN lote y saldría antes que cualquier lote, por producto. Solo
 * los que tienen: la pantalla lo recomienda aunque el renglón todavía no diga
 * cuánto, que es cuando aún no hay reparto.
 */
export async function unlottedThatGoesFirst(
  tx: Prisma.TransactionClient,
  tenantId: string,
  warehouseId: string,
  productIds: readonly string[],
  reasonCode?: MovementReason | null,
): Promise<Map<string, string>> {
  const residuos = await loadUnlottedRemainder(tx, tenantId, warehouseId, productIds, false);
  return new Map(
    [...residuoPrimero(reasonCode, residuos)]
      .filter(([, cantidad]) => cantidad.greaterThan(0))
      .map(([productId, cantidad]) => [productId, cantidad.toString()]),
  );
}

/**
 * De dónde sale una línea `singleLot` que no eligió lote: `null` es lo sin
 * lote. `undefined` si no quedaba nada de dónde tomar.
 */
export function sourceOfPlan(plan: FefoLinePlan): string | null | undefined {
  return plan.unlotted.greaterThan(0) ? null : plan.takes[0]?.lotCode;
}

/** Un lote que se puede elegir en una salida. */
export interface ExitLotOption {
  lotCode: string;
  expiresAt: Date | null;
  /** Lo que hay en ese almacén, sumadas sus ubicaciones, en unidad base. */
  quantity: string;
  expired: boolean;
}

/**
 * Los lotes con saldo que una salida puede elegir, por producto, en el mismo
 * orden en que FEFO los tomaría: el primero es el recomendado.
 *
 * Los vencidos también van, marcados: una merma, un traspaso o una baja por
 * caducado sí los pueden sacar (`rejectsExpiredLots` solo detiene la venta).
 */
export async function listExitLots(
  tx: Prisma.TransactionClient,
  tenantId: string,
  warehouseId: string,
  productIds: string[],
): Promise<Map<string, ExitLotOption[]>> {
  const opciones = new Map<string, ExitLotOption[]>();
  if (productIds.length === 0) {
    return opciones;
  }
  const hoy = await hoyDeCaducidad(tx, tenantId);
  const candidatos = await fetchCandidates(tx, tenantId, warehouseId, productIds);
  for (const [productId, cubetas] of candidatos) {
    const porLote = new Map<string, ExitLotOption>();
    for (const cubeta of cubetas) {
      const previo = porLote.get(cubeta.lot_id);
      porLote.set(cubeta.lot_id, {
        lotCode: cubeta.lot_code,
        expiresAt: cubeta.expires_at,
        quantity: new Prisma.Decimal(cubeta.quantity).plus(previo?.quantity ?? 0).toString(),
        expired: cubeta.expires_at !== null && cubeta.expires_at < hoy,
      });
    }
    opciones.set(productId, [...porLote.values()]);
  }
  return opciones;
}

export async function resolveLotsFefo(
  tx: Prisma.TransactionClient,
  tenantId: string,
  warehouseId: string,
  lines: ExpandedLine[],
  reasonCode?: MovementReason | null,
  // F7-POS-01: con `allowNegative` un faltante NO lanza — el shortfall va a
  // la toma SIN lote (Carlos, 2026-10-31) y la venta procede. Lo activa SOLO
  // la venta, cuando el plan no controla stock o el admin prendió "Vender
  // sin existencias".
  //
  // `today` es el «hoy» del negocio cuando quien llama ya lo tiene (la venta
  // lee la zona antes de abrir la transacción): así no paga otra consulta. Sin
  // él, se lee aquí con `hoyDeCaducidad`.
  //
  // `oneLotPerLine` lo activa SOLO la salida de documento: ver «Un renglón, un
  // lote», arriba.
  options: { allowNegative?: boolean; today?: Date; oneLotPerLine?: boolean } = {},
): Promise<ExpandedLine[]> {
  if (lines.length === 0) {
    return lines;
  }

  // El residuo sin lote se lee BLOQUEADO, y antes que los lotes: sin el
  // candado, dos ventas simultáneas leerían el mismo residuo y las dos lo
  // tomarían. Se bloquean los productos de TODAS las líneas —los mismos que
  // el ledger va a bloquear enseguida, en el mismo orden— para no tomar las
  // filas en un orden distinto al suyo.
  const residuos = await loadUnlottedRemainder(
    tx,
    tenantId,
    warehouseId,
    lines.map((l) => l.productId),
    true,
  );
  const candidatos = await fetchCandidates(tx, tenantId, warehouseId, [
    ...new Set(lines.map((l) => l.productId)),
  ]);

  // El MISMO reparto que ve la previa. Que sea una sola función es lo que
  // garantiza que lo previsualizado y lo asentado coincidan.
  const planes = allocateFefo(
    candidatos,
    lines.map((line, index) => ({
      lineIndex: index,
      productId: line.productId,
      quantityBase: line.quantityBase,
      // La ubicación solo acota un lote ELEGIDO: en una línea automática es la
      // de referencia que alguien capturó, y FEFO nunca la ha mirado.
      ...(line.lotId !== undefined && { lotId: line.lotId, location: line.location }),
      singleLot: options.oneLotPerLine === true && line.parentProductId === undefined,
    })),
    {
      today: options.today ?? (await hoyDeCaducidad(tx, tenantId)),
      excludeExpired: rejectsExpiredLots(reasonCode),
      unlottedByProduct: residuoPrimero(reasonCode, residuos),
    },
  );

  const resultado: ExpandedLine[] = [];

  for (const [index, line] of lines.entries()) {
    const plan = planes[index] as FefoLinePlan;

    if (plan.shortfall.greaterThan(0) && options.allowNegative !== true) {
      // Con el lote elegido, lo que no alcanza es ESE lote: decir «no hay
      // suficiente existencia» del producto, con otro lote lleno, confunde.
      if (line.lotId !== undefined) {
        const lote = await tx.productLot.findUnique({
          where: { id: line.lotId },
          select: { lotCode: true },
        });
        throw new UnprocessableEntityException({
          message: "inventory.insufficient_lot_stock",
          args: {
            productId: line.productId,
            sku: line.sku,
            lotCode: lote?.lotCode ?? line.lotId,
            available: line.quantityBase.minus(plan.shortfall).toString(),
            requested: line.quantityBase.toString(),
            lineIndex: line.lineIndex,
          },
        });
      }

      // Sin lote elegido pero con la regla de un solo lote: falta en el lado
      // del que iba a salir, no en el producto.
      const source = sourceOfPlan(plan);
      if (
        options.oneLotPerLine === true &&
        line.parentProductId === undefined &&
        source !== undefined
      ) {
        throw new UnprocessableEntityException({
          message:
            source === null
              ? "inventory.insufficient_unlotted_stock"
              : "inventory.insufficient_lot_stock",
          args: {
            productId: line.productId,
            sku: line.sku,
            ...(source !== null && { lotCode: source }),
            available: line.quantityBase.minus(plan.shortfall).toString(),
            requested: line.quantityBase.toString(),
            lineIndex: line.lineIndex,
          },
        });
      }

      // Decir "no hay stock" cuando el anaquel tiene doce cajas a la vista es
      // la peor forma de tener razón: quien lo lee concluye que el sistema
      // está roto y termina vendiéndolo por fuera. Si lo que falta es
      // exactamente lo que se omitió por vencido, el mensaje lo dice y apunta
      // a la salida por caducado.
      if (plan.expiredSkipped.greaterThan(0)) {
        throw new UnprocessableEntityException({
          message: "inventory.expired_stock_not_sellable",
          args: {
            productId: line.productId,
            sku: line.sku,
            expired: plan.expiredSkipped.toString(),
            available: line.quantityBase.minus(plan.shortfall).toString(),
            requested: line.quantityBase.toString(),
            lineIndex: line.lineIndex,
          },
        });
      }

      throw new UnprocessableEntityException({
        message: "inventory.insufficient_stock",
        args: {
          productId: line.productId,
          sku: line.sku,
          available: line.quantityBase.minus(plan.shortfall).toString(),
          requested: line.quantityBase.toString(),
          lineIndex: line.lineIndex,
        },
      });
    }

    // Un producto sin lotes pasa de largo, entero y sin tocar.
    if (plan.takes.length === 0 && plan.unlotted.isZero() && plan.shortfall.isZero()) {
      resultado.push(line);
      continue;
    }

    // Lo sin lote va PRIMERO (Carlos, 2026-10-31), como una línea sin
    // `lotId`: el ledger solo mueve el total, que es lo que baja el residuo.
    //
    // F7-POS-01: si se vendió más de lo que hay, el faltante también va acá.
    // Antes se sumaba al ÚLTIMO lote y lo dejaba debiendo lo que nunca tuvo;
    // ahora ningún lote queda en negativo por FEFO: el negativo es saldo sin
    // lote, que es lo que de verdad falta. Sin `allowNegative` el faltante ya
    // lanzó arriba, así que acá vale cero.
    const sinLote = plan.unlotted.plus(plan.shortfall);
    if (sinLote.greaterThan(0)) {
      resultado.push({
        ...line,
        lineIndex: line.lineIndex,
        quantityBase: sinLote,
        lotId: undefined,
      });
    }

    for (const take of plan.takes) {
      resultado.push({
        ...line,
        // El índice de la línea ORIGINAL: el error de una sublínea tiene que
        // pintarse sobre la fila que el usuario ve, no sobre una que inventamos.
        lineIndex: line.lineIndex,
        quantityBase: take.quantity,
        lotId: take.lotId,
        location: take.location,
      });
    }
  }

  return resultado;
}
