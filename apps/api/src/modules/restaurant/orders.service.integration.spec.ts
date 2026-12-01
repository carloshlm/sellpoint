import { randomUUID } from "node:crypto";
import {
  cuentaAPagar,
  entitlementsDePruebas,
  impuestoPorOmision,
  negocioConSalon,
  prismaDePruebas,
  producto,
  quotesDePruebas,
  type Salon,
  servicio,
  TODAS,
} from "../../../test/support/restaurant-scenario";
import { Prisma } from "../../generated/prisma/client";
import type { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import type { QuotesService } from "../pos/quotes.service";
import {
  guestsOrderSchema,
  moveOrderSchema,
  openOrderSchema,
  reasonSchema,
} from "./dto/orders.dto";
import { OrdersService } from "./orders.service";
import { TableOccupancyService } from "./table-occupancy.service";
import { TablesService } from "./tables.service";

/**
 * Integration (Postgres real) — F9-RESTO-09: abrir la cuenta de una mesa,
 * leerla y listar las cuentas.
 *
 * Lo que fija:
 *  - abrir da el folio de la serie `restaurant_order` (`CTA-` en México,
 *    `TAB-` en Canadá) y deja la mesa OCUPADA en el salón, con su folio,
 *    comensales, apertura y estimado (la costura `TableOccupancyService`, ya
 *    con las cuentas de verdad);
 *  - con «Usar mesas y cuentas» apagado → 409 `restaurant.not_enabled`; mesa
 *    inactiva → 422; mesa ocupada → 409 `restaurant.table_busy` con el folio
 *    y el id de la cuenta que ya tiene; ningún rechazo gasta folio;
 *  - dos aperturas SIMULTÁNEAS de la misma mesa: una gana y la otra recibe
 *    el 409. La decide el índice único parcial, no una lectura: la prueba
 *    deja a las dos convencidas de que la mesa está libre antes de insertar;
 *  - el estimado es lo que cobraría la caja hoy: el mismo total que una
 *    cotización con los mismos renglones, también con el impuesto aparte de
 *    Canadá, y sigue al precio nuevo si el catálogo cambia;
 *  - la lista de cuentas por estado, con su estimado y por páginas;
 *  - F9-RESTO-13: cambiar la cuenta a otra mesa libre, activa y de la misma
 *    sucursal; cancelarla con su motivo, solo si nada se cobró, cancelando
 *    sus cotizaciones pendientes y dejando la mesa libre;
 *  - F9-RESTO-35: cambiar las personas de la cuenta (de 1 a 30, los lugares
 *    de la mesa son referencia) sin quitar a una persona que tiene algo
 *    pedido, cobrado incluido; lo anulado y lo compartido no estorban.
 *
 * El 402 sin el módulo y el 403 sin `restaurant:attend` los pone el guard:
 * los prueba `restaurant-module.e2e-spec.ts`.
 */
describe("OrdersService: abrir y leer la cuenta (F9-RESTO-09)", () => {
  let prisma: PrismaService;
  let quotes: QuotesService;
  let service: OrdersService;
  let tables: TablesService;

  const abrir = (salon: Salon, tableId: string, guests = 2) =>
    service.open(salon.duena, TODAS, openOrderSchema.parse({ tableId, guests }));

  /** Un renglón puesto directo en la base: pedir por el servicio llega con F9-RESTO-10. */
  const renglonDirecto = (
    salon: Salon,
    orderId: string,
    lineNo: number,
    linea: { productId?: string; presentationId?: string; serviceId?: string },
    quantity: number,
    seat: number | null,
  ) =>
    prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.restaurantOrderLine.create({
        data: {
          tenantId: salon.tenantId,
          orderId,
          lineNo,
          kind: linea.serviceId !== undefined ? "service" : "product",
          productId: linea.productId ?? null,
          presentationId: linea.presentationId ?? null,
          serviceId: linea.serviceId ?? null,
          quantity,
          seat,
          description: "Lo que se pidió",
          unitPrice: 1,
          createdBy: salon.duena.userId,
        },
      }),
    );

  const folioDeLaSerie = (salon: Salon) =>
    prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.tenantSequence.findFirst({
        where: { tenantId: salon.tenantId, key: "restaurant_order" },
        select: { nextValue: true },
      }),
    );

  beforeAll(async () => {
    prisma = await prismaDePruebas();
    quotes = quotesDePruebas(prisma);
    service = new OrdersService(prisma, entitlementsDePruebas(), new AuditService());
    tables = new TablesService(prisma, new TableOccupancyService());
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  describe("abrir", () => {
    it("abre la cuenta de una mesa libre con folio CTA-000001 y la mesa queda ocupada en el salón", async () => {
      const salon = await negocioConSalon(prisma);
      const cuenta = await abrir(salon, salon.mesas[0], 3);

      expect(cuenta).toMatchObject({
        folio: "CTA-000001",
        status: "open",
        warehouseId: salon.centro,
        table: { id: salon.mesas[0], name: "Mesa 1" },
        guests: 3,
        openedByName: "Ana Dueña",
        closedAt: null,
        canceledAt: null,
        taxMode: "included",
        seats: [],
        checks: [],
        estimatedTotal: "0.00",
      });

      const salonVisto = await tables.list(salon.duena, TODAS, { warehouseId: salon.centro });
      const mesa1 = salonVisto.find((m) => m.id === salon.mesas[0]);
      expect(mesa1).toMatchObject({
        state: "occupied",
        order: {
          id: cuenta.id,
          folio: "CTA-000001",
          guests: 3,
          openedAt: cuenta.openedAt,
          estimatedTotal: "0.00",
        },
      });
      expect(salonVisto.find((m) => m.id === salon.mesas[1])).toMatchObject({
        state: "free",
        order: null,
      });
    });

    it("un negocio de Canadá recibe TAB-000001", async () => {
      const salon = await negocioConSalon(prisma, { country: "CA" });
      await expect(abrir(salon, salon.mesas[0])).resolves.toMatchObject({ folio: "TAB-000001" });
    });

    it("con «Usar mesas y cuentas» apagado → 409 restaurant.not_enabled, sin gastar folio", async () => {
      const salon = await negocioConSalon(prisma, { usesRestaurant: false });
      await expect(abrir(salon, salon.mesas[0])).rejects.toMatchObject({
        status: 409,
        response: { message: "restaurant.not_enabled" },
      });
      expect(await folioDeLaSerie(salon)).toBeNull();

      await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.tenant.update({ where: { id: salon.tenantId }, data: { usesRestaurant: true } }),
      );
      await expect(abrir(salon, salon.mesas[0])).resolves.toMatchObject({ folio: "CTA-000001" });
    });

    it("mesa inactiva → 422; mesa de otro negocio o de una sucursal fuera del alcance → 404", async () => {
      const salon = await negocioConSalon(prisma);
      const otro = await negocioConSalon(prisma);
      await expect(abrir(salon, salon.mesaInactiva)).rejects.toMatchObject({
        status: 422,
        response: { message: "restaurant.table_inactive" },
      });
      await expect(abrir(salon, otro.mesas[0])).rejects.toMatchObject({
        status: 404,
        response: { message: "restaurant.table_not_found" },
      });
      await expect(
        service.open(
          salon.duena,
          { warehouseIds: [salon.centro] },
          { tableId: salon.mesaNorte, guests: 2 },
        ),
      ).rejects.toMatchObject({ status: 404, response: { message: "restaurant.table_not_found" } });
      expect(await folioDeLaSerie(salon)).toBeNull();
    });

    it("una mesa ocupada → 409 restaurant.table_busy con el folio y el id de su cuenta; el folio vuelve a la serie", async () => {
      const salon = await negocioConSalon(prisma);
      const primera = await abrir(salon, salon.mesas[0]);

      await expect(abrir(salon, salon.mesas[0])).rejects.toMatchObject({
        status: 409,
        response: {
          message: "restaurant.table_busy",
          args: { folio: "CTA-000001" },
          folio: "CTA-000001",
          orderId: primera.id,
        },
      });
      // El rechazo se deshizo entero: la siguiente mesa toma el 2, no el 3.
      await expect(abrir(salon, salon.mesas[1])).resolves.toMatchObject({ folio: "CTA-000002" });
    });

    it("cerrada la cuenta, la mesa queda libre para la siguiente", async () => {
      const salon = await negocioConSalon(prisma);
      const primera = await abrir(salon, salon.mesas[0]);
      await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.restaurantOrder.update({
          where: { id: primera.id },
          data: { status: "closed", closedAt: new Date() },
        }),
      );
      await expect(abrir(salon, salon.mesas[0])).resolves.toMatchObject({ folio: "CTA-000002" });
    });

    /**
     * La carrera de verdad. Una transacción aparte toma la fila de la mesa y
     * la sostiene: las dos aperturas se forman detrás de ella (F9-RESTO-36:
     * abrir toma la mesa antes de insertar, para no cruzarse con quien la
     * une). Al soltarla, la primera inserta; la segunda toma la mesa después,
     * pide su folio y choca con el índice único parcial: 409, y su folio
     * vuelve a la serie. La que pierde nunca llega a un error de la base.
     */
    it("dos aperturas simultáneas de la misma mesa: una gana y la otra recibe 409 (lo decide el índice)", async () => {
      const salon = await negocioConSalon(prisma);
      // La primera cuenta fija el idioma de los folios y crea la fila de la serie.
      await abrir(salon, salon.mesas[2]);

      let soltar: () => void = () => undefined;
      const sostenido = new Promise<void>((resolve) => {
        soltar = resolve;
      });
      let avisar: (pid: number) => void = () => undefined;
      const tomado = new Promise<number>((resolve) => {
        avisar = resolve;
      });
      const candado = prisma
        .withTenantContext(salon.tenantId, async (tx) => {
          const [fila] = await tx.$queryRaw<{ pid: number }[]>`
            SELECT pg_backend_pid() AS pid
              FROM restaurant_tables
             WHERE id = ${salon.mesas[0]}::uuid
               FOR UPDATE`;
          avisar(Number(fila?.pid));
          await sostenido;
        })
        .catch(() => undefined);
      const pid = await tomado;

      const intentos = [abrir(salon, salon.mesas[0]), abrir(salon, salon.mesas[0])].map((p) =>
        p.then(
          (cuenta) => ({ ok: true as const, cuenta }),
          (error: unknown) => ({ ok: false as const, error }),
        ),
      );
      await esperarEnFila(prisma, pid, 2);
      soltar();
      await candado;
      const resultados = await Promise.all(intentos);

      const ganadoras = resultados.filter((r) => r.ok);
      const perdedoras = resultados.filter((r) => !r.ok);
      expect(ganadoras).toHaveLength(1);
      expect(perdedoras).toHaveLength(1);
      const ganadora = ganadoras[0]?.ok ? ganadoras[0].cuenta : undefined;
      expect(ganadora?.folio).toBe("CTA-000002");
      expect(perdedoras[0]?.ok === false && perdedoras[0].error).toMatchObject({
        status: 409,
        response: { message: "restaurant.table_busy", folio: "CTA-000002", orderId: ganadora?.id },
      });
      const abiertas = await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.restaurantOrder.count({ where: { tableId: salon.mesas[0], status: "open" } }),
      );
      expect(abiertas).toBe(1);
    });
  });

  describe("el estimado", () => {
    it("en México (precio con impuesto) coincide con lo que cobraría la caja hoy, por persona y con lo compartido al final", async () => {
      const salon = await negocioConSalon(prisma);
      await impuestoPorOmision(prisma, salon, [{ code: "VAT", name: "IVA", rate: "16" }]);
      const tacos = await producto(prisma, salon, { name: "Tacos", price: 89.5, stock: 50 });
      const agua = await producto(prisma, salon, { name: "Agua de jamaica", price: 35, stock: 50 });
      const descorche = await servicio(prisma, salon, { name: "Descorche", price: 150 });
      const cuenta = await abrir(salon, salon.mesas[0], 2);
      await renglonDirecto(salon, cuenta.id, 1, tacos, 2, 1);
      await renglonDirecto(salon, cuenta.id, 2, agua, 3, 2);
      await renglonDirecto(salon, cuenta.id, 3, { serviceId: descorche }, 1, null);

      const caja = await quotes.create(salon.duena, TODAS, {
        warehouseId: salon.centro,
        lines: [
          { ...tacos, quantity: 2 },
          { ...agua, quantity: 3 },
          { serviceId: descorche, quantity: 1 },
        ],
      });
      const detalle = await service.get(salon.duena, TODAS, cuenta.id);

      expect(detalle.estimatedTotal).toBe(caja.total.toFixed(2));
      expect(detalle.estimatedTotal).toBe("434.00");
      expect(detalle.estimatedTaxTotal).toBe(caja.taxTotal.toFixed(2));
      expect(detalle.seats.map((g) => [g.seat, g.estimatedTotal])).toEqual([
        [1, "179.00"],
        [2, "105.00"],
        [null, "150.00"],
      ]);
      expect(detalle.seats[0]?.lines[0]).toMatchObject({
        lineNo: 1,
        state: "pending",
        unitPrice: "89.50",
        estimatedTotal: "179.00",
        stockShort: false,
        checkId: null,
        voided: null,
      });
    });

    it("en Canadá (impuesto aparte) coincide con la caja y sigue al precio de hoy", async () => {
      const salon = await negocioConSalon(prisma, { country: "CA", taxMode: "excluded" });
      await impuestoPorOmision(prisma, salon, [
        { code: "GST", name: "GST", rate: "5" },
        { code: "PST", name: "PST", rate: "7" },
      ]);
      const hamburguesa = await producto(prisma, salon, {
        name: "Burger",
        price: 15.99,
        stock: 50,
      });
      const refresco = await producto(prisma, salon, { name: "Soda", price: 2.49, stock: 50 });
      const cuenta = await abrir(salon, salon.mesas[0], 2);
      await renglonDirecto(salon, cuenta.id, 1, hamburguesa, 2, 1);
      await renglonDirecto(salon, cuenta.id, 2, refresco, 3, null);

      const caja = await quotes.create(salon.duena, TODAS, {
        warehouseId: salon.centro,
        lines: [
          { ...hamburguesa, quantity: 2 },
          { ...refresco, quantity: 3 },
        ],
      });
      const detalle = await service.get(salon.duena, TODAS, cuenta.id);
      expect(detalle.taxMode).toBe("excluded");
      expect(detalle.estimatedTotal).toBe(caja.total.toFixed(2));
      expect(detalle.estimatedTaxTotal).toBe(caja.taxTotal.toFixed(2));
      expect(new Prisma.Decimal(detalle.estimatedTaxTotal).greaterThan(0)).toBe(true);

      // El precio sube a media comida: el estimado es el de HOY, como cobrará la caja.
      await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.productPresentation.update({
          where: { id: hamburguesa.presentationId },
          data: { price: 17.5 },
        }),
      );
      const cajaNueva = await quotes.create(salon.duena, TODAS, {
        warehouseId: salon.centro,
        lines: [
          { ...hamburguesa, quantity: 2 },
          { ...refresco, quantity: 3 },
        ],
      });
      const despues = await service.get(salon.duena, TODAS, cuenta.id);
      expect(despues.estimatedTotal).toBe(cajaNueva.total.toFixed(2));
      expect(despues.estimatedTotal).not.toBe(detalle.estimatedTotal);

      // El salón muestra el mismo estimado que la cuenta.
      const mesa = (await tables.list(salon.duena, TODAS, { warehouseId: salon.centro })).find(
        (m) => m.id === salon.mesas[0],
      );
      expect(mesa?.order?.estimatedTotal).toBe(despues.estimatedTotal);
    });

    it("lo que el catálogo ya no vende no suma: el renglón queda sin precio de hoy", async () => {
      const salon = await negocioConSalon(prisma);
      const tacos = await producto(prisma, salon, { name: "Tacos", price: 90, stock: 50 });
      const agua = await producto(prisma, salon, { name: "Agua", price: 30, stock: 50 });
      const cuenta = await abrir(salon, salon.mesas[0]);
      await renglonDirecto(salon, cuenta.id, 1, tacos, 1, 1);
      await renglonDirecto(salon, cuenta.id, 2, agua, 1, 1);
      await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.product.update({ where: { id: agua.productId }, data: { isActive: false } }),
      );

      const detalle = await service.get(salon.duena, TODAS, cuenta.id);
      expect(detalle.estimatedTotal).toBe("90.00");
      expect(detalle.seats[0]?.lines.map((l) => l.unitPrice)).toEqual(["90.00", null]);
    });
  });

  describe("leer y listar", () => {
    it("una cuenta de otro negocio o de una sucursal fuera del alcance no existe (404)", async () => {
      const salon = await negocioConSalon(prisma);
      const otro = await negocioConSalon(prisma);
      const ajena = await abrir(otro, otro.mesas[0]);
      const delNorte = await abrir(salon, salon.mesaNorte);
      await expect(service.get(salon.duena, TODAS, ajena.id)).rejects.toMatchObject({
        status: 404,
        response: { message: "restaurant.order_not_found" },
      });
      await expect(
        service.get(salon.duena, { warehouseIds: [salon.centro] }, delNorte.id),
      ).rejects.toMatchObject({ status: 404 });
      await expect(service.get(salon.duena, TODAS, randomUUID())).rejects.toMatchObject({
        status: 404,
      });
    });

    it("lista las abiertas con su estimado, las cerradas sin él, y pagina con el cursor", async () => {
      const salon = await negocioConSalon(prisma);
      const tacos = await producto(prisma, salon, { name: "Tacos", price: 90, stock: 50 });
      const primera = await abrir(salon, salon.mesas[0]);
      const segunda = await abrir(salon, salon.mesas[1]);
      const tercera = await abrir(salon, salon.mesas[2]);
      await renglonDirecto(salon, segunda.id, 1, tacos, 2, null);
      await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.restaurantOrder.update({
          where: { id: primera.id },
          data: { status: "closed", closedAt: new Date() },
        }),
      );

      const abiertas = await service.list(salon.duena, TODAS, { status: "open", limit: 50 });
      expect(abiertas.items.map((c) => [c.folio, c.table.name, c.estimatedTotal])).toEqual([
        [tercera.folio, "Mesa 3", "0.00"],
        [segunda.folio, "Mesa 2", "180.00"],
      ]);
      expect(abiertas.nextCursor).toBeNull();

      const cerradas = await service.list(salon.duena, TODAS, { status: "closed", limit: 50 });
      expect(cerradas.items.map((c) => [c.folio, c.estimatedTotal])).toEqual([
        [primera.folio, null],
      ]);
      expect(cerradas.items[0]?.closedAt).not.toBeNull();

      const pagina1 = await service.list(salon.duena, TODAS, { status: "open", limit: 1 });
      expect(pagina1.items.map((c) => c.id)).toEqual([tercera.id]);
      expect(pagina1.nextCursor).toBe(tercera.id);
      const pagina2 = await service.list(salon.duena, TODAS, {
        status: "open",
        limit: 1,
        cursor: pagina1.nextCursor ?? undefined,
      });
      expect(pagina2.items.map((c) => c.id)).toEqual([segunda.id]);
    });

    it("la lista respeta el alcance: la sucursal fuera de él no se ve, y pedirla es 403", async () => {
      const salon = await negocioConSalon(prisma);
      await abrir(salon, salon.mesas[0]);
      await abrir(salon, salon.mesaNorte);
      const soloCentro = { warehouseIds: [salon.centro] };
      const vistas = await service.list(salon.duena, soloCentro, { status: "open", limit: 50 });
      expect(vistas.items.map((c) => c.warehouseId)).toEqual([salon.centro]);
      await expect(
        service.list(salon.duena, soloCentro, {
          status: "open",
          limit: 50,
          warehouseId: salon.norte,
        }),
      ).rejects.toMatchObject({ status: 403 });
    });
  });

  describe("las mesas, ya con cuentas de verdad (la costura de F9-RESTO-06)", () => {
    it("la mesa ocupada no se desactiva (409); con historial se desactiva en lugar de borrarse", async () => {
      const salon = await negocioConSalon(prisma);
      const cuenta = await abrir(salon, salon.mesas[0]);
      await expect(
        tables.update(salon.duena, TODAS, salon.mesas[0], { isActive: false }),
      ).rejects.toMatchObject({ status: 409, response: { message: "restaurant.table_occupied" } });

      await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.restaurantOrder.update({
          where: { id: cuenta.id },
          data: { status: "closed", closedAt: new Date() },
        }),
      );
      await expect(tables.remove(salon.duena, TODAS, salon.mesas[0])).resolves.toMatchObject({
        outcome: "deactivated",
        table: { id: salon.mesas[0], isActive: false, state: "free" },
      });
      // Una mesa sin cuentas sí se borra.
      await expect(tables.remove(salon.duena, TODAS, salon.mesas[1])).resolves.toEqual({
        outcome: "deleted",
      });
    });
  });

  describe("cambiar de mesa y cancelar (F9-RESTO-13)", () => {
    const META = { ip: "127.0.0.1", userAgent: "jest" };
    const mover = (salon: Salon, orderId: string, tableId: string) =>
      service.move(salon.duena, TODAS, orderId, moveOrderSchema.parse({ tableId }), META);
    const cancelar = (salon: Salon, orderId: string, cuerpo: unknown) =>
      service.cancel(salon.duena, TODAS, orderId, reasonSchema.parse(cuerpo), META);
    const bitacora = (salon: Salon, action: string) =>
      prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.auditLog.findMany({
          where: { tenantId: salon.tenantId, action },
          select: { resourceId: true, before: true, after: true },
        }),
      );
    const estadoDeLaMesa = async (salon: Salon, tableId: string) =>
      (await tables.list(salon.duena, TODAS, { warehouseId: salon.centro })).find(
        (m) => m.id === tableId,
      )?.state;

    it("mueve la cuenta a una mesa libre de la misma sucursal: la vieja queda libre y queda en la bitácora", async () => {
      const salon = await negocioConSalon(prisma);
      const cuenta = await abrir(salon, salon.mesas[0]);

      const movida = await mover(salon, cuenta.id, salon.mesas[1]);
      expect(movida).toMatchObject({
        id: cuenta.id,
        folio: cuenta.folio,
        table: { id: salon.mesas[1], name: "Mesa 2" },
      });
      expect(await estadoDeLaMesa(salon, salon.mesas[0])).toBe("free");
      expect(await estadoDeLaMesa(salon, salon.mesas[1])).toBe("occupied");
      expect(await bitacora(salon, "restaurant.order.move")).toEqual([
        {
          resourceId: cuenta.id,
          before: { folio: cuenta.folio, tableId: salon.mesas[0] },
          after: { folio: cuenta.folio, tableId: salon.mesas[1] },
        },
      ]);
      // A la misma mesa: nada cambia y nada se registra.
      await expect(mover(salon, cuenta.id, salon.mesas[1])).resolves.toMatchObject({
        table: { id: salon.mesas[1] },
      });
      expect(await bitacora(salon, "restaurant.order.move")).toHaveLength(1);
    });

    it("mover a una mesa ocupada → 409 con el folio de la cuenta que la ocupa", async () => {
      const salon = await negocioConSalon(prisma);
      const cuenta = await abrir(salon, salon.mesas[0]);
      const ocupante = await abrir(salon, salon.mesas[1]);
      await expect(mover(salon, cuenta.id, salon.mesas[1])).rejects.toMatchObject({
        status: 409,
        response: {
          message: "restaurant.table_busy",
          folio: ocupante.folio,
          orderId: ocupante.id,
        },
      });
      expect((await service.get(salon.duena, TODAS, cuenta.id)).table.id).toBe(salon.mesas[0]);
    });

    it("mover a otra sucursal → 422 restaurant.table_other_warehouse; a una mesa inactiva → 422", async () => {
      const salon = await negocioConSalon(prisma);
      const cuenta = await abrir(salon, salon.mesas[0]);
      await expect(mover(salon, cuenta.id, salon.mesaNorte)).rejects.toMatchObject({
        status: 422,
        response: { message: "restaurant.table_other_warehouse" },
      });
      await expect(mover(salon, cuenta.id, salon.mesaInactiva)).rejects.toMatchObject({
        status: 422,
        response: { message: "restaurant.table_inactive" },
      });
    });

    it("cancelar sin motivo → 422; con una cuenta a pagar cobrada → 409 y la cuenta sigue abierta", async () => {
      const salon = await negocioConSalon(prisma);
      const tacos = await producto(prisma, salon, { name: "Tacos", price: 90, stock: 10 });
      const cuenta = await abrir(salon, salon.mesas[0]);
      const renglon = await renglonDirecto(salon, cuenta.id, 1, tacos, 1, null);
      await expect(cancelar(salon, cuenta.id, {})).rejects.toMatchObject({
        status: 422,
        response: { message: "restaurant.cancel_reason_required" },
      });

      await cuentaAPagar(prisma, salon, cuenta.id, [renglon.id], "loaded");
      await expect(cancelar(salon, cuenta.id, { reason: "Se fueron" })).rejects.toMatchObject({
        status: 409,
        response: { message: "restaurant.order_has_charges" },
      });
      expect((await service.get(salon.duena, TODAS, cuenta.id)).status).toBe("open");
      expect(await estadoDeLaMesa(salon, salon.mesas[0])).toBe("occupied");
    });

    it("una cuenta a pagar cuyo cobro se anuló (cancelada, cotización cargada) no cuenta como cobrada: la mesa se cancela", async () => {
      const salon = await negocioConSalon(prisma);
      const tacos = await producto(prisma, salon, { name: "Tacos", price: 90, stock: 10 });
      const cuenta = await abrir(salon, salon.mesas[0]);
      const renglon = await renglonDirecto(salon, cuenta.id, 1, tacos, 1, null);
      // Lo que deja «Anular cobro» (F10-RESTO-CUENTAS): la cuenta vieja
      // cancelada con su cotización cargada, y una nueva por cobrar con el
      // mismo número y el renglón.
      const vieja = await cuentaAPagar(prisma, salon, cuenta.id, [renglon.id], "loaded", 1);
      await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.restaurantCheck.update({
          where: { id: vieja.checkId },
          data: { canceledAt: new Date() },
        }),
      );
      const nueva = await cuentaAPagar(prisma, salon, cuenta.id, [renglon.id], "open", 1);

      const cancelada = await cancelar(salon, cuenta.id, { reason: "Se fueron" });

      expect(cancelada).toMatchObject({ status: "canceled", cancelReason: "Se fueron" });
      const cotizaciones = await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.quote.findMany({
          where: { id: { in: [vieja.quoteId, nueva.quoteId] } },
          select: { id: true, status: true },
        }),
      );
      expect(new Map(cotizaciones.map((q) => [q.id, q.status]))).toEqual(
        new Map([
          [vieja.quoteId, "loaded"],
          [nueva.quoteId, "canceled"],
        ]),
      );
      expect(await estadoDeLaMesa(salon, salon.mesas[0])).toBe("free");
    });

    it("cancelar deja las cotizaciones pendientes canceladas, la cuenta cancelada con su motivo y la mesa libre", async () => {
      const salon = await negocioConSalon(prisma);
      const tacos = await producto(prisma, salon, { name: "Tacos", price: 90, stock: 10 });
      const cuenta = await abrir(salon, salon.mesas[0]);
      const r1 = await renglonDirecto(salon, cuenta.id, 1, tacos, 1, 1);
      const r2 = await renglonDirecto(salon, cuenta.id, 2, tacos, 1, 2);
      const c1 = await cuentaAPagar(prisma, salon, cuenta.id, [r1.id], "open", 1);
      const c2 = await cuentaAPagar(prisma, salon, cuenta.id, [r2.id], "open", 2);
      expect(await estadoDeLaMesa(salon, salon.mesas[0])).toBe("billing");

      const cancelada = await cancelar(salon, cuenta.id, { reason: "  Se fueron sin pedir  " });
      expect(cancelada).toMatchObject({
        status: "canceled",
        cancelReason: "Se fueron sin pedir",
        checks: [
          { id: c1.checkId, status: "canceled" },
          { id: c2.checkId, status: "canceled" },
        ],
      });
      expect(cancelada.canceledAt).not.toBeNull();

      const cotizaciones = await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.quote.findMany({
          where: { id: { in: [c1.quoteId, c2.quoteId] } },
          select: { status: true, canceledBy: true },
        }),
      );
      expect(cotizaciones).toEqual([
        { status: "canceled", canceledBy: salon.duena.userId },
        { status: "canceled", canceledBy: salon.duena.userId },
      ]);
      const guardada = await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.restaurantOrder.findUniqueOrThrow({
          where: { id: cuenta.id },
          select: { canceledBy: true, checks: { select: { canceledAt: true } } },
        }),
      );
      expect(guardada.canceledBy).toBe(salon.duena.userId);
      expect(guardada.checks.every((c) => c.canceledAt !== null)).toBe(true);
      expect(await estadoDeLaMesa(salon, salon.mesas[0])).toBe("free");
      expect(await bitacora(salon, "restaurant.order.cancel")).toEqual([
        {
          resourceId: cuenta.id,
          before: { folio: cuenta.folio, status: "open" },
          after: {
            status: "canceled",
            reason: "Se fueron sin pedir",
            quotesCanceled: expect.arrayContaining([c1.quoteId, c2.quoteId]),
          },
        },
      ]);

      // La mesa recibe la siguiente cuenta, y la cancelada ya no se toca.
      await expect(abrir(salon, salon.mesas[0])).resolves.toMatchObject({ status: "open" });
      await expect(cancelar(salon, cuenta.id, { reason: "Otra vez" })).rejects.toMatchObject({
        status: 409,
        response: { message: "restaurant.order_not_open" },
      });
      await expect(mover(salon, cuenta.id, salon.mesas[2])).rejects.toMatchObject({
        status: 409,
        response: { message: "restaurant.order_not_open" },
      });
    });
  });

  describe("cambiar las personas de la cuenta (F9-RESTO-35)", () => {
    const META = { ip: "127.0.0.1", userAgent: "jest" };
    const personas = (salon: Salon, orderId: string, guests: number) =>
      service.guests(salon.duena, TODAS, orderId, guestsOrderSchema.parse({ guests }), META);
    const bitacora = (salon: Salon) =>
      prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.auditLog.findMany({
          where: { tenantId: salon.tenantId, action: "restaurant.order.guests" },
          select: { resourceId: true, userId: true, before: true, after: true },
        }),
      );
    const guardadas = async (salon: Salon, orderId: string) =>
      (
        await prisma.withTenantContext(salon.tenantId, (tx) =>
          tx.restaurantOrder.findUniqueOrThrow({
            where: { id: orderId },
            select: { guests: true },
          }),
        )
      ).guests;

    it("arriman una silla: de 2 a 3 personas, más que los lugares de la mesa también, y queda en la bitácora", async () => {
      const salon = await negocioConSalon(prisma);
      const cuenta = await abrir(salon, salon.mesas[0], 2);

      await expect(personas(salon, cuenta.id, 3)).resolves.toMatchObject({
        id: cuenta.id,
        guests: 3,
      });
      // La mesa es de 4 lugares: son referencia, la cuenta acepta hasta 30.
      await expect(personas(salon, cuenta.id, 6)).resolves.toMatchObject({ guests: 6 });
      expect(await guardadas(salon, cuenta.id)).toBe(6);
      expect(await bitacora(salon)).toEqual([
        {
          resourceId: cuenta.id,
          userId: salon.duena.userId,
          before: { folio: cuenta.folio, guests: 2 },
          after: { folio: cuenta.folio, guests: 3 },
        },
        {
          resourceId: cuenta.id,
          userId: salon.duena.userId,
          before: { folio: cuenta.folio, guests: 3 },
          after: { folio: cuenta.folio, guests: 6 },
        },
      ]);
      // El mismo número no cambia nada ni se registra.
      await expect(personas(salon, cuenta.id, 6)).resolves.toMatchObject({ guests: 6 });
      expect(await bitacora(salon)).toHaveLength(2);
    });

    it("quitar a una persona que tiene cosas pedidas → 422 restaurant.guests_below_seats con la persona, y no cambia", async () => {
      const salon = await negocioConSalon(prisma);
      const tacos = await producto(prisma, salon, { name: "Tacos", price: 90, stock: 10 });
      const cuenta = await abrir(salon, salon.mesas[0], 4);
      await renglonDirecto(salon, cuenta.id, 1, tacos, 1, 1);
      await renglonDirecto(salon, cuenta.id, 2, tacos, 1, 3);
      await renglonDirecto(salon, cuenta.id, 3, tacos, 1, 4);

      await expect(personas(salon, cuenta.id, 2)).rejects.toMatchObject({
        status: 422,
        response: { message: "restaurant.guests_below_seats", args: { seat: 3, guests: 2 } },
      });
      expect(await guardadas(salon, cuenta.id)).toBe(4);
      expect(await bitacora(salon)).toEqual([]);
    });

    it("lo cobrado también cuenta: la persona que ya pagó no se quita; lo anulado no estorba", async () => {
      const salon = await negocioConSalon(prisma);
      const tacos = await producto(prisma, salon, { name: "Tacos", price: 90, stock: 10 });
      const cuenta = await abrir(salon, salon.mesas[0], 3);
      const cobrado = await renglonDirecto(salon, cuenta.id, 1, tacos, 1, 3);
      await cuentaAPagar(prisma, salon, cuenta.id, [cobrado.id], "loaded");
      await expect(personas(salon, cuenta.id, 2)).rejects.toMatchObject({
        status: 422,
        response: { message: "restaurant.guests_below_seats", args: { seat: 3 } },
      });

      const otra = await abrir(salon, salon.mesas[1], 3);
      const anulado = await renglonDirecto(salon, otra.id, 1, tacos, 1, 3);
      await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.restaurantOrderLine.update({
          where: { id: anulado.id },
          data: { voidedAt: new Date(), voidedBy: salon.duena.userId, voidReason: "Se equivocó" },
        }),
      );
      await renglonDirecto(salon, otra.id, 2, tacos, 1, null);
      await expect(personas(salon, otra.id, 2)).resolves.toMatchObject({ guests: 2 });
      // Lo compartido no es de nadie: deja bajar hasta 1.
      await expect(personas(salon, otra.id, 1)).resolves.toMatchObject({ guests: 1 });
    });

    it("una cuenta cerrada o cancelada → 409 restaurant.order_not_open; de otro negocio → 404", async () => {
      const salon = await negocioConSalon(prisma);
      const cuenta = await abrir(salon, salon.mesas[0], 2);
      await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.restaurantOrder.update({
          where: { id: cuenta.id },
          data: { status: "closed", closedAt: new Date() },
        }),
      );
      await expect(personas(salon, cuenta.id, 3)).rejects.toMatchObject({
        status: 409,
        response: { message: "restaurant.order_not_open" },
      });
      const otro = await negocioConSalon(prisma);
      await expect(personas(otro, cuenta.id, 3)).rejects.toMatchObject({
        status: 404,
        response: { message: "restaurant.order_not_found" },
      });
      expect(await guardadas(salon, cuenta.id)).toBe(2);
    });
  });
});

/**
 * Espera a que `cuantos` procesos estén formados detrás del candado del
 * proceso `pid`, directa o indirectamente (el segundo que pide la misma fila
 * espera al primero): así la prueba sabe que las dos aperturas ya están en la
 * misma línea de salida.
 */
async function esperarEnFila(prisma: PrismaService, pid: number, cuantos: number): Promise<void> {
  for (let intento = 0; intento < 100; intento++) {
    const [fila] = await prisma.$queryRaw<{ n: number }[]>`
      WITH RECURSIVE fila (pid) AS (
        SELECT a.pid FROM pg_stat_activity a
         WHERE a.datname = current_database() AND ${pid}::int = ANY (pg_blocking_pids(a.pid))
        UNION
        SELECT a.pid FROM pg_stat_activity a
          JOIN fila f ON f.pid = ANY (pg_blocking_pids(a.pid))
         WHERE a.datname = current_database()
      )
      SELECT count(*)::int AS n FROM fila`;
    if ((fila?.n ?? 0) >= cuantos) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`No se formaron ${cuantos} aperturas detrás del candado de la mesa`);
}
