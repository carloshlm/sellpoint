import { Logger } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  cuentaAPagar,
  entitlementsDePruebas,
  negocioConSalon,
  type Producto,
  prismaDePruebas,
  producto,
  quotesDePruebas,
  type Salon,
  TODAS,
} from "../../../test/support/restaurant-scenario";
import { Prisma, PrismaClient } from "../../generated/prisma/client";
import type { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import { committedLinesSql, openOrdersSql } from "./committed-stock";
import { orderRoundSchema, updateOrderLineSchema } from "./dto/orders.dto";
import { OrderLinesService } from "./order-lines.service";
import { OrdersService } from "./orders.service";

/**
 * Integration (Postgres real) — F9-RESTO-11: no dejar pedir lo que ya no
 * alcanza, contando lo comprometido en las cuentas abiertas.
 *
 * El inventario baja al cobrar; mientras, lo pedido está COMPROMETIDO. Lo que
 * fija:
 *  - 10 kg de pollo y un pollo asado que lleva 0.12 kg: con 80 órdenes en tres
 *    mesas todavía caben tres más, y la 84 rebota con 422 nombrando el POLLO
 *    (el componente, no el platillo: los compuestos se explotan);
 *  - un producto simple también se compromete;
 *  - un renglón anulado o ya cobrado no compromete; uno en una cuenta a pagar
 *    que espera la caja, sí;
 *  - con «Vender sin existencias», la regla de la venta, se pide igual;
 *  - la cuenta marca los renglones que ya no alcanzarían, en el orden en que
 *    se pidieron;
 *  - la consulta solo lee las cuentas ABIERTAS: el historial no la hace
 *    crecer (se mide en su plan de ejecución).
 */
describe("lo comprometido en cuentas abiertas (F9-RESTO-11)", () => {
  let prisma: PrismaService;
  let orders: OrdersService;
  let lines: OrderLinesService;

  interface Cocina {
    salon: Salon;
    pollo: Producto;
    polloAsado: Producto;
    refresco: Producto;
  }

  /** 10 kg de pollo, el pollo asado de 0.12 kg y 5 refrescos, en el Centro. */
  const cocina = async (opciones: { sellWithoutStock?: boolean } = {}): Promise<Cocina> => {
    const salon = await negocioConSalon(prisma, opciones);
    const pollo = await producto(prisma, salon, {
      name: "Pollo",
      price: 180,
      baseUnit: "kg",
      stock: 10,
    });
    const polloAsado = await producto(prisma, salon, {
      name: "Pollo asado",
      price: 95,
      recipe: [{ componentId: pollo.productId, quantity: 0.12 }],
    });
    const refresco = await producto(prisma, salon, { name: "Refresco", price: 30, stock: 5 });
    return { salon, pollo, polloAsado, refresco };
  };

  const abrir = (salon: Salon, tableId: string) =>
    orders.open(salon.duena, TODAS, { tableId, guests: 4 });
  const pedir = (salon: Salon, orderId: string, productId: string, quantity: number) =>
    lines.addRound(
      salon.duena,
      TODAS,
      orderId,
      orderRoundSchema.parse({ lines: [{ productId, quantity }] }),
    );

  beforeAll(async () => {
    prisma = await prismaDePruebas();
    orders = new OrdersService(prisma, entitlementsDePruebas(), new AuditService());
    lines = new OrderLinesService(
      prisma,
      quotesDePruebas(prisma),
      entitlementsDePruebas(),
      new AuditService(),
    );
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it("10 kg de pollo y tres mesas con 80 órdenes de 0.12 kg: hasta la 83 alcanza, la 84 rebota y nombra el pollo", async () => {
    const { salon, pollo, polloAsado } = await cocina();
    const [m1, m2, m3] = salon.mesas;
    const c1 = await abrir(salon, m1);
    const c2 = await abrir(salon, m2);
    const c3 = await abrir(salon, m3);
    await pedir(salon, c1.id, polloAsado.productId, 27);
    await pedir(salon, c2.id, polloAsado.productId, 27);
    await pedir(salon, c3.id, polloAsado.productId, 26);

    // 80 × 0.12 = 9.6 kg comprometidos; 83 × 0.12 = 9.96 todavía caben.
    await pedir(salon, c1.id, polloAsado.productId, 3);
    await expect(pedir(salon, c2.id, polloAsado.productId, 1)).rejects.toMatchObject({
      status: 422,
      response: {
        message: "restaurant.not_enough_stock",
        args: { name: "Pollo" },
        productId: pollo.productId,
      },
    });
    const renglones = await prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.restaurantOrderLine.count({ where: { orderId: c2.id } }),
    );
    expect(renglones).toBe(1);
  });

  it("un producto simple también se compromete: 5 refrescos y el sexto no", async () => {
    const { salon, refresco } = await cocina();
    const c1 = await abrir(salon, salon.mesas[0]);
    const c2 = await abrir(salon, salon.mesas[1]);
    await pedir(salon, c1.id, refresco.productId, 3);
    await pedir(salon, c2.id, refresco.productId, 2);
    await expect(pedir(salon, c2.id, refresco.productId, 1)).rejects.toMatchObject({
      status: 422,
      response: { message: "restaurant.not_enough_stock", args: { name: "Refresco" } },
    });
  });

  it("un renglón anulado no compromete", async () => {
    const { salon, polloAsado } = await cocina();
    const c1 = await abrir(salon, salon.mesas[0]);
    const c2 = await abrir(salon, salon.mesas[1]);
    const detalle = await pedir(salon, c1.id, polloAsado.productId, 83);
    await expect(pedir(salon, c2.id, polloAsado.productId, 1)).rejects.toMatchObject({
      status: 422,
    });

    // Anular por el servicio llega con F9-RESTO-12; aquí basta su huella en la base.
    const renglon = detalle.seats[0]?.lines[0]?.id as string;
    await prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.restaurantOrderLine.update({
        where: { id: renglon },
        data: { voidedAt: new Date(), voidedBy: salon.duena.userId, voidReason: "Se canceló" },
      }),
    );
    await expect(pedir(salon, c2.id, polloAsado.productId, 83)).resolves.toMatchObject({
      id: c2.id,
    });
  });

  it("un renglón ya cobrado no compromete; uno en una cuenta a pagar que espera la caja, sí", async () => {
    const { salon, polloAsado } = await cocina();
    const c1 = await abrir(salon, salon.mesas[0]);
    const c2 = await abrir(salon, salon.mesas[1]);
    const c3 = await abrir(salon, salon.mesas[2]);
    const pendiente = await pedir(salon, c1.id, polloAsado.productId, 40);
    const cobrada = await pedir(salon, c2.id, polloAsado.productId, 43);
    await cuentaAPagar(prisma, salon, c1.id, [pendiente.seats[0]?.lines[0]?.id as string], "open");
    await cuentaAPagar(prisma, salon, c2.id, [cobrada.seats[0]?.lines[0]?.id as string], "loaded");

    // Lo cobrado ya no cuenta (la venta lo descontó); lo pendiente sí: caben 43 más, no 44.
    await pedir(salon, c3.id, polloAsado.productId, 43);
    await expect(pedir(salon, c3.id, polloAsado.productId, 1)).rejects.toMatchObject({
      status: 422,
      response: { message: "restaurant.not_enough_stock" },
    });
  });

  it("con «Vender sin existencias» se pide aunque ya no alcance (la regla de la venta)", async () => {
    const { salon, polloAsado } = await cocina({ sellWithoutStock: true });
    const c1 = await abrir(salon, salon.mesas[0]);
    await pedir(salon, c1.id, polloAsado.productId, 83);
    await expect(pedir(salon, c1.id, polloAsado.productId, 10)).resolves.toMatchObject({
      id: c1.id,
    });
    const detalle = await orders.get(salon.duena, TODAS, c1.id);
    expect(detalle.seats.flatMap((g) => g.lines).map((l) => l.stockShort)).toEqual([false, false]);
  });

  it("la cuenta marca los renglones que ya no alcanzarían, en el orden en que se pidieron", async () => {
    const { salon, pollo, polloAsado } = await cocina();
    const c1 = await abrir(salon, salon.mesas[0]);
    const c2 = await abrir(salon, salon.mesas[1]);
    await pedir(salon, c1.id, polloAsado.productId, 30);
    await pedir(salon, c2.id, polloAsado.productId, 20);
    await pedir(salon, c1.id, polloAsado.productId, 2);
    // Alguien vendió pollo en el mostrador: quedan 4 kg, alcanzan 33 órdenes.
    await prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.stockByWarehouse.update({
        where: { productId_warehouseId: { productId: pollo.productId, warehouseId: salon.centro } },
        data: { quantity: 4 },
      }),
    );

    const mesa1 = await orders.get(salon.duena, TODAS, c1.id);
    const mesa2 = await orders.get(salon.duena, TODAS, c2.id);
    // Las 30 primeras caben (3.6 kg); las 20 de la mesa 2 ya no; las 2 últimas sí (0.24 kg).
    expect(mesa1.seats.flatMap((g) => g.lines).map((l) => [l.lineNo, l.stockShort])).toEqual([
      [1, false],
      [2, false],
    ]);
    expect(mesa2.seats.flatMap((g) => g.lines).map((l) => [l.lineNo, l.stockShort])).toEqual([
      [1, true],
    ]);
  });

  /**
   * Se mide el PLAN de las consultas, no su tiempo: cuántas filas de cuentas
   * y de renglones tocan. Treinta cuentas cerradas o canceladas con sus
   * renglones no deben sumar ni una. Para que el plan sea el de producción y
   * no el de una base de pruebas a medio llenar, antes de medir se apagan los
   * escaneos secuenciales (en una tabla chica Postgres los prefiere aunque
   * haya índice) y se ponen al día las estadísticas (`ANALYZE`): el teardown
   * vacía las tablas y, sin estadísticas, el planificador elegía a veces
   * recorrer todos los renglones.
   *
   * También se apagan los bucles anidados: con ellos, en una base recién
   * creada Postgres recorría los productos primero y volvía a leer los mismos
   * 2 renglones una vez por cada uno de los 3 (6 en vez de 2, 2026-12-13). Sin
   * ellos cada tabla se lee una sola vez y la cuenta no depende del orden en
   * que las una; el historial, si entrara, se seguiría contando.
   */
  it("la consulta solo lee cuentas abiertas: el historial no la hace crecer", async () => {
    const { salon, refresco } = await cocina();
    const abierta = await abrir(salon, salon.mesas[0]);
    await pedir(salon, abierta.id, refresco.productId, 1);
    await pedir(salon, abierta.id, refresco.productId, 1);
    const antes = await filasLeidas(prisma, salon);

    await prisma.withTenantContext(salon.tenantId, async (tx) => {
      for (let i = 0; i < 30; i++) {
        const vieja = await tx.restaurantOrder.create({
          data: {
            tenantId: salon.tenantId,
            folio: `CTA-H${String(i).padStart(5, "0")}`,
            warehouseId: salon.centro,
            tableId: salon.mesas[1],
            guests: 2,
            openedBy: salon.duena.userId,
            ...(i % 2 === 0
              ? { status: "closed", closedAt: new Date() }
              : {
                  status: "canceled",
                  canceledAt: new Date(),
                  canceledBy: salon.duena.userId,
                  cancelReason: "Se fueron",
                }),
          },
        });
        await tx.restaurantOrderLine.createMany({
          data: [1, 2, 3].map((lineNo) => ({
            tenantId: salon.tenantId,
            orderId: vieja.id,
            lineNo,
            kind: "product",
            productId: refresco.productId,
            presentationId: refresco.presentationId,
            quantity: 1,
            description: "Refresco — Pieza",
            unitPrice: 30,
            createdBy: salon.duena.userId,
          })),
        });
      }
    });
    const despues = await filasLeidas(prisma, salon);

    expect(antes).toEqual({ cuentas: 1, renglones: 2 });
    expect(despues).toEqual(antes);
  });

  /**
   * R2 (2026-11-28) — un compuesto que se quedó sin receta en una cuenta
   * abierta (se la quitaron después de pedirlo) no puede frenar las rondas de
   * toda la sucursal. El 409 `inventory.composite_without_composition` es solo
   * de la ronda que PIDE ese compuesto, como en la venta; para las demás, lo
   * comprometido lo omite y lo avisa en el log.
   */
  it("un compuesto sin receta en una cuenta abierta solo frena la ronda que lo pide; lo comprometido lo omite con aviso", async () => {
    const { salon, polloAsado, refresco } = await cocina();
    const primera = await abrir(salon, salon.mesas[0]);
    await pedir(salon, primera.id, polloAsado.productId, 2);
    // Le quitan la receta con la cuenta abierta.
    await prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.productComposition.deleteMany({ where: { parentProductId: polloAsado.productId } }),
    );
    const aviso = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

    try {
      const segunda = await abrir(salon, salon.mesas[1]);
      const detalle = await pedir(salon, segunda.id, refresco.productId, 1);
      expect(detalle.seats.flatMap((g) => g.lines.map((l) => l.description))).toEqual([
        "Refresco — Pieza",
      ]);
      expect(aviso).toHaveBeenCalledWith(expect.stringContaining(polloAsado.productId));
      // La cuenta con el compuesto se sigue leyendo.
      await expect(orders.get(salon.duena, TODAS, primera.id)).resolves.toMatchObject({
        id: primera.id,
      });

      // La ronda que SÍ pide el compuesto sin receta rebota: sin receta no
      // hay existencias vendibles, y la caja lo rechaza antes de lo comprometido.
      await expect(pedir(salon, segunda.id, polloAsado.productId, 1)).rejects.toMatchObject({
        status: 422,
        response: { message: "pos.product_not_available" },
      });
      // Subirle la cantidad al renglón roto es pedir ESE compuesto: su 409.
      const roto = (await orders.get(salon.duena, TODAS, primera.id)).seats[0]?.lines[0]?.id;
      await expect(
        lines.update(
          salon.duena,
          TODAS,
          primera.id,
          roto as string,
          updateOrderLineSchema.parse({ quantity: 3 }),
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: { message: "inventory.composite_without_composition" },
      });
    } finally {
      aviso.mockRestore();
    }
  });
});

