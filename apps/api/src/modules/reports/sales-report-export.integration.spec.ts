import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import type { Env } from "../../config/env.schema";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { salesReportQuerySchema } from "./dto/sales-report.dto";
import { SalesReportService } from "./sales-report.service";

/**
 * Carlos (2026-11-28): «arregla el Excel de ventas para que no frene a las cajas»
 * (integration, Postgres real).
 *
 * El Excel ya no pide la pantalla de Ventas página por página: cada página repetía el conteo, los
 * totales por forma de pago y los descuentos del periodo entero, y con 3,301 ventas eran 170
 * consultas. Ahora lee las ventas por tandas, avanzando con el cursor de Prisma. Aquí se fija que
 * las tandas no pierdan ni repitan ventas, que salgan en el orden de la pantalla —también las del
 * mismo instante y las que solo se distinguen por microsegundos— y que traigan lo mismo que ella.
 */
describe("SalesReportService.exportRows — el Excel lee las ventas por tandas (integration)", () => {
  let prisma: PrismaService;
  let service: SalesReportService;

  let tenantId: string;
  let anaId: string;
  const SCOPE = { warehouseIds: "all" as const };
  const owner = () => ({
    userId: anaId,
    tenantId,
    permissions: ["reports:read"],
    locale: "es" as const,
  });
  /** La consulta tal como la deja el schema del controller. */
  const query = (crudo: Record<string, unknown> = {}) => salesReportQuerySchema.parse(crudo);

  const suffix = randomUUID().slice(0, 6);
  const folioOf = (letter: string) => `EXP-${letter}-${suffix}`;

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();
    service = new SalesReportService(prisma);

    const tenant = await prisma.tenant.create({
      data: { name: `Excel por tandas ${suffix}`, timezone: "America/Mexico_City" },
    });
    tenantId = tenant.id;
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
      const warehouse = await tx.warehouse.create({
        data: { tenantId, code: `WH-${Math.random().toString(36).slice(2, 10)}`, name: "Central" },
      });
      const session = await tx.cashboxSession.create({
        data: {
          folio: `TUR-${randomUUID().slice(0, 8)}`,
          tenantId,
          warehouseId: warehouse.id,
          openedBy: ana.id,
        },
      });
      const sale = (letter: string, createdAt: string, extra: Record<string, unknown> = {}) => ({
        tenantId,
        warehouseId: warehouse.id,
        cashboxSessionId: session.id,
        createdBy: ana.id,
        folio: folioOf(letter),
        status: "completed" as const,
        paymentMethod: "cash" as const,
        subtotal: "100.00",
        discount: "0.00",
        total: "100.00",
        createdAt: new Date(createdAt),
        ...extra,
      });
      await tx.sale.createMany({
        data: [
          sale("A", "2026-11-20T10:00:00.000Z"),
          // Tres del MISMO instante: el desempate es el `id`, igual que en la pantalla.
          sale("B", "2026-11-20T11:00:00.000Z"),
          sale("C", "2026-11-20T11:00:00.000Z"),
          sale("D", "2026-11-20T11:00:00.000Z", { paymentMethod: "card" }),
          // Dos del mismo milisegundo: abajo se les ponen microsegundos distintos.
          sale("E", "2026-11-20T12:00:00.000Z", { discount: "5.00", discountReason: "Promo" }),
          sale("F", "2026-11-20T12:00:00.000Z"),
          sale("G", "2026-11-20T13:00:00.000Z", {
            status: "canceled",
            canceledBy: ana.id,
            canceledAt: new Date("2026-11-20T14:00:00.000Z"),
            cancelReason: "Se equivocó de producto",
          }),
        ],
      });
      // `created_at` guarda microsegundos y una fecha de JavaScript solo milisegundos: un
      // avance por fechas armadas en JavaScript perdería o repetiría alguna de estas dos.
      await tx.$executeRaw`UPDATE sales SET created_at = '2026-11-20 12:00:00.000100+00' WHERE folio = ${folioOf("E")}`;
      await tx.$executeRaw`UPDATE sales SET created_at = '2026-11-20 12:00:00.000900+00' WHERE folio = ${folioOf("F")}`;
      // F10-SPLITPAY: toda venta tiene su pago, y las filas del Excel lo traen.
      // `createMany` no crea hijos, así que va el backfill de la migración: un
      // pago por el total de cada venta, con su método.
      await tx.$executeRaw`INSERT INTO sale_payments (tenant_id, sale_id, cashbox_session_id, method, amount)
        SELECT tenant_id, id, cashbox_session_id, payment_method, total FROM sales WHERE tenant_id = ${tenantId}::uuid`;
    });
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it("con tandas de 2, trae las 7 ventas una sola vez, en el orden de la pantalla y con lo mismo que ella", async () => {
    const screen = await service.list(owner(), SCOPE, query({ pageSize: 100 }));
    const exported = await service.exportRows(owner(), SCOPE, query(), 2);

    expect(exported).toHaveLength(7);
    expect(exported.map((row) => row.folio).slice(0, 2)).toEqual([folioOf("G"), folioOf("F")]);
    expect(exported).toEqual(screen.rows);
  });

  it("respeta los filtros: con «Cancelada» solo trae la cancelada", async () => {
    const exported = await service.exportRows(owner(), SCOPE, query({ status: "canceled" }), 2);

    expect(exported.map((row) => row.folio)).toEqual([folioOf("G")]);
  });
});
