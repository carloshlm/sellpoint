import { randomUUID } from "node:crypto";
import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { ModuleKey, RestaurantOrderDetail } from "@sellpoint/shared";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";
import { EntitlementsService } from "../billing/entitlements.service";
import { nextFolio } from "../inventory/folio";
import { SalesService } from "../pos/sales.service";
import { allowNegativeStock } from "../pos/stock-policy";
import type { ReasonDto } from "./dto/orders.dto";
import { cancelarCuentaAbierta, cerrarCuentaAbierta, saldoDeCuenta } from "./order-balance";
import {
  assertAbierta,
  bloquearCuenta,
  type CuentaBloqueada,
  detalleDeCuenta,
  tomarCotizaciones,
} from "./order-detail";
import { checkStatus } from "./order-state";
import { enElAlcance } from "./scope";

type Tx = Prisma.TransactionClient;

/** El origen que la caja guarda en la cotización, sin saber qué es. */
const SOURCE_MODULE = "restaurant" as const satisfies ModuleKey;

/**
 * El motivo más corto para anular un cobro: el mismo que exige la caja para
 * anular una venta (`cancelSaleSchema`), porque se guarda en ella.
 */
const VOID_CHARGE_REASON_MIN = 3;

/** La cuenta a pagar bajo el candado de la cuenta abierta. */
interface CuentaAPagar {
  id: string;
  checkNo: number;
  label: string | null;
  canceledAt: Date | null;
  quoteId: string;
  quote: { folio: string; status: "open" | "loaded" | "canceled" };
}

/**
 * F10-RESTO-CUENTAS — corregir una cuenta a pagar desde «Cuentas por cobrar»
 * de la mesa, una por una.
 *
 * ── Cancelar una por cobrar ─────────────────────────────────────────────
 *
 * Ya no se cobra: su cotización se cancela, la cuenta a pagar también, y sus
 * renglones quedan ANULADOS con el motivo (sin cuenta a pagar, como exige
 * `restaurant_order_lines_voided_not_billed`). Después, la regla de «¿se
 * cierra?» de la venta (`saldoDeCuenta`): si ya no queda nada por cobrar y
 * algo se cobró, la mesa se CIERRA como al cobrar la última; si no se cobró
 * nada, se CANCELA con ese motivo; si quedan renglones sin cuenta, sigue
 * abierta. Una cobrada → 409 (se corrige con «Anular cobro»); una ya
 * cancelada → el detalle sin cambios. Los candados, en el orden del módulo:
 * su cotización y después la cuenta abierta (`tomarCotizaciones`).
 *
 * ── Anular el cobro de una cobrada ──────────────────────────────────────
 *
 * Su venta se anula igual que en el historial (`anularParaModulo`: el
 * efectivo sale del esperado del turno, o del turno abierto de quien anula si
 * el del cobro ya cerró, y el inventario regresa) y la cuenta
 * vuelve a «Por cobrar». No se REABRE: una cotización solo tiene una venta,
 * aunque esté anulada (`sales.quote_id` es UNIQUE). Se RE-EMITE: la cuenta
 * vieja queda cancelada con su cotización `loaded` (la de la venta anulada),
 * y una cuenta nueva con el mismo número y la misma etiqueta trae una copia de
 * esa cotización con folio `COT` nuevo, que se cobra tal cual; los renglones
 * se mudan a ella. Si la venta ya se había anulado en el historial («Volver a
 * cobrar»), solo se re-emite. Solo con la mesa abierta: cerrada, lo cobrado
 * se corrige en el historial de ventas, como siempre.
 *
 * Todo en UNA transacción: si algo falla (el cajón no alcanza, la mesa se
 * cerró mientras tanto, el doble clic), se deshace también la anulación de
 * la venta.
 */
