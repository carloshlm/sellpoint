import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  bulkTableNames,
  RESTAURANT_TABLES_MAX,
  type RestaurantTable,
  type RestaurantTableRemoval,
  type RestaurantTablesBulkResult,
} from "@sellpoint/shared";
import { restriccionViolada } from "../../common/prisma/unique-violation";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import type { AuthUser } from "../auth/types/auth-user";
import {
  assertActiveWarehouse,
  assertWarehouseInScope,
} from "../inventory/warehouse-scope.helpers";
import type {
  BulkTablesDto,
  CreateTableDto,
  ListTablesQuery,
  UpdateTableDto,
} from "./dto/tables.dto";
import { bloquearMesa } from "./table-lock";
import { type TableOccupancy, TableOccupancyService } from "./table-occupancy.service";

/** Las columnas que devuelve una mesa: nada de auditoría ni de tenant. */
const SELECT_MESA = {
  id: true,
  warehouseId: true,
  name: true,
  seats: true,
  sortOrder: true,
  isActive: true,
} as const satisfies Prisma.RestaurantTableSelect;

type FilaMesa = Prisma.RestaurantTableGetPayload<{ select: typeof SELECT_MESA }>;
type Tx = Prisma.TransactionClient;

/**
 * El salón siempre se ve igual: por sucursal, en el orden de alta
 * (`sort_order`) y con el nombre de desempate.
 */
const ORDEN_DEL_SALON = [
  { warehouse: { name: "asc" } },
  { sortOrder: "asc" },
  { name: "asc" },
  { id: "asc" },
] as const satisfies Prisma.RestaurantTableOrderByWithRelationInput[];

/**
 * F9-RESTO-06 — las mesas del salón: alta, alta en serie, edición y su estado.
 *
 * Todo dentro de `withTenantContext`, con `tenantId` en el WHERE además de la
 * RLS, y acotado al ALCANCE del usuario: una mesa de una sucursal que no le
 * toca no existe para él (404), y pedir el salón de esa sucursal es el mismo
 * 403 que en el inventario (`assertWarehouseInScope`).
 *
 * Reglas propias:
 * 1. **El nombre no se repite en la sucursal** (sin importar mayúsculas ni
 *    espacios: lo decide el índice de la base) → 409. El alta en serie SALTA
 *    los que ya existen en lugar de chocar, y dice cuáles saltó.
 * 2. **200 mesas por sucursal** (`RESTAURANT_TABLES_MAX`) → 422. Una serie que
 *    no cabe entera no da de alta ninguna.
 * 3. **Una mesa ocupada no se desactiva ni se borra** → 409; **una con
 *    historial de cuentas no se borra: se desactiva**. Las dos preguntas las
 *    contesta `TableOccupancyService`, la costura con las cuentas abiertas.
 *    Una mesa unida a una cuenta abierta (F9-RESTO-36) también está ocupada.
 *
 * El interruptor «Usar mesas y cuentas» (F9-RESTO-32) NO cierra estas rutas:
 * es configuración, y el negocio puede preparar su salón antes de encenderlo
 * (molde de las órdenes de compra: el ajuste se exige para OPERAR, no para
 * leer ni configurar). Lo que exige el interruptor es abrir una cuenta
 * (F9-RESTO-09, 409 `restaurant.not_enabled`). Sin el MÓDULO, en cambio, todo
 * responde 402 (el guard, ley 5).
 */
