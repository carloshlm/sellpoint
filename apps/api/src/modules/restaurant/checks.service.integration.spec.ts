import { randomUUID } from "node:crypto";
import {
  entitlementsDePruebas,
  impuestoPorOmision,
  negocioConSalon,
  type Producto,
  prismaDePruebas,
  producto,
  quotesDePruebas,
  type Salon,
  servicio,
  TODAS,
} from "../../../test/support/restaurant-scenario";
import type { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import { ChecksService } from "./checks.service";
import { openOrderSchema, orderRoundSchema, splitSchema } from "./dto/orders.dto";
import { OrderLinesService } from "./order-lines.service";
import { OrdersService } from "./orders.service";
import { RestaurantSettingsService } from "./settings.service";

/**
 * Integration (Postgres real) — F9-RESTO-14: pedir la cuenta.
 *
 * Lo que fija:
 *  - `single` emite UNA cotización `COT-` con todo lo pendiente, cuyo total es
 *    la suma; `by_seat` una por persona, con lo compartido en la que se
 *    indicó; `custom` las que se armaron, con su etiqueta;
 *  - cada cotización lleva el origen del módulo (`restaurant`, la cuenta a
 *    pagar) y cada renglón el suyo (el renglón de la cuenta abierta), y el
 *    canal de mesa de la configuración; los renglones quedan con su cuenta;
 *  - lo compartido sin destino, o un renglón que la división deja fuera →
 *    422 `restaurant.unassigned_lines`; sin pendientes → 422;
 *  - un producto que se agotó → el 422 de la caja, y NO se crea ninguna
 *    cotización ni se gasta folio;
 *  - lo que puede fallar va ANTES de tomar el candado de la serie `quote`;
 *  - F9-RESTO-15: rehacer una cuenta a pagar pendiente cancela su cotización
 *    y devuelve sus renglones a pendientes; una cobrada no se toca (409), ni
 *    cuando se pide más y se vuelve a dividir.
 */
describe("ChecksService: pedir la cuenta (F9-RESTO-14)", () => {
  let prisma: PrismaService;
  let orders: OrdersService;
  let lines: OrderLinesService;
  let checks: ChecksService;
  let settings: RestaurantSettingsService;

  const META = { ip: "127.0.0.1", userAgent: "jest" };

  interface Menu {
    tacos: Producto;
    agua: Producto;
    descorche: string;
  }

  const menuDe = async (salon: Salon): Promise<Menu> => ({
    tacos: await producto(prisma, salon, { name: "Tacos", price: 89.5, stock: 100 }),
    agua: await producto(prisma, salon, { name: "Agua", price: 35, stock: 100 }),
    descorche: await servicio(prisma, salon, { name: "Descorche", price: 150 }),
  });

  const abrir = (salon: Salon, tableId: string, guests = 4) =>
    orders.open(salon.duena, TODAS, openOrderSchema.parse({ tableId, guests }));
  const pedir = (salon: Salon, orderId: string, ronda: unknown) =>
    lines.addRound(salon.duena, TODAS, orderId, orderRoundSchema.parse(ronda));
  const dividir = (salon: Salon, orderId: string, division: unknown) =>
    checks.split(salon.duena, TODAS, orderId, splitSchema.parse(division), META);
  const rehacer = (salon: Salon, orderId: string, checkId: string) =>
    checks.undo(salon.duena, TODAS, orderId, checkId, META);

  /** Lo que hace la caja al cobrar una cotización: la deja `loaded` (la venta es de F9-RESTO-16). */
  const cobrada = (salon: Salon, quoteId: string) =>
    prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.quote.update({ where: { id: quoteId }, data: { status: "loaded", loadedAt: new Date() } }),
    );

  /** Un canal «En mesa» del negocio, puesto como canal de mesa de la configuración. */
  const canalDeMesa = async (salon: Salon): Promise<string> => {
    const canal = await prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.saleChannel.create({
        data: { tenantId: salon.tenantId, name: "En mesa", kind: "dine_in" },
        select: { id: true },
      }),
    );
    await settings.update(salon.duena, { dineInChannelId: canal.id }, META);
    return canal.id;
  };

  const cotizacionesDe = (salon: Salon) =>
    prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.quote.findMany({
        where: { tenantId: salon.tenantId },
        orderBy: { folio: "asc" },
        include: { lines: { orderBy: { lineNo: "asc" } } },
      }),
    );

  const cuentasAPagarDe = (salon: Salon, orderId: string) =>
    prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.restaurantCheck.findMany({ where: { orderId }, orderBy: { checkNo: "asc" } }),
    );

  const renglonesDe = (salon: Salon, orderId: string) =>
    prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.restaurantOrderLine.findMany({
        where: { orderId },
        orderBy: { lineNo: "asc" },
        select: { id: true, lineNo: true, seat: true, checkId: true },
      }),
    );

  /** El error que lanzó una promesa, para revisar su estado y su cuerpo. */
  const rechazo = async (promesa: Promise<unknown>) => {
    try {
      await promesa;
    } catch (error) {
      return error as { status: number; response: Record<string, unknown> };
    }
    throw new Error("se esperaba un rechazo");
  };

  beforeAll(async () => {
    prisma = await prismaDePruebas();
    const audit = new AuditService();
    const quotes = quotesDePruebas(prisma);
    settings = new RestaurantSettingsService(prisma, audit);
    orders = new OrdersService(prisma, entitlementsDePruebas(), audit);
    lines = new OrderLinesService(prisma, quotes, entitlementsDePruebas(), new AuditService());
    checks = new ChecksService(prisma, quotes, settings, entitlementsDePruebas(), audit);
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it("single: UNA cotización del módulo con todo lo pendiente, el total es la suma y lleva el canal de mesa", async () => {
    const salon = await negocioConSalon(prisma);
    const menu = await menuDe(salon);
    const canal = await canalDeMesa(salon);
    const cuenta = await abrir(salon, salon.mesas[0]);
    await pedir(salon, cuenta.id, {
      lines: [
        { productId: menu.tacos.productId, quantity: 2, seat: 1 },
        { productId: menu.agua.productId, quantity: 1, seat: 2 },
        { serviceId: menu.descorche, quantity: 1 },
      ],
    });

    const detalle = await dividir(salon, cuenta.id, { mode: "single" });

    expect(detalle.checks).toEqual([
      expect.objectContaining({
        checkNo: 1,
        label: null,
        folio: "COT-000001",
        status: "pending",
        total: "364.00",
        saleId: null,
      }),
    ]);
    const [check] = await cuentasAPagarDe(salon, cuenta.id);
    const [cotizacion] = await cotizacionesDe(salon);
    expect(cotizacion).toMatchObject({
      folio: "COT-000001",
      status: "open",
      warehouseId: salon.centro,
      sourceModule: "restaurant",
      sourceRef: check?.id,
      channelId: canal,
    });
    expect(cotizacion?.total.toFixed(2)).toBe("364.00");
    expect(check?.quoteId).toBe(cotizacion?.id);

    const renglones = await renglonesDe(salon, cuenta.id);
    expect(cotizacion?.lines.map((l) => [l.kind, l.sourceModule, l.sourceRef])).toEqual(
      renglones.map((r, i) => [i === 2 ? "service" : "product", "restaurant", r.id]),
    );
    expect(cotizacion?.lines.map((l) => [l.quantity.toString(), l.lineTotal.toFixed(2)])).toEqual([
      ["2", "179.00"],
      ["1", "35.00"],
      ["1", "150.00"],
    ]);
    // Los renglones quedan con su cuenta a pagar y ya esperan la caja.
    expect(renglones.map((r) => r.checkId)).toEqual([check?.id, check?.id, check?.id]);
    expect(detalle.seats.flatMap((g) => g.lines.map((l) => l.state))).toEqual([
      "billing",
      "billing",
      "billing",
    ]);
  });

  it("by_seat: una cuenta por persona y lo compartido en la que se indicó", async () => {
    const salon = await negocioConSalon(prisma);
    const menu = await menuDe(salon);
    const cuenta = await abrir(salon, salon.mesas[0], 3);
    await pedir(salon, cuenta.id, {
      lines: [
        { productId: menu.tacos.productId, quantity: 1, seat: 1 },
        { productId: menu.agua.productId, quantity: 1, seat: 2 },
        { productId: menu.tacos.productId, quantity: 2, seat: 3 },
        { serviceId: menu.descorche, quantity: 1, seat: null },
      ],
    });

    const detalle = await dividir(salon, cuenta.id, { mode: "by_seat", sharedToSeat: 2 });

    expect(detalle.checks.map((c) => [c.checkNo, c.folio, c.total])).toEqual([
      [1, "COT-000001", "89.50"],
      [2, "COT-000002", "185.00"],
      [3, "COT-000003", "179.00"],
    ]);
    const renglones = await renglonesDe(salon, cuenta.id);
    const porCuenta = new Map(detalle.checks.map((c) => [c.id, c.checkNo]));
    expect(renglones.map((r) => [r.seat, porCuenta.get(r.checkId ?? "")])).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
      // Lo compartido fue a la persona 2.
      [null, 2],
    ]);
    expect((await cotizacionesDe(salon)).map((q) => q.lines.length)).toEqual([1, 2, 1]);
    // Sin canal de mesa configurado, la cotización no lleva canal.
    expect((await cotizacionesDe(salon)).map((q) => q.channelId)).toEqual([null, null, null]);
  });

  /**
   * F9-RESTO-38 — la cuenta a pagar se cobra TAL CUAL: lo que falte o sobre se
   * corrige en la cuenta de la mesa, donde queda anotado a qué persona va. La
   * caja obedece la marca sin saber que la cotización es del restaurante.
   */
  it("cada cuenta a pagar sale con la marca «se cobra tal cual» en su cotización", async () => {
    const salon = await negocioConSalon(prisma);
    const menu = await menuDe(salon);
    const cuenta = await abrir(salon, salon.mesas[0], 2);
    await pedir(salon, cuenta.id, {
      lines: [
        { productId: menu.tacos.productId, quantity: 1, seat: 1 },
        { productId: menu.agua.productId, quantity: 2, seat: 2 },
      ],
    });

    await dividir(salon, cuenta.id, { mode: "by_seat" });

    expect((await cotizacionesDe(salon)).map((q) => [q.folio, q.chargeAsIs])).toEqual([
      ["COT-000001", true],
      ["COT-000002", true],
    ]);
  });

  it("by_seat con algo compartido y sin a quién cobrárselo → 422 restaurant.unassigned_lines y ninguna cotización", async () => {
    const salon = await negocioConSalon(prisma);
    const menu = await menuDe(salon);
    const cuenta = await abrir(salon, salon.mesas[0], 2);
    await pedir(salon, cuenta.id, {
      lines: [
        { productId: menu.tacos.productId, quantity: 1, seat: 1 },
        { serviceId: menu.descorche, quantity: 1 },
      ],
    });
    const compartido = (await renglonesDe(salon, cuenta.id))[1]?.id;

    const error = await rechazo(dividir(salon, cuenta.id, { mode: "by_seat" }));

    expect(error.status).toBe(422);
    expect(error.response).toMatchObject({
      message: "restaurant.unassigned_lines",
      lineIds: [compartido],
    });
    expect(await cotizacionesDe(salon)).toEqual([]);
    // Lo compartido tampoco va a una persona que no está en la mesa.
    await expect(
      dividir(salon, cuenta.id, { mode: "by_seat", sharedToSeat: 3 }),
    ).rejects.toMatchObject({ status: 422, response: { message: "restaurant.seat_out_of_range" } });
  });

  it("custom: las cuentas armadas a mano con su etiqueta; dejar un renglón fuera → 422", async () => {
    const salon = await negocioConSalon(prisma);
    const menu = await menuDe(salon);
    const cuenta = await abrir(salon, salon.mesas[0]);
    await pedir(salon, cuenta.id, {
      lines: [
        { productId: menu.tacos.productId, quantity: 1 },
        { productId: menu.agua.productId, quantity: 1 },
        { serviceId: menu.descorche, quantity: 1 },
      ],
    });
    const [r1, r2, r3] = (await renglonesDe(salon, cuenta.id)).map((r) => r.id);

    const fuera = await rechazo(
      dividir(salon, cuenta.id, {
        mode: "custom",
        checks: [{ lineIds: [r1] }, { lineIds: [r2] }],
      }),
    );
    expect(fuera.status).toBe(422);
    expect(fuera.response).toMatchObject({ message: "restaurant.unassigned_lines", lineIds: [r3] });
    expect(await cotizacionesDe(salon)).toEqual([]);

    const detalle = await dividir(salon, cuenta.id, {
      mode: "custom",
      checks: [{ label: "Ana", lineIds: [r3, r1] }, { lineIds: [r2] }],
    });
    expect(detalle.checks.map((c) => [c.checkNo, c.label, c.total])).toEqual([
      [1, "Ana", "239.50"],
      [2, null, "35.00"],
    ]);
  });

  it("un producto que se agotó → el 422 de la caja con su renglón, ninguna cotización y ningún folio gastado", async () => {
    const salon = await negocioConSalon(prisma);
    const menu = await menuDe(salon);
    const cuenta = await abrir(salon, salon.mesas[0]);
    await pedir(salon, cuenta.id, {
      lines: [
        { productId: menu.tacos.productId, quantity: 1, seat: 1 },
        { productId: menu.agua.productId, quantity: 1, seat: 2 },
      ],
    });
    const agua = (await renglonesDe(salon, cuenta.id))[1]?.id;
    await prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.stockByWarehouse.updateMany({
        where: { productId: menu.agua.productId, warehouseId: salon.centro },
        data: { quantity: 0 },
      }),
    );

    const error = await rechazo(dividir(salon, cuenta.id, { mode: "by_seat" }));

    expect(error.status).toBe(422);
    expect(error.response).toMatchObject({ message: "pos.product_not_available", lineId: agua });
    expect(await cotizacionesDe(salon)).toEqual([]);
    expect(await cuentasAPagarDe(salon, cuenta.id)).toEqual([]);
    expect((await renglonesDe(salon, cuenta.id)).map((r) => r.checkId)).toEqual([null, null]);

    // Repuesta el agua, la división toma el PRIMER folio: el rechazo no gastó ninguno.
    await prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.stockByWarehouse.updateMany({
        where: { productId: menu.agua.productId, warehouseId: salon.centro },
        data: { quantity: 10 },
      }),
    );
    const detalle = await dividir(salon, cuenta.id, { mode: "by_seat" });
    expect(detalle.checks.map((c) => c.folio)).toEqual(["COT-000001", "COT-000002"]);
  });

  it("una cuenta de más de 500 renglones → 422 restaurant.check_too_many_lines; en dos cuentas, sí", async () => {
    // La caja cobra cada cuenta como una venta, y la venta acepta hasta 500
    // renglones (F10-SEC2, 2026-12-19). Una ronda lleva 50 como mucho, así que
    // la mesa larga se arma copiando un renglón pedido.
    const salon = await negocioConSalon(prisma);
    const agua = await producto(prisma, salon, { name: "Agua", price: 35, stock: 1000 });
    const cuenta = await abrir(salon, salon.mesas[0]);
    await pedir(salon, cuenta.id, { lines: [{ productId: agua.productId, quantity: 1 }] });
    await prisma.withTenantContext(salon.tenantId, async (tx) => {
      const modelo = await tx.restaurantOrderLine.findFirstOrThrow({
        where: { orderId: cuenta.id },
      });
      await tx.restaurantOrderLine.createMany({
        data: Array.from({ length: 500 }, (_, k) => ({
          ...modelo,
          id: randomUUID(),
          lineNo: modelo.lineNo + k + 1,
        })),
      });
    });

    const error = await rechazo(dividir(salon, cuenta.id, { mode: "single" }));
    expect(error.status).toBe(422);
    expect(error.response).toMatchObject({
      message: "restaurant.check_too_many_lines",
      args: { max: 500 },
    });
    expect(await cotizacionesDe(salon)).toHaveLength(0);

    // Repartida en dos cuentas de 251 y 250, se cobra.
    const ids = (await renglonesDe(salon, cuenta.id)).map((r) => r.id);
    expect(ids).toHaveLength(501);
    await dividir(salon, cuenta.id, {
      mode: "custom",
      checks: [{ lineIds: ids.slice(0, 251) }, { lineIds: ids.slice(251) }],
    });
    const creadas = await cotizacionesDe(salon);
    expect(creadas.map((c) => c.lines.length)).toEqual([251, 250]);
  });

  it("sin renglones pendientes → 422 restaurant.no_pending_lines", async () => {
    const salon = await negocioConSalon(prisma);
    const menu = await menuDe(salon);
    const cuenta = await abrir(salon, salon.mesas[0]);

    await expect(dividir(salon, cuenta.id, { mode: "single" })).rejects.toMatchObject({
      status: 422,
      response: { message: "restaurant.no_pending_lines" },
    });

    // Lo que ya va en una cuenta a pagar tampoco está pendiente.
    await pedir(salon, cuenta.id, { lines: [{ productId: menu.tacos.productId, quantity: 1 }] });
    await dividir(salon, cuenta.id, { mode: "single" });
    await expect(dividir(salon, cuenta.id, { mode: "single" })).rejects.toMatchObject({
      status: 422,
      response: { message: "restaurant.no_pending_lines" },
    });
  });

  it("lo pedido después de dividir entra en la siguiente división, con el número siguiente", async () => {
    const salon = await negocioConSalon(prisma);
    const menu = await menuDe(salon);
    const cuenta = await abrir(salon, salon.mesas[0]);
    await pedir(salon, cuenta.id, { lines: [{ productId: menu.tacos.productId, quantity: 1 }] });
    await dividir(salon, cuenta.id, { mode: "single" });
    await pedir(salon, cuenta.id, { lines: [{ productId: menu.agua.productId, quantity: 2 }] });

    const detalle = await dividir(salon, cuenta.id, { mode: "single" });

    expect(detalle.checks.map((c) => [c.checkNo, c.folio, c.total])).toEqual([
      [1, "COT-000001", "89.50"],
      [2, "COT-000002", "70.00"],
    ]);
  });

  /**
   * El candado de la serie `quote` dura hasta el COMMIT y todas las
   * cotizaciones del negocio esperan en él. Una transacción aparte lo toma y
   * lo sostiene: la división que rebota al resolver sus renglones tiene que
   * contestar su 422 SIN esperarlo, porque resuelve antes de pedir folio.
   * Si pidiera el folio primero, se quedaría formada detrás del candado.
   */
  it("una división que rebota al resolver no espera el candado de la serie de cotizaciones", async () => {
    const salon = await negocioConSalon(prisma);
    const menu = await menuDe(salon);
    // Una primera división crea la fila de la serie `quote`.
    const primera = await abrir(salon, salon.mesas[0]);
    await pedir(salon, primera.id, { lines: [{ productId: menu.tacos.productId, quantity: 1 }] });
    await dividir(salon, primera.id, { mode: "single" });

    const cuenta = await abrir(salon, salon.mesas[1]);
    await pedir(salon, cuenta.id, { lines: [{ productId: menu.agua.productId, quantity: 1 }] });
    await prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.stockByWarehouse.updateMany({
        where: { productId: menu.agua.productId, warehouseId: salon.centro },
        data: { quantity: 0 },
      }),
    );

    let soltar: () => void = () => undefined;
    const sostenido = new Promise<void>((resolve) => {
      soltar = resolve;
    });
    let tomado: () => void = () => undefined;
    const yaLoTiene = new Promise<void>((resolve) => {
      tomado = resolve;
    });
    const candado = prisma
      .withTenantContext(salon.tenantId, async (tx) => {
        await tx.$queryRaw`
          SELECT 1 FROM tenant_sequences
           WHERE tenant_id = ${salon.tenantId}::uuid AND key = 'quote'
             FOR UPDATE`;
        tomado();
        await sostenido;
      })
      .catch(() => undefined);
    await yaLoTiene;

    try {
      const resultado = await Promise.race([
        dividir(salon, cuenta.id, { mode: "single" }).then(
          () => "dividió",
          (error: { response?: { message?: string } }) => error.response?.message,
        ),
        new Promise((resolve) => setTimeout(() => resolve("esperó el candado"), 3000)),
      ]);
      expect(resultado).toBe("pos.product_not_available");
    } finally {
      soltar();
      await candado;
    }
  });

  describe("lo cobrado de cada renglón", () => {
    const cerrada = (salon: Salon, orderId: string) =>
      prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.restaurantOrder.update({
          where: { id: orderId },
          data: { status: "closed", closedAt: new Date() },
        }),
      );

    it("una cuenta cerrada de dos personas: cada renglón cobrado trae lo que se cobró de él, el de su cotización", async () => {
      const salon = await negocioConSalon(prisma);
      const menu = await menuDe(salon);
      const cuenta = await abrir(salon, salon.mesas[0], 2);
      await pedir(salon, cuenta.id, {
        lines: [
          { productId: menu.tacos.productId, quantity: 2, seat: 1 },
          { productId: menu.agua.productId, quantity: 1, seat: 2 },
          { serviceId: menu.descorche, quantity: 1, seat: 2 },
        ],
      });
      const antes = await orders.get(salon.duena, TODAS, cuenta.id);
      // Mientras no se cobra, no hay nada cobrado.
      expect(antes.seats.flatMap((s) => s.lines.map((l) => l.chargedTotal))).toEqual([
        null,
        null,
        null,
      ]);

      const dividida = await dividir(salon, cuenta.id, { mode: "by_seat" });
      for (const c of dividida.checks) await cobrada(salon, c.quoteId);
      await cerrada(salon, cuenta.id);

      const despues = await orders.get(salon.duena, TODAS, cuenta.id);
      expect(despues.status).toBe("closed");
      expect(
        despues.seats.map((s) => [
          s.seat,
          s.lines.map((l) => [l.description, l.state, l.estimatedTotal, l.chargedTotal]),
        ]),
      ).toEqual([
        [1, [["Tacos — Pieza", "charged", null, "179.00"]]],
        [
          2,
          [
            ["Agua — Pieza", "charged", null, "35.00"],
            ["Descorche", "charged", null, "150.00"],
          ],
        ],
      ]);
      // Es el renglón de la cotización, no un cálculo nuevo.
      const cotizadas = (await cotizacionesDe(salon)).flatMap((q) => q.lines);
      for (const l of despues.seats.flatMap((s) => s.lines)) {
        expect(l.chargedTotal).toBe(
          cotizadas.find((q) => q.sourceRef === l.id)?.lineTotal.toFixed(2),
        );
      }
    });

    it("con el impuesto aparte (Canadá), lo cobrado lleva el impuesto, como el estimado; lo pendiente o por cobrar no trae nada cobrado", async () => {
      const salon = await negocioConSalon(prisma, { country: "CA", taxMode: "excluded" });
      await impuestoPorOmision(prisma, salon, [{ code: "GST", name: "GST", rate: "5" }]);
      const menu = await menuDe(salon);
      const cuenta = await abrir(salon, salon.mesas[0], 2);
      await pedir(salon, cuenta.id, {
        lines: [
          { productId: menu.agua.productId, quantity: 2, seat: 1 },
          { productId: menu.agua.productId, quantity: 1, seat: 2 },
        ],
      });
      const estimados = (await orders.get(salon.duena, TODAS, cuenta.id)).seats.map(
        (s) => s.lines[0]?.estimatedTotal,
      );
      expect(estimados).toEqual(["73.50", "36.75"]);

      const dividida = await dividir(salon, cuenta.id, { mode: "by_seat" });
      const primera = dividida.checks.find((c) => c.checkNo === 1);
      await cobrada(salon, primera?.quoteId ?? "");

      const leida = await orders.get(salon.duena, TODAS, cuenta.id);
      expect(leida.seats.map((s) => [s.seat, s.lines[0]?.state, s.lines[0]?.chargedTotal])).toEqual(
        [
          [1, "charged", "73.50"],
          [2, "billing", null],
        ],
      );
    });
  });

  describe("rehacer la división (F9-RESTO-15)", () => {
    it("rehacer una cuenta pendiente cancela su cotización y libera sus renglones", async () => {
      const salon = await negocioConSalon(prisma);
      const menu = await menuDe(salon);
      const cuenta = await abrir(salon, salon.mesas[0]);
      await pedir(salon, cuenta.id, {
        lines: [
          { productId: menu.tacos.productId, quantity: 1, seat: 1 },
          { productId: menu.agua.productId, quantity: 1, seat: 2 },
        ],
      });
      const dividida = await dividir(salon, cuenta.id, { mode: "by_seat" });
      const segunda = dividida.checks[1];

      const detalle = await rehacer(salon, cuenta.id, segunda?.id ?? "");

      expect(detalle.checks.map((c) => [c.checkNo, c.status])).toEqual([
        [1, "pending"],
        [2, "canceled"],
      ]);
      expect(detalle.seats.map((g) => [g.seat, g.lines.map((l) => l.state)])).toEqual([
        [1, ["billing"]],
        [2, ["pending"]],
      ]);
      const [, cotizacion] = await cotizacionesDe(salon);
      expect(cotizacion).toMatchObject({ status: "canceled", canceledBy: salon.duena.userId });
      expect(cotizacion?.canceledAt).not.toBeNull();
      expect((await cuentasAPagarDe(salon, cuenta.id))[1]?.canceledAt).not.toBeNull();

      // La siguiente división vuelve a ser la «Cuenta 2», con un folio nuevo.
      const otraVez = await dividir(salon, cuenta.id, { mode: "single" });
      expect(
        otraVez.checks.filter((c) => c.status === "pending").map((c) => [c.checkNo, c.folio]),
      ).toEqual([
        [1, "COT-000001"],
        [2, "COT-000003"],
      ]);
    });

    it("rehacer una cuenta cobrada → 409 restaurant.check_already_charged y sus renglones siguen cobrados", async () => {
      const salon = await negocioConSalon(prisma);
      const menu = await menuDe(salon);
      const cuenta = await abrir(salon, salon.mesas[0]);
      await pedir(salon, cuenta.id, { lines: [{ productId: menu.tacos.productId, quantity: 1 }] });
      const [check] = (await dividir(salon, cuenta.id, { mode: "single" })).checks;
      await cobrada(salon, check?.quoteId ?? "");

      await expect(rehacer(salon, cuenta.id, check?.id ?? "")).rejects.toMatchObject({
        status: 409,
        response: { message: "restaurant.check_already_charged" },
      });

      const detalle = await orders.get(salon.duena, TODAS, cuenta.id);
      expect(detalle.checks.map((c) => c.status)).toEqual(["charged"]);
      expect(detalle.seats.flatMap((g) => g.lines.map((l) => l.state))).toEqual(["charged"]);
      expect((await cuentasAPagarDe(salon, cuenta.id))[0]?.canceledAt).toBeNull();
      expect((await cotizacionesDe(salon))[0]?.status).toBe("loaded");
    });

    it("rehacer una cuenta cuyo cobro ya se anuló (cancelada, cotización cargada) no hace nada: ni 409 ni bitácora", async () => {
      const salon = await negocioConSalon(prisma);
      const menu = await menuDe(salon);
      const cuenta = await abrir(salon, salon.mesas[0]);
      await pedir(salon, cuenta.id, { lines: [{ productId: menu.tacos.productId, quantity: 1 }] });
      const [check] = (await dividir(salon, cuenta.id, { mode: "single" })).checks;
      await cobrada(salon, check?.quoteId ?? "");
      // Lo que deja «Anular cobro» (F10-RESTO-CUENTAS): la cuenta vieja
      // cancelada y su cotización cargada con la venta anulada.
      await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.restaurantCheck.update({
          where: { id: check?.id ?? "" },
          data: { canceledAt: new Date() },
        }),
      );

      const detalle = await rehacer(salon, cuenta.id, check?.id ?? "");

      expect(detalle.checks.map((c) => [c.id, c.status])).toEqual([[check?.id, "canceled"]]);
      expect((await cotizacionesDe(salon))[0]?.status).toBe("loaded");
      const bitacora = await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.auditLog.count({ where: { action: "restaurant.check.cancel", resourceId: check?.id } }),
      );
      expect(bitacora).toBe(0);
    });

    it("pedir, dividir, cobrar, pedir más y dividir otra vez no toca la cuenta ya cobrada", async () => {
      const salon = await negocioConSalon(prisma);
      const menu = await menuDe(salon);
      const cuenta = await abrir(salon, salon.mesas[0]);
      await pedir(salon, cuenta.id, { lines: [{ productId: menu.tacos.productId, quantity: 1 }] });
      const [primera] = (await dividir(salon, cuenta.id, { mode: "single" })).checks;
      await cobrada(salon, primera?.quoteId ?? "");
      await pedir(salon, cuenta.id, { lines: [{ productId: menu.agua.productId, quantity: 1 }] });

      const detalle = await dividir(salon, cuenta.id, { mode: "single" });

      expect(detalle.checks.map((c) => [c.checkNo, c.status, c.total])).toEqual([
        [1, "charged", "89.50"],
        [2, "pending", "35.00"],
      ]);
      expect(detalle.seats.flatMap((g) => g.lines.map((l) => [l.lineNo, l.state]))).toEqual([
        [1, "charged"],
        [2, "billing"],
      ]);
      const renglones = await renglonesDe(salon, cuenta.id);
      expect(renglones[0]?.checkId).toBe(primera?.id);
      // La cotización de la cuenta cobrada no gana el renglón nuevo.
      expect((await cotizacionesDe(salon)).map((q) => [q.status, q.lines.length])).toEqual([
        ["loaded", 1],
        ["open", 1],
      ]);
    });

    it("una cuenta a pagar de otra cuenta abierta no existe aquí: 404", async () => {
      const salon = await negocioConSalon(prisma);
      const menu = await menuDe(salon);
      const una = await abrir(salon, salon.mesas[0]);
      const otra = await abrir(salon, salon.mesas[1]);
      await pedir(salon, una.id, { lines: [{ productId: menu.tacos.productId, quantity: 1 }] });
      const [check] = (await dividir(salon, una.id, { mode: "single" })).checks;

      await expect(rehacer(salon, otra.id, check?.id ?? "")).rejects.toMatchObject({
        status: 404,
        response: { message: "restaurant.check_not_found" },
      });
      expect((await cotizacionesDe(salon))[0]?.status).toBe("open");
    });

    it("una cotización que la caja canceló libera su número para la siguiente división", async () => {
      const salon = await negocioConSalon(prisma);
      const menu = await menuDe(salon);
      const cuenta = await abrir(salon, salon.mesas[0]);
      await pedir(salon, cuenta.id, { lines: [{ productId: menu.tacos.productId, quantity: 1 }] });
      const [check] = (await dividir(salon, cuenta.id, { mode: "single" })).checks;
      // Alguien la canceló desde la lista de cotizaciones de la caja.
      await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.quote.update({
          where: { id: check?.quoteId ?? "" },
          data: { status: "canceled", canceledAt: new Date(), canceledBy: salon.duena.userId },
        }),
      );

      const detalle = await dividir(salon, cuenta.id, { mode: "single" });

      expect(detalle.checks.map((c) => [c.checkNo, c.status, c.folio])).toEqual([
        [1, "canceled", "COT-000001"],
        [1, "pending", "COT-000002"],
      ]);
    });
  });
});
