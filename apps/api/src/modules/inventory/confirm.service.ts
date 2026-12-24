import { ForbiddenException, Injectable, UnprocessableEntityException } from "@nestjs/common";
import {
  documentRejectsPastExpiry,
  REASON_RULES,
  SELECTABLE_ENTRY_REASONS,
  SELECTABLE_EXIT_REASONS,
} from "@sellpoint/shared";
import { type InventoryDocument, Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { AuditService } from "../audit/audit.service";
import type { AuthUser } from "../auth/types/auth-user";
import { netUnitCost } from "../cost/cost-tax";
import { contextoFiscal, grupoDe, snapshotDeTasas } from "../pos/tax-resolver";
import { type ExpandedLine, expandComposition } from "./composition-expander";
import { bucketKeyById, bucketsToZero, loadCountBuckets, sumBuckets } from "./count-buckets";
import { DocumentsService } from "./documents.service";
import { resolveLines } from "./line-resolver";
import { resolveLotsFefo } from "./lot-fefo";
import { recordMovementAudit } from "./movement-audit";
import { type LedgerHeader, StockLedgerService } from "./stock-ledger.service";
import { TransfersService } from "./transfers.service";
import { assertActiveWarehouse } from "./warehouse-scope.helpers";

/**
 * F3-ENTRY-01 / F3-EXIT-01 — el CONFIRM: donde el borrador se vuelve historia.
 *
 * Es el punto en que toda la maquinaria de la fase se junta, y el orden de los
 * pasos importa:
 *
 *   resolveLines(strict) → expandComposition → resolveLotsFefo
 *      → ledger.apply → audit → markConfirmed
 *
 * **`markConfirmed` va al FINAL, y no es casualidad.** El trigger de F3-DOC-02
 * congela el documento y sus líneas apenas el estado cambia: cualquier
 * escritura posterior en la misma transacción reventaría con 42501. Terminar
 * el contenido y recién entonces sellar.
 *
 * ── Acá la validación se pone dura ──────────────────────────────────────
 *
 * El borrador admitía una línea a medio llenar —quien carga 80 productos
 * agrega la fila y después escribe la cantidad— pero un asiento no. Todo lo
 * que la previa mostraba como advertencia, acá es un rechazo. Y como el
 * rechazo deja el documento en `draft`, el usuario puede corregir sin volver a
 * empezar.
 */
@Injectable()
export class ConfirmService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly documents: DocumentsService,
    private readonly ledger: StockLedgerService,
    private readonly auditService: AuditService,
    private readonly transfers: TransfersService,
  ) {}

  async confirm(user: AuthUser, documentId: string, scope: UserScope) {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      // F10-SEC2-09 — el alcance lo revisa `assertDraft`: fuera de él, 404.
      const document = await this.documents.assertDraft(tx, user.tenantId, documentId, scope);
      await assertActiveWarehouse(tx, user.tenantId, document.warehouseId);

      // Aprobar un conteo puede reescribir el saldo de todo un almacén de una
      // vez: es el único tipo que no basta con `inventory:movement`. La guarda
      // vive acá y no en el decorador porque el permiso depende del TIPO, que
      // solo se sabe leyendo el documento.
      if (document.type === "physical_count" && !user.permissions?.includes("inventory:manage")) {
        throw new ForbiddenException({ message: "inventory.count_requires_manage" });
      }

      const direction = document.type === "exit" ? "exit" : "entry";
      if (document.type !== "physical_count") {
        this.assertReason(document, direction);
      }

      const lines = await tx.inventoryDocumentLine.findMany({
        where: { documentId },
        orderBy: { lineNo: "asc" },
      });
      if (lines.length === 0) {
        throw new UnprocessableEntityException({ message: "inventory.document_empty" });
      }

      const reasonCode = document.reasonCode as NonNullable<typeof document.reasonCode>;
      this.assertHeaderRules(document, lines);

      // 0. El costo NETO de cada línea (F9-COSTMODE-06), ANTES de resolver:
      //    es el que entra al kardex y al promedio. Se escribe en la línea
      //    mientras el documento sigue `draft` (el trigger de F3 mira el
      //    estado del documento; sellar es el último paso).
      const netos = await this.materializarCostoNeto(tx, user.tenantId, lines);

      // 1. Resolver: presentación → unidad base, lotes, estado del producto.
      const resolved = await resolveLines(
        tx,
        user.tenantId,
        lines.map((l) => ({
          productId: l.productId,
          presentationId: l.presentationId,
          // En un conteo la cantidad de la línea es lo CONTADO: la línea dice
          // cuánto HAY, no cuánto se mueve. Lo que se mueve lo calcula
          // `expandCount` contra el teórico fresco.
          quantity: document.type === "physical_count" ? l.counted : l.quantity,
          // Al ledger va el NETO: lo tecleado se queda en la línea y en el catálogo.
          unitCost: netos.get(l.id) ?? l.unitCost,
          lotCode: l.lotCode,
          expiresAt: l.expiresAt,
          location: l.location,
        })),
        {
          direction,
          reasonCode,
          allowEmptyQuantity: document.type === "physical_count",
          // Un borrador puede esperar hasta que su caducidad pase: se revisa
          // otra vez aquí, no solo al guardar la línea (Carlos, 2026-11-02).
          rejectPastExpiry: documentRejectsPastExpiry(document),
        },
      );

      // 2. Un compuesto sale como sus componentes (solo en salidas).
      const expanded = await expandComposition(tx, user.tenantId, resolved);

      // 3. Los lotes: sale del elegido y, sin elegir, del que vence antes (FEFO).
      //    Un renglón, un lote (Carlos, 2026-12-23): si no alcanza, se rechaza.
      const conLotes =
        direction === "exit"
          ? await resolveLotsFefo(tx, user.tenantId, document.warehouseId, expanded, reasonCode, {
              oneLotPerLine: true,
            })
          : expanded;
      if (direction === "exit") {
        await this.writeLotOfEachLine(tx, lines, conLotes);
      }

      // 4. El traspaso, ANTES de asentar y de sellar. El orden importa dos
      //    veces: el documento todavía es `draft`, así que el trigger deja
      //    ponerle el `transfer_id`; y si el ledger rechazara por falta de
      //    stock, la transacción entera se deshace y no queda un traspaso
      //    huérfano apuntando a un despacho que nunca salió.
      const transfer =
        reasonCode === "transfer" && direction === "exit"
          ? await this.createTransfer(tx, user, document, conLotes)
          : null;

      // 4-bis. La RECEPCIÓN, también antes de asentar: si el traspaso no está
      //        en tránsito o alguna línea no cuadra, la transacción se deshace
      //        entera y el destino no sube nada. El lock lógico vive adentro.
      const received =
        reasonCode === "transfer" && direction === "entry"
          ? await this.transfers.receive(tx, user, document, conLotes)
          : null;

      // 4-ter. El CONTEO no mueve lo capturado: mueve la DIFERENCIA contra el
      //        teórico releído fresco. Una línea que difiere se asienta como
      //        DOS movimientos —salida del teórico entero y entrada de lo
      //        contado— y no como un ajuste por el delta: así el kardex cuenta
      //        "había 40, se contó 35" en vez de un "-5" sin origen.
      if (document.type === "physical_count") {
        this.assertEveryLineCounted(lines);
      }
      const conteo =
        document.type === "physical_count"
          ? await this.expandCount(tx, user, document, lines, conLotes)
          : null;

      // 5. Asentar. Acá es donde el stock se mueve, con las filas bloqueadas.
      const header = {
        documentId,
        reasonNote: document.reasonNote,
        reference: document.reference,
        authorizedBy: document.authorizedBy,
        linkedWarehouseId: document.linkedWarehouseId,
      };
      const result =
        conteo !== null
          ? await this.applyCount(tx, user, document, conteo, header)
          : await this.ledger.apply(tx, {
              tenantId: user.tenantId,
              userId: user.userId,
              direction,
              reasonCode,
              warehouseId: document.warehouseId,
              lines: conLotes,
              header,
            });

      const saldoPorProducto = new Map(result.stock.map((s) => [s.productId, s.quantity]));
      await recordMovementAudit(tx, this.auditService, {
        user,
        action:
          reasonCode === "transfer" && direction === "exit"
            ? "inventory.transfer_dispatch"
            : direction === "entry"
              ? "inventory.entry"
              : "inventory.exit",
        documentId,
        folio: document.folio,
        warehouseId: document.warehouseId,
        reasonCode,
        lines: conLotes.map((l) => ({
          productId: l.productId,
          quantity: l.quantityBase.toString(),
          balanceAfter: saldoPorProducto.get(l.productId) ?? "0",
          parentProductId: l.parentProductId ?? null,
          lotId: l.lotId ?? null,
        })),
      });

      // El motivo de un conteo lo pone la APROBACIÓN, no la captura: nadie lo
      // elige en un desplegable (`physical_count` no está en
      // `SELECTABLE_*_REASONS`). Va antes de sellar, mientras el documento
      // sigue siendo borrador y el trigger deja tocarlo — y lo exige el CHECK
      // `inventory_documents_reason_on_confirm_check`.
      if (document.type === "physical_count") {
        await tx.inventoryDocument.update({
          where: { id: documentId },
          data: { reasonCode: "physical_count" },
        });
      }

      // ── La UBICACIÓN de los productos SIN lote ────────────────────────
      //
      // El saldo por ubicación vive en `stock_lots`, cuya clave es (lote,
      // almacén, ubicación): un producto sin lote guarda su saldo en
      // `stock_by_warehouse`, que no la tiene. Así que acá la ubicación no
      // puede partir existencias — pero sí actualizar la de REFERENCIA del
      // producto, que es lo útil: el inventario físico es justamente el
      // momento en que alguien descubre dónde está de verdad cada cosa
      // (Carlos, 2026-08-31).
      //
      // Solo con valor: una línea sin ubicación no pisa la que el producto ya
      // tenía — omitir no es borrar. Aplica a TODOS, con lote incluido: la
      // referencia de la ficha y el saldo por ubicación son datos distintos.
      await this.actualizarUbicacionDeReferencia(tx, user.tenantId, lines);

      // ── La FACTURA refresca el costo del catálogo (Carlos, 2026-09-01) ──
      //
      // El catálogo es la fuente del costo que la venta congela; una compra
      // real es su verdad más fresca. Cada línea con costo actualiza la
      // presentación en que se capturó — la MISMA unidad, sin conversiones —
      // y una línea capturada en unidad base actualiza la presentación de
      // factor 1 si existe. Solo la factura: un ajuste no es una compra.
      // Va lo TECLEADO (`unit_cost`), en la base del negocio: el catálogo se
      // guarda como se captura (F9-COSTMODE); el neto es cosa del kardex.
      if (document.type === "entry" && reasonCode === "invoice") {
        await this.actualizarCostoDeCatalogo(tx, user.tenantId, lines);
      }

      // 6. Sellar. ÚLTIMO: a partir de acá el trigger congela el documento.
      const confirmed = await this.documents.markConfirmed(
        tx,
        user.tenantId,
        documentId,
        user.userId,
      );

      return {
        document: {
          id: confirmed.id,
          folio: confirmed.folio,
          type: confirmed.type,
          status: confirmed.status,
        },
        movements: result.movements,
        stock: result.stock,
        lots: result.lots,
        ...(conteo !== null && {
          applied: conteo.exit.length + conteo.entry.length,
          drifted: conteo.drifted,
        }),
        ...(transfer !== null && { transfer: { id: transfer.id } }),
        // La recepción devuelve el folio del DESPACHO: es como el usuario
        // conoce a ese traspaso, no por su uuid.
        ...(received !== null && {
          transfer: {
            id: received.id,
            status: received.status,
            dispatchFolio: received.dispatchFolio,
          },
        }),
      };
    });
  }

  /**
   * El renglón que no eligió lote queda con el lote del que salió: así el
   * documento confirmado dice lo mismo que su kardex, y un renglón sin lote
   * significa que salió de lo que no tiene. Va antes de sellar, como el costo.
   */
  private async writeLotOfEachLine(
    tx: Prisma.TransactionClient,
    lines: readonly { id: string; lotCode: string | null }[],
    resolved: readonly ExpandedLine[],
  ): Promise<void> {
    const lotByLine = new Map<string, string>();
    for (const { lineIndex, lotId, parentProductId } of resolved) {
      const line = lines[lineIndex];
      if (line?.lotCode === null && lotId !== undefined && parentProductId === undefined) {
        lotByLine.set(line.id, lotId);
      }
    }
    if (lotByLine.size === 0) {
      return;
    }
    const lots = await tx.productLot.findMany({
      where: { id: { in: [...new Set(lotByLine.values())] } },
      select: { id: true, lotCode: true },
    });
    const codes = new Map(lots.map((lot) => [lot.id, lot.lotCode]));
    for (const [id, lotId] of lotByLine) {
      await tx.inventoryDocumentLine.update({
        where: { id },
        data: { lotCode: codes.get(lotId) },
      });
    }
  }

  /**
   * F3-COUNT-03 — de lo CONTADO a los movimientos que lo asientan.
   *
   * Una línea que difiere se asienta como **dos** movimientos: salida del
   * teórico entero y entrada de lo contado. No como un ajuste por la
   * diferencia — así el kardex cuenta "había 40, se contó 35" en vez de un
   * "-5" que no dice de dónde salió, y el saldo final es exactamente lo que
   * alguien vio con los ojos.
   *
   * El teórico se relee **bajo el mismo lock** que va a usar el ledger y en el
   * MISMO orden (`product_id`, y `lot_id, location` para los lotes): un conteo
   * puede tardar horas, y leerlo sin bloquear dejaría una carrera con
   * cualquier venta que entre en el medio.
   */
  /**
   * Copia al catálogo la ubicación capturada para productos SIN lote.
   */
  /**
   * F9-COSTMODE-06 — el costo NETO de cada línea con costo, en la base que
   * entra al kardex.
   *
   * Si la línea ya trae `unit_cost_net` (la escribió el puente desde la
   * compra, con el descuento de línea dentro y sin redondeo de ida y vuelta)
   * se RESPETA; editar el costo de una línea lo anula (`document-lines`), así
   * que un neto presente siempre corresponde al costo que se ve. Si no, se
   * deriva del tecleado con el grupo fiscal efectivo del producto y el modo
   * del negocio (`tenants.cost_tax_mode`): en `excluded` —el default de
   * todos— es el mismo número; en `included` se desimpuesta con la MISMA
   * aritmética de la venta. Sin grupo y sin default, neto = tecleado.
   *
   * Devuelve el neto por id de línea y lo persiste, mientras el documento
   * sigue borrador.
   */
  private async materializarCostoNeto(
    tx: Prisma.TransactionClient,
    tenantId: string,
    lines: {
      id: string;
      productId: string;
      unitCost: Prisma.Decimal | null;
      unitCostNet: Prisma.Decimal | null;
    }[],
  ): Promise<Map<string, Prisma.Decimal>> {
    const netos = new Map<string, Prisma.Decimal>();
    const conCosto = lines.filter((l) => l.unitCost !== null);
    if (conCosto.length === 0) {
      return netos;
    }
    const pendientes = conCosto.filter((l) => l.unitCostNet === null);
    for (const l of conCosto) {
      if (l.unitCostNet !== null) netos.set(l.id, l.unitCostNet);
    }
    if (pendientes.length === 0) {
      return netos;
    }
    const productos = await tx.product.findMany({
      where: { tenantId, id: { in: [...new Set(pendientes.map((l) => l.productId))] } },
      select: { id: true, taxGroupId: true },
    });
    const grupoPorProducto = new Map(productos.map((p) => [p.id, p.taxGroupId]));
    const fiscal = await contextoFiscal(tx, tenantId, [...grupoPorProducto.values()]);
    for (const l of pendientes) {
      const componentes = snapshotDeTasas(grupoDe(fiscal, grupoPorProducto.get(l.productId)));
      const neto = netUnitCost(l.unitCost as Prisma.Decimal, componentes, fiscal.costMode);
      netos.set(l.id, neto);
      await tx.inventoryDocumentLine.update({ where: { id: l.id }, data: { unitCostNet: neto } });
    }
    return netos;
  }

  private async actualizarCostoDeCatalogo(
    tx: Prisma.TransactionClient,
    tenantId: string,
    lines: {
      productId: string;
      presentationId: string | null;
      unitCost: Prisma.Decimal | null;
    }[],
  ): Promise<void> {
    for (const line of lines) {
      if (line.unitCost === null) {
        continue;
      }
      if (line.presentationId !== null) {
        await tx.productPresentation.updateMany({
          where: { id: line.presentationId, tenantId },
          data: { cost: line.unitCost },
        });
        continue;
      }
      // Capturada en unidad base: el costo es por pieza — la presentación de
      // factor 1 es su lugar. Sin ella no se adivina contra qué factor.
      await tx.productPresentation.updateMany({
        where: { productId: line.productId, tenantId, factor: 1 },
        data: { cost: line.unitCost },
      });
    }
  }

  private async actualizarUbicacionDeReferencia(
    tx: Prisma.TransactionClient,
    tenantId: string,
    lines: { productId: string; location: string | null }[],
  ): Promise<void> {
    // TODOS los productos, con lote o sin él (Carlos, 2026-09-01): la ficha
    // guarda «dónde suele estar» — una REFERENCIA, no el saldo. El saldo por
    // (lote, ubicación) sigue viviendo en stock_lots; excluir a los de lote
    // solo dejaba muda su ficha. La última línea con ubicación gana.
    const porProducto = new Map<string, string>();
    for (const line of lines) {
      const location = line.location?.trim();
      if (!location) {
        continue;
      }
      porProducto.set(line.productId, location);
    }

    for (const [productId, location] of porProducto) {
      await tx.product.updateMany({ where: { id: productId, tenantId }, data: { location } });
    }
  }

  /**
   * Cada fila trae su contado (Carlos, 2026-09-01, noche): una vacía o
   * negativa no se asienta. Se nombra la fila para que no haya que buscarla
   * entre ochenta. El cero sí vale.
   */
  private assertEveryLineCounted(
    lines: { lineNo: number; counted: Prisma.Decimal | null }[],
  ): void {
    for (const line of lines) {
      if (line.counted === null) {
        throw new UnprocessableEntityException({
          message: "inventory.count_required",
          args: { lineNo: line.lineNo, field: "counted" },
        });
      }
      if (line.counted.lessThan(0)) {
        throw new UnprocessableEntityException({
          message: "inventory.count_negative",
          args: { lineNo: line.lineNo, field: "counted" },
        });
      }
    }
  }

  private async expandCount(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    document: InventoryDocument,
    lines: { lineNo: number; counted: Prisma.Decimal | null; quantity: Prisma.Decimal | null }[],
    resolved: ExpandedLine[],
  ): Promise<{
    pre: ExpandedLine[];
    exit: ExpandedLine[];
    entry: ExpandedLine[];
    drifted: number;
  }> {
    const contadas = resolved.filter((_line, index) => lines[index]?.counted !== null);
    if (contadas.length === 0) {
      return { pre: [], exit: [], entry: [], drifted: 0 };
    }

    const productIds = [...new Set(contadas.map((l) => l.productId))].sort();

    // El MISMO `FOR UPDATE` ordenado del ledger: tomarlo acá primero evita
    // leer un teórico que cambie antes de asentarlo.
    const saldos = await tx.$queryRaw<{ product_id: string; quantity: string }[]>`
      SELECT product_id, quantity::text AS quantity
        FROM stock_by_warehouse
       WHERE tenant_id = ${user.tenantId}::uuid
         AND warehouse_id = ${document.warehouseId}::uuid
         AND product_id = ANY(${productIds}::uuid[])
       ORDER BY product_id
         FOR UPDATE`;
    const porProducto = new Map(saldos.map((r) => [r.product_id, new Prisma.Decimal(r.quantity)]));

    // TODAS las cubetas de los productos con lote, bloqueadas: las que la
    // planilla menciona y las que no.
    const productosConLote = [
      ...new Set(contadas.filter((l) => l.lotId !== undefined).map((l) => l.productId)),
    ].sort();
    const cubetas = await loadCountBuckets(
      tx,
      user.tenantId,
      document.warehouseId,
      productosConLote,
      true,
    );
    const porLote = new Map<string, Prisma.Decimal>();
    for (const lista of cubetas.values()) {
      for (const cubeta of lista) {
        porLote.set(bucketKeyById(cubeta.lotId, cubeta.location), cubeta.quantity);
      }
    }

    const exit: ExpandedLine[] = [];
    const entry: ExpandedLine[] = [];
    // Lo que sube ANTES de las salidas: negativos que hay que devolver a
    // cero (residuo sin lote, cubetas en negativo, teóricos negativos). Va en
    // su propia pasada porque el ledger no admite sacar más de lo que hay, y
    // con un producto en 10 cuyos lotes suman 30 las salidas (30) rebotarían
    // contra el saldo (10) si el residuo (+20) no hubiera entrado primero.
    const pre: ExpandedLine[] = [];
    let drifted = 0;

    // ── Filas repetidas ─────────────────────────────────────────────────
    // Dos filas con el mismo (lote, ubicación) no se pueden sumar ni elegir:
    // la segunda "sacaría" un teórico que la primera ya sacó (INV-000009:
    // 60+60+61+61+62+63+63 = 430 pedidos sobre 254). La previa las marca; acá
    // se rechaza por si alguien confirma sin mirar.
    //
    // Lo mismo, y con más razón, dos filas SIN lote del mismo producto
    // (F10-BULK-09): cada una se cuadra contra el teórico COMPLETO, así que
    // el saldo quedaba en `c1 + c2 − teórico` (−3 contado 5 y 3 daba 11) o
    // el ledger rebotaba por existencias sin decir qué corregir.
    const vistas = new Map<string, number>();
    for (const [index, line] of resolved.entries()) {
      if (lines[index]?.counted === null) {
        continue;
      }
      const clave =
        line.lotId === undefined
          ? `${line.productId}|sin-lote`
          : `${line.productId}|${bucketKeyById(line.lotId, line.location ?? "")}`;
      const primera = vistas.get(clave);
      if (primera !== undefined && line.lotId === undefined) {
        const producto = await tx.product.findFirst({
          where: { id: line.productId, tenantId: user.tenantId },
          select: { name: true },
        });
        throw new UnprocessableEntityException({
          message: "inventory.count_duplicate_product",
          args: {
            product: producto?.name ?? line.sku,
            lineNo: primera,
            lineIndex: index,
            field: "counted",
          },
        });
      }
      if (primera !== undefined) {
        throw new UnprocessableEntityException({
          message: "inventory.count_duplicate_row",
          args: { lineNo: primera, lineIndex: index, field: "lotCode" },
        });
      }
      vistas.set(clave, lines[index]?.lineNo ?? index + 1);
    }

    // ── El conteo es ABSOLUTO por producto (Carlos, 2026-09-01) ──────────
    //
    // Cada línea con lote se cuadra contra SU cubeta (lote, ubicación), y eso
    // dejaba dos huecos: el saldo del PRODUCTO (una venta sin existencias lo
    // pone en −5 sin tocar lotes: el lote quedaba en 50 y el producto en 45)
    // y las cubetas que la planilla NO menciona (los lotes vivían sin
    // ubicación con 2, 3, 3; la planilla los contó en A-03-02 y las cubetas
    // viejas siguieron ahí: 246 contadas, 254 en stock). Lo contado es la
    // fuente de verdad: todo lo que hay se vacía —salida si es positivo,
    // entrada si es negativo— y después entra lo que dice la planilla. La
    // única cubeta que se respeta es la de una fila OMITIDA: omitir no es
    // contar cero.
    const representadas = new Map<string, Set<string>>();
    for (const line of resolved) {
      if (line.lotId === undefined) {
        continue;
      }
      const claves = representadas.get(line.productId) ?? new Set<string>();
      claves.add(bucketKeyById(line.lotId, line.location ?? ""));
      representadas.set(line.productId, claves);
    }
    for (const productId of productosConLote) {
      const lista = cubetas.get(productId) ?? [];
      const plantilla = contadas.find((l) => l.productId === productId);
      if (plantilla === undefined) {
        continue;
      }
      // El residuo que no pertenece a ningún lote.
      const residuo = (porProducto.get(productId) ?? new Prisma.Decimal(0)).minus(
        sumBuckets(lista),
      );
      if (!residuo.isZero()) {
        const sinLote: ExpandedLine = {
          ...plantilla,
          lotId: undefined,
          location: undefined,
          quantityBase: residuo.abs(),
          quantityInput: residuo.abs(),
        };
        (residuo.greaterThan(0) ? exit : pre).push(sinLote);
      }
      // Las cubetas que la planilla no menciona.
      const vaciar = bucketsToZero(lista, representadas.get(productId) ?? new Set(), (b) =>
        bucketKeyById(b.lotId, b.location),
      );
      for (const cubeta of vaciar) {
        const linea: ExpandedLine = {
          ...plantilla,
          lotId: cubeta.lotId,
          location: cubeta.location,
          quantityBase: cubeta.quantity.abs(),
          quantityInput: cubeta.quantity.abs(),
        };
        (cubeta.quantity.greaterThan(0) ? exit : pre).push(linea);
      }
    }

    for (const [index, line] of resolved.entries()) {
      const capturada = lines[index];
      if (capturada?.counted === null || capturada === undefined) {
        continue;
      }
      const contado = new Prisma.Decimal(capturada.counted.toString());
      const teorico =
        line.lotId === undefined
          ? (porProducto.get(line.productId) ?? new Prisma.Decimal(0))
          : (porLote.get(`${line.lotId}|${line.location ?? ""}`) ?? new Prisma.Decimal(0));

      // `quantity` guarda el teórico que se VIO al capturar la línea. Si el de
      // ahora es otro, alguien movió el saldo entre contar y aprobar: gana lo
      // contado —es lo que se vio con los ojos— pero queda registrado.
      const visto = capturada.quantity;
      if (visto !== null && !new Prisma.Decimal(visto.toString()).equals(teorico)) {
        drifted += 1;
      }

      if (contado.equals(teorico)) {
        continue;
      }
      // El CHECK `quantity > 0` del ledger no admite movimientos en cero.
      //
      // El primer movimiento pone el teórico EN CERO y el segundo asienta lo
      // contado. Con un teórico positivo ese "poner en cero" es una salida;
      // con uno NEGATIVO es una entrada por su valor absoluto.
      //
      // ⚠ El teórico negativo era imposible hasta F7-DB-07, que quitó los
      // CHECK `quantity >= 0` para que el plan Basic pueda vender sin
      // existencias. Sin esta rama, el conteo del negocio que sube de Basic a
      // Pro sumaba lo contado ENCIMA del negativo (teórico -3 + contado 12 =
      // 9) en vez de dejar el saldo en lo que se contó — justo el escenario
      // que el upgrade anuncia como `warnings.negativeStock`. Lo cazó
      // billing-basic-stock.e2e-spec.ts (F7-E2E-04).
      if (teorico.greaterThan(0)) {
        exit.push({ ...line, quantityBase: teorico });
      } else if (teorico.lessThan(0)) {
        entry.push({ ...line, quantityBase: teorico.negated() });
      }
      if (contado.greaterThan(0)) {
        entry.push({ ...line, quantityBase: contado });
      }
    }

    return { pre, exit, entry, drifted };
  }

  /**
   * Aplica `expandCount`. Son DOS pasadas del ledger porque cada una tiene su
   * dirección, y el ledger asienta una sola por llamada. Van en la misma
   * transacción y con los locks ya tomados, así que entre una y otra nadie se
   * mete.
   */
  private async applyCount(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    document: InventoryDocument,
    conteo: { pre: ExpandedLine[]; exit: ExpandedLine[]; entry: ExpandedLine[]; drifted: number },
    header: LedgerHeader,
  ) {
    const base = {
      tenantId: user.tenantId,
      userId: user.userId,
      reasonCode: "physical_count" as const,
      warehouseId: document.warehouseId,
      header,
    };

    // Primero lo que devuelve los negativos a cero: sin esto, las salidas
    // rebotarían contra un saldo menor que la suma de sus lotes.
    const previa =
      conteo.pre.length > 0
        ? await this.ledger.apply(tx, { ...base, direction: "entry" as const, lines: conteo.pre })
        : null;
    const salida =
      conteo.exit.length > 0
        ? await this.ledger.apply(tx, { ...base, direction: "exit" as const, lines: conteo.exit })
        : null;
    const entrada =
      conteo.entry.length > 0
        ? await this.ledger.apply(tx, { ...base, direction: "entry" as const, lines: conteo.entry })
        : null;

    // El saldo que vale es el de la ÚLTIMA pasada: la entrada corre después de
    // la salida, así que su foto ya incluye las dos.
    return {
      movements: [
        ...(previa?.movements ?? []),
        ...(salida?.movements ?? []),
        ...(entrada?.movements ?? []),
      ],
      stock: entrada?.stock ?? salida?.stock ?? previa?.stock ?? [],
      lots: entrada?.lots ?? salida?.lots ?? previa?.lots ?? [],
    };
  }

  /**
   * Crea el traspaso y sus líneas, y le cuelga el `transfer_id` al documento.
   *
   * El destino se valida ACTIVO y del tenant, pero **no se le exige scope**:
   * un encargado puede despachar hacia un almacén que no administra — de
   * hecho es lo normal, porque el que recibe es otra persona. Lo que sí exige
   * scope es el ORIGEN, que es de donde sale la mercancía.
   *
   * Las líneas se agrupan por (producto, lote) en unidad base: el traspaso
   * viaja en unidades reales, no en las cajas que alguien tecleó, porque
   * quien recibe cuenta lo que llega.
   */
  private async createTransfer(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    document: InventoryDocument,
    lines: ExpandedLine[],
  ) {
    const destinationId = document.linkedWarehouseId;
    if (destinationId === null) {
      throw new UnprocessableEntityException({
        message: "inventory.linked_warehouse_required",
        args: { field: "linkedWarehouseId" },
      });
    }
    if (destinationId === document.warehouseId) {
      throw new UnprocessableEntityException({
        message: "inventory.transfer_same_warehouse",
        args: { field: "linkedWarehouseId" },
      });
    }
    await assertActiveWarehouse(tx, user.tenantId, destinationId);

    const transfer = await tx.transfer.create({
      data: {
        tenantId: user.tenantId,
        originWarehouseId: document.warehouseId,
        destinationWarehouseId: destinationId,
        createdBy: user.userId,
      },
    });

    const porProductoYLote = new Map<
      string,
      { productId: string; lotId: string | null; sent: Prisma.Decimal }
    >();
    for (const line of lines) {
      const key = `${line.productId}|${line.lotId ?? ""}`;
      const previo = porProductoYLote.get(key);
      porProductoYLote.set(key, {
        productId: line.productId,
        lotId: line.lotId ?? null,
        sent: (previo?.sent ?? new Prisma.Decimal(0)).plus(line.quantityBase),
      });
    }

    await tx.transferLine.createMany({
      data: [...porProductoYLote.values()].map((linea) => ({
        tenantId: user.tenantId,
        transferId: transfer.id,
        productId: linea.productId,
        lotId: linea.lotId,
        quantitySent: linea.sent,
      })),
    });

    // El documento todavía es borrador: el trigger permite este UPDATE. Un
    // segundo más tarde, ya confirmado, lo rechazaría con 42501.
    await tx.inventoryDocument.update({
      where: { id: document.id },
      data: { transferId: transfer.id },
    });

    return transfer;
  }

  /**
   * El motivo tiene que existir y corresponder al TIPO del documento. Los que
   * emite solo el sistema (`sale`, `sale_return`, `physical_count`) no se
   * confirman por esta puerta.
   */
  private assertReason(document: InventoryDocument, direction: "entry" | "exit"): void {
    const permitidos: readonly string[] =
      direction === "entry" ? SELECTABLE_ENTRY_REASONS : SELECTABLE_EXIT_REASONS;

    if (document.reasonCode === null) {
      throw new UnprocessableEntityException({
        message: "inventory.reason_required",
        args: { field: "reasonCode" },
      });
    }
    // `transfer` en una ENTRADA no lo puede ELEGIR un humano (por eso no está
    // en `SELECTABLE_ENTRY_REASONS`), pero el borrador de recepción lo lleva
    // legítimamente: lo creó el sistema desde el traspaso. La distinción es
    // "qué se puede elegir" contra "qué es válido", y acá manda la segunda.
    const porRecepcion =
      direction === "entry" && document.reasonCode === "transfer" && document.transferId !== null;

    if (!permitidos.includes(document.reasonCode) && !porRecepcion) {
      throw new UnprocessableEntityException({
        message: "inventory.reason_not_allowed",
        args: { field: "reasonCode" },
      });
    }
  }

  /**
   * Aplica `REASON_RULES` sobre lo que quedó guardado en el borrador. Es la
   * MISMA tabla que valida el DTO de captura y que hace reactivo al
   * formulario: si el usuario borró la referencia después de elegir el motivo,
   * acá se entera.
   */
  private assertHeaderRules(
    document: InventoryDocument,
    lines: { unitCost: Prisma.Decimal | null; lineNo: number }[],
  ): void {
    const rules = REASON_RULES[document.reasonCode as keyof typeof REASON_RULES];
    if (rules === undefined) {
      return;
    }
    if (rules.requiresReference && !document.reference) {
      throw new UnprocessableEntityException({
        message: "inventory.reference_required",
        args: { field: "reference" },
      });
    }
    if (rules.requiresNote && !document.reasonNote) {
      throw new UnprocessableEntityException({
        message: "inventory.note_required",
        args: { field: "reasonNote" },
      });
    }
    if (rules.requiresLinkedWarehouse && !document.linkedWarehouseId) {
      throw new UnprocessableEntityException({
        message: "inventory.linked_warehouse_required",
        args: { field: "linkedWarehouseId" },
      });
    }
    if (rules.requiresUnitCost) {
      const sinCosto = lines.find((l) => l.unitCost === null);
      if (sinCosto !== undefined) {
        throw new UnprocessableEntityException({
          message: "inventory.unit_cost_required",
          args: { field: "unitCost", lineNo: sinCosto.lineNo },
        });
      }
    }
  }
}