@Injectable()
export class CheckCorrectionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sales: SalesService,
    private readonly entitlements: EntitlementsService,
    private readonly auditService: AuditService,
  ) {}

  /** Cancelar una cuenta por cobrar con su motivo (422 sin él). */
  async cancel(
    user: AuthUser,
    scope: UserScope,
    orderId: string,
    checkId: string,
    dto: ReasonDto,
    meta: RequestMeta,
  ): Promise<RestaurantOrderDetail> {
    const motivo = dto.reason?.trim() ?? "";
    if (motivo === "") {
      throw new UnprocessableEntityException({ message: "restaurant.cancel_reason_required" });
    }
    const allowNegative = await allowNegativeStock(this.entitlements, this.prisma, user.tenantId);
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      // La cotización ANTES que la cuenta abierta, en el orden de la venta: si
      // la caja la está cobrando, aquí se espera y la relectura la encuentra
      // cobrada. Una cuenta a pagar nunca cambia de cotización.
      const suya = await tx.restaurantCheck.findFirst({
        where: { id: checkId, orderId, tenantId: user.tenantId },
        select: { quoteId: true },
      });
      if (suya !== null) {
        await tomarCotizaciones(tx, user.tenantId, [suya.quoteId]);
      }
      const cuenta = await bloquearCuenta(tx, user.tenantId, scope, orderId);
      assertAbierta(cuenta);
      const aPagar = await cuentaAPagar(tx, user.tenantId, cuenta.id, checkId);
      const estado = checkStatus(aPagar);
      if (estado === "charged") {
        throw new ConflictException({ message: "restaurant.check_already_charged" });
      }
      if (estado === "pending") {
        await this.cancelarPendiente(tx, user, cuenta, aPagar, motivo, meta);
      }
      return detalleDeCuenta(tx, user.tenantId, cuenta.id, null, { allowNegative });
    });
  }

  /**
   * Anular el cobro de una cuenta cobrada, con su motivo (de 3 a 200), y
   * dejarla otra vez por cobrar con un folio nuevo.
   *
   * ── El orden de los candados (la excepción documentada) ────────────────
   *
   * Turno → venta → inventario → cotización → cuenta abierta. Es el orden de
   * un COBRO: la venta toma el turno (`FOR SHARE`), su cotización, el
   * inventario y, en el gancho, la cuenta abierta. Aquí la caja anula
   * primero con sus candados (`anularParaModulo`: el turno `FOR UPDATE`, la
   * venta, el inventario) y el módulo toma lo suyo DESPUÉS, en su orden de
   * siempre (cotización → cuenta). Con eso, anular mientras la caja cobra
   * OTRA cuenta del mismo turno se forma en el turno; contra un «Rehacer» o
   * un doble clic se forma en la cotización o en la cuenta, y nadie espera a
   * alguien que lo espera a él (sin 40P01).
   */
  async voidCharge(
    user: AuthUser,
    scope: UserScope,
    orderId: string,
    checkId: string,
    dto: ReasonDto,
    meta: RequestMeta,
  ): Promise<RestaurantOrderDetail> {
    const motivo = dto.reason?.trim() ?? "";
    if (motivo.length < VOID_CHARGE_REASON_MIN) {
      throw new UnprocessableEntityException({
        message: "restaurant.void_charge_reason_required",
      });
    }
    const allowNegative = await allowNegativeStock(this.entitlements, this.prisma, user.tenantId);
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      // ── La revisión previa, sin candados ──────────────────────────────
      const previa = await tx.restaurantCheck.findFirst({
        where: { id: checkId, orderId, tenantId: user.tenantId, order: enElAlcance(scope) },
        select: {
          canceledAt: true,
          quoteId: true,
          order: { select: { status: true } },
          quote: {
            select: { status: true, sale: { select: { id: true, folio: true, status: true } } },
          },
        },
      });
      if (previa === null) {
        throw new NotFoundException({ message: "restaurant.check_not_found" });
      }
      const venta = previa.quote.sale;
      if (previa.canceledAt !== null || previa.quote.status !== "loaded" || venta === null) {
        throw new ConflictException({ message: "restaurant.check_not_charged" });
      }
      if (previa.order.status !== "open") {
        throw new ConflictException({
          message: "restaurant.void_needs_open_order",
          args: { folio: venta.folio },
          folio: venta.folio,
        });
      }

      // ── La venta, con los candados de la caja: turno → venta → inventario
      // Si otra petición la anuló mientras tanto (el doble clic, el
      // historial), no hay nada que anular: se sigue, y la relectura de abajo
      // decide.
      const anulada =
        venta.status === "completed" &&
        (await this.sales.anularParaModulo(tx, user, venta.id, { reason: motivo })) === "canceled";

      // ── Lo del módulo, en su orden: cotización → cuenta abierta ───────
      await tomarCotizaciones(tx, user.tenantId, [previa.quoteId]);
      const cuenta = await bloquearCuenta(tx, user.tenantId, scope, orderId);
      assertAbierta(cuenta);
      const vieja = await cuentaAPagar(tx, user.tenantId, cuenta.id, checkId);
      // Ya re-emitida (el doble clic, o quien llegó primero): nada que anular.
      if (vieja.canceledAt !== null || vieja.quote.status !== "loaded") {
        throw new ConflictException({ message: "restaurant.check_not_charged" });
      }

      // ── Re-emitir: primero se cancela la vieja (el índice único parcial
      // de `check_no` es entre las vivas) y después nace la nueva.
      await tx.restaurantCheck.update({
        where: { id: vieja.id },
        data: { canceledAt: new Date() },
      });
      const nueva = await this.reemitir(tx, user, cuenta.id, vieja);
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "restaurant.check.void_charge",
        resourceType: "restaurant_check",
        resourceId: vieja.id,
        before: {
          orderFolio: cuenta.folio,
          checkNo: vieja.checkNo,
          folio: vieja.quote.folio,
          saleFolio: venta.folio,
        },
        after: { reason: motivo, saleCanceled: anulada, checkId: nueva.id, folio: nueva.folio },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return detalleDeCuenta(tx, user.tenantId, cuenta.id, null, { allowNegative });
    });
  }

  /**
   * La cuenta por cobrar deja de cobrarse: su cotización y ella canceladas,
   * sus renglones anulados con el motivo. Después, ¿se cierra la mesa?
   */
  private async cancelarPendiente(
    tx: Tx,
    user: AuthUser,
    cuenta: CuentaBloqueada,
    aPagar: CuentaAPagar,
    motivo: string,
    meta: RequestMeta,
  ): Promise<void> {
    const ahora = new Date();
    // La cotización ya está tomada: nadie la cobra en medio. El `count` es la
    // red por si algún día se llama sin tomarla.
    const { count } = await tx.quote.updateMany({
      where: { id: aPagar.quoteId, tenantId: user.tenantId, status: "open" },
      data: { status: "canceled", canceledAt: ahora, canceledBy: user.userId },
    });
    if (count !== 1) {
      throw new ConflictException({ message: "restaurant.check_already_charged" });
    }
    await tx.restaurantCheck.update({
      where: { id: aPagar.id },
      data: { canceledAt: ahora },
    });
    const anulados = await tx.restaurantOrderLine.updateMany({
      where: { checkId: aPagar.id, tenantId: user.tenantId, voidedAt: null },
      data: { voidedAt: ahora, voidedBy: user.userId, voidReason: motivo, checkId: null },
    });
    await this.auditService.record(tx, {
      tenantId: user.tenantId,
      userId: user.userId,
      action: "restaurant.check.cancel",
      resourceType: "restaurant_check",
      resourceId: aPagar.id,
      before: { orderFolio: cuenta.folio, checkNo: aPagar.checkNo, folio: aPagar.quote.folio },
      after: { reason: motivo, voidedLines: anulados.count },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });

    // La misma regla de la venta: sin nada por cobrar, la mesa no sigue abierta.
    const saldo = await saldoDeCuenta(tx, user.tenantId, cuenta.id);
    if (saldo.pendingLines > 0) return;
    if (saldo.chargedChecks > 0) {
      await cerrarCuentaAbierta(tx, this.auditService, {
        tenantId: user.tenantId,
        userId: user.userId,
        orderId: cuenta.id,
        folio: cuenta.folio,
        closedAt: ahora,
        after: { canceledCheck: aPagar.quote.folio },
        meta,
      });
      return;
    }
    await cancelarCuentaAbierta(tx, this.auditService, {
      tenantId: user.tenantId,
      userId: user.userId,
      orderId: cuenta.id,
      folio: cuenta.folio,
      canceledAt: ahora,
      reason: motivo,
      quotesCanceled: [aPagar.quoteId],
      meta,
    });
  }

  /**
   * La cuenta nueva con una copia de la cotización vieja: los mismos
   * renglones (con su `source_ref`, el renglón de la cuenta), impuestos,
   * canal y la marca «tal cual», con folio nuevo y el `source_ref` apuntando
   * a ella. El folio va al final: el candado de la serie dura hasta el
   * COMMIT y todas las cotizaciones del negocio esperan en él.
   */
  private async reemitir(
    tx: Tx,
    user: AuthUser,
    orderId: string,
    vieja: CuentaAPagar,
  ): Promise<{ id: string; folio: string }> {
    const fuente = await tx.quote.findUniqueOrThrow({
      where: { id: vieja.quoteId },
      select: {
        warehouseId: true,
        total: true,
        taxMode: true,
        taxTotal: true,
        note: true,
        channelId: true,
        taxes: {
          orderBy: { sortOrder: "asc" },
          select: {
            code: true,
            name: true,
            rate: true,
            base: true,
            amount: true,
            sortOrder: true,
          },
        },
        lines: {
          orderBy: { lineNo: "asc" },
          select: {
            lineNo: true,
            kind: true,
            productId: true,
            serviceId: true,
            presentationId: true,
            sourceModule: true,
            sourceRef: true,
            description: true,
            quantity: true,
            unitPrice: true,
            lineTotal: true,
            taxAmount: true,
            taxGroupCode: true,
            taxRates: true,
          },
        },
      },
    });
    const checkId = randomUUID();
    const folio = await nextFolio(tx, user.tenantId, "quote");
    const cotizacion = await tx.quote.create({
      data: {
        tenantId: user.tenantId,
        folio,
        warehouseId: fuente.warehouseId,
        total: fuente.total,
        taxMode: fuente.taxMode,
        taxTotal: fuente.taxTotal,
        note: fuente.note,
        ...(fuente.channelId !== null && { channelId: fuente.channelId }),
        chargeAsIs: true,
        createdBy: user.userId,
        sourceModule: SOURCE_MODULE,
        sourceRef: checkId,
        taxes: { create: fuente.taxes.map((t) => ({ tenantId: user.tenantId, ...t })) },
        lines: {
          create: fuente.lines.map((l) => ({
            tenantId: user.tenantId,
            ...l,
            taxRates: l.taxRates as Prisma.InputJsonValue,
          })),
        },
      },
      select: { id: true },
    });
    await tx.restaurantCheck.create({
      data: {
        id: checkId,
        tenantId: user.tenantId,
        orderId,
        checkNo: vieja.checkNo,
        label: vieja.label,
        quoteId: cotizacion.id,
        createdBy: user.userId,
      },
    });
    await tx.restaurantOrderLine.updateMany({
      where: { checkId: vieja.id, tenantId: user.tenantId },
      data: { checkId },
    });
    return { id: checkId, folio };
  }
}

/** La cuenta a pagar de ESTA cuenta abierta, leída bajo su candado; de otra → 404. */
async function cuentaAPagar(
  tx: Tx,
  tenantId: string,
  orderId: string,
  checkId: string,
): Promise<CuentaAPagar> {
  const aPagar = await tx.restaurantCheck.findFirst({
    where: { id: checkId, orderId, tenantId },
    select: {
      id: true,
      checkNo: true,
      label: true,
      canceledAt: true,
      quoteId: true,
      quote: { select: { folio: true, status: true } },
    },
  });
  if (aPagar === null) {
    throw new NotFoundException({ message: "restaurant.check_not_found" });
  }
  return aPagar;
}
