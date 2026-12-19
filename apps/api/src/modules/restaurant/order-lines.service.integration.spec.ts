import {
  cuentaAPagar,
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
import { AuditService } from "../audit/audit.service";
import {
  openOrderSchema,
  orderRoundSchema,
  reasonSchema,
  updateOrderLineSchema,
} from "./dto/orders.dto";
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
    orders = new OrdersService(prisma, entitlementsDePruebas(), new AuditService());
    lines = new OrderLinesService(
      prisma,
      quotesDePruebas(prisma),
      entitlementsDePruebas(),
      new AuditService(),
    );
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

  describe("corregir y anular un renglón (F9-RESTO-12)", () => {
    const corregir = (en: Salon, orderId: string, lineId: string, cambios: unknown) =>
      lines.update(en.duena, TODAS, orderId, lineId, updateOrderLineSchema.parse(cambios));
    const anular = (en: Salon, orderId: string, lineId: string, cuerpo: unknown) =>
      lines.void(en.duena, TODAS, orderId, lineId, reasonSchema.parse(cuerpo));

    /** Una cuenta de dos personas con dos renglones de tacos (2 y 1) y su id de renglón. */
    const cuentaConTacos = async () => {
      const otro = await negocioConSalon(prisma);
      const platillo = await producto(prisma, otro, { name: "Tacos", price: 90, stock: 5 });
      const cuenta = await orders.open(otro.duena, TODAS, { tableId: otro.mesas[0], guests: 2 });
      const detalle = await pedir(
        cuenta.id,
        {
          lines: [
            { productId: platillo.productId, quantity: 2, seat: 1 },
            { productId: platillo.productId, quantity: 1, seat: 2 },
          ],
        },
        otro,
      );
      const [primero, segundo] = detalle.seats.flatMap((g) => g.lines).map((l) => l.id);
      return {
        otro,
        platillo,
        cuenta,
        primero: primero as string,
        segundo: segundo as string,
      };
    };

    it("cambia la cantidad, la nota y la persona de un renglón pendiente, y el estimado lo sigue", async () => {
      const { otro, cuenta, primero } = await cuentaConTacos();
      const detalle = await corregir(otro, cuenta.id, primero, {
        quantity: 1,
        note: "bien dorados",
        seat: null,
      });

      expect(detalle.seats.map((g) => [g.seat, g.lines.map((l) => [l.quantity, l.note])])).toEqual([
        [2, [["1", null]]],
        [null, [["1", "bien dorados"]]],
      ]);
      expect(detalle.estimatedTotal).toBe("180.00");

      const sinNota = await corregir(otro, cuenta.id, primero, { note: "" });
      expect(sinNota.seats.find((g) => g.seat === null)?.lines[0]?.note).toBeNull();
      await expect(corregir(otro, cuenta.id, primero, { seat: 3 })).rejects.toMatchObject({
        status: 422,
        response: { message: "restaurant.seat_out_of_range", args: { seat: 3, guests: 2 } },
      });
    });

    it("subir la cantidad vuelve a pasar por lo comprometido; bajarla, no", async () => {
      const { otro, cuenta, primero } = await cuentaConTacos();
      // Hay 5 y van 3 pedidos: el primer renglón puede subir de 2 a 4, no a 5.
      await expect(corregir(otro, cuenta.id, primero, { quantity: 5 })).rejects.toMatchObject({
        status: 422,
        response: { message: "restaurant.not_enough_stock", args: { name: "Tacos" } },
      });
      await expect(corregir(otro, cuenta.id, primero, { quantity: 4 })).resolves.toMatchObject({
        estimatedTotal: "450.00",
      });
      await expect(corregir(otro, cuenta.id, primero, { quantity: 0.5 })).resolves.toMatchObject({
        estimatedTotal: "135.00",
      });
    });

    // F10-SEC2-10 — lo que baja el total de una cuenta deja rastro.
    it("bajar una cantidad deja en la bitácora quién, antes y después; subirla o cambiar la nota, no", async () => {
      const { otro, cuenta, primero } = await cuentaConTacos();
      const bitacora = () =>
        prisma.withTenantContext(otro.tenantId, (tx) =>
          tx.auditLog.findMany({
            where: { action: "restaurant.line_quantity_decreased", resourceId: primero },
            select: {
              userId: true,
              resourceType: true,
              before: true,
              after: true,
              createdAt: true,
            },
          }),
        );

      await corregir(otro, cuenta.id, primero, { quantity: 1 });
      const filas = await bitacora();
      expect(filas).toEqual([
        {
          userId: otro.duena.userId,
          resourceType: "restaurant_order_line",
          before: {
            orderId: cuenta.id,
            description: "Tacos — Pieza",
            unitPrice: "90.00",
            quantity: "2",
          },
          after: { quantity: "1" },
          createdAt: expect.any(Date),
        },
      ]);

      await corregir(otro, cuenta.id, primero, { quantity: 3 });
      await corregir(otro, cuenta.id, primero, { note: "sin salsa" });
      expect(await bitacora()).toHaveLength(1);
    });

    it("anular sin motivo → 422; con motivo deja quién, cuándo y por qué, sale del estimado y libera lo comprometido", async () => {
      const { otro, platillo, cuenta, primero } = await cuentaConTacos();
      await expect(anular(otro, cuenta.id, primero, {})).rejects.toMatchObject({
        status: 422,
        response: { message: "restaurant.void_reason_required" },
      });
      await expect(anular(otro, cuenta.id, primero, { reason: "   " })).rejects.toMatchObject({
        status: 422,
      });

      const detalle = await anular(otro, cuenta.id, primero, {
        reason: "El cliente cambió de opinión",
      });
      const anulado = detalle.seats.flatMap((g) => g.lines).find((l) => l.id === primero);
      expect(anulado).toMatchObject({
        state: "voided",
        unitPrice: null,
        estimatedTotal: null,
        voided: { byName: "Ana Dueña", reason: "El cliente cambió de opinión" },
      });
      expect(Date.parse(anulado?.voided?.at ?? "")).not.toBeNaN();
      expect(detalle.estimatedTotal).toBe("90.00");

      // Sigue en la base: anular no borra.
      const guardado = await prisma.withTenantContext(otro.tenantId, (tx) =>
        tx.restaurantOrderLine.findUniqueOrThrow({
          where: { id: primero },
          select: { voidedBy: true, voidReason: true },
        }),
      );
      expect(guardado).toEqual({
        voidedBy: otro.duena.userId,
        voidReason: "El cliente cambió de opinión",
      });
      // Los 2 anulados ya no comprometen: caben 4 más (5 − 1).
      await expect(
        pedir(cuenta.id, { lines: [{ productId: platillo.productId, quantity: 4 }] }, otro),
      ).resolves.toMatchObject({ id: cuenta.id });
      await expect(anular(otro, cuenta.id, primero, { reason: "Otra vez" })).rejects.toMatchObject({
        status: 409,
        response: { message: "restaurant.line_voided" },
      });
    });

    it("un renglón en una cuenta a pagar pendiente → 409 hasta rehacer la división", async () => {
      const { otro, cuenta, primero } = await cuentaConTacos();
      const { checkId, quoteId } = await cuentaAPagar(prisma, otro, cuenta.id, [primero], "open");

      await expect(corregir(otro, cuenta.id, primero, { quantity: 1 })).rejects.toMatchObject({
        status: 409,
        response: { message: "restaurant.line_in_pending_check" },
      });
      await expect(anular(otro, cuenta.id, primero, { reason: "No" })).rejects.toMatchObject({
        status: 409,
        response: { message: "restaurant.line_in_pending_check" },
      });

      // Rehacer la división (F9-RESTO-15) cancela la cuenta a pagar y su cotización.
      await prisma.withTenantContext(otro.tenantId, async (tx) => {
        await tx.restaurantCheck.update({
          where: { id: checkId },
          data: { canceledAt: new Date() },
        });
        await tx.quote.update({
          where: { id: quoteId },
          data: { status: "canceled", canceledAt: new Date(), canceledBy: otro.duena.userId },
        });
      });
      await expect(corregir(otro, cuenta.id, primero, { quantity: 1 })).resolves.toMatchObject({
        estimatedTotal: "180.00",
      });
      // Y anularlo lo suelta de la cuenta a pagar cancelada.
      const detalle = await anular(otro, cuenta.id, primero, { reason: "Ya no lo quiso" });
      expect(detalle.seats.flatMap((g) => g.lines).find((l) => l.id === primero)).toMatchObject({
        state: "voided",
        checkId: null,
      });
    });

    it("un renglón ya cobrado no se toca: 409 restaurant.line_already_charged al corregir y al anular", async () => {
      const { otro, cuenta, primero } = await cuentaConTacos();
      await cuentaAPagar(prisma, otro, cuenta.id, [primero], "loaded");

      await expect(corregir(otro, cuenta.id, primero, { note: "otra" })).rejects.toMatchObject({
        status: 409,
        response: { message: "restaurant.line_already_charged" },
      });
      await expect(anular(otro, cuenta.id, primero, { reason: "No" })).rejects.toMatchObject({
        status: 409,
        response: { message: "restaurant.line_already_charged" },
      });
      const guardado = await prisma.withTenantContext(otro.tenantId, (tx) =>
        tx.restaurantOrderLine.findUniqueOrThrow({
          where: { id: primero },
          select: { quantity: true, note: true, voidedAt: true },
        }),
      );
      expect([guardado.quantity.toString(), guardado.note, guardado.voidedAt]).toEqual([
        "2",
        null,
        null,
      ]);
    });

    it("un renglón de otra cuenta → 404; una cuenta cerrada → 409", async () => {
      const { otro, cuenta, primero } = await cuentaConTacos();
      const otraCuenta = await orders.open(otro.duena, TODAS, {
        tableId: otro.mesas[1],
        guests: 2,
      });
      await expect(corregir(otro, otraCuenta.id, primero, { quantity: 1 })).rejects.toMatchObject({
        status: 404,
        response: { message: "restaurant.line_not_found" },
      });
      await prisma.withTenantContext(otro.tenantId, (tx) =>
        tx.restaurantOrder.update({
          where: { id: cuenta.id },
          data: { status: "closed", closedAt: new Date() },
        }),
      );
      await expect(corregir(otro, cuenta.id, primero, { quantity: 1 })).rejects.toMatchObject({
        status: 409,
        response: { message: "restaurant.order_not_open" },
      });
    });
  });

  /**
   * R1 (2026-11-28) — media pieza no existe, tampoco en la mesa: una
   * presentación de solo enteros rechaza la cantidad con decimales con la
   * MISMA regla y el mismo mensaje que la caja (`pos.integer_only_presentation`).
   * Sin esto, la ronda guardaba 1.5 refrescos y la venta los rechazaba al cobrar.
   */
  describe("piezas enteras (como la caja)", () => {
    const corregir = (en: Salon, orderId: string, lineId: string, cambios: unknown) =>
      lines.update(en.duena, TODAS, orderId, lineId, updateOrderLineSchema.parse(cambios));

    const conRefrescos = async () => {
      const otro = await negocioConSalon(prisma);
      const refresco = await producto(prisma, otro, {
        name: "Refresco",
        price: 30,
        stock: 50,
        allowFractionalInput: false,
      });
      const queso = await producto(prisma, otro, {
        name: "Queso",
        price: 200,
        baseUnit: "kg",
        stock: 10,
      });
      const cuenta = await orders.open(otro.duena, TODAS, { tableId: otro.mesas[0], guests: 2 });
      return { otro, refresco, queso, cuenta };
    };

    it("una ronda con 1.5 de una presentación de piezas enteras → 422 pos.integer_only_presentation y no se guarda nada", async () => {
      const { otro, refresco, queso, cuenta } = await conRefrescos();

      await expect(
        pedir(
          cuenta.id,
          {
            lines: [
              { productId: queso.productId, quantity: 0.25 },
              { productId: refresco.productId, quantity: 1.5 },
            ],
          },
          otro,
        ),
      ).rejects.toMatchObject({
        status: 422,
        response: {
          message: "pos.integer_only_presentation",
          args: { presentationName: "Pieza", lineIndex: 1 },
        },
      });
      const guardados = await prisma.withTenantContext(otro.tenantId, (tx) =>
        tx.restaurantOrderLine.count({ where: { orderId: cuenta.id } }),
      );
      expect(guardados).toBe(0);

      // Con piezas enteras pasa, y el queso sigue admitiendo decimales.
      const detalle = await pedir(
        cuenta.id,
        {
          lines: [
            { productId: queso.productId, quantity: 0.25 },
            { productId: refresco.productId, quantity: 2 },
          ],
        },
        otro,
      );
      expect(detalle.seats.flatMap((g) => g.lines.map((l) => l.quantity))).toEqual(["0.25", "2"]);
    });

    it("corregir la cantidad a 2.5 de una presentación de piezas enteras → 422; a 3, sí", async () => {
      const { otro, refresco, cuenta } = await conRefrescos();
      const detalle = await pedir(
        cuenta.id,
        { lines: [{ productId: refresco.productId, quantity: 1 }] },
        otro,
      );
      const renglon = detalle.seats[0]?.lines[0]?.id as string;

      await expect(corregir(otro, cuenta.id, renglon, { quantity: 2.5 })).rejects.toMatchObject({
        status: 422,
        response: {
          message: "pos.integer_only_presentation",
          args: { presentationName: "Pieza" },
        },
      });
      const corregido = await corregir(otro, cuenta.id, renglon, { quantity: 3 });
      expect(corregido.seats[0]?.lines[0]?.quantity).toBe("3");
    });
  });

  /**
   * Un servicio se pide en ENTEROS, como en la caja (Carlos, 2026-12-19). El
   * Mesero y el Cajero piden; con 0.0001 de un servicio de $150 la cuenta se
   * cobraba casi gratis. Lo que ya estaba pedido con decimales se sigue
   * cobrando tal cual: solo una cantidad NUEVA tiene que ser entera.
   */
  describe("servicios en enteros (como la caja)", () => {
    const corregir = (en: Salon, orderId: string, lineId: string, cambios: unknown) =>
      lines.update(en.duena, TODAS, orderId, lineId, updateOrderLineSchema.parse(cambios));

    const conDescorche = async () => {
      const otro = await negocioConSalon(prisma);
      const servicioId = await servicio(prisma, otro, { name: "Descorche", price: 150 });
      const queso = await producto(prisma, otro, {
        name: "Queso",
        price: 200,
        baseUnit: "kg",
        stock: 10,
      });
      const cuenta = await orders.open(otro.duena, TODAS, { tableId: otro.mesas[0], guests: 2 });
      return { otro, servicioId, queso, cuenta };
    };

    it("una ronda con 0.5 de un servicio → 422 pos.integer_only_service y no se guarda nada", async () => {
      const { otro, servicioId, queso, cuenta } = await conDescorche();

      await expect(
        pedir(
          cuenta.id,
          {
            lines: [
              { productId: queso.productId, quantity: 0.25 },
              { serviceId: servicioId, quantity: 0.5 },
            ],
          },
          otro,
        ),
      ).rejects.toMatchObject({
        status: 422,
        response: {
          message: "pos.integer_only_service",
          args: { serviceName: "Descorche", lineIndex: 1 },
        },
      });
      const guardados = await prisma.withTenantContext(otro.tenantId, (tx) =>
        tx.restaurantOrderLine.count({ where: { orderId: cuenta.id } }),
      );
      expect(guardados).toBe(0);

      // En enteros pasa, y el producto a granel sigue admitiendo decimales.
      const detalle = await pedir(
        cuenta.id,
        {
          lines: [
            { productId: queso.productId, quantity: 0.25 },
            { serviceId: servicioId, quantity: 2 },
          ],
        },
        otro,
      );
      expect(detalle.seats.flatMap((g) => g.lines.map((l) => l.quantity))).toEqual(["0.25", "2"]);
    });

    it("corregir la cantidad de un servicio a 1.5 → 422; a 3, sí", async () => {
      const { otro, servicioId, cuenta } = await conDescorche();
      const detalle = await pedir(
        cuenta.id,
        { lines: [{ serviceId: servicioId, quantity: 1 }] },
        otro,
      );
      const renglon = detalle.seats[0]?.lines[0]?.id as string;

      await expect(corregir(otro, cuenta.id, renglon, { quantity: 1.5 })).rejects.toMatchObject({
        status: 422,
        response: { message: "pos.integer_only_service", args: { serviceName: "Descorche" } },
      });
      const corregido = await corregir(otro, cuenta.id, renglon, { quantity: 3 });
      expect(corregido.seats[0]?.lines[0]?.quantity).toBe("3");
    });

    it("un servicio que ya estaba pedido con decimales conserva su cantidad al cambiarle la nota", async () => {
      const { otro, servicioId, cuenta } = await conDescorche();
      const detalle = await pedir(
        cuenta.id,
        { lines: [{ serviceId: servicioId, quantity: 1 }] },
        otro,
      );
      const renglon = detalle.seats[0]?.lines[0]?.id as string;
      // Como quedó un renglón pedido antes de esta regla.
      await prisma.withTenantContext(otro.tenantId, (tx) =>
        tx.restaurantOrderLine.update({ where: { id: renglon }, data: { quantity: 0.5 } }),
      );

      const corregido = await corregir(otro, cuenta.id, renglon, { note: "Sin hielo" });
      expect(corregido.seats[0]?.lines[0]).toMatchObject({ quantity: "0.5", note: "Sin hielo" });
    });
  });

  describe("ningún renglón con precio redondea a $0 (como la caja)", () => {
    const corregir = (en: Salon, orderId: string, lineId: string, cambios: unknown) =>
      lines.update(en.duena, TODAS, orderId, lineId, updateOrderLineSchema.parse(cambios));

    // 0.0001 kg de un queso de $40/kg = $0.004, que se redondea a $0.00.
    const conQuesoBarato = async () => {
      const otro = await negocioConSalon(prisma);
      const queso = await producto(prisma, otro, {
        name: "Queso",
        price: 40,
        baseUnit: "kg",
        stock: 10,
      });
      const cuenta = await orders.open(otro.duena, TODAS, { tableId: otro.mesas[0], guests: 2 });
      return { otro, queso, cuenta };
    };

    it("una ronda con 0.0001 kg de un queso de $40 → 422 pos.line_amount_rounds_to_zero y no se guarda nada", async () => {
      const { otro, queso, cuenta } = await conQuesoBarato();

      await expect(
        pedir(cuenta.id, { lines: [{ productId: queso.productId, quantity: 0.0001 }] }, otro),
      ).rejects.toMatchObject({
        status: 422,
        response: { message: "pos.line_amount_rounds_to_zero", args: { lineIndex: 0 } },
      });
      const guardados = await prisma.withTenantContext(otro.tenantId, (tx) =>
        tx.restaurantOrderLine.count({ where: { orderId: cuenta.id } }),
      );
      expect(guardados).toBe(0);

      // 0.0125 kg = $0.50: un importe de verdad, aunque sea chico.
      const detalle = await pedir(
        cuenta.id,
        { lines: [{ productId: queso.productId, quantity: 0.0125 }] },
        otro,
      );
      expect(detalle.seats[0]?.lines[0]?.quantity).toBe("0.0125");
    });

    it("corregir la cantidad a 0.0001 kg → 422; cambiar solo la nota de un renglón así no", async () => {
      const { otro, queso, cuenta } = await conQuesoBarato();
      const detalle = await pedir(
        cuenta.id,
        { lines: [{ productId: queso.productId, quantity: 0.5 }] },
        otro,
      );
      const renglon = detalle.seats[0]?.lines[0]?.id as string;

      await expect(corregir(otro, cuenta.id, renglon, { quantity: 0.0001 })).rejects.toMatchObject({
        status: 422,
        response: { message: "pos.line_amount_rounds_to_zero" },
      });

      // Como un renglón pedido antes de esta regla: conserva su cantidad.
      await prisma.withTenantContext(otro.tenantId, (tx) =>
        tx.restaurantOrderLine.update({ where: { id: renglon }, data: { quantity: 0.0001 } }),
      );
      const corregido = await corregir(otro, cuenta.id, renglon, { note: "Rebanado" });
      expect(corregido.seats[0]?.lines[0]).toMatchObject({ quantity: "0.0001", note: "Rebanado" });
    });
  });
});
