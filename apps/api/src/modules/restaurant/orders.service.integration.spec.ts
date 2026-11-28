import { randomUUID } from "node:crypto";
import {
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
import type { QuotesService } from "../pos/quotes.service";
import { openOrderSchema } from "./dto/orders.dto";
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
 *  - la lista de cuentas por estado, con su estimado y por páginas.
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
    service = new OrdersService(prisma, entitlementsDePruebas());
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
     * La carrera de verdad. Una transacción aparte toma el candado de la
     * serie `restaurant_order` y lo sostiene: las dos aperturas ya revisaron
     * la mesa y esperan su folio, las dos convencidas de que la mesa está
     * libre. Al soltarlo, la primera inserta; la segunda choca con el índice
     * único parcial y recibe el 409. Una lectura previa no las separaría: la
     * segunda llegaría al INSERT y rebotaría con un error de la base.
     */
    it("dos aperturas simultáneas de la misma mesa: una gana y la otra recibe 409 (lo decide el índice)", async () => {
      const salon = await negocioConSalon(prisma);
      // La primera cuenta fija el idioma de los folios y crea la fila de la serie.
      await abrir(salon, salon.mesas[2]);

      let soltar: () => void = () => undefined;
      const sostenido = new Promise<void>((resolve) => {
        soltar = resolve;
      });
      const candado = prisma
        .withTenantContext(salon.tenantId, async (tx) => {
          await tx.$queryRaw`
            SELECT 1 FROM tenant_sequences
             WHERE tenant_id = ${salon.tenantId}::uuid AND key = 'restaurant_order'
               FOR UPDATE`;
          await sostenido;
        })
        .catch(() => undefined);

      const intentos = [abrir(salon, salon.mesas[0]), abrir(salon, salon.mesas[0])].map((p) =>
        p.then(
          (cuenta) => ({ ok: true as const, cuenta }),
          (error: unknown) => ({ ok: false as const, error }),
        ),
      );
      await esperarBloqueadas(prisma, 2);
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
});

/**
 * Espera a que `cuantas` transacciones estén detenidas en un candado de la
 * serie de folios: así la prueba sabe que las dos aperturas ya pasaron sus
 * revisiones y están en la misma línea de salida.
 */
async function esperarBloqueadas(prisma: PrismaService, cuantas: number): Promise<void> {
  for (let intento = 0; intento < 100; intento++) {
    const [fila] = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n
        FROM pg_stat_activity
       WHERE datname = current_database()
         AND wait_event_type = 'Lock'
         AND query ILIKE '%tenant_sequences%'`;
    if (Number(fila?.n ?? 0) >= cuantas) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`No se juntaron ${cuantas} aperturas en el candado de la serie`);
}
