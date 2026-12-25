import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { hoyDeCaducidad } from "../../common/business-today";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { AuditService } from "../audit/audit.service";
import type { AuthUser } from "../auth/types/auth-user";
import { WeightedCostService } from "../cost/weighted-cost.service";
import type { ExpandedLine } from "./composition-expander";
import { loadUnlottedRemainder } from "./count-buckets";
import { DocumentsService } from "./documents.service";
import { type ExitDraft, findExitDrafts } from "./exit-drafts";
import { nextFolio } from "./folio";
import { resolveLines } from "./line-resolver";
import { assertLotExpiry } from "./lot-expiry";
import { recordMovementAudit } from "./movement-audit";
import { StockLedgerService } from "./stock-ledger.service";
import {
  assertActiveWarehouse,
  assertRecordInScope,
  assertWarehouseInScope,
} from "./warehouse-scope.helpers";

export interface LotStockRow {
  warehouseId: string;
  warehouseName: string;
  location: string;
  quantity: string;
}

export interface ProductLotRow {
  id: string;
  lotCode: string;
  expiresAt: Date | null;
  totalQuantity: string;
  byWarehouse: LotStockRow[];
}

export interface ExpiringRow {
  productId: string;
  sku: string;
  name: string;
  lot: { id: string; lotCode: string; expiresAt: Date };
  warehouse: { id: string; name: string };
  location: string;
  quantity: string;
  /** Negativo si ya venció. */
  daysLeft: number;
  expired: boolean;
  /** La salida sin confirmar que ya lleva este lote, o `null` (F10-EXPIRED). */
  draft: ExitDraft | null;
  /**
   * F10-KPI-09 — el costo promedio ponderado por unidad base, con dos
   * decimales. Presente SOLO con `reports:read` (ver `canReadCost`); `null`
   * si el producto nunca se compró con costo.
   */
  unitCost?: string | null;
  /** Cantidad × ese costo, con dos decimales. Mismas reglas que `unitCost`. */
  value?: string | null;
}

/**
 * ¿Este usuario puede ver lo que cuesta la mercancía? Es dinero, y el dinero
 * del negocio es de `reports:read` (la regla de `inventoryValue` en el panel).
 * Vive aquí para que la consulta y el Excel la lean del MISMO lugar.
 */
export function canReadCost(user: AuthUser): boolean {
  return user.permissions?.includes("reports:read") ?? false;
}

/** Un lote de una asignación, ya validado y normalizado por el controller. */
export interface AssignLotInput {
  lotCode: string;
  expiresAt: string;
  quantity: number;
}

export interface ListLotsOptions {
  withStock?: boolean;
  warehouseId?: string;
}

/**
 * F3-LOTS-02 — consultar lotes y ubicaciones.
 *
 * Los dos endpoints existen para ALIMENTAR pantallas: el selector de "forzar
 * lote" de una salida y el autocompletado de ubicación de una entrada. Eso
 * explica dos decisiones que si no parecerían arbitrarias:
 *
 *  · el orden es **FEFO**, el mismo de `resolveLotsFefo`, y no alfabético.
 *    Quien elige un lote a mano quiere ver primero el que se vence antes —el
 *    que el sistema habría elegido solo—, y ofrecerle otro orden lo empujaría
 *    a contradecir la regla sin querer;
 *  · las ubicaciones salen de lo YA USADO y no de un catálogo. Son texto
 *    libre a propósito: un catálogo de ubicaciones obligaría a darlas de alta
 *    antes de poder guardar la primera caja en un estante.
 */
