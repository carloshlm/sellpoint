import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { pendingQuantity } from "@sellpoint/shared";
import { hoyDeCaducidad, hoyDelNegocio } from "../../common/business-today";
import { assertQuantityFitsPresentation } from "../../common/quantity-rules";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";
import { nextFolio } from "../inventory/folio";
import { assertRecordInScope } from "../inventory/warehouse-scope.helpers";
import { derivesFractionalInput } from "../products/products.service";
import { aplicarReglasDeLote, assertCaducidadDeEntrada } from "../purchases/lot-rules";
import type {
  CancelPurchaseReceiptDto,
  ReplacePurchaseReceiptLinesDto,
  UpdatePurchaseReceiptDto,
} from "./dto/purchase-receipt.dto";
import { PurchaseOrdersService } from "./purchase-orders.service";

export interface PurchaseReceiptLineView {
  id: string;
  lineNo: number;
  purchaseOrderLineId: string;
  orderLineNo: number;
  productId: string;
  productSku: string;
  description: string;
  presentationName: string | null;
  /**
   * Si NO admite fracciones, lo que llegó tiene que ser entero. Viaja en la
   * LÍNEA y no en un catálogo aparte porque en una recepción la presentación
   * no se elige: la hereda de la línea de la orden.
   */
  allowFractionalInput: boolean;
  tracksLots: boolean;
  quantityOrdered: string;
  /** Lo recibido en la orden HOY (con esta recepción, si ya se confirmó). */
  quantityReceived: string;
  /** Lo que la orden todavía espera de esa línea. */
  pending: string;
  quantity: string;
  lotCode: string | null;
  expiresAt: string | null;
  notes: string | null;
}

export interface PurchaseReceiptDetail {
  id: string;
  folio: string;
  status: string;
  purchaseOrderId: string;
  orderFolio: string;
  /** La fecha del PEDIDO: el piso de la fecha de recepción. */
  orderDate: string;
  orderStatus: string;
  receivedDate: string;
  packingSlip: string | null;
  notes: string | null;
  /** La compra que la facturó, si ya se registró. */
  purchase: { id: string; folio: string; status: string } | null;
  lines: PurchaseReceiptLineView[];
  createdAt: string;
  confirmedAt: string | null;
  canceledAt: string | null;
  cancelReason: string | null;
}

const DETALLE = {
  purchaseOrder: { select: { folio: true, status: true, orderDate: true, warehouseId: true } },
  purchase: { select: { id: true, folio: true, status: true } },
  lines: {
    orderBy: { lineNo: "asc" },
    include: {
      purchaseOrderLine: {
        include: {
          product: { select: { id: true, sku: true, tracksLots: true, baseUnit: true } },
          presentation: { select: { name: true, allowFractionalInput: true } },
        },
      },
    },
  },
} as const;

type FilaDetallada = Prisma.PurchaseReceiptGetPayload<{ include: typeof DETALLE }>;
const RECIBIBLES = ["open", "partially_received"] as const;

/**
 * F10-SEC2-27 (r3-2) — la cabecera de la recepción, TOMADA con `FOR UPDATE`.
 * Toda mutación de una recepción empieza aquí y lee el estado DESPUÉS: dos
 * confirmaciones (o dos anulaciones) de la misma recepción se forman, y la
 * segunda ya ve el estado que dejó la primera. «Registrar compra de lo
 * recibido» toma el mismo candado. El orden queda recepción → líneas de la
 * orden → orden, el mismo de `close` (líneas → orden): no abre un ciclo.
 */
async function bloquearRecepcion(tx: Prisma.TransactionClient, tenantId: string, id: string) {
  await tx.$queryRaw`
    SELECT id FROM purchase_receipts WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid FOR UPDATE`;
}

/** Las líneas de la orden, TOMADAS con `FOR UPDATE`: nadie más recibe hasta el commit. */
async function lineasBloqueadas(tx: Prisma.TransactionClient, orderId: string) {
  await tx.$queryRaw`SELECT id FROM purchase_order_lines WHERE purchase_order_id = ${orderId}::uuid FOR UPDATE`;
  return tx.purchaseOrderLine.findMany({
    where: { purchaseOrderId: orderId },
    select: {
      id: true,
      lineNo: true,
      quantityOrdered: true,
      quantityReceived: true,
      closedShort: true,
    },
  });
}

