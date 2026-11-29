import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import { RESTAURANT_TABLES_MAX } from "@sellpoint/shared";
import type { Env } from "../../config/env.schema";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import type { AuthUser } from "../auth/types/auth-user";
import { bulkTablesSchema, createTableSchema, updateTableSchema } from "./dto/tables.dto";
import { type TableOccupancy, TableOccupancyService } from "./table-occupancy.service";
import { TablesService } from "./tables.service";

/**
 * Las cuentas abiertas llegan con F9-RESTO-08/09. Mientras, la ocupación se
 * finge aquí por la MISMA costura que las llenará (`TableOccupancyService`):
 * las reglas de las mesas que dependen de ella (el estado, el 409 al
 * desactivar una ocupada, desactivar en vez de borrar) quedan fijadas hoy.
 */
class OcupacionFingida extends TableOccupancyService {
  readonly ocupadas = new Map<string, TableOccupancy>();
  readonly conHistorial = new Set<string>();

  override async occupancyOf(
    _tx: Prisma.TransactionClient,
    _tenantId: string,
    tableIds: readonly string[],
  ): Promise<Map<string, TableOccupancy>> {
    return new Map([...this.ocupadas].filter(([id]) => tableIds.includes(id)));
  }

  override async hasOrders(
    _tx: Prisma.TransactionClient,
    _tenantId: string,
    tableId: string,
  ): Promise<boolean> {
    return this.conHistorial.has(tableId) || this.ocupadas.has(tableId);
  }
}

/**
 * Integration (Postgres real) — F9-RESTO-06: las mesas del salón.
 *
 * Contra la base de verdad y no contra mocks: el nombre único por sucursal
 * lo sostiene un índice sobre `lower(btrim(name))`, y saltar los nombres que
 * ya existen es justo lo que evita chocar con él.
 *
 * Lo que fija:
 *  - el alta en serie salta los nombres que ya existen (12 con 3 ya dados de
 *    alta crea 9) y responde cuáles saltó;
 *  - el tope de 200 mesas por sucursal, en el alta suelta y en serie, sin
 *    dar de alta ninguna de una serie que no cabe;
 *  - una mesa de una sucursal fuera del alcance del usuario no existe (404),
 *    y listar esa sucursal es 403 como en el inventario;
 *  - una mesa ocupada no se desactiva ni se borra (409); con historial se
 *    desactiva en lugar de borrarse; sin cuentas, se borra;
 *  - el estado del salón: libre sin cuenta, y la ocupada con su cuenta.
 *
 * El 402 sin el módulo y el 403 sin `restaurant:manage` los pone el guard: los
 * prueba `restaurant-module.e2e-spec.ts`.
 */
