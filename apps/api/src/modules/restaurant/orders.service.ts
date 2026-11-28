import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import type {
  RestaurantOrderDetail,
  RestaurantOrderList,
  RestaurantOrderStatus,
} from "@sellpoint/shared";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import type { AuthUser } from "../auth/types/auth-user";
import { EntitlementsService } from "../billing/entitlements.service";
import { nextFolio } from "../inventory/folio";
import { assertWarehouseInScope } from "../inventory/warehouse-scope.helpers";
import { allowNegativeStock } from "../pos/stock-policy";
import type { ListOrdersQuery, OpenOrderDto } from "./dto/orders.dto";
import { detalleDeCuenta } from "./order-detail";
import { estimarCuentas } from "./order-estimate";
import { enElAlcance } from "./scope";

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
 * El folio es de la serie `restaurant_order` (`CTA-` / `TAB-` según el
 * idioma de folios del negocio). Abrir no escribe inventario.
 */
@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
  ) {}

  async open(user: AuthUser, scope: UserScope, dto: OpenOrderDto): Promise<RestaurantOrderDetail> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      await assertEncendido(tx, user.tenantId);
      const mesa = await tx.restaurantTable.findFirst({
        where: { id: dto.tableId, tenantId: user.tenantId, ...enElAlcance(scope) },
        select: { id: true, warehouseId: true, isActive: true },
      });
      if (mesa === null) {
        throw new NotFoundException({ message: "restaurant.table_not_found" });
      }
      if (!mesa.isActive) {
        throw new UnprocessableEntityException({ message: "restaurant.table_inactive" });
      }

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
   * Las cuentas de un estado (por omisión, las abiertas), de la más reciente
   * a la más vieja y por páginas con el cursor de Prisma. Las abiertas traen
   * su estimado; todas las de la página salen de una sola estimación.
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
      const filas = await tx.restaurantOrder.findMany({
        where: {
          tenantId: user.tenantId,
          status: query.status,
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
        })),
        nextCursor: filas.length > query.limit ? (pagina.at(-1)?.id ?? null) : null,
      };
    });
  }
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
 * El 409 de una mesa que ya tiene su cuenta abierta, con el folio (para el
 * texto) y el id (para que la pantalla lleve a esa cuenta).
 */
export async function mesaOcupada(
  tx: Tx,
  tenantId: string,
  tableId: string,
): Promise<ConflictException> {
  const ocupante = await tx.restaurantOrder.findFirst({
    where: { tenantId, tableId, status: "open" },
    select: { id: true, folio: true },
  });
  return new ConflictException({
    message: "restaurant.table_busy",
    args: { folio: ocupante?.folio ?? "" },
    folio: ocupante?.folio ?? null,
    orderId: ocupante?.id ?? null,
  });
}
