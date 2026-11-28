import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import type { Env } from "../../config/env.schema";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";

type Mesa = Prisma.RestaurantTableUncheckedCreateInput;

/**
 * Integration (Postgres real) — F9-RESTO-05: las mesas del restaurante y la
 * configuración del módulo; F9-RESTO-08: las cuentas abiertas, sus renglones
 * y sus cuentas a pagar.
 *
 * Lo que fija la BASE por su cuenta, aunque el servicio se equivoque:
 *  - la RLS canónica (ENABLE + FORCE) en las dos tablas: sin contexto no se
 *    ve nada, y el negocio A no escribe a nombre del B;
 *  - el nombre de la mesa es único por SUCURSAL, sin importar mayúsculas ni
 *    espacios, y se repite sin problema en otra sucursal;
 *  - los comensales van de 1 a 30;
 *  - una sucursal con mesas no se borra;
 *  - la configuración sin columnas explícitas nace con los valores de
 *    fábrica, y borrar su canal de mesa la deja sin canal (SET NULL);
 *  - una mesa tiene a lo más UNA cuenta abierta (índice único parcial), cada
 *    estado trae su fecha, la cuenta vive en la sucursal de su mesa;
 *  - un renglón lleva producto o servicio, nunca los dos; anular exige el
 *    motivo; un producto pedido no se borra;
 *  - una cotización es UNA cuenta a pagar.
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
  describe("las cuentas abiertas (F9-RESTO-08)", () => {
    interface Salon {
      negocio: Negocio;
      mesa: string;
      mesaNorte: string;
      producto: string;
      presentacion: string;
      servicio: string;
    }

    /** Un negocio con una mesa en cada sucursal, un platillo y un servicio. */
    const sembrarSalon = async (nombre: string, sufijo: string): Promise<Salon> => {
      const negocio = await sembrarNegocio(nombre, sufijo);
      return prisma.withTenantContext(negocio.tenantId, async (tx) => {
        const enCentro = await tx.restaurantTable.create({
          data: mesa(negocio, { name: "Mesa 1" }),
        });
        const enNorte = await tx.restaurantTable.create({
          data: mesa(negocio, { name: "Mesa 1", warehouseId: negocio.norte }),
        });
        const producto = await tx.product.create({
          data: { tenantId: negocio.tenantId, sku: `TACO-${sufijo}-${stamp}`, name: "Tacos" },
        });
        const presentacion = await tx.productPresentation.create({
          data: {
            tenantId: negocio.tenantId,
            productId: producto.id,
            name: "Orden",
            factor: 1,
            price: 90,
            isDefaultSale: true,
            allowFractionalInput: false,
          },
        });
        const servicio = await tx.service.create({
          data: {
            tenantId: negocio.tenantId,
            code: `DESC-${sufijo}-${stamp}`,
            name: "Descorche",
            price: 150,
          },
        });
        return {
          negocio,
          mesa: enCentro.id,
          mesaNorte: enNorte.id,
          producto: producto.id,
          presentacion: presentacion.id,
          servicio: servicio.id,
        };
      });
    };

    let folios = 0;
    const cuenta = (
      salon: Salon,
      extra: Partial<Prisma.RestaurantOrderUncheckedCreateInput> = {},
    ): Prisma.RestaurantOrderUncheckedCreateInput => ({
      tenantId: salon.negocio.tenantId,
      folio: `CTA-${String(++folios).padStart(6, "0")}`,
      warehouseId: salon.negocio.centro,
      tableId: salon.mesa,
      guests: 2,
      openedBy: salon.negocio.usuario,
      ...extra,
    });

    const abrir = (salon: Salon, extra: Partial<Prisma.RestaurantOrderUncheckedCreateInput> = {}) =>
      prisma.withTenantContext(salon.negocio.tenantId, (tx) =>
        tx.restaurantOrder.create({ data: cuenta(salon, extra) }),
      );

    const cerrada = { status: "closed", closedAt: new Date() } as const;

    const renglon = (
      salon: Salon,
      orderId: string,
      extra: Partial<Prisma.RestaurantOrderLineUncheckedCreateInput> = {},
    ): Prisma.RestaurantOrderLineUncheckedCreateInput => ({
      tenantId: salon.negocio.tenantId,
      orderId,
      lineNo: 1,
      kind: "product",
      productId: salon.producto,
      presentationId: salon.presentacion,
      quantity: 2,
      description: "Tacos — Orden",
      unitPrice: 90,
      createdBy: salon.negocio.usuario,
      ...extra,
    });

    const pedir = (
      salon: Salon,
      orderId: string,
      extra: Partial<Prisma.RestaurantOrderLineUncheckedCreateInput> = {},
    ) =>
      prisma.withTenantContext(salon.negocio.tenantId, (tx) =>
        tx.restaurantOrderLine.create({ data: renglon(salon, orderId, extra) }),
      );

    const cotizacion = (salon: Salon, folio: string) =>
      prisma.withTenantContext(salon.negocio.tenantId, (tx) =>
        tx.quote.create({
          data: {
            tenantId: salon.negocio.tenantId,
            folio,
            warehouseId: salon.negocio.centro,
            total: 180,
            createdBy: salon.negocio.usuario,
            sourceModule: "restaurant",
            sourceRef: randomUUID(),
          },
        }),
      );

    let salonA: Salon;
    let salonB: Salon;

    beforeAll(async () => {
      salonA = await sembrarSalon("Resto cuentas A", "ca");
      salonB = await sembrarSalon("Resto cuentas B", "cb");
    });

    it("sin contexto de tenant, cero cuentas, renglones y cuentas a pagar; las tres tablas tienen ENABLE, FORCE y su policy", async () => {
      const abierta = await abrir(salonA, cerrada);
      await pedir(salonA, abierta.id);
      const cot = await cotizacion(salonA, `COT-RLS-${stamp}`);
      await prisma.withTenantContext(salonA.negocio.tenantId, (tx) =>
        tx.restaurantCheck.create({
          data: {
            tenantId: salonA.negocio.tenantId,
            orderId: abierta.id,
            checkNo: 1,
            quoteId: cot.id,
            createdBy: salonA.negocio.usuario,
          },
        }),
      );

      const filas = await asAppRole(async (tx) => ({
        cuentas: await tx.restaurantOrder.count(),
        renglones: await tx.restaurantOrderLine.count(),
        cuentasAPagar: await tx.restaurantCheck.count(),
      }));
      expect(filas).toEqual({ cuentas: 0, renglones: 0, cuentasAPagar: 0 });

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
         WHERE n.nspname = 'public'
           AND c.relname IN ('restaurant_orders', 'restaurant_order_lines', 'restaurant_checks')
         ORDER BY c.relname`;
      expect(
        tablas.map((t) => ({
          tabla: t.relname,
          enable: t.relrowsecurity,
          force: t.relforcerowsecurity,
          policies: Number(t.policies),
        })),
      ).toEqual([
        { tabla: "restaurant_checks", enable: true, force: true, policies: 1 },
        { tabla: "restaurant_order_lines", enable: true, force: true, policies: 1 },
        { tabla: "restaurant_orders", enable: true, force: true, policies: 1 },
      ]);
    });

    it("el contexto de A no ve las cuentas, los renglones ni las cuentas a pagar de B, y no abre a nombre de B (WITH CHECK)", async () => {
      const deB = await abrir(salonB, cerrada);
      await pedir(salonB, deB.id);
      const cot = await cotizacion(salonB, `COT-AB-${stamp}`);
      await prisma.withTenantContext(salonB.negocio.tenantId, (tx) =>
        tx.restaurantCheck.create({
          data: {
            tenantId: salonB.negocio.tenantId,
            orderId: deB.id,
            checkNo: 1,
            quoteId: cot.id,
            createdBy: salonB.negocio.usuario,
          },
        }),
      );
      const deA = await abrir(salonA, cerrada);
      await pedir(salonA, deA.id);

      const ids = [salonA.negocio.tenantId, salonB.negocio.tenantId];
      const visibles = await prisma.withTenantContext(salonA.negocio.tenantId, async (tx) => ({
        cuentas: await tx.restaurantOrder.findMany({ where: { tenantId: { in: ids } } }),
        renglones: await tx.restaurantOrderLine.findMany({ where: { tenantId: { in: ids } } }),
        cuentasAPagar: await tx.restaurantCheck.findMany({ where: { tenantId: { in: ids } } }),
      }));
      expect(new Set(visibles.cuentas.map((f) => f.tenantId))).toEqual(
        new Set([salonA.negocio.tenantId]),
      );
      expect(new Set(visibles.renglones.map((f) => f.tenantId))).toEqual(
        new Set([salonA.negocio.tenantId]),
      );
      expect(visibles.cuentasAPagar.some((f) => f.tenantId === salonB.negocio.tenantId)).toBe(
        false,
      );

      await expect(
        prisma.withTenantContext(salonA.negocio.tenantId, (tx) =>
          tx.restaurantOrder.create({
            data: cuenta(salonB, cerrada),
          }),
        ),
      ).rejects.toThrow(/row-level security/);
    });

    it("dos cuentas abiertas en la misma mesa → 23505; una cerrada y una abierta, pasa; la cerrada deja la mesa libre", async () => {
      const salon = await sembrarSalon("Resto una abierta", "uo");
      await abrir(salon, cerrada);
      await abrir(salon, {
        status: "canceled",
        canceledAt: new Date(),
        canceledBy: salon.negocio.usuario,
        cancelReason: "Se fueron",
      });
      const abierta = await abrir(salon);
      expect(abierta.status).toBe("open");

      await expect(abrir(salon)).rejects.toMatchObject({ code: "P2002" });
      // La misma mesa en otra sucursal es OTRA mesa: su cuenta no choca.
      await expect(
        abrir(salon, { tableId: salon.mesaNorte, warehouseId: salon.negocio.norte }),
      ).resolves.toMatchObject({ status: "open" });
    });

    it("cada estado trae su fecha: cerrada sin `closed_at` o cancelada sin motivo → CHECK", async () => {
      const salon = await sembrarSalon("Resto estados", "es");
      await expect(abrir(salon, { status: "closed" })).rejects.toThrow(
        /restaurant_orders_status_coherent/,
      );
      await expect(
        abrir(salon, {
          status: "canceled",
          canceledAt: new Date(),
          canceledBy: salon.negocio.usuario,
        }),
      ).rejects.toThrow(/restaurant_orders_cancel_coherent/);
    });

    it("la cuenta vive en la sucursal de su mesa: la mesa de otra sucursal rebota por la FK compuesta", async () => {
      const salon = await sembrarSalon("Resto sucursal", "su");
      await expect(abrir(salon, { tableId: salon.mesaNorte })).rejects.toMatchObject({
        code: "P2003",
      });
    });

    it("un renglón con producto y servicio a la vez → CHECK; solo servicio, pasa", async () => {
      const salon = await sembrarSalon("Resto renglon", "re");
      const abierta = await abrir(salon);
      await expect(pedir(salon, abierta.id, { serviceId: salon.servicio })).rejects.toThrow(
        /restaurant_order_lines_one_reference/,
      );
      await expect(
        pedir(salon, abierta.id, {
          kind: "service",
          productId: null,
          presentationId: null,
          serviceId: salon.servicio,
          description: "Descorche",
          quantity: 1,
          unitPrice: 150,
        }),
      ).resolves.toMatchObject({ kind: "service", seat: null });
    });

    it("anular sin motivo → CHECK: quién, cuándo y por qué van los tres o ninguno", async () => {
      const salon = await sembrarSalon("Resto anular", "an");
      const abierta = await abrir(salon);
      await expect(
        pedir(salon, abierta.id, { voidedAt: new Date(), voidedBy: salon.negocio.usuario }),
      ).rejects.toThrow(/restaurant_order_lines_void_coherent/);
      await expect(
        pedir(salon, abierta.id, {
          voidedAt: new Date(),
          voidedBy: salon.negocio.usuario,
          voidReason: "Se equivocó el mesero",
        }),
      ).resolves.toMatchObject({ voidReason: "Se equivocó el mesero" });
    });

    it("la misma cotización en dos cuentas a pagar → 23505", async () => {
      const salon = await sembrarSalon("Resto cotizacion", "co");
      const abierta = await abrir(salon);
      const cot = await cotizacion(salon, `COT-DOS-${stamp}`);
      const aPagar = (checkNo: number) =>
        prisma.withTenantContext(salon.negocio.tenantId, (tx) =>
          tx.restaurantCheck.create({
            data: {
              tenantId: salon.negocio.tenantId,
              orderId: abierta.id,
              checkNo,
              quoteId: cot.id,
              createdBy: salon.negocio.usuario,
            },
          }),
        );
      await aPagar(1);
      await expect(aPagar(2)).rejects.toMatchObject({ code: "P2002" });
    });

    it("un producto pedido en una cuenta no se borra (RESTRICT)", async () => {
      const salon = await sembrarSalon("Resto producto", "pr");
      const abierta = await abrir(salon);
      await pedir(salon, abierta.id);
      await expect(
        prisma.withTenantContext(salon.negocio.tenantId, (tx) =>
          tx.product.delete({ where: { id: salon.producto } }),
        ),
      ).rejects.toMatchObject({ code: "P2003" });
    });
  });
});