describe("TablesService (F9-RESTO-06)", () => {
  let prisma: PrismaService;
  let ocupacion: OcupacionFingida;
  let service: TablesService;
  const stamp = Date.now();
  const TODAS: UserScope = { warehouseIds: "all" };

  /** Un negocio nuevo con su dueña y dos sucursales. */
  async function negocioNuevo() {
    const tenantId = (
      await prisma.tenant.create({
        data: { name: `Mesas ${stamp} ${randomUUID().slice(0, 6)}` },
      })
    ).id;
    return prisma.withTenantContext(tenantId, async (tx) => {
      const usuario = await tx.user.create({
        data: {
          tenantId,
          email: `resto-tables-${randomUUID()}@example.com`,
          firstName: "Ana",
          lastName: "Dueña",
        },
      });
      const centro = await tx.warehouse.create({ data: { tenantId, code: "CEN", name: "Centro" } });
      const norte = await tx.warehouse.create({ data: { tenantId, code: "NTE", name: "Norte" } });
      const duena: AuthUser = {
        userId: usuario.id,
        tenantId,
        permissions: ["restaurant:read", "restaurant:manage"],
        locale: "es",
      };
      return { tenantId, duena, centro: centro.id, norte: norte.id };
    });
  }

  // Los cuerpos pasan por el MISMO esquema que en el API: recortar los
  // espacios del nombre es del contrato, no del servicio.
  const alta = (user: AuthUser, scope: UserScope, input: unknown) =>
    service.create(user, scope, createTableSchema.parse(input));
  const enSerie = (user: AuthUser, scope: UserScope, input: unknown) =>
    service.bulkCreate(user, scope, bulkTablesSchema.parse(input));
  const editar = (user: AuthUser, scope: UserScope, id: string, input: unknown) =>
    service.update(user, scope, id, updateTableSchema.parse(input));

  const nombres = async (user: AuthUser, warehouseId: string) =>
    (await service.list(user, TODAS, { warehouseId })).map((m) => m.name);

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();
    ocupacion = new OcupacionFingida();
    service = new TablesService(prisma, ocupacion);
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it("da de alta una mesa activa, al final de su sucursal y libre", async () => {
    const { duena, centro } = await negocioNuevo();
    const primera = await alta(duena, TODAS, {
      warehouseId: centro,
      name: " Terraza 1 ",
      seats: 6,
    });
    const segunda = await alta(duena, TODAS, {
      warehouseId: centro,
      name: "Terraza 2",
      seats: 2,
    });

    expect(primera).toEqual({
      id: expect.any(String),
      warehouseId: centro,
      name: "Terraza 1",
      seats: 6,
      sortOrder: 1,
      isActive: true,
      state: "free",
      order: null,
      joinedTo: null,
    });
    expect(segunda.sortOrder).toBe(2);
    expect(await nombres(duena, centro)).toEqual(["Terraza 1", "Terraza 2"]);
  });

  it("el alta en serie de 12 con 3 ya existentes crea 9 y dice cuáles saltó", async () => {
    const { duena, centro, norte } = await negocioNuevo();
    for (const name of ["Mesa 2", "mesa 5", "Mesa 9 "]) {
      await alta(duena, TODAS, { warehouseId: centro, name, seats: 4 });
    }
    // En otra sucursal el mismo nombre no estorba.
    await alta(duena, TODAS, { warehouseId: norte, name: "Mesa 1", seats: 4 });

    const resultado = await enSerie(duena, TODAS, {
      warehouseId: centro,
      count: 12,
      prefix: "Mesa",
      startAt: 1,
      seats: 4,
    });

    expect(resultado.created.map((m) => m.name)).toEqual([
      "Mesa 1",
      "Mesa 3",
      "Mesa 4",
      "Mesa 6",
      "Mesa 7",
      "Mesa 8",
      "Mesa 10",
      "Mesa 11",
      "Mesa 12",
    ]);
    expect(resultado.skipped).toEqual(["Mesa 2", "Mesa 5", "Mesa 9"]);
    expect(resultado.created.every((m) => m.seats === 4 && m.state === "free")).toBe(true);
    expect(await nombres(duena, centro)).toHaveLength(12);
    expect(await nombres(duena, norte)).toEqual(["Mesa 1"]);
  });

  it(`el tope: una sucursal no pasa de ${RESTAURANT_TABLES_MAX} mesas, ni en serie ni suelta`, async () => {
    const { duena, centro, norte } = await negocioNuevo();
    await enSerie(duena, TODAS, {
      warehouseId: centro,
      count: RESTAURANT_TABLES_MAX - 5,
      prefix: "Mesa",
      startAt: 1,
      seats: 4,
    });

    // Una serie que no cabe entera no da de alta ninguna.
    await expect(
      enSerie(duena, TODAS, {
        warehouseId: centro,
        count: 10,
        prefix: "Barra",
        startAt: 1,
        seats: 2,
      }),
    ).rejects.toMatchObject({
      status: 422,
      response: { message: "restaurant.too_many_tables", args: { max: RESTAURANT_TABLES_MAX } },
    });
    expect(await nombres(duena, centro)).toHaveLength(RESTAURANT_TABLES_MAX - 5);

    // La que sí cabe llega justo al tope; una más, suelta, ya no.
    await enSerie(duena, TODAS, {
      warehouseId: centro,
      count: 5,
      prefix: "Barra",
      startAt: 1,
      seats: 2,
    });
    await expect(
      alta(duena, TODAS, { warehouseId: centro, name: "Patio", seats: 4 }),
    ).rejects.toMatchObject({
      status: 422,
      response: { message: "restaurant.too_many_tables", args: { max: RESTAURANT_TABLES_MAX } },
    });
    // El tope es por sucursal: en la otra sí cabe.
    await expect(
      alta(duena, TODAS, { warehouseId: norte, name: "Patio", seats: 4 }),
    ).resolves.toMatchObject({ name: "Patio" });
  });

  it("el mismo nombre en la sucursal es 409, al dar de alta y al renombrar", async () => {
    const { duena, centro } = await negocioNuevo();
    await alta(duena, TODAS, { warehouseId: centro, name: "Barra", seats: 2 });
    const otra = await alta(duena, TODAS, { warehouseId: centro, name: "Patio", seats: 2 });

    await expect(
      alta(duena, TODAS, { warehouseId: centro, name: "BARRA", seats: 2 }),
    ).rejects.toMatchObject({ status: 409, response: { message: "restaurant.table_name_taken" } });
    await expect(editar(duena, TODAS, otra.id, { name: " barra" })).rejects.toMatchObject({
      status: 409,
      response: { message: "restaurant.table_name_taken" },
    });
  });

  it("una mesa de una sucursal fuera del alcance no existe (404); listar esa sucursal es 403", async () => {
    const { duena, centro, norte } = await negocioNuevo();
    const delNorte = await alta(duena, TODAS, {
      warehouseId: norte,
      name: "Mesa 1",
      seats: 4,
    });
    await alta(duena, TODAS, { warehouseId: centro, name: "Mesa 1", seats: 4 });
    const soloCentro: UserScope = { warehouseIds: [centro] };

    await expect(editar(duena, soloCentro, delNorte.id, { seats: 2 })).rejects.toMatchObject({
      status: 404,
      response: { message: "restaurant.table_not_found" },
    });
    await expect(service.remove(duena, soloCentro, delNorte.id)).rejects.toMatchObject({
      status: 404,
      response: { message: "restaurant.table_not_found" },
    });
    await expect(service.list(duena, soloCentro, { warehouseId: norte })).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      alta(duena, soloCentro, { warehouseId: norte, name: "Mesa 2", seats: 4 }),
    ).rejects.toMatchObject({ status: 403 });

    // Sin filtro, el alcance decide qué mesas se ven.
    const visibles = await service.list(duena, soloCentro, {});
    expect(visibles.map((m) => m.warehouseId)).toEqual([centro]);
  });

  it("una mesa de otro negocio tampoco existe (404)", async () => {
    const a = await negocioNuevo();
    const b = await negocioNuevo();
    const deB = await alta(b.duena, TODAS, {
      warehouseId: b.centro,
      name: "Mesa 1",
      seats: 4,
    });
    await expect(editar(a.duena, TODAS, deB.id, { seats: 2 })).rejects.toMatchObject({
      status: 404,
    });
  });

  it("el salón: la mesa ocupada trae su cuenta y la libre no", async () => {
    const { duena, centro } = await negocioNuevo();
    const libre = await alta(duena, TODAS, { warehouseId: centro, name: "A", seats: 4 });
    const ocupada = await alta(duena, TODAS, {
      warehouseId: centro,
      name: "B",
      seats: 4,
    });
    const cuenta = {
      id: randomUUID(),
      folio: "CTA-000001",
      guests: 3,
      openedAt: "2026-11-28T19:30:00.000Z",
      estimatedTotal: "345.50",
    };
    ocupacion.ocupadas.set(ocupada.id, { state: "occupied", order: cuenta, joinedTo: null });

    const salon = await service.list(duena, TODAS, { warehouseId: centro, active: true });

    expect(salon.map((m) => [m.id, m.state, m.order])).toEqual([
      [libre.id, "free", null],
      [ocupada.id, "occupied", cuenta],
    ]);
  });

  it("una mesa ocupada no se desactiva ni se borra (409)", async () => {
    const { duena, centro } = await negocioNuevo();
    const mesa = await alta(duena, TODAS, { warehouseId: centro, name: "B", seats: 4 });
    ocupacion.ocupadas.set(mesa.id, {
      state: "occupied",
      order: {
        id: randomUUID(),
        folio: "CTA-000002",
        guests: 2,
        openedAt: "2026-11-28T19:30:00.000Z",
        estimatedTotal: "120.00",
      },
      joinedTo: null,
    });

    await expect(editar(duena, TODAS, mesa.id, { isActive: false })).rejects.toMatchObject({
      status: 409,
      response: { message: "restaurant.table_occupied" },
    });
    await expect(service.remove(duena, TODAS, mesa.id)).rejects.toMatchObject({
      status: 409,
      response: { message: "restaurant.table_occupied" },
    });
    // Renombrarla o cambiarle los comensales sí se puede.
    await expect(editar(duena, TODAS, mesa.id, { name: "B1" })).resolves.toMatchObject({
      name: "B1",
      isActive: true,
      state: "occupied",
    });
  });

  it("borrar: sin cuentas se borra; con historial se desactiva y sigue en la lista", async () => {
    const { duena, centro } = await negocioNuevo();
    const nueva = await alta(duena, TODAS, { warehouseId: centro, name: "A", seats: 4 });
    const vieja = await alta(duena, TODAS, { warehouseId: centro, name: "B", seats: 4 });
    ocupacion.conHistorial.add(vieja.id);

    await expect(service.remove(duena, TODAS, nueva.id)).resolves.toEqual({ outcome: "deleted" });
    await expect(service.remove(duena, TODAS, vieja.id)).resolves.toEqual({
      outcome: "deactivated",
      table: expect.objectContaining({ id: vieja.id, isActive: false }),
    });

    expect((await service.list(duena, TODAS, { warehouseId: centro })).map((m) => m.id)).toEqual([
      vieja.id,
    ]);
    expect(await service.list(duena, TODAS, { warehouseId: centro, active: true })).toEqual([]);
  });
});
