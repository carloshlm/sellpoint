import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import type { Env } from "../../config/env.schema";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";

type Pago = Prisma.SalePaymentUncheckedCreateInput;

/**
 * Integration (Postgres real) — F10-SPLITPAY: la tabla `sale_payments`, cómo
 * se pagó cada venta.
 *
 * Lo que fija la BASE por su cuenta, aunque el service se equivoque:
 *  - la RLS canónica (ENABLE + FORCE): sin contexto no se ve nada, y el
 *    negocio A no escribe un pago a nombre del B;
 *  - lo recibido solo existe en efectivo y cubre su importe;
 *  - el importe no es negativo;
 *  - un método aparece una sola vez por venta.
 *
 * Cada rechazo se compara con el nombre de su CHECK o con el código de Prisma
 * (P2002 = 23505 de Postgres): un `toThrow()` a secas seguiría en verde si la
 * regla desapareciera y otra rebotara la fila.
 */
describe("modelo de datos de los pagos de la venta (F10-SPLITPAY)", () => {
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

  const crearVenta = (negocio: Negocio) =>
    prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.sale.create({
        data: {
          tenantId: negocio.tenantId,
          folio: `VTA-${randomUUID().slice(0, 12)}`,
          warehouseId: negocio.almacen,
          cashboxSessionId: negocio.turno,
          paymentMethod: "cash",
          subtotal: "500.00",
          total: "500.00",
          createdBy: negocio.usuario,
        },
      }),
    );

  const pago = (negocio: Negocio, saleId: string, extra: Partial<Pago> = {}): Pago => ({
    tenantId: negocio.tenantId,
    saleId,
    cashboxSessionId: negocio.turno,
    method: "cash",
    amount: "300.00",
    ...extra,
  });

  const crearPago = async (negocio: Negocio, extra: Partial<Pago> = {}, saleId?: string) => {
    const venta = saleId ?? (await crearVenta(negocio)).id;
    return prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.salePayment.create({ data: pago(negocio, venta, extra) }),
    );
  };

  /** Un negocio con su usuario, su sucursal y un turno abierto. */
  const sembrarNegocio = async (nombre: string, sufijo: string): Promise<Negocio> => {
    const tenantId = (await prisma.tenant.create({ data: { name: `${nombre} ${stamp}` } })).id;
    return prisma.withTenantContext(tenantId, async (tx) => {
      const usuario = await tx.user.create({
        data: {
          tenantId,
          email: `splitpay-${stamp}-${sufijo}@example.com`,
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
    a = await sembrarNegocio("SplitPay A", "a");
    b = await sembrarNegocio("SplitPay B", "b");
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  describe("RLS", () => {
    it("sin contexto de tenant, cero pagos con el rol real de la app; la tabla tiene ENABLE, FORCE y su policy", async () => {
      await crearPago(a);
      const filas = await asAppRole((tx) => tx.salePayment.findMany());
      expect(filas).toHaveLength(0);

      const [tabla] = await prisma.$queryRaw<
        { relrowsecurity: boolean; relforcerowsecurity: boolean; policies: bigint }[]
      >`SELECT c.relrowsecurity,
               c.relforcerowsecurity,
               (SELECT count(*) FROM pg_policy p
                 WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation') AS policies
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = 'sale_payments'`;
      expect({
        enable: tabla?.relrowsecurity,
        force: tabla?.relforcerowsecurity,
        policies: Number(tabla?.policies),
      }).toEqual({ enable: true, force: true, policies: 1 });
    });

    it("el contexto de A no ve los pagos de B y no escribe uno a nombre de B (WITH CHECK)", async () => {
      await crearPago(b);
      const visibles = await prisma.withTenantContext(a.tenantId, (tx) =>
        tx.salePayment.findMany({ where: { tenantId: { in: [a.tenantId, b.tenantId] } } }),
      );
      expect(new Set(visibles.map((f) => f.tenantId))).toEqual(new Set([a.tenantId]));

      const ventaDeA = await crearVenta(a);
      await expect(
        prisma.withTenantContext(a.tenantId, (tx) =>
          tx.salePayment.create({ data: pago(a, ventaDeA.id, { tenantId: b.tenantId }) }),
        ),
      ).rejects.toThrow(/row-level security/);
    });
  });

  describe("la forma del pago", () => {
    it("un pago en efectivo con lo recibido y uno con tarjeta sin él se guardan en la misma venta", async () => {
      const venta = await crearVenta(a);
      const efectivo = await crearPago(a, { amount: "300.00", received: "500.00" }, venta.id);
      const tarjeta = await crearPago(a, { method: "card", amount: "200.00" }, venta.id);

      expect({
        efectivo: [efectivo.method, efectivo.amount.toString(), efectivo.received?.toString()],
        tarjeta: [tarjeta.method, tarjeta.amount.toString(), tarjeta.received],
      }).toEqual({
        efectivo: ["cash", "300", "500"],
        tarjeta: ["card", "200", null],
      });
    });

    it("lo recibido con tarjeta o transferencia rebota por su CHECK", async () => {
      await expect(crearPago(a, { method: "card", received: "300.00" })).rejects.toThrow(
        /sale_payments_received_coherent/,
      );
      await expect(crearPago(a, { method: "transfer", received: "300.00" })).rejects.toThrow(
        /sale_payments_received_coherent/,
      );
    });

    it("lo recibido en efectivo menor que su importe rebota por su CHECK", async () => {
      await expect(crearPago(a, { amount: "300.00", received: "299.99" })).rejects.toThrow(
        /sale_payments_received_coherent/,
      );
    });

    it("un importe negativo rebota por su CHECK; en cero se acepta (una venta de $0)", async () => {
      await expect(crearPago(a, { amount: "-1.00" })).rejects.toThrow(
        /sale_payments_amount_nonnegative/,
      );
      await expect(crearPago(a, { amount: "0.00" })).resolves.toMatchObject({ method: "cash" });
    });

    it("el mismo método dos veces en una venta → 23505; en otra venta, sí", async () => {
      const venta = await crearVenta(a);
      await crearPago(a, { method: "card", amount: "100.00" }, venta.id);
      await expect(
        crearPago(a, { method: "card", amount: "50.00" }, venta.id),
      ).rejects.toMatchObject({ code: "P2002" });
      await expect(crearPago(a, { method: "card", amount: "50.00" })).resolves.toMatchObject({
        method: "card",
      });
    });
  });
});
