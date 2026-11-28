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
import type { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import { SaleHooksRegistry } from "../pos/sale-hooks";
import { ChecksService } from "./checks.service";
import { openOrderSchema, orderRoundSchema, splitSchema } from "./dto/orders.dto";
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
 *    «Cuenta 2 de 3» solo cuando hay más de una cuenta.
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
  let hook: RestaurantSaleHook;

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
  const cobrar = (salon: Salon, quoteId: string, warehouseId = salon.centro) =>
    prisma.withTenantContext(salon.tenantId, async (tx) => {
      await tx.quote.update({
        where: { id: quoteId },
        data: { status: "loaded", loadedAt: new Date() },
      });
      return hook.afterSale({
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
      });
    });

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
    lines = new OrderLinesService(prisma, quotes, entitlementsDePruebas());
    checks = new ChecksService(
      prisma,
      quotes,
      new RestaurantSettingsService(prisma, audit),
      entitlementsDePruebas(),
      audit,
    );
    hook = new RestaurantSaleHook(new SaleHooksRegistry(), i18n, audit);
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
    ]);
    expect(await estadoDe(salon, cuenta.id)).toEqual({ status: "open", closedAt: null });

    const deLaSegunda = await cobrar(salon, segunda?.quoteId ?? "");
    expect(deLaSegunda.map((a) => a.value)).toEqual(["1", "2 de 2"]);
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
});
