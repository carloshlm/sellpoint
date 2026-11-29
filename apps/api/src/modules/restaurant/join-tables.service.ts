import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { RESTAURANT_SEATS_MAX, type RestaurantOrderDetail } from "@sellpoint/shared";
import { I18nService } from "nestjs-i18n";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";
import { EntitlementsService } from "../billing/entitlements.service";
import { allowNegativeStock } from "../pos/stock-policy";
import type { JoinTableDto } from "./dto/orders.dto";
import {
  assertAbierta,
  bloquearCuenta,
  bloquearCuentas,
  type CuentaBloqueada,
  detalleDeCuenta,
} from "./order-detail";
import { enElAlcance, sucursalEnElAlcance } from "./scope";
import {
  bloquearMesa,
  folioLocale,
  type MesaBloqueada,
  mesaOcupadaPor,
  ocupanteDeLaMesa,
} from "./table-lock";

type Tx = Prisma.TransactionClient;

/**
 * F9-RESTO-36 — unir mesas.
 *
 * Carlos (2026-11-28): «Y que tal si el cliente quiere juntar dos mesas?». Se
 * une OTRA mesa a la cuenta abierta de esta: la mesa unida queda ocupada por
 * la cuenta principal y se libera SOLA cuando esa cuenta deja de estar
 * abierta (la ocupación es derivada, `TableOccupancyService`). La mesa unida
 * no se desactiva, y separarla la deja libre otra vez (sus renglones se
 * quedan en la cuenta).
 *
 * ── Unir una mesa que ya tiene su cuenta: fusionar ─────────────────────
 *
 * Si la otra mesa tiene su propia cuenta abierta, esa cuenta se SUMA a esta,
 * solo si todavía no pidió la cuenta (ninguna cuenta a pagar viva, pendiente
 * o cobrada: 409 `restaurant.join_has_checks`), porque lo que ya espera a la
 * caja o ya se cobró no se puede mudar de cotización. Al sumarse:
 *  - sus renglones (anulados también, son su historia) pasan a esta cuenta
 *    con `line_no` nuevos y sin huecos, después del último, en su orden;
 *  - su persona N pasa a ser la persona N + las personas de esta cuenta (lo
 *    compartido sigue compartido), y las personas se suman (tope de 30: 422
 *    `restaurant.too_many_guests`);
 *  - las mesas que estaban unidas a ella pasan a esta, y su mesa también;
 *  - queda `canceled` con el motivo «Se unió a la cuenta CTA-000002», en el
 *    idioma de los folios del negocio (se GUARDA, como las anotaciones de la
 *    venta), y `canceled_by` = quien une.
 * Lo comprometido de existencias no cambia: los mismos renglones siguen en
 * una cuenta abierta de la misma sucursal.
 *
 * ── Los candados ───────────────────────────────────────────────────────
 *
 * Aquí no se toca ninguna cotización. Se toman las DOS cuentas con `FOR
 * UPDATE` en orden de id (`bloquearCuentas`: dos meseros que unen A←B y B←A
 * al mismo tiempo se forman en la misma cuenta, y el segundo encuentra la
 * suya ya sumada: 409 `restaurant.order_not_open`), después la fila de la
 * mesa (`bloquearMesa`), y TODO se revalida con lo leído bajo candado. La
 * cuenta propia de la mesa se lee antes sin candado, solo para saber cuál
 * tomar; si bajo el candado de la mesa aparece otra (alguien la abrió
 * mientras), es 409 `restaurant.table_busy` en lugar de pedirla tarde: nadie
 * que tenga una mesa espera por una cuenta (`table-lock.ts`).
 */
