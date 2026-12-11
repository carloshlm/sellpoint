import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import type { Env } from "../../config/env.schema";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { salesReportQuerySchema } from "./dto/sales-report.dto";
import { SalesReportService } from "./sales-report.service";

/**
 * F10-CHANNEL-07 — el reporte «Ventas» filtra y suma por canal (integration,
 * Postgres real).
 *
 * Lo que fija:
 *  - cada venta trae su canal (aunque hoy esté desactivado: el reporte sigue
 *    mostrando su nombre) y su número de pedido;
 *  - el filtro por un canal y por «sin canal» (`none`), también al contar;
 *  - los totales por canal suman el total general (el de las formas de pago),
 *    con un renglón «sin canal» al final;
 *  - una venta anulada no cuenta en los totales por canal, como en los de pago.
 */
describe("SalesReportService — canales de venta (F10-CHANNEL-07)", () => {
  let prisma: PrismaService;
  let service: SalesReportService;

  let tenantId: string;
  let anaId: string;
  let uber: string;
  let mostrador: string;
  const SCOPE = { warehouseIds: "all" as const };
  const usuario = () => ({
    userId: anaId,
    tenantId,
    permissions: ["reports:read"],
    locale: "es" as const,
  });
  const consulta = (crudo: Record<string, unknown> = {}) => salesReportQuerySchema.parse(crudo);

  const folios = {
    uberEfectivo: `CH-A-${randomUUID().slice(0, 6)}`,
    uberTransferencia: `CH-B-${randomUUID().slice(0, 6)}`,
    mostrador: `CH-C-${randomUUID().slice(0, 6)}`,
    sinCanal: `CH-D-${randomUUID().slice(0, 6)}`,
    uberAnulada: `CH-E-${randomUUID().slice(0, 6)}`,
  };

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();
    service = new SalesReportService(prisma);

    tenantId = (
      await prisma.tenant.create({
        data: { name: `Canales ${randomUUID().slice(0, 6)}`, timezone: "America/Mexico_City" },
      })
    ).id;
    await prisma.withTenantContext(tenantId, async (tx) => {
      const ana = await tx.user.create({
        data: {
          tenantId,
          email: `ana-${randomUUID()}@example.com`,
          firstName: "Ana",
          lastName: "Pérez",
        },
      });
      anaId = ana.id;
      // «Uber Eats» se desactiva después de vender: el reporte la sigue nombrando.
      uber = (
        await tx.saleChannel.create({
          data: { tenantId, name: "Uber Eats", kind: "delivery_app", isActive: false },
        })
      ).id;
      mostrador = (
        await tx.saleChannel.create({ data: { tenantId, name: "Mostrador", kind: "counter" } })
      ).id;
      const almacen = await tx.warehouse.create({
        data: { tenantId, code: `WH-${Math.random().toString(36).slice(2, 10)}`, name: "Central" },
      });
      const turno = await tx.cashboxSession.create({
        data: {
          folio: `TUR-${randomUUID().slice(0, 8)}`,
          tenantId,
          warehouseId: almacen.id,
          openedBy: ana.id,
        },
      });
      const base = {
        tenantId,
        warehouseId: almacen.id,
        cashboxSessionId: turno.id,
        createdBy: ana.id,
        status: "completed" as const,
      };
      await tx.sale.createMany({
        data: [
          {
            ...base,
            folio: folios.uberEfectivo,
            paymentMethod: "cash",
            subtotal: "100.00",
            total: "100.00",
            channelId: uber,
            channelRef: "4F2A",
          },
          {
            ...base,
            folio: folios.uberTransferencia,
            paymentMethod: "transfer",
            subtotal: "50.00",
            total: "50.00",
            channelId: uber,
          },
          {
            ...base,
            folio: folios.mostrador,
            paymentMethod: "cash",
            subtotal: "30.00",
            total: "30.00",
            channelId: mostrador,
          },
          {
            ...base,
            folio: folios.sinCanal,
            paymentMethod: "card",
            subtotal: "20.00",
            total: "20.00",
          },
          {
            ...base,
            folio: folios.uberAnulada,
            status: "canceled",
            paymentMethod: "cash",
            subtotal: "999.00",
            total: "999.00",
            channelId: uber,
            canceledBy: ana.id,
            canceledAt: new Date("2026-11-28T18:00:00.000Z"),
            cancelReason: "Se canceló en la aplicación",
          },
        ],
      });
      // F10-SPLITPAY: toda venta tiene su pago y el pie del reporte los lee.
      // `createMany` no crea hijos, así que va el backfill de la migración: un
      // pago por el total de cada venta, con su método.
      await tx.$executeRaw`INSERT INTO sale_payments (tenant_id, sale_id, cashbox_session_id, method, amount)
        SELECT tenant_id, id, cashbox_session_id, payment_method, total FROM sales WHERE tenant_id = ${tenantId}::uuid`;
    });
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it("cada venta trae su canal y su número de pedido; un canal desactivado conserva su nombre", async () => {
    const { rows } = await service.list(usuario(), SCOPE, consulta());
    const porFolio = new Map(rows.map((r) => [r.folio, r]));

    expect(porFolio.get(folios.uberEfectivo)).toMatchObject({
      channel: { id: uber, name: "Uber Eats", kind: "delivery_app" },
      channelRef: "4F2A",
    });
    expect(porFolio.get(folios.mostrador)).toMatchObject({
      channel: { id: mostrador, name: "Mostrador", kind: "counter" },
      channelRef: null,
    });
    expect(porFolio.get(folios.sinCanal)).toMatchObject({ channel: null, channelRef: null });
  });

  it("filtrar por un canal deja solo sus ventas, también al contar", async () => {
    const res = await service.list(usuario(), SCOPE, consulta({ channelId: uber }));

    expect(res.rows.map((r) => r.folio).sort()).toEqual(
      [folios.uberEfectivo, folios.uberTransferencia, folios.uberAnulada].sort(),
    );
    expect(res.total).toBe(3);
    expect(await service.count(usuario(), SCOPE, consulta({ channelId: uber }))).toBe(3);
  });

  it("filtrar por «sin canal» deja solo las ventas sin canal", async () => {
    const res = await service.list(usuario(), SCOPE, consulta({ channelId: "none" }));

    expect(res.rows.map((r) => r.folio)).toEqual([folios.sinCanal]);
    expect(res.total).toBe(1);
  });

  it("los totales por canal suman el total general, con «sin canal» al final", async () => {
    // Una venta por página: los totales son del periodo, no de la página.
    const res = await service.list(usuario(), SCOPE, consulta({ pageSize: "1" }));

    expect(res.channelTotals).toEqual([
      { channel: { id: uber, name: "Uber Eats", kind: "delivery_app" }, total: "150.00" },
      { channel: { id: mostrador, name: "Mostrador", kind: "counter" }, total: "30.00" },
      { channel: null, total: "20.00" },
    ]);
    const suma = (filas: { total: string }[]) =>
      filas.reduce((acc, f) => acc.plus(f.total), new Prisma.Decimal(0)).toFixed(2);
    expect(suma(res.channelTotals)).toBe(suma(res.totals));
    expect(suma(res.channelTotals)).toBe("200.00");
  });

  it("una venta anulada no cuenta en los totales por canal, como en los de pago", async () => {
    const res = await service.list(usuario(), SCOPE, consulta({ channelId: uber }));

    expect(res.channelTotals).toEqual([
      { channel: { id: uber, name: "Uber Eats", kind: "delivery_app" }, total: "150.00" },
    ]);
    expect(new Map(res.totals.map((t) => [t.paymentMethod, t.total]))).toEqual(
      new Map([
        ["cash", "100.00"],
        ["transfer", "50.00"],
      ]),
    );
  });

  it("el Excel lee el canal de cada venta por tandas, sin perder ni repetir ventas", async () => {
    const filas = await service.exportRows(usuario(), SCOPE, consulta(), 2);

    expect(filas.map((f) => f.folio).sort()).toEqual(Object.values(folios).sort());
    expect(filas.find((f) => f.folio === folios.uberEfectivo)).toMatchObject({
      channel: { name: "Uber Eats" },
      channelRef: "4F2A",
    });
    expect(filas.find((f) => f.folio === folios.sinCanal)?.channel).toBeNull();
  });
});