@Injectable()
export class TablesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly occupancy: TableOccupancyService,
  ) {}

  async list(user: AuthUser, scope: UserScope, query: ListTablesQuery): Promise<RestaurantTable[]> {
    if (query.warehouseId !== undefined) {
      assertWarehouseInScope(scope, query.warehouseId);
    }
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const filas = await tx.restaurantTable.findMany({
        where: {
          tenantId: user.tenantId,
          ...(query.warehouseId !== undefined
            ? { warehouseId: query.warehouseId }
            : enElAlcance(scope)),
          ...(query.active !== undefined && { isActive: query.active }),
        },
        select: SELECT_MESA,
        orderBy: [...ORDEN_DEL_SALON],
      });
      return this.conEstado(tx, user.tenantId, filas);
    });
  }

  async create(user: AuthUser, scope: UserScope, dto: CreateTableDto): Promise<RestaurantTable> {
    assertWarehouseInScope(scope, dto.warehouseId);
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      await assertActiveWarehouse(tx, user.tenantId, dto.warehouseId);
      const existentes = await this.mesasDeLaSucursal(tx, user.tenantId, dto.warehouseId);
      assertCabe(existentes.length + 1);
      const creada = await conNombreUnico(() =>
        tx.restaurantTable.create({
          data: {
            tenantId: user.tenantId,
            warehouseId: dto.warehouseId,
            name: dto.name,
            seats: dto.seats,
            sortOrder: dto.sortOrder ?? ultimoOrden(existentes) + 1,
            isActive: dto.isActive ?? true,
            createdBy: user.userId,
            updatedBy: user.userId,
          },
          select: SELECT_MESA,
        }),
      );
      return toRestaurantTable(creada, undefined);
    });
  }

  /** «Mesa 1» a «Mesa 12» de un golpe, saltando los nombres que ya existen en la sucursal. */
  async bulkCreate(
    user: AuthUser,
    scope: UserScope,
    dto: BulkTablesDto,
  ): Promise<RestaurantTablesBulkResult> {
    assertWarehouseInScope(scope, dto.warehouseId);
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      await assertActiveWarehouse(tx, user.tenantId, dto.warehouseId);
      const existentes = await this.mesasDeLaSucursal(tx, user.tenantId, dto.warehouseId);
      // La misma regla que el índice de la base: `lower(btrim(name))`.
      const tomados = new Set(existentes.map((m) => claveDeNombre(m.name)));
      const propuestos = bulkTableNames(dto);
      const nuevos = propuestos.filter((name) => !tomados.has(claveDeNombre(name)));
      const saltados = propuestos.filter((name) => tomados.has(claveDeNombre(name)));
      assertCabe(existentes.length + nuevos.length);

      if (nuevos.length > 0) {
        const desde = ultimoOrden(existentes) + 1;
        await conNombreUnico(() =>
          tx.restaurantTable.createMany({
            data: nuevos.map((name, i) => ({
              tenantId: user.tenantId,
              warehouseId: dto.warehouseId,
              name,
              seats: dto.seats,
              sortOrder: desde + i,
              createdBy: user.userId,
              updatedBy: user.userId,
            })),
          }),
        );
      }
      const creadas =
        nuevos.length === 0
          ? []
          : await tx.restaurantTable.findMany({
              where: {
                tenantId: user.tenantId,
                warehouseId: dto.warehouseId,
                name: { in: nuevos },
              },
              select: SELECT_MESA,
              orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
            });
      return { created: creadas.map((m) => toRestaurantTable(m, undefined)), skipped: saltados };
    });
  }

  async update(
    user: AuthUser,
    scope: UserScope,
    id: string,
    dto: UpdateTableDto,
  ): Promise<RestaurantTable> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const antes = await this.buscar(tx, user, scope, id);
      const desactiva = dto.isActive === false && antes.isActive;
      // F9-RESTO-41: desactivar toma la mesa ANTES de leer su ocupación, como
      // abrir y unir. Sin el candado, unirla a una cuenta entre la lectura y
      // el UPDATE la dejaba unida e inactiva; con él, quien llega segundo lee
      // lo que dejó el primero (unir revisa bajo el mismo candado que siga
      // activa). Solo la mesa (la regla de candados: nadie que tenga una mesa
      // espera por una cuenta); la ocupación se lee después, sin candado.
      // Renombrar o cambiar los lugares no toma nada.
      if (desactiva) {
        await bloquearMesa(tx, user.tenantId, id);
      }
      const ocupacion = (await this.occupancy.occupancyOf(tx, user.tenantId, [id])).get(id);
      if (desactiva && ocupacion !== undefined) {
        throw new ConflictException({ message: "restaurant.table_occupied" });
      }
      const despues = await conNombreUnico(() =>
        tx.restaurantTable.update({
          where: { id },
          data: { ...dto, updatedBy: user.userId },
          select: SELECT_MESA,
        }),
      );
      return toRestaurantTable(despues, ocupacion);
    });
  }

  /** Sin cuentas se borra; con historial se desactiva; ocupada, 409. */
  async remove(user: AuthUser, scope: UserScope, id: string): Promise<RestaurantTableRemoval> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      await this.buscar(tx, user, scope, id);
      // F9-RESTO-41: la mesa primero, la ocupación después (ver `update`).
      await bloquearMesa(tx, user.tenantId, id);
      const ocupacion = await this.occupancy.occupancyOf(tx, user.tenantId, [id]);
      if (ocupacion.has(id)) {
        throw new ConflictException({ message: "restaurant.table_occupied" });
      }
      if (await this.occupancy.hasOrders(tx, user.tenantId, id)) {
        const desactivada = await tx.restaurantTable.update({
          where: { id },
          data: { isActive: false, updatedBy: user.userId },
          select: SELECT_MESA,
        });
        return { outcome: "deactivated", table: toRestaurantTable(desactivada, undefined) };
      }
      await tx.restaurantTable.delete({ where: { id } });
      return { outcome: "deleted" };
    });
  }

  /** La mesa por su id, dentro del negocio y del alcance del usuario; si no, 404. */
  private async buscar(tx: Tx, user: AuthUser, scope: UserScope, id: string): Promise<FilaMesa> {
    const mesa = await tx.restaurantTable.findFirst({
      where: { id, tenantId: user.tenantId, ...enElAlcance(scope) },
      select: SELECT_MESA,
    });
    if (mesa === null) {
      throw new NotFoundException({ message: "restaurant.table_not_found" });
    }
    return mesa;
  }

  private mesasDeLaSucursal(tx: Tx, tenantId: string, warehouseId: string) {
    return tx.restaurantTable.findMany({
      where: { tenantId, warehouseId },
      select: { name: true, sortOrder: true },
    });
  }

  /** El estado de TODAS las mesas en una sola pregunta a la costura, nunca una por mesa. */
  private async conEstado(tx: Tx, tenantId: string, filas: FilaMesa[]): Promise<RestaurantTable[]> {
    if (filas.length === 0) return [];
    const ocupadas = await this.occupancy.occupancyOf(
      tx,
      tenantId,
      filas.map((f) => f.id),
    );
    return filas.map((f) => toRestaurantTable(f, ocupadas.get(f.id)));
  }
}

