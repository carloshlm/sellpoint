import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import type { Env } from "../../config/env.schema";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";

type Mesa = Prisma.RestaurantTableUncheckedCreateInput;

/**
 * Integration (Postgres real) — F9-RESTO-05: las mesas del restaurante y la
 * configuración del módulo.
 *
 * Lo que fija la BASE por su cuenta, aunque el servicio se equivoque:
 *  - la RLS canónica (ENABLE + FORCE) en las dos tablas: sin contexto no se
 *    ve nada, y el negocio A no escribe a nombre del B;
 *  - el nombre de la mesa es único por SUCURSAL, sin importar mayúsculas ni
 *    espacios, y se repite sin problema en otra sucursal;
 *  - los comensales van de 1 a 30;
 *  - una sucursal con mesas no se borra;
 *  - la configuración sin columnas explícitas nace con los valores de
 *    fábrica, y borrar su canal de mesa la deja sin canal (SET NULL).
 *
 * Cada rechazo se compara con el nombre de su CHECK o con el código de Prisma
 * (P2002 = 23505 de Postgres; P2003 = la FK): un `toThrow()` a secas seguiría
 * en verde si la regla desapareciera y otra rebotara la fila.
 */
describe("modelo de datos de las mesas y la configuración (F9-RESTO-05)", () => {
  let prisma: PrismaService;
  let a: Negocio;
  let b: Negocio;
  const stamp = Date.now();

  interface Negocio {
    tenantId: string;
    usuario: string;
    centro: string;
    norte: string;
  }

  /** Transacción con el rol real de la app: sin bypass de RLS ni superusuario. */
  const asAppRole = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> =>
    prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE sellpoint_app`;
      return fn(tx);
    });

  const mesa = (negocio: Negocio, extra: Partial<Mesa> = {}): Mesa => ({
    tenantId: negocio.tenantId,
    warehouseId: negocio.centro,
    name: `Mesa ${randomUUID().slice(0, 8)}`,
    seats: 4,
    createdBy: negocio.usuario,
    updatedBy: negocio.usuario,
    ...extra,
  });

  const crearMesa = (negocio: Negocio, extra: Partial<Mesa> = {}) =>
    prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.restaurantTable.create({ data: mesa(negocio, extra) }),
    );

  /** Un negocio con su usuario y dos sucursales. */
  const sembrarNegocio = async (nombre: string, sufijo: string): Promise<Negocio> => {
    const tenantId = (await prisma.tenant.create({ data: { name: `${nombre} ${stamp}` } })).id;
    return prisma.withTenantContext(tenantId, async (tx) => {
      const usuario = await tx.user.create({
        data: {
          tenantId,
          email: `resto-schema-${stamp}-${sufijo}@example.com`,
          firstName: "Ana",
          lastName: "Pérez",
        },
      });
      const centro = await tx.warehouse.create({
        data: { tenantId, code: "CEN", name: "Centro" },
      });
      const norte = await tx.warehouse.create({
        data: { tenantId, code: "NTE", name: "Norte" },
      });
      return { tenantId, usuario: usuario.id, centro: centro.id, norte: norte.id };
    });
  };

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();
    a = await sembrarNegocio("Resto A", "a");
    b = await sembrarNegocio("Resto B", "b");
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  describe("RLS", () => {
    it("sin contexto de tenant, cero mesas y cero configuraciones con el rol real de la app; las dos tablas tienen ENABLE, FORCE y su policy", async () => {
      await crearMesa(a);
      await prisma.withTenantContext(a.tenantId, (tx) =>
        tx.restaurantSettings.create({ data: { tenantId: a.tenantId } }),
      );
      const filas = await asAppRole(async (tx) => ({
        mesas: await tx.restaurantTable.count(),
        configuraciones: await tx.restaurantSettings.count(),
      }));
      expect(filas).toEqual({ mesas: 0, configuraciones: 0 });

      const tablas = await prisma.$queryRaw<
        {
          relname: string;
          relrowsecurity: boolean;
          relforcerowsecurity: boolean;
          policies: bigint;
        }[]
      >`SELECT c.relname,
               c.relrowsecurity,
               c.relforcerowsecurity,
               (SELECT count(*) FROM pg_policy p
                 WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation') AS policies
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname IN ('restaurant_tables', 'restaurant_settings')
         ORDER BY c.relname`;
      expect(
        tablas.map((t) => ({
          tabla: t.relname,
          enable: t.relrowsecurity,
          force: t.relforcerowsecurity,
          policies: Number(t.policies),
        })),
      ).toEqual([
        { tabla: "restaurant_settings", enable: true, force: true, policies: 1 },
        { tabla: "restaurant_tables", enable: true, force: true, policies: 1 },
      ]);
    });

    it("el contexto de A no ve las mesas ni la configuración de B, y no escribe a nombre de B (WITH CHECK)", async () => {
      await crearMesa(b);
      await prisma.withTenantContext(b.tenantId, (tx) =>
        tx.restaurantSettings.create({ data: { tenantId: b.tenantId } }),
      );
      const visibles = await prisma.withTenantContext(a.tenantId, async (tx) => ({
        mesas: await tx.restaurantTable.findMany({
          where: { tenantId: { in: [a.tenantId, b.tenantId] } },
        }),
        configuraciones: await tx.restaurantSettings.findMany({
          where: { tenantId: { in: [a.tenantId, b.tenantId] } },
        }),
      }));
      expect(new Set(visibles.mesas.map((f) => f.tenantId))).toEqual(new Set([a.tenantId]));
      expect(visibles.configuraciones.map((f) => f.tenantId)).toEqual([a.tenantId]);

      await expect(
        prisma.withTenantContext(a.tenantId, (tx) =>
          tx.restaurantTable.create({
            data: mesa(a, { tenantId: b.tenantId, warehouseId: b.centro }),
          }),
        ),
      ).rejects.toThrow(/row-level security/);
    });
  });

  describe("las mesas", () => {
    it("una mesa mínima nace activa, al principio de la lista y con su sucursal", async () => {
      const creada = await crearMesa(a, { name: "Terraza 1" });
      expect(creada).toMatchObject({
        name: "Terraza 1",
        seats: 4,
        sortOrder: 0,
        isActive: true,
        warehouseId: a.centro,
      });
    });

    it("el mismo nombre en la misma sucursal → 23505, también con otra capitalización o espacios; en otra sucursal, pasa", async () => {
      await crearMesa(a, { name: "Mesa 7" });
      await expect(crearMesa(a, { name: "Mesa 7" })).rejects.toMatchObject({ code: "P2002" });
      await expect(crearMesa(a, { name: " mesa 7 " })).rejects.toMatchObject({ code: "P2002" });
      await expect(crearMesa(a, { name: "Mesa 7", warehouseId: a.norte })).resolves.toMatchObject({
        name: "Mesa 7",
        warehouseId: a.norte,
      });
    });

    it("0 o 31 comensales rebotan por su CHECK; 1 y 30 pasan", async () => {
      await expect(crearMesa(a, { seats: 0 })).rejects.toThrow(/restaurant_tables_seats_check/);
      await expect(crearMesa(a, { seats: 31 })).rejects.toThrow(/restaurant_tables_seats_check/);
      await expect(crearMesa(a, { seats: 1 })).resolves.toMatchObject({ seats: 1 });
      await expect(crearMesa(a, { seats: 30 })).resolves.toMatchObject({ seats: 30 });
    });

    it("un nombre en blanco rebota por su CHECK", async () => {
      await expect(crearMesa(a, { name: "   " })).rejects.toThrow(/restaurant_tables_name_check/);
    });

    it("una sucursal con mesas no se borra (RESTRICT)", async () => {
      const sur = await prisma.withTenantContext(a.tenantId, (tx) =>
        tx.warehouse.create({ data: { tenantId: a.tenantId, code: "SUR", name: "Sur" } }),
      );
      await crearMesa(a, { warehouseId: sur.id });
      await expect(
        prisma.withTenantContext(a.tenantId, (tx) =>
          tx.warehouse.delete({ where: { id: sur.id } }),
        ),
      ).rejects.toMatchObject({ code: "P2003" });
    });
  });

  describe("la configuración", () => {
    it("sin columnas explícitas nace por persona y sin canal de mesa", async () => {
      const negocio = await sembrarNegocio("Resto defaults", "d");
      const fila = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.restaurantSettings.create({ data: { tenantId: negocio.tenantId } }),
      );
      expect({ useSeats: fila.useSeats, dineInChannelId: fila.dineInChannelId }).toEqual({
        useSeats: true,
        dineInChannelId: null,
      });
    });

    it("una por negocio: la segunda fila del mismo negocio → 23505", async () => {
      const negocio = await sembrarNegocio("Resto unica", "u");
      const crear = () =>
        prisma.withTenantContext(negocio.tenantId, (tx) =>
          tx.restaurantSettings.create({ data: { tenantId: negocio.tenantId } }),
        );
      await crear();
      await expect(crear()).rejects.toMatchObject({ code: "P2002" });
    });

    it("borrar el canal de las ventas en mesa deja la configuración sin canal (SET NULL)", async () => {
      const negocio = await sembrarNegocio("Resto canal", "c");
      const fila = await prisma.withTenantContext(negocio.tenantId, async (tx) => {
        const canal = await tx.saleChannel.create({
          data: { tenantId: negocio.tenantId, name: "En mesa", kind: "dine_in" },
        });
        await tx.restaurantSettings.create({
          data: { tenantId: negocio.tenantId, dineInChannelId: canal.id },
        });
        await tx.saleChannel.delete({ where: { id: canal.id } });
        return tx.restaurantSettings.findUniqueOrThrow({ where: { tenantId: negocio.tenantId } });
      });
      expect(fila.dineInChannelId).toBeNull();
    });
  });
});
