import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  endOfDayUtc,
  type RestaurantOrderDetail,
  type RestaurantOrderList,
  type RestaurantOrderSale,
  type RestaurantOrderStatus,
  startOfDayUtc,
} from "@sellpoint/shared";
import { restriccionViolada } from "../../common/prisma/unique-violation";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";
import { EntitlementsService } from "../billing/entitlements.service";
import { nextFolio } from "../inventory/folio";
import { assertWarehouseInScope } from "../inventory/warehouse-scope.helpers";
import { allowNegativeStock } from "../pos/stock-policy";
import type {
  GuestsOrderDto,
  ListOrdersQuery,
  MoveOrderDto,
  OpenOrderDto,
  ReasonDto,
} from "./dto/orders.dto";
import {
  assertAbierta,
  bloquearCuenta,
  detalleDeCuenta,
  tomarCotizaciones,
  tomarCotizacionesLibres,
} from "./order-detail";
import { estimarCuentas } from "./order-estimate";
import { enElAlcance, sucursalEnElAlcance } from "./scope";
import { bloquearMesa, type MesaBloqueada, mesaOcupadaPor, ocupanteDeLaMesa } from "./table-lock";

type Tx = Prisma.TransactionClient;

/**
 * F9-RESTO-09 — abrir la cuenta de una mesa, leerla y listar las cuentas.
 *
 * ── Abrir ───────────────────────────────────────────────────────────────
 *
 * Exige el interruptor «Usar mesas y cuentas» (F9-RESTO-32): con el módulo
 * y el interruptor apagado, las mesas se configuran pero la cuenta no se
 * abre (409 `restaurant.not_enabled`; F9-RESTO-06, decisión 1). La mesa debe
 * existir en el alcance del usuario (404) y estar activa (422).
 *
 * **Quién gana entre dos aperturas de la misma mesa lo decide la BASE**, no
 * una lectura previa: el índice único parcial
 * `restaurant_orders_one_open_per_table` arbitra el `INSERT … ON CONFLICT DO
 * NOTHING`. Una lectura antes de insertar dejaría pasar a los dos meseros que
 * miran la mesa libre al mismo tiempo. El que pierde no inserta nada y
 * recibe 409 `restaurant.table_busy` con el folio y el id de la cuenta que
 * ganó (para que la pantalla lo lleve a ella); su transacción se deshace
 * entera y el folio que tomó vuelve a la serie (sin huecos).
 *
 * F9-RESTO-36: antes de insertar, abrir toma la fila de la MESA (`FOR
 * UPDATE`, `table-lock.ts`), así no se cruza con quien la une a otra cuenta
 * en el mismo instante; las dos aperturas de la misma mesa se forman ahí, y
 * el índice sigue decidiendo cuál inserta. Una mesa unida a una cuenta
 * abierta responde el mismo 409 con el folio y el id de la PRINCIPAL; un
 * puntero a una cuenta que ya no está abierta se limpia.
 *
 * El folio es de la serie `restaurant_order` (`CTA-` / `TAB-` según el
 * idioma de folios del negocio). Abrir no escribe inventario.
 *
 * ── Cambiar las personas (F9-RESTO-35) ──────────────────────────────────
 *
 * La cuenta acepta de 1 a 30 personas aunque la mesa tenga menos lugares;
 * no se quita a una persona que tiene algo pedido.
 *
 * ── Cambiar de mesa y cancelar (F9-RESTO-13) ────────────────────────────
 *
 * La cuenta se muda a otra mesa libre, activa y de la MISMA sucursal (su
 * inventario y sus cotizaciones son de esa sucursal; la FK compuesta de la
 * base lo sostiene aunque este servicio se equivocara). Cancelar exige el
 * motivo y que ninguna cuenta a pagar se haya cobrado (lo cobrado se deshace
 * anulando la venta en caja); cancela con ella las cotizaciones que siguen
 * esperando a la caja y deja la mesa libre. Las dos quedan en la bitácora.
 */
