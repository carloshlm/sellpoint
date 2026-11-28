import {
  entitlementsDePruebas,
  movimientosDe,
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
import { openOrderSchema, orderRoundSchema } from "./dto/orders.dto";
import { OrderLinesService } from "./order-lines.service";
import { OrdersService } from "./orders.service";

/**
 * Integration (Postgres real) — F9-RESTO-10: pedir una ronda de renglones.
 *
 * Lo que fija:
 *  - la ronda se guarda entera, con la instantánea del catálogo, la
 *    presentación que resolvió la caja, su persona y su nota, y numerada
 *    después del último renglón;
 *  - un renglón inválido (producto inactivo, sin existencias, una persona que
 *    no está en la mesa) rechaza la ronda COMPLETA con su 422, y no se guarda
 *    ninguno: los errores son los del POS, porque resuelve la caja;
 *  - solo en cuentas abiertas (409) y del alcance del usuario (404);
 *  - dos rondas simultáneas en la misma cuenta no repiten `line_no` (el
 *    `FOR UPDATE` de la cuenta);
 *  - pedir no escribe un solo movimiento de inventario.
 */
describe("OrderLinesService: pedir una ronda (F9-RESTO-10)", () => {
  let prisma: PrismaService;
  let orders: OrdersService;
  let lines: OrderLinesService;

  let salon: Salon;
  let tacos: Producto;
  let agua: Producto;
  let descorche: string;

  const abrir = (tableId: string, guests = 4) =>
    orders.open(salon.duena, TODAS, openOrderSchema.parse({ tableId, guests }));
  const pedir = (orderId: string, ronda: unknown, en: Salon = salon) =>
    lines.addRound(en.duena, TODAS, orderId, orderRoundSchema.parse(ronda));

  const renglonesGuardados = (orderId: string) =>
    prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.restaurantOrderLine.findMany({
        where: { orderId },
        orderBy: { lineNo: "asc" },
        select: {
          lineNo: true,
          kind: true,
          productId: true,
          presentationId: true,
          serviceId: true,
          description: true,
          unitPrice: true,
          seat: true,
          note: true,
        },
      }),
    );

  beforeAll(async () => {
    prisma = await prismaDePruebas();
    orders = new OrdersService(prisma, entitlementsDePruebas());
    lines = new OrderLinesService(prisma, quotesDePruebas(prisma), entitlementsDePruebas());
    salon = await negocioConSalon(prisma);
    tacos = await producto(prisma, salon, { name: "Tacos", price: 89.5, stock: 100 });
    agua = await producto(prisma, salon, { name: "Agua", price: 35, stock: 100 });
    descorche = await servicio(prisma, salon, { name: "Descorche", price: 150 });
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it("una ronda de tres renglones se guarda entera, numerada, con la instantánea del catálogo; no mueve el inventario", async () => {
    const cuenta = await abrir(salon.mesas[0]);
    const movimientosAntes = await movimientosDe(prisma, salon);

    const detalle = await pedir(cuenta.id, {
      lines: [
        { productId: tacos.productId, quantity: 2, seat: 1, note: " sin cebolla " },
        { productId: agua.productId, presentationId: agua.presentationId, quantity: 1, seat: 2 },
        { serviceId: descorche, quantity: 1 },
      ],
    });

    expect(await renglonesGuardados(cuenta.id)).toEqual([
      expect.objectContaining({
        lineNo: 1,
        kind: "product",
        productId: tacos.productId,
        // La caja resolvió la presentación de venta por omisión.
        presentationId: tacos.presentationId,
        description: "Tacos — Pieza",
        seat: 1,
        note: "sin cebolla",
      }),
      expect.objectContaining({ lineNo: 2, kind: "product", seat: 2, note: null }),
      expect.objectContaining({
        lineNo: 3,
        kind: "service",
        serviceId: descorche,
        presentationId: null,
        description: "Descorche",
        seat: null,
      }),
    ]);
    const guardados = await renglonesGuardados(cuenta.id);
    expect(guardados.map((r) => r.unitPrice.toFixed(2))).toEqual(["89.50", "35.00", "150.00"]);

    expect(detalle.seats.map((g) => [g.seat, g.lines.map((l) => l.lineNo)])).toEqual([
      [1, [1]],
      [2, [2]],
      [null, [3]],
    ]);
    expect(detalle.estimatedTotal).toBe("364.00");
    expect(await movimientosDe(prisma, salon)).toBe(movimientosAntes);
  });

  it("la segunda ronda numera después de la primera", async () => {
    const cuenta = await abrir(salon.mesas[1]);
    await pedir(cuenta.id, { lines: [{ productId: tacos.productId, quantity: 1 }] });
    await pedir(cuenta.id, {
      lines: [
        { productId: agua.productId, quantity: 1 },
        { productId: agua.productId, quantity: 2 },
      ],
    });
    expect((await renglonesGuardados(cuenta.id)).map((r) => r.lineNo)).toEqual([1, 2, 3]);
  });

  it("un producto inactivo → 422 del POS y NO se guarda ninguno de la ronda", async () => {
    const cuenta = await abrir(salon.mesas[2]);
    const inactivo = await producto(prisma, salon, { name: "Pozole", price: 120, stock: 10 });
    await prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.product.update({ where: { id: inactivo.productId }, data: { isActive: false } }),
    );

    await expect(
      pedir(cuenta.id, {
        lines: [
          { productId: tacos.productId, quantity: 1 },
          { productId: inactivo.productId, quantity: 1 },
          { productId: agua.productId, quantity: 1 },
        ],
      }),
    ).rejects.toMatchObject({
      status: 422,
      response: { message: "pos.product_not_sellable", args: { lineIndex: 1 } },
    });
    expect(await renglonesGuardados(cuenta.id)).toEqual([]);
  });

  it("sin existencias vendibles → 422 pos.product_not_available, sin guardar nada", async () => {
    const otro = await negocioConSalon(prisma);
    const agotado = await producto(prisma, otro, { name: "Mole", price: 150, stock: 0 });
    const cuenta = await orders.open(otro.duena, TODAS, { tableId: otro.mesas[0], guests: 2 });

    await expect(
      pedir(cuenta.id, { lines: [{ productId: agotado.productId, quantity: 1 }] }, otro),
    ).rejects.toMatchObject({ status: 422, response: { message: "pos.product_not_available" } });
  });

  it("la persona 5 en una mesa de 4 → 422 restaurant.seat_out_of_range, sin guardar nada", async () => {
    const otro = await negocioConSalon(prisma);
    const platillo = await producto(prisma, otro, { name: "Enchiladas", price: 110, stock: 10 });
    const cuenta = await orders.open(otro.duena, TODAS, { tableId: otro.mesas[0], guests: 4 });

    await expect(
      pedir(
        cuenta.id,
        {
          lines: [
            { productId: platillo.productId, quantity: 1, seat: 4 },
            { productId: platillo.productId, quantity: 1, seat: 5 },
          ],
        },
        otro,
      ),
    ).rejects.toMatchObject({
      status: 422,
      response: {
        message: "restaurant.seat_out_of_range",
        args: { seat: 5, guests: 4, lineIndex: 1 },
      },
    });
    const guardados = await prisma.withTenantContext(otro.tenantId, (tx) =>
      tx.restaurantOrderLine.count({ where: { orderId: cuenta.id } }),
    );
    expect(guardados).toBe(0);
  });

  it("una cuenta cerrada → 409 restaurant.order_not_open; una de otro negocio → 404", async () => {
    const otro = await negocioConSalon(prisma);
    const platillo = await producto(prisma, otro, { name: "Sopa", price: 60, stock: 10 });
    const cuenta = await orders.open(otro.duena, TODAS, { tableId: otro.mesas[1], guests: 2 });
    await prisma.withTenantContext(otro.tenantId, (tx) =>
      tx.restaurantOrder.update({
        where: { id: cuenta.id },
        data: { status: "closed", closedAt: new Date() },
      }),
    );

    await expect(
      pedir(cuenta.id, { lines: [{ productId: platillo.productId, quantity: 1 }] }, otro),
    ).rejects.toMatchObject({ status: 409, response: { message: "restaurant.order_not_open" } });
    await expect(
      pedir(cuenta.id, { lines: [{ productId: tacos.productId, quantity: 1 }] }),
    ).rejects.toMatchObject({ status: 404, response: { message: "restaurant.order_not_found" } });
  });

  it("dos rondas simultáneas en la misma cuenta no repiten line_no", async () => {
    const otro = await negocioConSalon(prisma);
    const platillo = await producto(prisma, otro, { name: "Flautas", price: 95, stock: 100 });
    const cuenta = await orders.open(otro.duena, TODAS, { tableId: otro.mesas[2], guests: 2 });
    const ronda = {
      lines: [
        { productId: platillo.productId, quantity: 1 },
        { productId: platillo.productId, quantity: 2 },
      ],
    };

    await Promise.all([
      pedir(cuenta.id, ronda, otro),
      pedir(cuenta.id, ronda, otro),
      pedir(cuenta.id, ronda, otro),
    ]);

    const numeros = await prisma.withTenantContext(otro.tenantId, (tx) =>
      tx.restaurantOrderLine.findMany({
        where: { orderId: cuenta.id },
        orderBy: { lineNo: "asc" },
        select: { lineNo: true },
      }),
    );
    expect(numeros.map((n) => n.lineNo)).toEqual([1, 2, 3, 4, 5, 6]);
  });
});
