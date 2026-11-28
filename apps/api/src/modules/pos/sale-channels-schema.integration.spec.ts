import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import type { Env } from "../../config/env.schema";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";

type Canal = Prisma.SaleChannelUncheckedCreateInput;

/**
 * Integration (Postgres real) — F10-CHANNEL-02: el catálogo `sale_channels` y
 * el canal en la venta y en la cotización.
 *
 * Lo que fija la BASE por su cuenta, aunque el service se equivoque:
 *  - la RLS canónica (ENABLE + FORCE): sin contexto no se ve nada, y el
 *    negocio A no escribe un canal a nombre del B;
 *  - a lo más UN canal por omisión por negocio;
 *  - el nombre es único por negocio sin importar mayúsculas ni espacios;
 *  - el tipo es de la lista fija;
 *  - el número de pedido solo existe con canal, y no es un espacio;
 *  - un canal usado por una venta o una cotización no se borra (RESTRICT).
 *
 * Cada rechazo se compara con el nombre de su CHECK o con el código de Prisma
 * (P2002 = 23505 de Postgres; P2003 = la FK): un `toThrow()` a secas seguiría
 * en verde si la regla desapareciera y otra rebotara la fila.
 */
describe("modelo de datos de los canales de venta (F10-CHANNEL-02)", () => {
  let prisma: PrismaService;
  let a: Negocio;
  let b: Negocio;
  const stamp = Date.now();

  interface Negocio {
    tenantId: string;
    usuario: string;
    almacen: string;
    turno: string;
  }

  /** Transacción con el rol real de la app: sin bypass de RLS ni superusuario. */
  const asAppRole = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> =>
    prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE sellpoint_app`;
      return fn(tx);
    });

  const canal = (negocio: Negocio, extra: Partial<Canal> = {}): Canal => ({
    tenantId: negocio.tenantId,
    name: `Canal ${randomUUID().slice(0, 8)}`,
    kind: "takeout",
    createdBy: negocio.usuario,
    updatedBy: negocio.usuario,
    ...extra,
  });

  const crearCanal = (negocio: Negocio, extra: Partial<Canal> = {}) =>
    prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.saleChannel.create({ data: canal(negocio, extra) }),
    );

  const crearVenta = (negocio: Negocio, extra: Partial<Prisma.SaleUncheckedCreateInput> = {}) =>
    prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.sale.create({
        data: {
          tenantId: negocio.tenantId,
          folio: `VTA-${randomUUID().slice(0, 12)}`,
          warehouseId: negocio.almacen,
          cashboxSessionId: negocio.turno,
          paymentMethod: "cash",
          subtotal: "10.00",
          total: "10.00",
          createdBy: negocio.usuario,
          ...extra,
        },
      }),
    );

  /** Un negocio con su usuario, su sucursal y un turno abierto. */
  const sembrarNegocio = async (nombre: string, sufijo: string): Promise<Negocio> => {
    const tenantId = (await prisma.tenant.create({ data: { name: `${nombre} ${stamp}` } })).id;
    return prisma.withTenantContext(tenantId, async (tx) => {
      const usuario = await tx.user.create({
        data: {
          tenantId,
          email: `channel-${stamp}-${sufijo}@example.com`,
          firstName: "Ana",
          lastName: "Pérez",
        },
      });
      const almacen = await tx.warehouse.create({
        data: { tenantId, code: "CEN", name: "Central" },
      });
      const turno = await tx.cashboxSession.create({
        data: {
          folio: `TUR-${randomUUID().slice(0, 8)}`,
          tenantId,
          warehouseId: almacen.id,
          openedBy: usuario.id,
        },
      });
      return { tenantId, usuario: usuario.id, almacen: almacen.id, turno: turno.id };
    });
  };

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();
    a = await sembrarNegocio("Channel A", "a");
    b = await sembrarNegocio("Channel B", "b");
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  describe("RLS", () => {
    it("sin contexto de tenant, cero canales con el rol real de la app; la tabla tiene ENABLE, FORCE y su policy", async () => {
      await crearCanal(a);
      const filas = await asAppRole((tx) => tx.saleChannel.findMany());
      expect(filas).toHaveLength(0);

      const [tabla] = await prisma.$queryRaw<
        { relrowsecurity: boolean; relforcerowsecurity: boolean; policies: bigint }[]
      >`SELECT c.relrowsecurity,
               c.relforcerowsecurity,
               (SELECT count(*) FROM pg_policy p
                 WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation') AS policies
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = 'sale_channels'`;
      expect({
        enable: tabla?.relrowsecurity,
        force: tabla?.relforcerowsecurity,
        policies: Number(tabla?.policies),
      }).toEqual({ enable: true, force: true, policies: 1 });
    });

    it("el contexto de A no ve los canales de B y no escribe uno a nombre de B (WITH CHECK)", async () => {
      await crearCanal(b);
      const visibles = await prisma.withTenantContext(a.tenantId, (tx) =>
        tx.saleChannel.findMany({ where: { tenantId: { in: [a.tenantId, b.tenantId] } } }),
      );
      expect(new Set(visibles.map((f) => f.tenantId))).toEqual(new Set([a.tenantId]));

      await expect(
        prisma.withTenantContext(a.tenantId, (tx) =>
          tx.saleChannel.create({ data: canal(a, { tenantId: b.tenantId }) }),
        ),
      ).rejects.toThrow(/row-level security/);
    });
  });

  describe("el catálogo", () => {
    it("un canal mínimo nace activo, sin método de pago y sin ser el por omisión", async () => {
      const creado = await crearCanal(a, { name: "Para llevar" });
      expect(creado).toMatchObject({
        name: "Para llevar",
        kind: "takeout",
        defaultPaymentMethod: null,
        isDefault: false,
        isActive: true,
        sortOrder: 0,
      });
    });

    it("dos canales por omisión en el mismo negocio → 23505; en negocios distintos, sí", async () => {
      await crearCanal(a, { isDefault: true });
      await expect(crearCanal(a, { isDefault: true })).rejects.toMatchObject({ code: "P2002" });
      await expect(crearCanal(b, { isDefault: true })).resolves.toMatchObject({ isDefault: true });
    });

    it("el mismo nombre con otra capitalización o espacios → 23505; en otro negocio, sí", async () => {
      await crearCanal(a, { name: "Uber Eats" });
      await expect(crearCanal(a, { name: "uber eats " })).rejects.toMatchObject({
        code: "P2002",
      });
      await expect(crearCanal(b, { name: "UBER EATS" })).resolves.toMatchObject({
        name: "UBER EATS",
      });
    });

    it("un tipo fuera de la lista o un nombre en blanco rebotan por su CHECK", async () => {
      await expect(crearCanal(a, { kind: "uber" })).rejects.toThrow(/sale_channels_kind_check/);
      await expect(crearCanal(a, { name: "   " })).rejects.toThrow(/sale_channels_name_check/);
    });
  });

  describe("el canal en la venta y en la cotización", () => {
    it("una venta sin canal queda en NULL, como todas las de antes", async () => {
      const venta = await crearVenta(a);
      expect({ channelId: venta.channelId, channelRef: venta.channelRef }).toEqual({
        channelId: null,
        channelRef: null,
      });
    });

    it("una venta con canal y número de pedido se guarda", async () => {
      const app = await crearCanal(a, { kind: "delivery_app" });
      const venta = await crearVenta(a, { channelId: app.id, channelRef: "4F2A" });
      expect({ channelId: venta.channelId, channelRef: venta.channelRef }).toEqual({
        channelId: app.id,
        channelRef: "4F2A",
      });
    });

    it("el número de pedido sin canal, o en blanco, rebota por su CHECK", async () => {
      await expect(crearVenta(a, { channelRef: "4F2A" })).rejects.toThrow(
        /sales_channel_ref_coherent/,
      );
      const app = await crearCanal(a, { kind: "delivery_app" });
      await expect(crearVenta(a, { channelId: app.id, channelRef: "  " })).rejects.toThrow(
        /sales_channel_ref_coherent/,
      );
    });

    it("borrar un canal usado por una venta → RESTRICT", async () => {
      const usado = await crearCanal(a);
      await crearVenta(a, { channelId: usado.id });
      await expect(
        prisma.withTenantContext(a.tenantId, (tx) =>
          tx.saleChannel.delete({ where: { id: usado.id } }),
        ),
      ).rejects.toMatchObject({ code: "P2003" });
    });

    it("borrar un canal usado por una cotización → RESTRICT; uno sin uso se borra", async () => {
      const mesa = await crearCanal(a, { kind: "dine_in" });
      await prisma.withTenantContext(a.tenantId, (tx) =>
        tx.quote.create({
          data: {
            tenantId: a.tenantId,
            folio: `COT-${randomUUID().slice(0, 12)}`,
            warehouseId: a.almacen,
            total: "10.00",
            createdBy: a.usuario,
            channelId: mesa.id,
          },
        }),
      );
      await expect(
        prisma.withTenantContext(a.tenantId, (tx) =>
          tx.saleChannel.delete({ where: { id: mesa.id } }),
        ),
      ).rejects.toMatchObject({ code: "P2003" });

      const libre = await crearCanal(a);
      await expect(
        prisma.withTenantContext(a.tenantId, (tx) =>
          tx.saleChannel.delete({ where: { id: libre.id } }),
        ),
      ).resolves.toMatchObject({ id: libre.id });
    });
  });
});