@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    private readonly auditService: AuditService,
  ) {}

  async open(user: AuthUser, scope: UserScope, dto: OpenOrderDto): Promise<RestaurantOrderDetail> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      await assertEncendido(tx, user.tenantId);
      // F9-RESTO-36: la mesa con su candado ANTES de insertar, para no cruzarse
      // con quien la une a otra cuenta en el mismo instante: el que llega
      // segundo lee lo que dejó el primero.
      const mesa = await bloquearMesa(tx, user.tenantId, dto.tableId);
      if (mesa === null || !sucursalEnElAlcance(scope, mesa.warehouseId)) {
        throw new NotFoundException({ message: "restaurant.table_not_found" });
      }
      if (!mesa.isActive) {
        throw new UnprocessableEntityException({ message: "restaurant.table_inactive" });
      }
      await liberarPunteroViejo(tx, user.tenantId, mesa);

      const folio = await nextFolio(tx, user.tenantId, "restaurant_order");
      const [creada] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO restaurant_orders (tenant_id, folio, warehouse_id, table_id, guests, opened_by)
        VALUES (${user.tenantId}::uuid, ${folio}, ${mesa.warehouseId}::uuid, ${mesa.id}::uuid,
                ${dto.guests}, ${user.userId}::uuid)
        ON CONFLICT (tenant_id, table_id) WHERE status = 'open' DO NOTHING
        RETURNING id`;
      if (creada === undefined) {
        throw await mesaOcupada(tx, user.tenantId, mesa.id);
      }
      return detalleDeCuenta(tx, user.tenantId, creada.id, null);
    });
  }

  /** La cuenta con sus renglones marcados si ya no alcanzarían (F9-RESTO-11). */
  async get(user: AuthUser, scope: UserScope, id: string): Promise<RestaurantOrderDetail> {
    const allowNegative = await allowNegativeStock(this.entitlements, this.prisma, user.tenantId);
    return this.prisma.withTenantContext(user.tenantId, (tx) =>
      detalleDeCuenta(tx, user.tenantId, id, scope, { allowNegative }),
    );
  }

  /**
   * Las cuentas de un estado (por omisión, las abiertas; `all`, el
   * historial), de una mesa y abiertas en un rango de días, de la más reciente
   * a la más vieja y por páginas con el cursor de Prisma. Las abiertas traen
   * su estimado; todas las de la página salen de una sola estimación.
   *
   * F9-RESTO-18: cada cuenta trae las ventas que la cobraron, lo cobrado y lo
   * que se cobró en ventas que después se anularon, de la vista
   * `restaurant_sold_items` (ley 28: lo cobrado es lo que dice la venta). Una
   * sola consulta para la página entera, por el id de cada cuenta.
   */
  async list(
    user: AuthUser,
    scope: UserScope,
    query: ListOrdersQuery,
  ): Promise<RestaurantOrderList> {
    if (query.warehouseId !== undefined) {
      assertWarehouseInScope(scope, query.warehouseId);
    }
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const zona =
        query.from === undefined && query.to === undefined
          ? null
          : ((
              await tx.tenant.findUnique({
                where: { id: user.tenantId },
                select: { timezone: true },
              })
            )?.timezone ?? "UTC");
      const filas = await tx.restaurantOrder.findMany({
        where: {
          tenantId: user.tenantId,
          ...(query.status !== "all" && { status: query.status }),
          ...(query.tableId !== undefined && { tableId: query.tableId }),
          ...(zona !== null && {
            openedAt: {
              ...(query.from !== undefined && { gte: startOfDayUtc(query.from, zona) }),
              ...(query.to !== undefined && { lt: endOfDayUtc(query.to, zona) }),
            },
          }),
          ...(query.warehouseId !== undefined
            ? { warehouseId: query.warehouseId }
            : enElAlcance(scope)),
        },
        select: {
          id: true,
          folio: true,
          status: true,
          warehouseId: true,
          guests: true,
          openedAt: true,
          closedAt: true,
          canceledAt: true,
          table: { select: { id: true, name: true } },
        },
        orderBy: [{ openedAt: "desc" }, { id: "desc" }],
        take: query.limit + 1,
        ...(query.cursor !== undefined && { cursor: { id: query.cursor }, skip: 1 }),
      });
      const pagina = filas.slice(0, query.limit);
      const abiertas = pagina.filter((f) => f.status === "open").map((f) => f.id);
      const { porCuenta } =
        abiertas.length === 0
          ? { porCuenta: new Map() }
          : await estimarCuentas(tx, user.tenantId, abiertas);
      const cobros = await ventasDeCuentas(
        tx,
        user.tenantId,
        pagina.map((f) => f.id),
      );
      return {
        items: pagina.map((f) => ({
          id: f.id,
          folio: f.folio,
          status: f.status as RestaurantOrderStatus,
          warehouseId: f.warehouseId,
          table: { id: f.table.id, name: f.table.name },
          guests: f.guests,
          openedAt: f.openedAt.toISOString(),
          closedAt: f.closedAt?.toISOString() ?? null,
          canceledAt: f.canceledAt?.toISOString() ?? null,
          estimatedTotal:
            f.status === "open" ? (porCuenta.get(f.id)?.total.toFixed(2) ?? "0.00") : null,
          ...resumenDeCobros(cobros.get(f.id) ?? []),
        })),
        nextCursor: filas.length > query.limit ? (pagina.at(-1)?.id ?? null) : null,
      };
    });
  }

  /**
   * Cambiar la cuenta de mesa. Ocupada → 409 con el folio de la que la ocupa;
   * de otra sucursal o inactiva → 422; la misma mesa no cambia nada. Si otro
   * mesero abre la mesa destino en el mismo instante, el índice único parcial
   * decide igual que al abrir, y el que pierde recibe el mismo 409.
   */
  async move(
    user: AuthUser,
    scope: UserScope,
    id: string,
    dto: MoveOrderDto,
    meta: RequestMeta,
  ): Promise<RestaurantOrderDetail> {
    const allowNegative = await allowNegativeStock(this.entitlements, this.prisma, user.tenantId);
    try {
      return await this.prisma.withTenantContext(user.tenantId, async (tx) => {
        const cuenta = await bloquearCuenta(tx, user.tenantId, scope, id);
        assertAbierta(cuenta);
        if (dto.tableId !== cuenta.tableId) {
          // La cuenta y después la mesa destino (el orden del módulo,
          // `table-lock.ts`): quien la abra o la una al mismo tiempo se forma.
          const destino = await bloquearMesa(tx, user.tenantId, dto.tableId);
          if (destino === null || !sucursalEnElAlcance(scope, destino.warehouseId)) {
            throw new NotFoundException({ message: "restaurant.table_not_found" });
          }
          if (destino.warehouseId !== cuenta.warehouseId) {
            throw new UnprocessableEntityException({ message: "restaurant.table_other_warehouse" });
          }
          if (!destino.isActive) {
            throw new UnprocessableEntityException({ message: "restaurant.table_inactive" });
          }
          // F9-RESTO-36: una mesa ya unida a ESTA cuenta no es otro lugar al que
          // mudarse; separarla primero.
          if (destino.joinedToOrderId === cuenta.id) {
            throw new UnprocessableEntityException({ message: "restaurant.table_already_joined" });
          }
          // Ocupada por su propia cuenta o unida a otra cuenta abierta: 409 con
          // la que la ocupa (la principal, si está unida).
          const ocupante = await ocupanteDeLaMesa(tx, user.tenantId, destino.id);
          if (ocupante !== null) {
            throw mesaOcupadaPor("restaurant.table_busy", ocupante);
          }
          await tx.restaurantOrder.update({
            where: { id: cuenta.id },
            data: { tableId: destino.id },
          });
          await this.auditService.record(tx, {
            tenantId: user.tenantId,
            userId: user.userId,
            action: "restaurant.order.move",
            resourceType: "restaurant_order",
            resourceId: cuenta.id,
            before: { folio: cuenta.folio, tableId: cuenta.tableId },
            after: { folio: cuenta.folio, tableId: destino.id },
            ip: meta.ip,
            userAgent: meta.userAgent,
          });
        }
        return detalleDeCuenta(tx, user.tenantId, cuenta.id, null, { allowNegative });
      });
    } catch (error) {
      // La carrera con otra apertura: la transacción ya se deshizo, así que el
      // folio de la que ganó se lee en otra.
      if (restriccionViolada(error) === "restaurant_orders_one_open_per_table") {
        throw await this.prisma.withTenantContext(user.tenantId, (tx) =>
          mesaOcupada(tx, user.tenantId, dto.tableId),
        );
      }
      throw error;
    }
  }

  /**
   * F9-RESTO-35 — cambiar las personas de la cuenta: arriman una silla, o
   * alguien se va. Los lugares de la mesa son referencia; la cuenta acepta de
   * 1 a 30 (el esquema del cuerpo).
   *
   * No se quita a una persona que tiene algo pedido (ni anulado): ni lo que
   * espera, ni lo que ya va en una cuenta a pagar, ni lo cobrado, porque la
   * división por persona y el papel de la cuenta la seguirían nombrando →
   * 422 `restaurant.guests_below_seats` con la primera persona que estorba.
   * Lo compartido no es de nadie y no estorba.
   *
   * La revisión corre bajo el `FOR UPDATE` de la cuenta: una ronda para la
   * persona 3 que llega en el mismo instante se forma, y quien va segundo ve
   * lo del primero (la ronda revisa la persona contra `guests` con el mismo
   * candado). El mismo número no cambia nada ni deja rastro.
   */
  async guests(
    user: AuthUser,
    scope: UserScope,
    id: string,
    dto: GuestsOrderDto,
    meta: RequestMeta,
  ): Promise<RestaurantOrderDetail> {
    const allowNegative = await allowNegativeStock(this.entitlements, this.prisma, user.tenantId);
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const cuenta = await bloquearCuenta(tx, user.tenantId, scope, id);
      assertAbierta(cuenta);
      if (dto.guests !== cuenta.guests) {
        const estorba = await tx.restaurantOrderLine.findFirst({
          where: {
            orderId: cuenta.id,
            tenantId: user.tenantId,
            voidedAt: null,
            seat: { gt: dto.guests },
          },
          select: { seat: true },
          orderBy: [{ seat: "asc" }, { lineNo: "asc" }],
        });
        if (estorba !== null) {
          throw new UnprocessableEntityException({
            message: "restaurant.guests_below_seats",
            args: { seat: estorba.seat, guests: dto.guests },
          });
        }
        await tx.restaurantOrder.update({
          where: { id: cuenta.id },
          data: { guests: dto.guests },
        });
        await this.auditService.record(tx, {
          tenantId: user.tenantId,
          userId: user.userId,
          action: "restaurant.order.guests",
          resourceType: "restaurant_order",
          resourceId: cuenta.id,
          before: { folio: cuenta.folio, guests: cuenta.guests },
          after: { folio: cuenta.folio, guests: dto.guests },
          ip: meta.ip,
          userAgent: meta.userAgent,
        });
      }
      return detalleDeCuenta(tx, user.tenantId, cuenta.id, null, { allowNegative });
    });
  }

  /**
   * Cancelar la cuenta con su motivo (422 sin él). Con una cuenta a pagar
   * cobrada → 409 `restaurant.order_has_charges`, también si la caja la cobra
   * mientras tanto: las cotizaciones se toman antes que la cuenta abierta,
   * como las toma la venta (`tomarCotizaciones`), así que el mesero espera a
   * que la venta termine y la encuentra cobrada. La que apareció mientras se
   * esperaba (otro mesero dividió) se toma solo si está libre; si una venta
   * la tiene, también es 409.
   */
  async cancel(
    user: AuthUser,
    scope: UserScope,
    id: string,
    dto: ReasonDto,
    meta: RequestMeta,
  ): Promise<RestaurantOrderDetail> {
    const motivo = dto.reason?.trim() ?? "";
    if (motivo === "") {
      throw new UnprocessableEntityException({ message: "restaurant.cancel_reason_required" });
    }
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      // Las cotizaciones de las cuentas a pagar vivas ANTES que la cuenta
      // abierta, en el orden de la venta. Una cuenta a pagar nunca cambia de
      // cotización: leerlas sin candado basta para saber cuáles tomar.
      const conocidas = (
        await tx.restaurantCheck.findMany({
          where: { orderId: id, tenantId: user.tenantId, canceledAt: null },
          select: { quoteId: true },
        })
      ).map((c) => c.quoteId);
      await tomarCotizaciones(tx, user.tenantId, conocidas);
      const cuenta = await bloquearCuenta(tx, user.tenantId, scope, id);
      assertAbierta(cuenta);
      const aPagar = await tx.restaurantCheck.findMany({
        where: { orderId: cuenta.id, tenantId: user.tenantId },
        select: { quoteId: true, quote: { select: { status: true } } },
      });
      if (aPagar.some((c) => c.quote.status === "loaded")) {
        throw new ConflictException({ message: "restaurant.order_has_charges" });
      }

      const ahora = new Date();
      const pendientes = aPagar.filter((c) => c.quote.status === "open").map((c) => c.quoteId);
      const nuevas = pendientes.filter((quoteId) => !conocidas.includes(quoteId));
      if ((await tomarCotizacionesLibres(tx, user.tenantId, nuevas)) !== nuevas.length) {
        throw new ConflictException({ message: "restaurant.order_has_charges" });
      }
      if (pendientes.length > 0) {
        const { count } = await tx.quote.updateMany({
          where: { id: { in: pendientes }, tenantId: user.tenantId, status: "open" },
          data: { status: "canceled", canceledAt: ahora, canceledBy: user.userId },
        });
        if (count !== pendientes.length) {
          throw new ConflictException({ message: "restaurant.order_has_charges" });
        }
      }
      await tx.restaurantCheck.updateMany({
        where: { orderId: cuenta.id, tenantId: user.tenantId, canceledAt: null },
        data: { canceledAt: ahora },
      });
      await tx.restaurantOrder.update({
        where: { id: cuenta.id },
        data: {
          status: "canceled",
          canceledAt: ahora,
          canceledBy: user.userId,
          cancelReason: motivo,
        },
      });
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "restaurant.order.cancel",
        resourceType: "restaurant_order",
        resourceId: cuenta.id,
        before: { folio: cuenta.folio, status: "open" },
        after: { status: "canceled", reason: motivo, quotesCanceled: pendientes },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return detalleDeCuenta(tx, user.tenantId, cuenta.id, null);
    });
  }
}

interface FilaDeCobro {
  order_id: string;
  sale_id: string;
  sale_folio: string;
  sale_status: "completed" | "canceled";
  sold_at: Date;
  amount: string;
}

/**
 * F9-RESTO-18 — las ventas que cobraron cada cuenta, de la vista
 * `restaurant_sold_items`: lo que cada venta cobró de ESA cuenta (la caja pudo
 * sumar otras cosas al mismo ticket), de la más vieja a la más nueva.
 */
async function ventasDeCuentas(
  tx: Tx,
  tenantId: string,
  orderIds: readonly string[],
): Promise<Map<string, RestaurantOrderSale[]>> {
  const porCuenta = new Map<string, RestaurantOrderSale[]>();
  if (orderIds.length === 0) return porCuenta;
  const filas = await tx.$queryRaw<FilaDeCobro[]>`
    SELECT order_id, sale_id, sale_folio, sale_status::text AS sale_status,
           min(sold_at) AS sold_at, sum(line_total)::text AS amount
      FROM restaurant_sold_items
     WHERE tenant_id = ${tenantId}::uuid
       AND order_id = ANY(${[...orderIds]}::uuid[])
     GROUP BY order_id, sale_id, sale_folio, sale_status
     ORDER BY min(sold_at), sale_id`;
  for (const f of filas) {
    porCuenta.set(f.order_id, [
      ...(porCuenta.get(f.order_id) ?? []),
      {
        id: f.sale_id,
        folio: f.sale_folio,
        status: f.sale_status,
        amount: new Prisma.Decimal(f.amount).toFixed(2),
        soldAt: f.sold_at.toISOString(),
      },
    ]);
  }
  return porCuenta;
}

/** Lo cobrado en ventas vigentes y lo que se cobró en ventas anuladas. */
function resumenDeCobros(sales: RestaurantOrderSale[]): {
  sales: RestaurantOrderSale[];
  chargedTotal: string;
  canceledTotal: string;
} {
  const suma = (status: RestaurantOrderSale["status"]) =>
    sales
      .filter((s) => s.status === status)
      .reduce((total, s) => total.plus(new Prisma.Decimal(s.amount)), new Prisma.Decimal(0))
      .toFixed(2);
  return { sales, chargedTotal: suma("completed"), canceledTotal: suma("canceled") };
}

/** Con el módulo y el interruptor apagado, la cuenta no se abre (F9-RESTO-06, decisión 1). */
async function assertEncendido(tx: Tx, tenantId: string): Promise<void> {
  const negocio = await tx.tenant.findUnique({
    where: { id: tenantId },
    select: { usesRestaurant: true },
  });
  if (negocio?.usesRestaurant !== true) {
    throw new ConflictException({ message: "restaurant.not_enabled" });
  }
}

/**
 * El 409 de una mesa que ya tiene su cuenta abierta (o que está unida a una
 * cuenta abierta, F9-RESTO-36: la principal), con el folio (para el texto) y
 * el id (para que la pantalla lleve a esa cuenta).
 */
export async function mesaOcupada(
  tx: Tx,
  tenantId: string,
  tableId: string,
): Promise<ConflictException> {
  return mesaOcupadaPor("restaurant.table_busy", await ocupanteDeLaMesa(tx, tenantId, tableId));
}

/**
 * F9-RESTO-36 — abrir una mesa unida. Unida a una cuenta ABIERTA → 409
 * `restaurant.table_busy` con la principal (la pantalla lleva a ella). Si su
 * puntero apunta a una cuenta que ya se cerró o canceló, no ocupaba nada: se
 * limpia aquí, donde estorbaría.
 */
async function liberarPunteroViejo(tx: Tx, tenantId: string, mesa: MesaBloqueada): Promise<void> {
  if (mesa.joinedToOrderId === null) return;
  const principal = await tx.restaurantOrder.findFirst({
    where: { id: mesa.joinedToOrderId, tenantId },
    select: { id: true, folio: true, status: true },
  });
  if (principal?.status === "open") {
    throw mesaOcupadaPor("restaurant.table_busy", principal);
  }
  await tx.restaurantTable.update({
    where: { id: mesa.id },
    data: { joinedToOrderId: null },
  });
}