/**
 * F9-PO-07 — la RECEPCIÓN: qué llegó al andén, con qué remisión y con qué
 * lote. **No mueve existencias**: confirmarla suma `quantity_received` en la
 * línea de la orden y rederiva el estado; la mercancía entra al kardex por
 * la entrada de la compra que se registre sobre lo recibido.
 *
 * La regla del andén: una línea no puede recibir más de lo pendiente. Al
 * guardar se valida de cortesía; la validación que MANDA es la de `confirm`,
 * con las líneas de la orden tomadas con `FOR UPDATE` — dos recepciones a la
 * vez no pueden recibir 60 + 60 de 100.
 */
@Injectable()
export class PurchaseReceiptsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly orders: PurchaseOrdersService,
  ) {}

  /** Nace con las líneas PRELLENADAS con lo pendiente: lo normal es que llegue todo. */
  async createDraft(
    user: AuthUser,
    orderId: string,
    meta: RequestMeta,
    scope?: UserScope,
  ): Promise<PurchaseReceiptDetail> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      // F10-SEC2-09 — la orden de otra sucursal es 404, como una que no existe.
      const orden = await this.orders.buscar(tx, user.tenantId, orderId, scope);
      if (!(RECIBIBLES as readonly string[]).includes(orden.status)) {
        throw new ConflictException({ message: "purchase_orders.not_receivable" });
      }
      // Una sola recepción abierta por orden: un segundo borrador solo suma
      // folios huérfanos y confunde qué papel se está capturando (Carlos, 2026-09-12).
      const abierta = await tx.purchaseReceipt.findFirst({
        where: { tenantId: user.tenantId, purchaseOrderId: orderId, status: "draft" },
        select: { folio: true },
      });
      if (abierta !== null) {
        throw new ConflictException({
          message: "purchase_orders.receipt_open",
          args: { folio: abierta.folio },
        });
      }
      const folio = await nextFolio(tx, user.tenantId, "purchase_receipt");
      const pendientes = orden.lines.filter(
        (l) => !l.closedShort && l.quantityReceived.lessThan(l.quantityOrdered),
      );
      const creada = await tx.purchaseReceipt.create({
        data: {
          tenantId: user.tenantId,
          folio,
          purchaseOrderId: orderId,
          receivedDate: new Date(await hoyDelNegocio(tx, user.tenantId)),
          createdBy: user.userId,
          lines: {
            create: pendientes.map((l, i) => ({
              tenantId: user.tenantId,
              lineNo: i + 1,
              purchaseOrderLineId: l.id,
              quantity: l.quantityOrdered.minus(l.quantityReceived),
            })),
          },
        },
        select: { id: true },
      });
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "purchase_receipts.create",
        resourceType: "purchase_receipt",
        resourceId: creada.id,
        after: { folio, order: orden.folio, lines: pendientes.length },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return this.detailFrom(await this.buscar(tx, user.tenantId, orderId, creada.id));
    });
  }

  async list(user: AuthUser, orderId: string, scope?: UserScope): Promise<PurchaseReceiptDetail[]> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      await this.orders.buscar(tx, user.tenantId, orderId, scope);
      const filas = await tx.purchaseReceipt.findMany({
        where: { tenantId: user.tenantId, purchaseOrderId: orderId },
        include: DETALLE,
        orderBy: { createdAt: "asc" },
      });
      return filas.map((f) => this.detailFrom(f));
    });
  }

  async detail(user: AuthUser, orderId: string, receiptId: string, scope?: UserScope) {
    return this.prisma.withTenantContext(user.tenantId, async (tx) =>
      this.detailFrom(await this.buscar(tx, user.tenantId, orderId, receiptId, scope)),
    );
  }

  async updateHeader(
    user: AuthUser,
    orderId: string,
    receiptId: string,
    input: UpdatePurchaseReceiptDto,
    meta: RequestMeta,
    scope?: UserScope,
  ): Promise<PurchaseReceiptDetail> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const recepcion = await this.assertDraft(tx, user.tenantId, orderId, receiptId, scope);
      if (input.receivedDate !== undefined) {
        // Una recepción es un HECHO: de hoy para atrás, con el hoy del negocio.
        if (input.receivedDate > (await hoyDelNegocio(tx, user.tenantId))) {
          throw new UnprocessableEntityException({
            message: "purchase_orders.receipt_date_in_future",
            args: { field: "receivedDate" },
          });
        }
        // Y tampoco antes del PEDIDO: no llega lo que todavía no se pidió
        // (Carlos, 2026-09-13). ISO `YYYY-MM-DD`: el orden lexicográfico ES
        // el cronológico.
        const pedido = recepcion.purchaseOrder.orderDate.toISOString().slice(0, 10);
        if (input.receivedDate < pedido) {
          throw new UnprocessableEntityException({
            message: "purchase_orders.receipt_before_order",
            args: { field: "receivedDate", orderDate: pedido },
          });
        }
      }
      await tx.purchaseReceipt.update({
        where: { id: receiptId },
        data: {
          ...(input.receivedDate !== undefined && { receivedDate: new Date(input.receivedDate) }),
          ...(input.packingSlip !== undefined && { packingSlip: input.packingSlip }),
          ...(input.notes !== undefined && { notes: input.notes }),
        },
      });
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "purchase_receipts.update",
        resourceType: "purchase_receipt",
        resourceId: receiptId,
        after: JSON.parse(JSON.stringify(input)) as Prisma.InputJsonValue,
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return this.detailFrom(await this.buscar(tx, user.tenantId, orderId, receiptId));
    });
  }

  /**
   * Las líneas en BLOQUE. Cada una apunta a una línea de ESTA orden que no
   * esté cerrada corta, no supera lo pendiente (validación de cortesía: la
   * que manda es la del `confirm`) y cumple las reglas de lote de la compra.
   */
  async replaceLines(
    user: AuthUser,
    orderId: string,
    receiptId: string,
    dto: ReplacePurchaseReceiptLinesDto,
    meta: RequestMeta,
    scope?: UserScope,
  ): Promise<PurchaseReceiptDetail> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      await this.assertDraft(tx, user.tenantId, orderId, receiptId, scope);
      const orden = await this.orders.buscar(tx, user.tenantId, orderId);
      const porId = new Map(orden.lines.map((l) => [l.id, l]));
      dto.lines.forEach((linea, index) => {
        const deOrden = porId.get(linea.purchaseOrderLineId);
        if (deOrden === undefined) {
          throw new UnprocessableEntityException({
            message: "purchase_orders.receipt_line_foreign",
            args: { field: `lines.${index + 1}.purchaseOrderLineId`, line: index + 1 },
          });
        }
        if (deOrden.closedShort) {
          throw new UnprocessableEntityException({
            message: "purchase_orders.line_closed_short",
            args: { field: `lines.${index + 1}.quantity`, line: index + 1 },
          });
        }
        // Lo que LLEGÓ obedece la misma presentación que se pidió: media pieza
        // no llega, y un quinto decimal lo redondearía Postgres en silencio
        // (Carlos, 2026-09-13). Se mide acá, al GUARDAR: el confirm de más
        // abajo ya trabaja sobre líneas que pasaron por esta puerta.
        assertQuantityFitsPresentation(new Prisma.Decimal(linea.quantity), {
          allowFractionalInput:
            deOrden.presentation?.allowFractionalInput ??
            derivesFractionalInput(deOrden.product.baseUnit),
          presentationName: deOrden.presentation?.name ?? deOrden.product.baseUnit,
          integerMessage: "purchase_orders.quantity_integer_only",
          scaleMessage: "purchase_orders.quantity_too_many_decimals",
          args: { field: `lines.${index + 1}.quantity`, line: index + 1 },
        });
        const pendiente = deOrden.quantityOrdered.minus(deOrden.quantityReceived);
        if (new Prisma.Decimal(linea.quantity).greaterThan(pendiente)) {
          throw new UnprocessableEntityException({
            message: "purchase_orders.over_receipt",
            args: {
              field: `lines.${index + 1}.quantity`,
              line: index + 1,
              pending: pendiente.toString(),
            },
          });
        }
      });
      const lotes = await aplicarReglasDeLote(
        tx,
        user.tenantId,
        dto.lines.map((l) => ({
          productId: porId.get(l.purchaseOrderLineId)?.productId as string,
          lotCode: l.lotCode ?? null,
          expiresAt: l.expiresAt ?? null,
        })),
        await hoyDeCaducidad(tx, user.tenantId),
      );
      await tx.purchaseReceiptLine.deleteMany({ where: { receiptId, tenantId: user.tenantId } });
      await tx.purchaseReceiptLine.createMany({
        data: dto.lines.map((l, i) => ({
          tenantId: user.tenantId,
          receiptId,
          lineNo: i + 1,
          purchaseOrderLineId: l.purchaseOrderLineId,
          quantity: new Prisma.Decimal(l.quantity),
          lotCode: lotes[i]?.lotCode ?? null,
          expiresAt: lotes[i]?.expiresAt ?? null,
          notes: l.notes ?? null,
        })),
      });
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "purchase_receipts.lines",
        resourceType: "purchase_receipt",
        resourceId: receiptId,
        after: { lines: dto.lines.length },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return this.detailFrom(await this.buscar(tx, user.tenantId, orderId, receiptId));
    });
  }

  /**
   * CONFIRMAR: la validación que manda. Toma las líneas de la orden con
   * `FOR UPDATE`, revalida cada cantidad contra el pendiente YA con el lock,
   * suma lo recibido, rederiva el estado de la orden y sella. Nada de stock.
   */
  async confirm(
    user: AuthUser,
    orderId: string,
    receiptId: string,
    meta: RequestMeta,
    scope?: UserScope,
  ): Promise<PurchaseReceiptDetail> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const recepcion = await this.assertDraft(tx, user.tenantId, orderId, receiptId, scope);
      if (recepcion.lines.length === 0) {
        throw new UnprocessableEntityException({ message: "purchase_orders.receipt_needs_lines" });
      }
      if (!(RECIBIBLES as readonly string[]).includes(recepcion.purchaseOrder.status)) {
        throw new ConflictException({ message: "purchase_orders.not_receivable" });
      }
      // Un producto que se controla por lote se recibe CON su lote y su
      // caducidad (Carlos, 2026-09-15): son las mismas dos reglas con las que
      // la entrada confirma (`line-resolver`). Exigirlas aquí y no allá evita
      // la carga que se descubre tarde — la recepción confirmada, la compra
      // registrada, y la entrada rebotando por un lote que nadie anotó.
      const hoy = await hoyDeCaducidad(tx, user.tenantId);
      recepcion.lines.forEach((linea, index) => {
        if (!linea.purchaseOrderLine.product.tracksLots) return;
        if ((linea.lotCode ?? "") === "") {
          throw new UnprocessableEntityException({
            message: "purchase_orders.lot_required",
            args: { field: `lines.${index + 1}.lotCode`, line: index + 1 },
          });
        }
        if (linea.expiresAt === null) {
          throw new UnprocessableEntityException({
            message: "purchase_orders.expiry_required",
            args: { field: `lines.${index + 1}.expiresAt`, line: index + 1 },
          });
        }
        // La caducidad pudo pasar mientras la recepción era borrador.
        assertCaducidadDeEntrada(linea.expiresAt, index + 1, `lines.${index + 1}.expiresAt`, hoy);
      });
      const bloqueadas = new Map((await lineasBloqueadas(tx, orderId)).map((l) => [l.id, l]));
      // Varias líneas de la recepción pueden apuntar a la misma línea de la
      // orden (dos lotes): se suma por línea de orden antes de comparar.
      const porLineaDeOrden = new Map<string, Prisma.Decimal>();
      for (const linea of recepcion.lines) {
        porLineaDeOrden.set(
          linea.purchaseOrderLineId,
          (porLineaDeOrden.get(linea.purchaseOrderLineId) ?? new Prisma.Decimal(0)).plus(
            linea.quantity,
          ),
        );
      }
      for (const [index, linea] of recepcion.lines.entries()) {
        const deOrden = bloqueadas.get(linea.purchaseOrderLineId);
        if (deOrden === undefined || deOrden.closedShort) {
          throw new UnprocessableEntityException({
            message: "purchase_orders.line_closed_short",
            args: { field: `lines.${index + 1}.quantity`, line: index + 1 },
          });
        }
        const pendiente = deOrden.quantityOrdered.minus(deOrden.quantityReceived);
        const total = porLineaDeOrden.get(linea.purchaseOrderLineId) ?? new Prisma.Decimal(0);
        if (total.greaterThan(pendiente)) {
          throw new UnprocessableEntityException({
            message: "purchase_orders.over_receipt",
            args: {
              field: `lines.${index + 1}.quantity`,
              line: index + 1,
              pending: pendiente.toString(),
            },
          });
        }
      }
      for (const [lineaId, cantidad] of porLineaDeOrden) {
        // `quantity_received` es de las dos columnas que el trigger deja mover.
        await tx.purchaseOrderLine.update({
          where: { id: lineaId },
          data: { quantityReceived: { increment: cantidad } },
        });
      }
      const estado = await this.orders.rederivarEstado(tx, user.tenantId, orderId);
      // El sello lleva el estado esperado DENTRO del UPDATE: la red de atrás
      // del candado de `assertDraft`. Si ya no es borrador, todo se deshace.
      const selladas = await tx.purchaseReceipt.updateMany({
        where: { id: receiptId, tenantId: user.tenantId, status: "draft" },
        data: { status: "confirmed", confirmedAt: new Date(), confirmedBy: user.userId },
      });
      if (selladas.count !== 1) {
        throw new ConflictException({ message: "purchase_orders.receipt_not_draft" });
      }
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "purchase_receipts.confirm",
        resourceType: "purchase_receipt",
        resourceId: receiptId,
        after: {
          folio: recepcion.folio,
          order: recepcion.purchaseOrder.folio,
          orderStatus: estado,
        },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return this.detailFrom(await this.buscar(tx, user.tenantId, orderId, receiptId));
    });
  }

  /**
   * ANULAR: un borrador se anula sin más; una confirmada devuelve lo recibido
   * a la orden (con el mismo lock) y rederiva el estado — una orden
   * `received` vuelve a `partially_received`. Facturada, no: la compra que la
   * facturó ya cuenta con ella (409); anular esa compra la libera primero.
   */
  async cancel(
    user: AuthUser,
    orderId: string,
    receiptId: string,
    input: CancelPurchaseReceiptDto,
    meta: RequestMeta,
    scope?: UserScope,
  ): Promise<PurchaseReceiptDetail> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      // F10-SEC2-27 (r3-2) — el estado se lee con la recepción ya tomada: la
      // segunda anulación ve `canceled`, y la que llega mientras se registra
      // su compra ve la compra.
      await bloquearRecepcion(tx, user.tenantId, receiptId);
      const recepcion = await this.buscar(tx, user.tenantId, orderId, receiptId, scope);
      if (recepcion.status === "canceled") {
        throw new ConflictException({ message: "purchase_orders.receipt_already_canceled" });
      }
      if (recepcion.purchase !== null && recepcion.purchase.status !== "canceled") {
        throw new ConflictException({ message: "purchase_orders.receipt_invoiced" });
      }
      if (recepcion.status === "confirmed") {
        await lineasBloqueadas(tx, orderId);
        for (const linea of recepcion.lines) {
          await tx.purchaseOrderLine.update({
            where: { id: linea.purchaseOrderLineId },
            data: { quantityReceived: { decrement: linea.quantity } },
          });
        }
        if (
          (RECIBIBLES as readonly string[]).includes(recepcion.purchaseOrder.status) ||
          recepcion.purchaseOrder.status === "received"
        ) {
          await this.orders.rederivarEstado(tx, user.tenantId, orderId);
        }
      }
      // El estado que se leyó viaja DENTRO del UPDATE: la red de atrás del
      // candado de arriba.
      const anuladas = await tx.purchaseReceipt.updateMany({
        where: { id: receiptId, tenantId: user.tenantId, status: recepcion.status },
        data: {
          status: "canceled",
          canceledAt: new Date(),
          canceledBy: user.userId,
          cancelReason: input.reason,
        },
      });
      if (anuladas.count !== 1) {
        throw new ConflictException({ message: "purchase_orders.receipt_already_canceled" });
      }
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "purchase_receipts.cancel",
        resourceType: "purchase_receipt",
        resourceId: receiptId,
        before: { status: recepcion.status },
        after: { status: "canceled", reason: input.reason },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return this.detailFrom(await this.buscar(tx, user.tenantId, orderId, receiptId));
    });
  }

  /**
   * La recepción de ESTA orden, o 404. Con `scope` (lo que llega del
   * controller), la de una orden de otra sucursal es el MISMO 404, antes que
   * cualquier 409 por su estado (F10-SEC2-09). Sin `scope`, una llamada interna.
   */
  async buscar(
    tx: Prisma.TransactionClient,
    tenantId: string,
    orderId: string,
    receiptId: string,
    scope?: UserScope,
  ) {
    const recepcion = await tx.purchaseReceipt.findFirst({
      where: { id: receiptId, tenantId, purchaseOrderId: orderId },
      include: DETALLE,
    });
    if (recepcion === null) {
      throw new NotFoundException({ message: "purchase_orders.receipt_not_found" });
    }
    assertRecordInScope(
      scope,
      recepcion.purchaseOrder.warehouseId,
      "purchase_orders.receipt_not_found",
    );
    return recepcion;
  }

  /**
   * La recepción, si sigue siendo borrador; 409 si no. La usan solo caminos
   * que escriben (cabecera, líneas y confirmar), así que BLOQUEA la fila antes
   * de leer el estado (F10-SEC2-27): las líneas que se guardan mientras otro
   * confirma esperan y después rebotan, en vez de quedar en el papel con otra
   * cantidad que la que se sumó a la orden.
   */
  private async assertDraft(
    tx: Prisma.TransactionClient,
    tenantId: string,
    orderId: string,
    receiptId: string,
    scope?: UserScope,
  ) {
    await bloquearRecepcion(tx, tenantId, receiptId);
    const recepcion = await this.buscar(tx, tenantId, orderId, receiptId, scope);
    if (recepcion.status !== "draft") {
      throw new ConflictException({ message: "purchase_orders.receipt_not_draft" });
    }
    return recepcion;
  }

  detailFrom(r: FilaDetallada): PurchaseReceiptDetail {
    const fecha = (d: Date | null) => (d === null ? null : d.toISOString().slice(0, 10));
    return {
      id: r.id,
      folio: r.folio,
      status: r.status,
      purchaseOrderId: r.purchaseOrderId,
      orderFolio: r.purchaseOrder.folio,
      orderDate: r.purchaseOrder.orderDate.toISOString().slice(0, 10),
      orderStatus: r.purchaseOrder.status,
      receivedDate: fecha(r.receivedDate) as string,
      packingSlip: r.packingSlip,
      notes: r.notes,
      purchase: r.purchase,
      lines: r.lines.map((l) => ({
        id: l.id,
        lineNo: l.lineNo,
        purchaseOrderLineId: l.purchaseOrderLineId,
        orderLineNo: l.purchaseOrderLine.lineNo,
        productId: l.purchaseOrderLine.product.id,
        productSku: l.purchaseOrderLine.product.sku,
        description: l.purchaseOrderLine.description,
        presentationName: l.purchaseOrderLine.presentation?.name ?? null,
        // Sin presentación la cantidad va en unidad base, y ahí manda la
        // categoría de la unidad: `count` no admite medias piezas.
        allowFractionalInput:
          l.purchaseOrderLine.presentation?.allowFractionalInput ??
          derivesFractionalInput(l.purchaseOrderLine.product.baseUnit),
        tracksLots: l.purchaseOrderLine.product.tracksLots,
        quantityOrdered: l.purchaseOrderLine.quantityOrdered.toString(),
        quantityReceived: l.purchaseOrderLine.quantityReceived.toString(),
        pending: pendingQuantity(
          l.purchaseOrderLine.quantityOrdered.toString(),
          l.purchaseOrderLine.quantityReceived.toString(),
        ),
        quantity: l.quantity.toString(),
        lotCode: l.lotCode,
        expiresAt: fecha(l.expiresAt),
        notes: l.notes,
      })),
      createdAt: r.createdAt.toISOString(),
      confirmedAt: r.confirmedAt?.toISOString() ?? null,
      canceledAt: r.canceledAt?.toISOString() ?? null,
      cancelReason: r.cancelReason,
    };
  }
}