@Injectable()
export class JoinTablesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    private readonly auditService: AuditService,
    private readonly i18n: I18nService,
  ) {}

  async join(
    user: AuthUser,
    scope: UserScope,
    orderId: string,
    dto: JoinTableDto,
    meta: RequestMeta,
  ): Promise<RestaurantOrderDetail> {
    const allowNegative = await allowNegativeStock(this.entitlements, this.prisma, user.tenantId);
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      // Sin candado: solo para saber qué cuentas tomar.
      const vista = await tx.restaurantTable.findFirst({
        where: { id: dto.tableId, tenantId: user.tenantId, ...enElAlcance(scope) },
        select: { id: true },
      });
      if (vista === null) {
        throw new NotFoundException({ message: "restaurant.table_not_found" });
      }
      const suya = await tx.restaurantOrder.findFirst({
        where: { tenantId: user.tenantId, tableId: vista.id, status: "open" },
        select: { id: true },
      });

      const tomadas = await bloquearCuentas(
        tx,
        user.tenantId,
        suya === null ? [orderId] : [orderId, suya.id],
      );
      const cuenta = tomadas.get(orderId);
      if (cuenta === undefined || !sucursalEnElAlcance(scope, cuenta.warehouseId)) {
        throw new NotFoundException({ message: "restaurant.order_not_found" });
      }
      assertAbierta(cuenta);

      const mesa = await bloquearMesa(tx, user.tenantId, vista.id);
      if (mesa === null) {
        throw new NotFoundException({ message: "restaurant.table_not_found" });
      }
      if (!mesa.isActive) {
        throw new UnprocessableEntityException({ message: "restaurant.table_inactive" });
      }
      if (mesa.warehouseId !== cuenta.warehouseId) {
        throw new UnprocessableEntityException({ message: "restaurant.table_other_warehouse" });
      }
      if (mesa.id === cuenta.tableId || mesa.joinedToOrderId === cuenta.id) {
        throw new UnprocessableEntityException({ message: "restaurant.table_already_joined" });
      }
      if (mesa.joinedToOrderId !== null) {
        const otra = await tx.restaurantOrder.findFirst({
          where: { id: mesa.joinedToOrderId, tenantId: user.tenantId, status: "open" },
          select: { id: true, folio: true },
        });
        if (otra !== null) {
          throw mesaOcupadaPor("restaurant.table_joined", otra);
        }
      }

      const propia = await tx.restaurantOrder.findFirst({
        where: { tenantId: user.tenantId, tableId: mesa.id, status: "open" },
        select: { id: true },
      });
      const fusionada = propia === null ? undefined : tomadas.get(propia.id);
      if (propia !== null && fusionada === undefined) {
        throw mesaOcupadaPor(
          "restaurant.table_busy",
          await ocupanteDeLaMesa(tx, user.tenantId, mesa.id),
        );
      }
      if (fusionada === undefined) {
        await this.unirLibre(tx, user, cuenta, mesa, meta);
      } else {
        await this.fusionar(tx, user, cuenta, fusionada, mesa, meta);
      }
      return detalleDeCuenta(tx, user.tenantId, cuenta.id, null, { allowNegative });
    });
  }

  /**
   * Separar una mesa unida: queda libre otra vez. Lo que se pidió se queda en
   * la cuenta (no se sabe qué fue de quién). La mesa no unida a ESTA cuenta →
   * 404 `restaurant.table_not_joined`.
   */
  async unjoin(
    user: AuthUser,
    scope: UserScope,
    orderId: string,
    tableId: string,
    meta: RequestMeta,
  ): Promise<RestaurantOrderDetail> {
    const allowNegative = await allowNegativeStock(this.entitlements, this.prisma, user.tenantId);
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const cuenta = await bloquearCuenta(tx, user.tenantId, scope, orderId);
      assertAbierta(cuenta);
      const mesa = await bloquearMesa(tx, user.tenantId, tableId);
      if (mesa === null || mesa.joinedToOrderId !== cuenta.id) {
        throw new NotFoundException({ message: "restaurant.table_not_joined" });
      }
      await tx.restaurantTable.update({
        where: { id: mesa.id },
        data: { joinedToOrderId: null, updatedBy: user.userId },
      });
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "restaurant.order.unjoin",
        resourceType: "restaurant_order",
        resourceId: cuenta.id,
        before: { folio: cuenta.folio, joinedTableId: mesa.id },
        after: { folio: cuenta.folio, joinedTableId: null },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return detalleDeCuenta(tx, user.tenantId, cuenta.id, null, { allowNegative });
    });
  }

  /** La mesa no tenía cuenta: solo apunta a esta (un puntero viejo se pisa). */
  private async unirLibre(
    tx: Tx,
    user: AuthUser,
    cuenta: CuentaBloqueada,
    mesa: MesaBloqueada,
    meta: RequestMeta,
  ): Promise<void> {
    await tx.restaurantTable.update({
      where: { id: mesa.id },
      data: { joinedToOrderId: cuenta.id, updatedBy: user.userId },
    });
    await this.auditService.record(tx, {
      tenantId: user.tenantId,
      userId: user.userId,
      action: "restaurant.order.join",
      resourceType: "restaurant_order",
      resourceId: cuenta.id,
      before: { folio: cuenta.folio, joinedTableId: null },
      after: { folio: cuenta.folio, joinedTableId: mesa.id },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  }

  /** La mesa tenía su cuenta abierta: se suma a esta (ver el docblock de la clase). */
  private async fusionar(
    tx: Tx,
    user: AuthUser,
    principal: CuentaBloqueada,
    fusionada: CuentaBloqueada,
    mesa: MesaBloqueada,
    meta: RequestMeta,
  ): Promise<void> {
    // Viva = pendiente o cobrada: su cotización no está cancelada. Se lee el
    // estado sin tomar la cotización (no se modifica ninguna): con la cuenta
    // tomada, nadie emite otra cuenta a pagar de ella.
    const vivas = await tx.restaurantCheck.count({
      where: {
        orderId: fusionada.id,
        tenantId: user.tenantId,
        canceledAt: null,
        quote: { status: { not: "canceled" } },
      },
    });
    if (vivas > 0) {
      throw new ConflictException({
        message: "restaurant.join_has_checks",
        args: { folio: fusionada.folio },
        folio: fusionada.folio,
        orderId: fusionada.id,
      });
    }
    const personas = principal.guests + fusionada.guests;
    if (personas > RESTAURANT_SEATS_MAX) {
      throw new UnprocessableEntityException({
        message: "restaurant.too_many_guests",
        args: { max: RESTAURANT_SEATS_MAX },
      });
    }

    const ultimo = await tx.restaurantOrderLine.aggregate({
      where: { orderId: principal.id },
      _max: { lineNo: true },
    });
    const desde = (ultimo._max.lineNo ?? 0) + 1;
    // Sus renglones, en su orden, después del último de esta cuenta; la
    // persona se corre y lo compartido sigue compartido. Un renglón anulado
    // pudo quedar con una persona que ya no está (F9-RESTO-35 lo permite): si
    // al correrla pasara de 30, queda sin persona. Ninguno va en una cuenta a
    // pagar viva; los que apuntaban a una cancelada se sueltan de ella.
    const movidos = await tx.$executeRaw`
      UPDATE restaurant_order_lines l
         SET order_id   = ${principal.id}::uuid,
             line_no    = ${desde}::int + x.n - 1,
             seat       = CASE
                            WHEN l.seat IS NULL THEN NULL
                            WHEN l.seat + ${principal.guests}::int > ${RESTAURANT_SEATS_MAX}::int THEN NULL
                            ELSE l.seat + ${principal.guests}::int
                          END,
             check_id   = NULL,
             updated_at = transaction_timestamp()
        FROM (
          SELECT id, row_number() OVER (ORDER BY line_no, id)::int AS n
            FROM restaurant_order_lines
           WHERE order_id = ${fusionada.id}::uuid AND tenant_id = ${user.tenantId}::uuid
        ) x
       WHERE l.id = x.id`;

    const ahora = new Date();
    const mesasMovidas = await tx.restaurantTable.findMany({
      where: { tenantId: user.tenantId, joinedToOrderId: fusionada.id },
      select: { id: true },
      orderBy: { id: "asc" },
    });
    await tx.restaurantTable.updateMany({
      where: { tenantId: user.tenantId, joinedToOrderId: fusionada.id },
      data: { joinedToOrderId: principal.id, updatedBy: user.userId },
    });
    await tx.restaurantTable.update({
      where: { id: mesa.id },
      data: { joinedToOrderId: principal.id, updatedBy: user.userId },
    });
    await tx.restaurantOrder.update({
      where: { id: principal.id },
      data: { guests: personas },
    });
    await tx.restaurantCheck.updateMany({
      where: { orderId: fusionada.id, tenantId: user.tenantId, canceledAt: null },
      data: { canceledAt: ahora },
    });
    const motivo = this.i18n.translate("restaurant.mergedInto", {
      lang: folioLocale(principal.folio),
      args: { folio: principal.folio },
    }) as string;
    await tx.restaurantOrder.update({
      where: { id: fusionada.id },
      data: {
        status: "canceled",
        canceledAt: ahora,
        canceledBy: user.userId,
        cancelReason: motivo,
      },
    });
    // F9-RESTO-43: la sumada deja su propia línea de «cancelada», con el
    // molde de cancelar (`OrdersService.cancel`), para que su historia no
    // dependa de buscarla en la línea de la principal. Ninguna cotización se
    // cancela aquí: con una cuenta a pagar viva no se fusiona (409 arriba).
    await this.auditService.record(tx, {
      tenantId: user.tenantId,
      userId: user.userId,
      action: "restaurant.order.cancel",
      resourceType: "restaurant_order",
      resourceId: fusionada.id,
      before: { folio: fusionada.folio, status: "open" },
      after: {
        status: "canceled",
        reason: motivo,
        quotesCanceled: [],
        mergedInto: { orderId: principal.id, folio: principal.folio },
      },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    await this.auditService.record(tx, {
      tenantId: user.tenantId,
      userId: user.userId,
      action: "restaurant.order.merge",
      resourceType: "restaurant_order",
      resourceId: principal.id,
      before: {
        folio: principal.folio,
        guests: principal.guests,
        mergedOrderId: fusionada.id,
        mergedFolio: fusionada.folio,
        mergedGuests: fusionada.guests,
      },
      after: {
        folio: principal.folio,
        guests: personas,
        joinedTableIds: [mesa.id, ...mesasMovidas.map((m) => m.id)],
        linesMoved: movidos,
      },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  }
}