@Injectable()
export class LotsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly weightedCost: WeightedCostService,
    private readonly ledger: StockLedgerService,
    private readonly documents: DocumentsService,
  ) {}

  async listProductLots(
    user: AuthUser,
    scope: UserScope,
    productId: string,
    options: ListLotsOptions = {},
  ): Promise<ProductLotRow[]> {
    if (options.warehouseId !== undefined) {
      assertWarehouseInScope(scope, options.warehouseId);
    }

    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const product = await tx.product.findFirst({
        where: { id: productId, tenantId: user.tenantId },
        select: { id: true },
      });
      if (product === null) {
        throw new NotFoundException({ message: "products.not_found" });
      }

      const lots = await tx.productLot.findMany({
        where: { productId, tenantId: user.tenantId },
        // El MISMO orden que `resolveLotsFefo`: `expires_at ASC NULLS LAST` con
        // desempate por código. Un lote sin caducidad no es "el más urgente"
        // sino lo contrario — no corre riesgo de vencerse, así que va al final.
        orderBy: [{ expiresAt: { sort: "asc", nulls: "last" } }, { lotCode: "asc" }],
        select: {
          id: true,
          lotCode: true,
          expiresAt: true,
          stock: {
            where: this.stockWhere(scope, options.warehouseId),
            select: {
              location: true,
              quantity: true,
              warehouse: { select: { id: true, name: true } },
            },
            orderBy: [{ warehouseId: "asc" }, { location: "asc" }],
          },
        },
      });

      const rows = lots.map((lot) => {
        const byWarehouse = lot.stock.map((stock) => ({
          warehouseId: stock.warehouse.id,
          warehouseName: stock.warehouse.name,
          location: stock.location,
          quantity: stock.quantity.toString(),
        }));
        const total = byWarehouse.reduce(
          (acc, stock) => acc.plus(new Prisma.Decimal(stock.quantity)),
          new Prisma.Decimal(0),
        );

        return {
          id: lot.id,
          lotCode: lot.lotCode,
          expiresAt: lot.expiresAt,
          totalQuantity: total.toString(),
          byWarehouse,
        };
      });

      // `withStock` mira el TOTAL ya acotado, no la existencia de filas: un
      // lote con una fila en cero está agotado igual, y ofrecerlo en el
      // selector sería ofrecer algo de lo que no se puede sacar nada.
      return options.withStock === true
        ? rows.filter((row) => new Prisma.Decimal(row.totalQuantity).greaterThan(0))
        : rows;
    });
  }

  /**
   * Las ubicaciones ya usadas en un almacén, sin repetir.
   *
   * El `''` se excluye: es el centinela de "sin ubicación" (entra en la PK de
   * `stock_lots`, por eso no puede ser NULL), no una ubicación real. Ofrecerlo
   * para autocompletar sería sugerir escribir la cadena vacía.
   */
  async listWarehouseLocations(
    user: AuthUser,
    scope: UserScope,
    warehouseId: string,
  ): Promise<string[]> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const warehouse = await tx.warehouse.findFirst({
        where: { id: warehouseId, tenantId: user.tenantId },
        select: { id: true },
      });
      if (warehouse === null) {
        throw new NotFoundException({ message: "warehouses.not_found" });
      }
      // Después del 404: para este tenant, un almacén ajeno simplemente no
      // existe, y decir "no tenés acceso" confirmaría que sí existe.
      assertWarehouseInScope(scope, warehouseId);

      const rows = await tx.stockLot.findMany({
        where: { warehouseId, tenantId: user.tenantId, location: { not: "" } },
        distinct: ["location"],
        select: { location: true },
        orderBy: { location: "asc" },
      });

      return rows.map((row) => row.location);
    });
  }

  /**
   * F3-LOTS-04 — corregir un lote mal cargado.
   *
   * **Cambiar `expiresAt` cambia qué se vende primero.** No es una edición
   * cosmética: FEFO ordena por caducidad, así que corregir una fecha reordena
   * TODO el stock de ese lote en todos los almacenes, y la próxima salida va a
   * tomar otra partida. Por eso se audita con `before`/`after`: sin el
   * "antes", nadie podría explicar por qué el orden de salida cambió de un día
   * para el otro.
   *
   * Un lote NO se borra. Los movimientos lo referencian y el histórico no se
   * reescribe (FK `Restrict`); sin saldo simplemente deja de aparecer con
   * `withStock=true`, que es el comportamiento que la pantalla ya usa.
   *
   * La fecha nueva respeta el año 2000–2099 (Carlos, 2026-11-02): aquí es
   * donde se corrige el 0027 que dejó la captura, y no puede volver a entrar
   * por la misma puerta. Una fecha PASADA sí se acepta: se corrige un lote
   * que de verdad caducó, y lo que no recibe lo caducado son las entradas.
   */
  async updateLot(
    user: AuthUser,
    scope: UserScope,
    productId: string,
    lotId: string,
    input: { lotCode?: string; expiresAt?: string | null },
    meta: { ip?: string; userAgent?: string } = {},
  ) {
    if (input.expiresAt) {
      assertLotExpiry(input.expiresAt, {
        rejectBefore: null,
        namespace: "inventory",
        args: { field: "expiresAt" },
      });
    }
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const lote = await tx.productLot.findFirst({
        where: { id: lotId, productId, tenantId: user.tenantId },
        select: { id: true, lotCode: true, expiresAt: true },
      });
      if (lote === null) {
        throw new NotFoundException({ message: "inventory.lot_not_found" });
      }
      await this.assertLotInScope(tx, user.tenantId, scope, lotId);

      if (input.lotCode !== undefined && input.lotCode !== lote.lotCode) {
        const tomado = await tx.productLot.findFirst({
          where: { productId, tenantId: user.tenantId, lotCode: input.lotCode },
          // La CADUCIDAD es lo que distingue a un lote de otro en la pantalla:
          // sin ella el mensaje dice «ya lo usa otro lote» y el usuario, que
          // está viendo dos renglones, no sabe cuál de los dos choca
          // (Carlos, 2026-08-24: «el mensaje es confuso»).
          select: { id: true, lotCode: true, expiresAt: true },
        });
        if (tomado !== null) {
          throw new ConflictException({
            // Dos mensajes y no uno con «(sin caducidad)» pegado: una frase
            // que cambia de forma según los datos se lee peor que dos frases
            // escritas para su caso.
            message:
              tomado.expiresAt === null
                ? "inventory.lot_code_taken_no_expiry"
                : "inventory.lot_code_taken",
            args: {
              lotCode: tomado.lotCode,
              expiresAt: tomado.expiresAt?.toISOString().slice(0, 10) ?? "",
            },
          });
        }
      }

      const nuevaFecha =
        input.expiresAt === undefined
          ? undefined
          : input.expiresAt === null
            ? null
            : new Date(input.expiresAt);

      const actualizado = await tx.productLot.update({
        where: { id: lotId },
        data: {
          ...(input.lotCode !== undefined ? { lotCode: input.lotCode } : {}),
          ...(nuevaFecha !== undefined ? { expiresAt: nuevaFecha } : {}),
        },
        select: { id: true, lotCode: true, expiresAt: true },
      });

      const fecha = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "inventory.lot_update",
        resourceType: "product_lot",
        resourceId: lotId,
        before: { lotCode: lote.lotCode, expiresAt: fecha(lote.expiresAt) },
        after: { lotCode: actualizado.lotCode, expiresAt: fecha(actualizado.expiresAt) },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });

      return { ...actualizado, expiresAt: fecha(actualizado.expiresAt) };
    });
  }

  /**
   * F10-SEC2 lote 6 (r3-6) — editar un lote por su id respeta el alcance, con
   * el mismo criterio de F10-SEC2-09 (`assertRecordInScope`): lo de otra
   * sucursal responde lo mismo que lo que no existe, 404.
   *
   * Un lote es del PRODUCTO y puede vivir en varias sucursales, así que basta
   * con que tenga existencias (saldo distinto de cero) en alguna sucursal del
   * alcance. Las cubetas en CERO no cuentan: el ledger deja la fila cuando un
   * lote se agota en una sucursal, y contarla dejaba a alguien de Norte
   * cambiarle la caducidad a un lote que solo existe en Centro (verificador
   * del lote 6). Un lote sin saldo en ninguna parte no es de ninguna sucursal
   * todavía (recién creado o agotado en todas), y corregirlo no le cambia la
   * venta a nadie: se permite. El saldo puede ser negativo (F7-DB-07), por
   * eso «sin saldo» es «en cero», no «menor o igual a cero».
   */
  private async assertLotInScope(
    tx: Prisma.TransactionClient,
    tenantId: string,
    scope: UserScope,
    lotId: string,
  ): Promise<void> {
    if (scope.warehouseIds === "all") {
      return;
    }
    const cubetas = await tx.stockLot.findMany({
      where: { lotId, tenantId },
      select: { warehouseId: true, quantity: true },
    });
    const conSaldo = cubetas.filter((cubeta) => !cubeta.quantity.isZero());
    if (conSaldo.length === 0) {
      return;
    }
    assertRecordInScope(
      scope,
      conSaldo.map((cubeta) => cubeta.warehouseId),
      "inventory.lot_not_found",
    );
  }

  /**
   * Le pone lote a lo que quedó «Sin lote» en una sucursal.
   *
   * Ese saldo es lo que entró ANTES de prender el control por lote: no tiene
   * fila propia, es `stock_by_warehouse − Σ stock_lots`, y por eso no había
   * nada que editar en la ficha (un cliente, 2026-12-19). La asignación lo
   * reparte en uno o varios lotes sin cambiar el total:
   *
   *  · Un documento de ENTRADA con motivo `lot_assignment`, confirmado en la
   *    misma operación. Sus líneas son los lotes; en el ledger van DOS pasos
   *    con el mismo folio —salida del saldo sin lote y entrada a cada lote—,
   *    igual que el conteo asienta la diferencia como salida y entrada. El
   *    kardex queda contando de dónde salieron las piezas de cada lote.
   *  · Los lotes se resuelven con `resolveLines`, el mismo camino de las
   *    entradas: un código nuevo crea el lote (con caducidad obligatoria), uno
   *    que ya existe se usa, y si trae otra caducidad es un 409. La fecha
   *    PASADA se acepta, como en «Editar lote» (Carlos, 2026-12-19: «contempla
   *    lo que es editar el lote que también permite editar la fecha de
   *    caducidad»): son piezas que ya están en el anaquel, y etiquetarlas
   *    caducadas es justo lo que hace que la venta se las salte.
   *  · El saldo sin lote se relee con `loadUnlottedRemainder(lock = true)`,
   *    que bloquea en el MISMO orden que el ledger y que la venta: una venta
   *    simultánea espera y relee lo que la asignación dejó, así que nadie se
   *    lleva las mismas piezas dos veces.
   */
  async assignUnlotted(
    user: AuthUser,
    scope: UserScope,
    productId: string,
    input: { warehouseId: string; lots: AssignLotInput[]; expectedUnlotted?: number },
    meta: { ip?: string; userAgent?: string } = {},
  ) {
    assertWarehouseInScope(scope, input.warehouseId);

    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      await assertActiveWarehouse(tx, user.tenantId, input.warehouseId);

      // 1. Los lotes, por el camino de las entradas. Crea los que no existen
      //    dentro de esta transacción: si algo de abajo falla, se deshacen.
      const lineas = await resolveLines(
        tx,
        user.tenantId,
        input.lots.map((lote) => ({
          productId,
          quantity: lote.quantity,
          lotCode: lote.lotCode,
          expiresAt: lote.expiresAt,
        })),
        { direction: "entry", reasonCode: "lot_assignment", rejectPastExpiry: false },
      );

      // 2. El folio antes de los candados de stock, como cualquier borrador.
      const folio = await nextFolio(tx, user.tenantId, "entry");
      const documento = await tx.inventoryDocument.create({
        data: {
          tenantId: user.tenantId,
          folio,
          type: "entry",
          warehouseId: input.warehouseId,
          reasonCode: "lot_assignment",
          createdBy: user.userId,
        },
        select: { id: true, folio: true },
      });

      // 3. Las filas que el ledger va a tocar se CREAN antes de bloquear el
      //    saldo, en el mismo orden que su paso 2: primero el saldo y luego
      //    las cubetas. Una entrada del mismo lote crea su cubeta y después
      //    bloquea el saldo; si aquí se bloqueara el saldo y la cubeta se
      //    creara después, las dos se esperarían una a la otra (40P01). Lo
      //    encontró la verificación del 2026-12-19; el mismo patrón que
      //    `loadUnlottedRemainder` ya sigue con el saldo.
      await tx.$executeRaw`
        INSERT INTO stock_by_warehouse (product_id, warehouse_id, tenant_id, quantity, updated_at)
        VALUES (${productId}::uuid, ${input.warehouseId}::uuid, ${user.tenantId}::uuid, 0, now())
        ON CONFLICT (product_id, warehouse_id) DO NOTHING`;
      for (const lotId of new Set(lineas.map((l) => l.lotId))) {
        if (lotId === undefined) {
          continue;
        }
        await tx.$executeRaw`
          INSERT INTO stock_lots (lot_id, warehouse_id, location, tenant_id, quantity, updated_at)
          VALUES (${lotId}::uuid, ${input.warehouseId}::uuid, '', ${user.tenantId}::uuid, 0, now())
          ON CONFLICT (lot_id, warehouse_id, location) DO NOTHING`;
      }

      // 4. Cuánto hay sin lote, con las filas bloqueadas.
      const residuos = await loadUnlottedRemainder(
        tx,
        user.tenantId,
        input.warehouseId,
        [productId],
        true,
      );
      const sinLote = residuos.get(productId) ?? new Prisma.Decimal(0);
      // F10-SEC2 lote 6 (r3-9): lo que la pantalla mostraba contra lo que hay
      // bajo el candado. Si no coincide, otra asignación (o este mismo envío,
      // reintentado porque se perdió la respuesta), una venta o una entrada
      // movió el saldo sin lote: se rebota todo antes de repartir nada. Va
      // antes que el «no cabe» porque explica mejor un reintento.
      if (
        input.expectedUnlotted !== undefined &&
        !sinLote.equals(new Prisma.Decimal(input.expectedUnlotted))
      ) {
        // `unlotted` viaja en el cuerpo (los `args` no salen de la traducción)
        // y va EXACTO, sin el piso en cero del mensaje: el formulario compara
        // el siguiente intento con esa cantidad.
        throw new ConflictException({
          message: "inventory.lot_assign_unlotted_changed",
          args: { available: Prisma.Decimal.max(sinLote, 0).toString() },
          unlotted: sinLote.toString(),
        });
      }
      const total = lineas.reduce((suma, l) => suma.plus(l.quantityBase), new Prisma.Decimal(0));
      if (total.greaterThan(sinLote)) {
        throw new UnprocessableEntityException({
          message: "inventory.lot_assign_exceeds_unlotted",
          args: { available: Prisma.Decimal.max(sinLote, 0).toString() },
        });
      }

      await tx.inventoryDocumentLine.createMany({
        data: input.lots.map((lote, index) => ({
          tenantId: user.tenantId,
          documentId: documento.id,
          lineNo: index + 1,
          productId,
          quantity: lote.quantity,
          lotCode: lote.lotCode,
          expiresAt: new Date(lote.expiresAt),
        })),
      });

      // 5. Asentar: sale del saldo sin lote (una línea sin `lotId` solo mueve
      //    el total) y entra a cada lote (mueve el total y el lote). El total
      //    queda igual; el saldo sin lote baja lo que subieron los lotes.
      const primera = lineas[0] as ExpandedLine;
      const salida: ExpandedLine = {
        lineIndex: 0,
        productId,
        sku: primera.sku,
        presentationId: null,
        quantityBase: total,
        quantityInput: total,
        unitCost: null,
        expand: false,
      };
      const header = { documentId: documento.id };
      const base = {
        tenantId: user.tenantId,
        userId: user.userId,
        reasonCode: "lot_assignment" as const,
        warehouseId: input.warehouseId,
        header,
      };
      await this.ledger.apply(tx, { ...base, direction: "exit", lines: [salida] });
      const entrada = await this.ledger.apply(tx, { ...base, direction: "entry", lines: lineas });

      const saldo = entrada.stock.find((s) => s.productId === productId)?.quantity ?? "0";
      await recordMovementAudit(tx, this.auditService, {
        user,
        action: "inventory.lot_assign",
        documentId: documento.id,
        folio: documento.folio,
        warehouseId: input.warehouseId,
        reasonCode: "lot_assignment",
        lines: lineas.map((l) => ({
          productId,
          quantity: l.quantityBase.toString(),
          balanceAfter: saldo,
          lotId: l.lotId ?? null,
        })),
        ip: meta.ip,
        userAgent: meta.userAgent,
      });

      const confirmado = await this.documents.markConfirmed(
        tx,
        user.tenantId,
        documento.id,
        user.userId,
      );

      return {
        document: {
          id: confirmado.id,
          folio: confirmado.folio,
          type: confirmado.type,
          status: confirmado.status,
        },
        lots: entrada.lots,
      };
    });
  }

  /**
   * Lo que está por vencerse — y lo que YA venció.
   *
   * **Sin cron y sin notificaciones, a propósito.** Es una consulta que la
   * pantalla hace cuando alguien la abre. Un job que manda mails es una
   * decisión de producto (y de costos) que F5/F6 tomarán con más información;
   * construir esa maquinaria ahora sería infraestructura para una necesidad
   * que todavía nadie expresó.
   *
   * Lo ya vencido aparece SIEMPRE, sin importar el `days` pedido: sigue en el
   * estante y hay que sacarlo. Esconderlo porque "ya pasó" es exactamente el
   * error que esta consulta viene a evitar.
   *
   * Los lotes SIN caducidad no aparecen nunca: no vencen, así que no hay nada
   * que alertar.
   *
   * **F10-KPI-09 — cuánto vale.** Con `reports:read`, cada fila trae su
   * `unitCost` (el promedio ponderado de `WeightedCostService`, el mismo con
   * que el panel valora el inventario) y su `value`. Sin el permiso los dos
   * campos NO viajan, ni siquiera en `null`. La respuesta sigue siendo un
   * arreglo: la pantalla, el recuadro del panel y el Excel ya la consumen así.
   */
  async listExpiring(
    user: AuthUser,
    scope: UserScope,
    options: { days: number; warehouseId?: string; onlyExpired?: boolean },
  ): Promise<ExpiringRow[]> {
    if (options.warehouseId !== undefined) {
      assertWarehouseInScope(scope, options.warehouseId);
    }

    const filas = await this.prisma.withTenantContext(user.tenantId, async (tx) => {
      // El día del NEGOCIO, como fecha a medianoche UTC: `expires_at` es una
      // columna DATE y se compara fecha contra fecha (`hoyDeCaducidad`).
      const hoy = await hoyDeCaducidad(tx, user.tenantId);
      const limite = new Date(hoy);
      limite.setUTCDate(limite.getUTCDate() + options.days);
      // `onlyExpired` es su propio filtro, no un plazo de cero días (Carlos,
      // 2026-09-15): lo vencido es lo que caducó ANTES de hoy, y el que caduca
      // HOY todavía se puede vender. Por eso `lt` y no `lte`, y por eso el plazo
      // se ignora: son dos preguntas distintas, no la misma con otro número.
      const ventana = options.onlyExpired === true ? { lt: hoy } : { lte: limite };

      const rows = await tx.stockLot.findMany({
        where: {
          tenantId: user.tenantId,
          quantity: { gt: 0 },
          ...this.stockWhere(scope, options.warehouseId),
          lot: { expiresAt: { not: null, ...ventana } },
        },
        select: {
          location: true,
          quantity: true,
          warehouse: { select: { id: true, name: true } },
          lot: {
            select: {
              id: true,
              lotCode: true,
              expiresAt: true,
              product: { select: { id: true, sku: true, name: true } },
            },
          },
        },
        // Hasta la ubicación: un lote sale una vez por lugar, y sin decir el
        // orden esos renglones cambiaban de sitio entre una lectura y otra,
        // justo donde ahora se marcan (F10-EXPIRED).
        orderBy: [
          { lot: { expiresAt: "asc" } },
          { lot: { lotCode: "asc" } },
          { lotId: "asc" },
          { warehouse: { name: "asc" } },
          { location: "asc" },
        ],
      });

      const MS_POR_DIA = 24 * 60 * 60 * 1000;
      const lugar = (row: (typeof rows)[number]) => ({
        productId: row.lot.product.id,
        lotCode: row.lot.lotCode,
        warehouseId: row.warehouse.id,
        location: row.location,
      });
      const borradorDe = await findExitDrafts(tx, user.tenantId, rows.map(lugar));

      return rows.map((row) => {
        const expiresAt = row.lot.expiresAt as Date;
        const daysLeft = Math.round((expiresAt.getTime() - hoy.getTime()) / MS_POR_DIA);

        return {
          productId: row.lot.product.id,
          sku: row.lot.product.sku,
          name: row.lot.product.name,
          lot: { id: row.lot.id, lotCode: row.lot.lotCode, expiresAt },
          warehouse: row.warehouse,
          location: row.location,
          quantity: row.quantity.toString(),
          daysLeft,
          expired: daysLeft < 0,
          draft: borradorDe(lugar(row)),
        };
      });
    });

    if (!canReadCost(user) || filas.length === 0) {
      return filas;
    }

    // Una sola consulta para todos los productos de la lista (un producto con
    // varios lotes sale varias veces y se pregunta una).
    const costos = await this.weightedCost.averageCosts(user.tenantId, [
      ...new Set(filas.map((fila) => fila.productId)),
    ]);

    return filas.map((fila) => {
      const costo = costos.get(fila.productId);
      if (costo === undefined) {
        // Nunca se compró con costo: «no sé», no «vale cero». Un 0 se sumaría
        // al total de lo que vence y lo haría mentir.
        return { ...fila, unitCost: null, value: null };
      }
      return {
        ...fila,
        unitCost: costo.toFixed(2),
        // Se multiplica el costo ENTERO y no el de la celda ya redondeada,
        // como al valorar el inventario del panel: 7.6733… × 3 son $23.02,
        // no los $23.01 de «$7.67 × 3».
        value: costo.times(new Prisma.Decimal(fila.quantity)).toFixed(2),
      };
    });
  }

  /** El saldo que el usuario puede VER: su alcance, acotado si pidió un almacén. */
  private stockWhere(scope: UserScope, warehouseId?: string): Prisma.StockLotWhereInput {
    if (warehouseId !== undefined) {
      return { warehouseId };
    }
    return scope.warehouseIds === "all" ? {} : { warehouseId: { in: scope.warehouseIds } };
  }
}