/** El `where` de las mesas que el alcance deja ver; con alcance vacío, ninguna. */
function enElAlcance(scope: UserScope): Prisma.RestaurantTableWhereInput {
  return scope.warehouseIds === "all" ? {} : { warehouseId: { in: scope.warehouseIds } };
}

function assertCabe(total: number): void {
  if (total > RESTAURANT_TABLES_MAX) {
    throw new UnprocessableEntityException({
      message: "restaurant.too_many_tables",
      args: { max: RESTAURANT_TABLES_MAX },
    });
  }
}

function ultimoOrden(mesas: readonly { sortOrder: number }[]): number {
  return mesas.reduce((max, m) => Math.max(max, m.sortOrder), 0);
}

function claveDeNombre(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * Corre la escritura y traduce el nombre repetido a un 409 con mensaje. Lo
 * decide el índice `lower(btrim(name))` de la base (también cuando dos altas
 * en serie corren a la vez); cualquier otra violación sube tal cual.
 */
async function conNombreUnico<T>(escribir: () => Promise<T>): Promise<T> {
  try {
    return await escribir();
  } catch (error) {
    if (restriccionViolada(error) === "restaurant_tables_tenant_id_warehouse_id_name_key") {
      throw new ConflictException({ message: "restaurant.table_name_taken" });
    }
    throw error;
  }
}

export function toRestaurantTable(
  fila: FilaMesa,
  ocupacion: TableOccupancy | undefined,
): RestaurantTable {
  return {
    id: fila.id,
    warehouseId: fila.warehouseId,
    name: fila.name,
    seats: fila.seats,
    sortOrder: fila.sortOrder,
    isActive: fila.isActive,
    state: ocupacion?.state ?? "free",
    order: ocupacion?.order ?? null,
    joinedTo: ocupacion?.joinedTo ?? null,
  };
}
