import { randomUUID } from "node:crypto";
import type { I18nService } from "nestjs-i18n";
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
import { SystemClock } from "../../infrastructure/clock/system.clock";
import type { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import { SaleHooksRegistry } from "../pos/sale-hooks";
import { ChecksService } from "./checks.service";
import { joinTableSchema, openOrderSchema, orderRoundSchema, splitSchema } from "./dto/orders.dto";
import { FloorMemo } from "./floor-memo";
import { JoinTablesService } from "./join-tables.service";
import { OrderLinesService } from "./order-lines.service";
import { OrdersService } from "./orders.service";
import { RestaurantSaleHook } from "./restaurant-sale.hook";
import { RestaurantSettingsService } from "./settings.service";

/**
 * Integration (Postgres real) — F9-RESTO-16: lo que el gancho hace cuando la
 * venta cobra una cuenta a pagar.
 *
 * Cada prueba hace lo que hace la caja en su transacción: deja la cotización
 * `loaded` y corre el gancho con el MISMO `tx`. Lo que fija:
 *  - la última cuenta pendiente cierra la cuenta abierta y la mesa queda
 *    libre; la penúltima no; con renglones pendientes tampoco;
 *  - una venta de otra sucursal → 409 `restaurant.wrong_warehouse` (la
 *    transacción entera se deshace: la cotización vuelve a `open`);
 *  - las anotaciones: la mesa, con énfasis y sin repetir «Mesa», y
 *    «Cuenta 2 de 3» solo cuando hay más de una cuenta;
 *  - F10-RESTO-CUENTAS: «Unión de: Mesa 7, Patio, Barra 2» con mesas unidas
 *    (la principal primero, luego el orden del salón) y «Cobradas: 2 de 3»
 *    con más de una cuenta viva, en ese orden: Mesa → Unión de → Cuenta →
 *    Cobradas.
 *
 * Que la venta de verdad se deshaga, la reintentada no vuelva a correr y el
 * ticket reimpreso diga la mesa lo fija `restaurant-sale.e2e-spec.ts`.
 */

const TEXTOS: Record<string, Record<string, string>> = {
  es: {
    "restaurant.saleAnnotation.table": "Mesa",
    "restaurant.saleAnnotation.checkOf": "{n} de {m}",
  },
  en: {
    "restaurant.saleAnnotation.table": "Table",
    "restaurant.saleAnnotation.checkOf": "{n} of {m}",
  },
};

const i18n = {
  translate: (key: string, opciones: { lang: string; args?: Record<string, unknown> }) =>
    Object.entries(opciones.args ?? {}).reduce(
      (texto, [nombre, valor]) => texto.replace(`{${nombre}}`, String(valor)),
      TEXTOS[opciones.lang]?.[key] ?? key,
    ),
} as unknown as I18nService;

describe("RestaurantSaleHook: la venta cierra la cuenta (F9-RESTO-16)", () => {
  let prisma: PrismaService;
  let orders: OrdersService;
  let lines: OrderLinesService;
  let checks: ChecksService;
  let joins: JoinTablesService;
  let hook: RestaurantSaleHook;
  let floorMemo: FloorMemo;

  const META = { ip: "127.0.0.1", userAgent: "jest" };

  const abrir = (salon: Salon, tableId: string, guests = 3) =>
    orders.open(salon.duena, TODAS, openOrderSchema.parse({ tableId, guests }));
  const pedir = (salon: Salon, orderId: string, ronda: unknown) =>
    lines.addRound(salon.duena, TODAS, orderId, orderRoundSchema.parse(ronda));
  const dividir = (salon: Salon, orderId: string, division: unknown) =>
    checks.split(salon.duena, TODAS, orderId, splitSchema.parse(division), META);

  /**
   * Lo que hace la caja al cobrar: la cotización pasa a `loaded` y el gancho
   * corre en la MISMA transacción, con la sucursal del turno.
   */
  const cobrar = async (
    salon: Salon,
    quoteId: string,
    warehouseId = salon.centro,
    // Algo que pasa en la misma venta después del gancho, antes del commit.
    duranteLaVenta?: () => Promise<unknown>,
  ) => {
    // Como la caja: lo agendado corre solo si la venta se confirma.
    const despuesDelCommit: Array<() => void> = [];
    const anotaciones = await prisma.withTenantContext(salon.tenantId, async (tx) => {
      await tx.quote.update({
        where: { id: quoteId },
        data: { status: "loaded", loadedAt: new Date() },
      });
      const propias = await hook.afterSale({
        tx,
        tenantId: salon.tenantId,
        userId: salon.duena.userId,
        timeZone: "America/Mexico_City",
        sale: {
          id: randomUUID(),
          folio: "VTA-000001",
          createdAt: new Date(),
          warehouseId,
          quoteId,
        },
        items: [],
        afterCommit: (task) => despuesDelCommit.push(task),
      });
      await duranteLaVenta?.();
      return propias;
    });
    for (const task of despuesDelCommit) {
      task();
    }
    return anotaciones;
  };

  const estadoDe = (salon: Salon, orderId: string) =>
    prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.restaurantOrder.findUniqueOrThrow({
        where: { id: orderId },
        select: { status: true, closedAt: true },
      }),
    );

  let menu: { tacos: Producto; agua: Producto };
  let salon: Salon;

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
    joins = new JoinTablesService(prisma, entitlementsDePruebas(), audit, i18n);
    floorMemo = new FloorMemo(new SystemClock());
    hook = new RestaurantSaleHook(new SaleHooksRegistry(), i18n, audit, floorMemo);
    salon = await negocioConSalon(prisma);
    menu = {
      tacos: await producto(prisma, salon, { name: "Tacos", price: 90, stock: 100 }),
      agua: await producto(prisma, salon, { name: "Agua", price: 30, stock: 100 }),
    };
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it("la penúltima cuenta no cierra; la última cierra la cuenta abierta y libera la mesa", async () => {
    const cuenta = await abrir(salon, salon.mesas[0], 2);
    await pedir(salon, cuenta.id, {
      lines: [
        { productId: menu.tacos.productId, quantity: 1, seat: 1 },
        { productId: menu.agua.productId, quantity: 1, seat: 2 },
      ],
    });
    const [primera, segunda] = (await dividir(salon, cuenta.id, { mode: "by_seat" })).checks;

    const deLaPrimera = await cobrar(salon, primera?.quoteId ?? "");
    expect(deLaPrimera).toEqual([
      {
        sourceModule: "restaurant",
        labelKey: "restaurant.saleAnnotation.table",
        value: "1",
        emphasis: true,
      },
      {
        sourceModule: "restaurant",
        labelKey: "restaurant.saleAnnotation.check",
        value: "1 de 2",
        emphasis: false,
      },
      {
        sourceModule: "restaurant",
        labelKey: "restaurant.saleAnnotation.charged",
        value: "1 de 2",
        emphasis: false,
        printed: false,
      },
    ]);
    expect(await estadoDe(salon, cuenta.id)).toEqual({ status: "open", closedAt: null });

    const deLaSegunda = await cobrar(salon, segunda?.quoteId ?? "");
    expect(deLaSegunda.map((a) => a.value)).toEqual(["1", "2 de 2", "2 de 2"]);
    const cerrada = await estadoDe(salon, cuenta.id);
    expect(cerrada.status).toBe("closed");
    expect(cerrada.closedAt).not.toBeNull();
    // La mesa queda libre: se le puede abrir otra cuenta.
    await expect(abrir(salon, salon.mesas[0])).resolves.toMatchObject({ status: "open" });
  });

  it("con renglones pedidos después de dividir, cobrar la única cuenta no cierra", async () => {
    const cuenta = await abrir(salon, salon.mesas[1]);
    await pedir(salon, cuenta.id, { lines: [{ productId: menu.tacos.productId, quantity: 1 }] });
    const [unica] = (await dividir(salon, cuenta.id, { mode: "single" })).checks;
    await pedir(salon, cuenta.id, { lines: [{ productId: menu.agua.productId, quantity: 1 }] });

    const anotaciones = await cobrar(salon, unica?.quoteId ?? "");

    expect(await estadoDe(salon, cuenta.id)).toEqual({ status: "open", closedAt: null });
    // Una sola cuenta: el ticket no dice «1 de 1».
    expect(anotaciones.map((a) => a.labelKey)).toEqual(["restaurant.saleAnnotation.table"]);
  });

  it("cobrar una cuenta de mesa tira las lecturas guardadas del salón de su negocio, y no las de otro (F10-SEC2-17)", async () => {
    const ventana = await prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.restaurantTable.create({
        data: {
          tenantId: salon.tenantId,
          warehouseId: salon.centro,
          name: "Ventana",
          seats: 4,
          sortOrder: 20,
          createdBy: salon.duena.userId,
        },
        select: { id: true },
      }),
    );
    const cuenta = await abrir(salon, ventana.id);
    await pedir(salon, cuenta.id, { lines: [{ productId: menu.tacos.productId, quantity: 1 }] });
    const [unica] = (await dividir(salon, cuenta.id, { mode: "single" })).checks;
    const otroNegocio = randomUUID();
    await floorMemo.remember(salon.tenantId, "salon", async () => "antes del cobro");
    await floorMemo.remember(otroNegocio, "salon", async () => "del otro negocio");

    await cobrar(salon, unica?.quoteId ?? "");

    await expect(
      floorMemo.remember(salon.tenantId, "salon", async () => "después del cobro"),
    ).resolves.toBe("después del cobro");
    await expect(
      floorMemo.remember(otroNegocio, "salon", async () => "recalculado sin motivo"),
    ).resolves.toBe("del otro negocio");
  });

  it("una lectura del salón que cae mientras se guarda el cobro no se queda con la mesa de antes (F10-SEC2-17)", async () => {
    const rincon = await prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.restaurantTable.create({
        data: {
          tenantId: salon.tenantId,
          warehouseId: salon.centro,
          name: "Rincón",
          seats: 2,
          sortOrder: 21,
          createdBy: salon.duena.userId,
        },
        select: { id: true },
      }),
    );
    const cuenta = await abrir(salon, rincon.id);
    await pedir(salon, cuenta.id, { lines: [{ productId: menu.tacos.productId, quantity: 1 }] });
    const [unica] = (await dividir(salon, cuenta.id, { mode: "single" })).checks;

    // Otro celular pide el salón justo cuando la caja ya corrió el gancho y
    // la venta todavía no se confirma: lee lo de antes del cobro.
    await cobrar(salon, unica?.quoteId ?? "", salon.centro, () =>
      floorMemo.remember(salon.tenantId, "salon", async () => "leído durante el cobro"),
    );

    await expect(
      floorMemo.remember(salon.tenantId, "salon", async () => "después del cobro"),
    ).resolves.toBe("después del cobro");
  });

  it("un cobro que se deshace no tira las lecturas guardadas del salón (F10-SEC2-17)", async () => {
    const jardin = await prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.restaurantTable.create({
        data: {
          tenantId: salon.tenantId,
          warehouseId: salon.centro,
          name: "Jardín",
          seats: 4,
          sortOrder: 22,
          createdBy: salon.duena.userId,
        },
        select: { id: true },
      }),
    );
    const cuenta = await abrir(salon, jardin.id);
    await pedir(salon, cuenta.id, { lines: [{ productId: menu.tacos.productId, quantity: 1 }] });
    const [unica] = (await dividir(salon, cuenta.id, { mode: "single" })).checks;
    await floorMemo.remember(salon.tenantId, "salon-deshecho", async () => "antes del cobro");

    await expect(cobrar(salon, unica?.quoteId ?? "", salon.norte)).rejects.toMatchObject({
      status: 409,
    });

    await expect(
      floorMemo.remember(salon.tenantId, "salon-deshecho", async () => "recalculado sin motivo"),
    ).resolves.toBe("antes del cobro");
  });

  it("una venta de otra sucursal → 409 restaurant.wrong_warehouse y la transacción se deshace", async () => {
    const cuenta = await abrir(salon, salon.mesas[2]);
    await pedir(salon, cuenta.id, { lines: [{ productId: menu.tacos.productId, quantity: 1 }] });
    const [unica] = (await dividir(salon, cuenta.id, { mode: "single" })).checks;

    await expect(cobrar(salon, unica?.quoteId ?? "", salon.norte)).rejects.toMatchObject({
      status: 409,
      response: { message: "restaurant.wrong_warehouse", args: { warehouse: "Centro" } },
    });

    expect(await estadoDe(salon, cuenta.id)).toEqual({ status: "open", closedAt: null });
    const cotizacion = await prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.quote.findUniqueOrThrow({ where: { id: unica?.quoteId ?? "" } }),
    );
    expect(cotizacion.status).toBe("open");
  });

  it("una mesa que no se llama «Mesa N» va con su nombre completo", async () => {
    const barra = await prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.restaurantTable.create({
        data: {
          tenantId: salon.tenantId,
          warehouseId: salon.centro,
          name: "Barra",
          seats: 4,
          createdBy: salon.duena.userId,
        },
        select: { id: true },
      }),
    );
    const cuenta = await abrir(salon, barra.id);
    await pedir(salon, cuenta.id, { lines: [{ productId: menu.agua.productId, quantity: 1 }] });
    const [unica] = (await dividir(salon, cuenta.id, { mode: "single" })).checks;

    const anotaciones = await cobrar(salon, unica?.quoteId ?? "");

    expect(anotaciones).toEqual([expect.objectContaining({ value: "Barra", emphasis: true })]);
  });

  it("con mesas unidas: Mesa → «Unión de» (la principal y luego el orden del salón) → Cuenta → Cobradas de las vivas", async () => {
    const mesa = (name: string, sortOrder: number) =>
      prisma.withTenantContext(salon.tenantId, async (tx) => {
        const creada = await tx.restaurantTable.create({
          data: {
            tenantId: salon.tenantId,
            warehouseId: salon.centro,
            name,
            seats: 4,
            sortOrder,
            createdBy: salon.duena.userId,
          },
          select: { id: true },
        });
        return creada.id;
      });
    const principal = await mesa("Mesa 7", 9);
    // Por nombre, «Barra 2» iría antes que «Patio»; el salón manda.
    const barra = await mesa("Barra 2", 5);
    const patio = await mesa("Patio", 1);
    const cuenta = await abrir(salon, principal, 3);
    for (const tableId of [barra, patio]) {
      await joins.join(salon.duena, TODAS, cuenta.id, joinTableSchema.parse({ tableId }), META);
    }
    await pedir(salon, cuenta.id, {
      lines: [
        { productId: menu.tacos.productId, quantity: 1, seat: 1 },
        { productId: menu.agua.productId, quantity: 1, seat: 2 },
        { productId: menu.tacos.productId, quantity: 2, seat: 3 },
      ],
    });
    const [primera, segunda, tercera] = (await dividir(salon, cuenta.id, { mode: "by_seat" }))
      .checks;

    const deLaPrimera = await cobrar(salon, primera?.quoteId ?? "");
    expect(deLaPrimera).toEqual([
      expect.objectContaining({ labelKey: "restaurant.saleAnnotation.table", value: "7" }),
      {
        sourceModule: "restaurant",
        labelKey: "restaurant.saleAnnotation.joined",
        value: "Mesa 7, Patio, Barra 2",
        emphasis: false,
      },
      expect.objectContaining({ labelKey: "restaurant.saleAnnotation.check", value: "1 de 3" }),
      {
        sourceModule: "restaurant",
        labelKey: "restaurant.saleAnnotation.charged",
        value: "1 de 3",
        emphasis: false,
        printed: false,
      },
    ]);

    // Rehacer la segunda la saca de las vivas: la tercera es la «3 de 3» y
    // van «2 de 2» cobradas.
    await checks.undo(salon.duena, TODAS, cuenta.id, segunda?.id ?? "", META);
    const deLaTercera = await cobrar(salon, tercera?.quoteId ?? "");
    expect(deLaTercera.map((a) => [a.labelKey, a.value])).toEqual([
      ["restaurant.saleAnnotation.table", "7"],
      ["restaurant.saleAnnotation.joined", "Mesa 7, Patio, Barra 2"],
      ["restaurant.saleAnnotation.check", "3 de 3"],
      ["restaurant.saleAnnotation.charged", "2 de 2"],
    ]);
    // Lo de la segunda quedó pendiente: la cuenta sigue abierta.
    expect(await estadoDe(salon, cuenta.id)).toEqual({ status: "open", closedAt: null });
  });
});