interface NodoDelPlan {
  "Relation Name"?: string;
  "Actual Rows"?: number;
  "Actual Loops"?: number;
  "Rows Removed by Filter"?: number;
  "Rows Removed by Index Recheck"?: number;
  Plans?: NodoDelPlan[];
}

/** Cuántas filas de cuentas y de renglones tocan las consultas de lo comprometido. */
async function filasLeidas(
  prisma: PrismaService,
  salon: Salon,
): Promise<{ cuentas: number; renglones: number }> {
  await estadisticasAlDia();
  return prisma.withTenantContext(salon.tenantId, async (tx) => {
    await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
    await tx.$executeRaw`SET LOCAL enable_nestloop = off`;
    const tocadas = async (consulta: Prisma.Sql, tabla: string): Promise<number> => {
      const [fila] = await tx.$queryRaw<{ "QUERY PLAN": unknown }[]>(
        Prisma.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${consulta}`,
      );
      const crudo = fila?.["QUERY PLAN"];
      const plan = (typeof crudo === "string" ? JSON.parse(crudo) : crudo) as {
        Plan: NodoDelPlan;
      }[];
      let suma = 0;
      const recorrer = (nodo: NodoDelPlan): void => {
        if (nodo["Relation Name"] === tabla) {
          suma +=
            ((nodo["Actual Rows"] ?? 0) +
              (nodo["Rows Removed by Filter"] ?? 0) +
              (nodo["Rows Removed by Index Recheck"] ?? 0)) *
            (nodo["Actual Loops"] ?? 1);
        }
        for (const hijo of nodo.Plans ?? []) recorrer(hijo);
      };
      recorrer((plan[0] as { Plan: NodoDelPlan }).Plan);
      return suma;
    };

    const deAbiertas = openOrdersSql(salon.tenantId, salon.centro);
    const abiertas = await tx.$queryRaw<{ id: string }[]>(deAbiertas);
    return {
      cuentas: await tocadas(deAbiertas, "restaurant_orders"),
      renglones: await tocadas(
        committedLinesSql(abiertas.map((a) => a.id)),
        "restaurant_order_lines",
      ),
    };
  });
}

/** `ANALYZE` de las dos tablas, con la conexión de administración (la de la app no es dueña). */
async function estadisticasAlDia(): Promise<void> {
  const url = process.env.DATABASE_URL_ADMIN ?? process.env.DATABASE_URL;
  const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    await admin.$executeRaw`ANALYZE restaurant_orders, restaurant_order_lines`;
  } finally {
    await admin.$disconnect();
  }
}
