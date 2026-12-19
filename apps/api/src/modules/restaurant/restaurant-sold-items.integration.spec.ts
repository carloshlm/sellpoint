import { randomUUID } from "node:crypto";
import type { RestaurantCheck } from "@sellpoint/shared";
import {
  entitlementsDePruebas,
  negocioConSalon,
  type Producto,
  prismaDePruebas,
  producto,
  quotesDePruebas,
  type Salon,
  TODAS,
} from "../../../test/support/restaurant-scenario";
import type { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import { ChecksService } from "./checks.service";
import {
  listOrdersQuerySchema,
  openOrderSchema,
  orderRoundSchema,
  splitSchema,
} from "./dto/orders.dto";
import { OrderLinesService } from "./order-lines.service";
import { OrdersService } from "./orders.service";
import { RestaurantSettingsService } from "./settings.service";

/**
 * Integration (Postgres real) — F9-RESTO-18: lo vendido por mesa y el
 * historial de cuentas.
 *
 * Lo que fija:
 *  - la vista `restaurant_sold_items` lista lo que la caja cobró de las
 *    cuentas (renglones de venta con origen `restaurant`), con su cuenta, la
 *    cuenta a pagar que cobró esa venta y la mesa; lo de mostrador no entra;
 *  - una venta anulada sale de lo cobrado (y se ve como anulada);
 *  - una mesa renombrada sigue siendo la misma fila;
 *  - la RLS se hereda (`security_invoker`): el negocio A no ve lo de B;
 *  - `GET /restaurant/orders` filtra por fecha, mesa y estado (`all` para el
 *    historial), y cada cuenta trae sus ventas, lo cobrado y lo anulado.
 *
 * Las ventas se escriben directo en la base, con la forma que deja la caja
 * (la venta de verdad la prueba `restaurant-sale.e2e-spec.ts`).
 */
describe("restaurant_sold_items y el historial de cuentas (F9-RESTO-18)", () => {
  let prisma: PrismaService;
  let orders: OrdersService;
  let lines: OrderLinesService;
  let checks: ChecksService;
  const META = { ip: "127.0.0.1", userAgent: "jest" };

  let a: Salon;
  let b: Salon;
  let tacosA: Producto;
  let tacosB: Producto;

  const abrir = (salon: Salon, tableId: string) =>
    orders.open(salon.duena, TODAS, openOrderSchema.parse({ tableId, guests: 2 }));
  const pedir = (salon: Salon, orderId: string, ronda: unknown) =>
    lines.addRound(salon.duena, TODAS, orderId, orderRoundSchema.parse(ronda));
  const dividir = (salon: Salon, orderId: string, division: unknown) =>
    checks.split(salon.duena, TODAS, orderId, splitSchema.parse(division), META);
  const listar = (salon: Salon, query: Record<string, unknown>) =>
    orders.list(salon.duena, TODAS, listOrdersQuerySchema.parse(query));

  /**
   * Lo que deja la caja al cobrar una cuenta a pagar: la cotización `loaded`
   * y una venta con un renglón por cada renglón de la cotización, con su
   * origen. `extra` suma un renglón de mostrador al mismo ticket.
   */
  const venta = (salon: Salon, check: RestaurantCheck, folio: string, extra?: Producto) =>
    prisma.withTenantContext(salon.tenantId, async (tx) => {
      const renglones = await tx.quoteLine.findMany({
        where: { quoteId: check.quoteId },
        orderBy: { lineNo: "asc" },
      });
      await tx.quote.update({
        where: { id: check.quoteId },
        data: { status: "loaded", loadedAt: new Date() },
      });
      const sesion = await tx.cashboxSession.create({
        data: {
          folio: `TUR-${randomUUID().slice(0, 8)}`,
          tenantId: salon.tenantId,
          warehouseId: salon.centro,
          openedBy: salon.duena.userId,
        },
      });
      const total = renglones.reduce((suma, r) => suma + Number(r.lineTotal), 0) + (extra ? 10 : 0);
      const creada = await tx.sale.create({
        data: {
          tenantId: salon.tenantId,
          cashboxSessionId: sesion.id,
          folio,
          warehouseId: salon.centro,
          quoteId: check.quoteId,
          subtotal: total,
          discount: 0,
          total,
          paymentMethod: "cash",
          createdBy: salon.duena.userId,
          items: {
            create: [
              ...renglones.map((r) => ({
                tenantId: salon.tenantId,
                lineNo: r.lineNo,
                kind: r.kind,
                productId: r.productId,
                presentationId: r.presentationId,
                sourceModule: r.sourceModule,
                sourceRef: r.sourceRef,
                quantity: r.quantity,
                unitPrice: r.unitPrice,
                discount: 0,
                lineTotal: r.lineTotal,
              })),
              ...(extra === undefined
                ? []
                : [
                    {
                      tenantId: salon.tenantId,
                      lineNo: renglones.length + 1,
                      kind: "product",
                      productId: extra.productId,
                      quantity: 1,
                      unitPrice: 10,
                      discount: 0,
                      lineTotal: 10,
                    },
                  ]),
            ],
          },
        },
      });
      return creada.id;
    });

  const anular = (salon: Salon, saleId: string) =>
    prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.sale.update({
        where: { id: saleId },
        data: {
          status: "canceled",
          canceledAt: new Date(),
          canceledBy: salon.duena.userId,
          cancelReason: "Se cobró dos veces",
        },
      }),
    );

  interface FilaVendida {
    sale_folio: string;
    sale_status: string;
    order_id: string;
    check_no: number | null;
    table_id: string;
    table_name: string;
    line_total: string;
  }

  const vendido = (tenantId: string) =>
    prisma.withTenantContext(
      tenantId,
      (tx) =>
        tx.$queryRaw<FilaVendida[]>`
          SELECT sale_folio, sale_status::text AS sale_status, order_id, check_no,
                 table_id, table_name, line_total::text AS line_total
            FROM restaurant_sold_items
           ORDER BY sale_folio, line_total`,
    );

  /** Una cuenta con dos personas, dividida por persona, con la primera cuenta cobrada. */
  let cuentaA: string;
  let ventaA: string;

  beforeAll(async () => {
    prisma = await prismaDePruebas();
    const audit = new AuditService();
    const quotes = quotesDePruebas(prisma);
    orders = new OrdersService(prisma, entitlementsDePruebas(), audit);
    lines = new OrderLinesService(prisma, quotes, entitlementsDePruebas(), new AuditService());
    checks = new ChecksService(
      prisma,
      quotes,
      new RestaurantSettingsService(prisma, audit),
      entitlementsDePruebas(),
      audit,
    );
    a = await negocioConSalon(prisma);
    b = await negocioConSalon(prisma);
    tacosA = await producto(prisma, a, { name: "Tacos", price: 90, stock: 100 });
    tacosB = await producto(prisma, b, { name: "Tacos", price: 90, stock: 100 });

    const cuenta = await abrir(a, a.mesas[0]);
    cuentaA = cuenta.id;
    await pedir(a, cuenta.id, {
      lines: [
        { productId: tacosA.productId, quantity: 1, seat: 1 },
        { productId: tacosA.productId, quantity: 2, seat: 2 },
      ],
    });
    const [primera] = (await dividir(a, cuenta.id, { mode: "by_seat" })).checks;
    // Al mismo ticket, la caja sumó algo de mostrador: no es de la mesa.
    ventaA = await venta(a, primera as RestaurantCheck, "VTA-000001", tacosA);

    const deB = await abrir(b, b.mesas[0]);
    await pedir(b, deB.id, { lines: [{ productId: tacosB.productId, quantity: 1 }] });
    const [unicaB] = (await dividir(b, deB.id, { mode: "single" })).checks;
    await venta(b, unicaB as RestaurantCheck, "VTA-000001");
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it("lista lo cobrado de las mesas con su cuenta, su cuenta a pagar y la mesa; lo de mostrador no entra", async () => {
    expect(await vendido(a.tenantId)).toEqual([
      {
        sale_folio: "VTA-000001",
        sale_status: "completed",
        order_id: cuentaA,
        check_no: 1,
        table_id: a.mesas[0],
        table_name: "Mesa 1",
        line_total: "90.00",
      },
    ]);
  });

  it("la RLS se hereda: cada negocio ve solo lo suyo", async () => {
    const deB = await vendido(b.tenantId);
    expect(deB).toHaveLength(1);
    expect(deB[0]?.table_id).toBe(b.mesas[0]);
    expect((await vendido(a.tenantId)).map((f) => f.table_id)).not.toContain(b.mesas[0]);
  });

  it("una mesa renombrada sigue siendo la misma fila, con su nombre de hoy", async () => {
    await prisma.withTenantContext(a.tenantId, (tx) =>
      tx.restaurantTable.update({ where: { id: a.mesas[0] }, data: { name: "Ventana" } }),
    );
    try {
      expect((await vendido(a.tenantId)).map((f) => [f.table_id, f.table_name])).toEqual([
        [a.mesas[0], "Ventana"],
      ]);
    } finally {
      await prisma.withTenantContext(a.tenantId, (tx) =>
        tx.restaurantTable.update({ where: { id: a.mesas[0] }, data: { name: "Mesa 1" } }),
      );
    }
  });

  it("el historial trae las ventas de cada cuenta y lo cobrado; una venta anulada sale de lo cobrado", async () => {
    const antes = (await listar(a, { status: "all" })).items.find((c) => c.id === cuentaA);
    expect(antes).toMatchObject({
      status: "open",
      chargedTotal: "90.00",
      canceledTotal: "0.00",
      sales: [{ id: ventaA, folio: "VTA-000001", status: "completed", amount: "90.00" }],
    });

    await anular(a, ventaA);

    const despues = (await listar(a, { status: "all" })).items.find((c) => c.id === cuentaA);
    expect(despues).toMatchObject({
      chargedTotal: "0.00",
      canceledTotal: "90.00",
      sales: [{ id: ventaA, status: "canceled", amount: "90.00" }],
    });
    expect((await vendido(a.tenantId)).map((f) => f.sale_status)).toEqual(["canceled"]);
  });

  it("filtra por mesa, por estado y por los días en que se abrió la cuenta", async () => {
    const otra = await abrir(a, a.mesas[1]);
    await orders.cancel(a.duena, TODAS, otra.id, { reason: "Se fueron" }, META);

    expect(
      (await listar(a, { status: "all", tableId: a.mesas[1] })).items.map((c) => c.id),
    ).toEqual([otra.id]);
    expect((await listar(a, { status: "canceled" })).items.map((c) => c.id)).toEqual([otra.id]);
    // Sin estado, las abiertas: lo que mira el salón.
    expect((await listar(a, {})).items.map((c) => c.id)).toEqual([cuentaA]);

    // «Hoy» en el calendario del negocio, que es como el API lee los días.
    const { timezone } = await prisma.tenant.findUniqueOrThrow({
      where: { id: a.tenantId },
      select: { timezone: true },
    });
    const hoy = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date());
    const todas = await listar(a, { status: "all", from: hoy, to: hoy });
    expect(todas.items.map((c) => c.id).sort()).toEqual([cuentaA, otra.id].sort());
    expect((await listar(a, { status: "all", to: "2026-01-01" })).items).toEqual([]);
    expect((await listar(a, { status: "all", from: "2040-01-01" })).items).toEqual([]);
    // Una cuenta sin ventas trae su lista vacía y nada cobrado.
    expect((await listar(a, { status: "canceled" })).items[0]).toMatchObject({
      sales: [],
      chargedTotal: "0.00",
      canceledTotal: "0.00",
    });
  });
});
