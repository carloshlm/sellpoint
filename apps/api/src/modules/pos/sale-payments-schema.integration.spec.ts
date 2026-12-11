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

  /** Transacción con el contexto del negocio Y el rol real de la app, como escribe el API. */
  const comoLaApp = <T>(negocio: Negocio, fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
    prisma.withTenantContext(negocio.tenantId, async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE sellpoint_app`;
      return fn(tx);
    });

  const venta = (
    negocio: Negocio,
    extra: Partial<Prisma.SaleUncheckedCreateInput> = {},
  ): Prisma.SaleUncheckedCreateInput => ({
    tenantId: negocio.tenantId,
    folio: `VTA-${randomUUID().slice(0, 12)}`,
    warehouseId: negocio.almacen,
    cashboxSessionId: negocio.turno,
    subtotal: "500.00",
    total: "500.00",
    createdBy: negocio.usuario,
    ...extra,
  });

  /**
   * La venta de las pruebas de forma va SIN `payment_method`, como una de
   * varios métodos: sus pagos los escribe cada prueba. Con un método, la
   * guarda de la migración `20261211120000` le crearía su pago al confirmar y
   * chocaría con el que la prueba escribe después.
   */
  const crearVenta = (negocio: Negocio) =>
    prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.sale.create({ data: venta(negocio, { paymentMethod: null }) }),
    );

  /** Los pagos de una venta, ya confirmada, en orden de método. */
  const pagosDe = (negocio: Negocio, saleId: string) =>
    prisma
      .withTenantContext(negocio.tenantId, (tx) =>
        tx.salePayment.findMany({ where: { saleId }, orderBy: { method: "asc" } }),
      )
      .then((filas) =>
        filas.map((p) => ({
          tenantId: p.tenantId,
          cashboxSessionId: p.cashboxSessionId,
          method: p.method,
          amount: p.amount.toString(),
          received: p.received?.toString() ?? null,
        })),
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

  /**
   * Durante un deploy, `prisma migrate deploy` corre mientras el API anterior
   * sigue atendiendo, y un rollback regresa esa imagen sin deshacer las
   * migraciones. Ese API guarda la venta con `payment_method` (y
   * `cash_received`) y SIN pago; los lectores nuevos solo leen los pagos. La
   * guarda de la base le crea su pago al confirmar la transacción.
   */
  describe("la guarda del API anterior: una venta con método y sin pagos recibe el suyo", () => {
    it("una venta en efectivo guardada como el API anterior (con lo recibido) termina con un pago en efectivo por su total y lo recibido", async () => {
      const { id } = await comoLaApp(a, (tx) =>
        tx.sale.create({
          data: venta(a, { paymentMethod: "cash", total: "500.00", cashReceived: "600.00" }),
        }),
      );

      expect(await pagosDe(a, id)).toEqual([
        {
          tenantId: a.tenantId,
          cashboxSessionId: a.turno,
          method: "cash",
          amount: "500",
          received: "600",
        },
      ]);
    });

    it("una venta con tarjeta guardada sin pagos termina con un pago con tarjeta por su total, sin lo recibido", async () => {
      const { id } = await comoLaApp(a, (tx) =>
        tx.sale.create({ data: venta(a, { paymentMethod: "card", total: "250.00" }) }),
      );

      expect(await pagosDe(a, id)).toEqual([
        {
          tenantId: a.tenantId,
          cashboxSessionId: a.turno,
          method: "card",
          amount: "250",
          received: null,
        },
      ]);
    });

    it("una venta guardada con su pago en la misma transacción (como el API nuevo) se queda con ese pago, nada más", async () => {
      // Mismo método que la columna: si la guarda corriera al insertar la
      // venta y no al confirmar, el pago de abajo chocaría con el suyo (23505).
      const { id } = await comoLaApp(a, (tx) =>
        tx.sale.create({
          data: venta(a, {
            paymentMethod: "card",
            payments: {
              create: [
                {
                  tenantId: a.tenantId,
                  cashboxSessionId: a.turno,
                  method: "card",
                  amount: "500.00",
                },
              ],
            },
          }),
        }),
      );

      expect((await pagosDe(a, id)).map((p) => [p.method, p.amount, p.received])).toEqual([
        ["card", "500", null],
      ]);
    });

    it("los pagos escritos DESPUÉS de la venta en la misma transacción mandan, aunque la columna diga otro método", async () => {
      // La columna dice transferencia y los pagos son efectivo + tarjeta: la
      // guarda ve los pagos al confirmar y no agrega una transferencia.
      const { id } = await comoLaApp(a, async (tx) => {
        const nueva = await tx.sale.create({ data: venta(a, { paymentMethod: "transfer" }) });
        await tx.salePayment.createMany({
          data: [
            pago(a, nueva.id, { method: "cash", amount: "300.00", received: "500.00" }),
            pago(a, nueva.id, { method: "card", amount: "200.00" }),
          ],
        });
        return nueva;
      });

      expect((await pagosDe(a, id)).map((p) => [p.method, p.amount, p.received])).toEqual([
        ["cash", "300", "500"],
        ["card", "200", null],
      ]);
    });

    it("una venta sin método (de varios métodos) no recibe ningún pago de la guarda", async () => {
      const { id } = await comoLaApp(a, (tx) =>
        tx.sale.create({ data: venta(a, { paymentMethod: null }) }),
      );

      expect(await pagosDe(a, id)).toEqual([]);
    });
  });
});
