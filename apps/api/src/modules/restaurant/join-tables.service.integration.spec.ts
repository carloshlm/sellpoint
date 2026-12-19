import type { I18nService } from "nestjs-i18n";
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
import type { Prisma } from "../../generated/prisma/client";
import type { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { AuditService } from "../audit/audit.service";
import { renglonesComprometidos } from "./committed-stock";
import {
  joinTableSchema,
  moveOrderSchema,
  openOrderSchema,
  orderRoundSchema,
  reasonSchema,
} from "./dto/orders.dto";
import { bulkTablesSchema, updateTableSchema } from "./dto/tables.dto";
import { JoinTablesService } from "./join-tables.service";
import { OrderLinesService } from "./order-lines.service";
import { OrdersService } from "./orders.service";
import { TableOccupancyService } from "./table-occupancy.service";
import { TablesService } from "./tables.service";

const TEXTOS: Record<string, Record<string, string>> = {
  es: { "restaurant.mergedInto": "Se unió a la cuenta {folio}" },
  en: { "restaurant.mergedInto": "Joined to tab {folio}" },
};

const i18n = {
  translate: (key: string, opciones: { lang: string; args?: Record<string, unknown> }) =>
    Object.entries(opciones.args ?? {}).reduce(
      (texto, [nombre, valor]) => texto.replace(`{${nombre}}`, String(valor)),
      TEXTOS[opciones.lang]?.[key] ?? key,
    ),
} as unknown as I18nService;

const META = { ip: "127.0.0.1", userAgent: "jest" };

/**
 * Integration (Postgres real) — F9-RESTO-36: unir mesas.
 *
 * Lo que fija:
 *  - unir una mesa libre: queda ocupada por la cuenta principal, con su mismo
 *    estado y su mismo resumen, y dice a qué mesa se unió; el detalle trae
 *    las mesas unidas; separarla la deja libre y lo pedido se queda;
 *  - abrir una mesa unida, o mudar otra cuenta a ella → 409
 *    `restaurant.table_busy` con la cuenta PRINCIPAL;
 *  - la mesa tiene que existir en el alcance (404), estar activa (422), ser
 *    de la misma sucursal (422), no ser de esta cuenta (422) ni estar unida a
 *    otra cuenta abierta (409 `restaurant.table_joined` con su folio);
 *  - unir una mesa con su propia cuenta la FUSIONA: renglones numerados sin
 *    huecos, personas corridas, lo compartido compartido, mesas unidas que
 *    pasan, la fusionada cancelada con su motivo en el idioma de los folios;
 *    con cuentas a pagar vivas → 409 `restaurant.join_has_checks`; más de 30
 *    personas → 422; lo comprometido de existencias no cambia;
 *  - la ocupación es DERIVADA: cancelar la principal libera sus mesas, y un
 *    puntero a una cuenta que ya no está abierta no ocupa nada (se limpia al
 *    abrir la mesa);
 *  - el salón entero cuesta las mismas consultas con mesas unidas que sin ellas.
 *
 * Las carreras (A←B contra B←A, abrir contra unir) van por HTTP en
 * `test/e2e/restaurant-guests-join.e2e-spec.ts`.
 */
describe("JoinTablesService: unir mesas (F9-RESTO-36)", () => {
  let prisma: PrismaService;
  let orders: OrdersService;
  let lines: OrderLinesService;
  let joins: JoinTablesService;
  let tables: TablesService;

  const abrir = (salon: Salon, tableId: string, guests = 2) =>
    orders.open(salon.duena, TODAS, openOrderSchema.parse({ tableId, guests }));
  const unir = (salon: Salon, orderId: string, tableId: string, scope: UserScope = TODAS) =>
    joins.join(salon.duena, scope, orderId, joinTableSchema.parse({ tableId }), META);
  const separar = (salon: Salon, orderId: string, tableId: string) =>
    joins.unjoin(salon.duena, TODAS, orderId, tableId, META);
  const pedir = (salon: Salon, orderId: string, ronda: unknown) =>
    lines.addRound(salon.duena, TODAS, orderId, orderRoundSchema.parse(ronda));
  const salonDe = (salon: Salon) => tables.list(salon.duena, TODAS, { warehouseId: salon.centro });
  const mesaDelSalon = async (salon: Salon, tableId: string) =>
    (await salonDe(salon)).find((m) => m.id === tableId);
  const bitacora = (salon: Salon, action: string) =>
    prisma.withTenantContext(salon.tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { tenantId: salon.tenantId, action },
        select: { resourceId: true, userId: true, before: true, after: true },
        orderBy: { createdAt: "asc" },
      }),
    );
  const punteroDe = async (salon: Salon, tableId: string) =>
    (
      await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.restaurantTable.findUniqueOrThrow({
          where: { id: tableId },
          select: { joinedToOrderId: true },
        }),
      )
    ).joinedToOrderId;

  beforeAll(async () => {
    prisma = await prismaDePruebas();
    const audit = new AuditService();
    orders = new OrdersService(prisma, entitlementsDePruebas(), audit);
    lines = new OrderLinesService(
      prisma,
      quotesDePruebas(prisma),
      entitlementsDePruebas(),
      new AuditService(),
    );
    joins = new JoinTablesService(prisma, entitlementsDePruebas(), audit, i18n);
    tables = new TablesService(prisma, new TableOccupancyService());
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  describe("unir una mesa libre y separarla", () => {
    it("la mesa unida queda ocupada por la cuenta principal, «Unida a Mesa 1», y el detalle dice Mesa 2 + Mesa 3", async () => {
      const salon = await negocioConSalon(prisma);
      const cuenta = await abrir(salon, salon.mesas[0], 4);

      await unir(salon, cuenta.id, salon.mesas[2]);
      const unida = await unir(salon, cuenta.id, salon.mesas[1]);
      expect(unida).toMatchObject({
        id: cuenta.id,
        table: { id: salon.mesas[0], name: "Mesa 1" },
        guests: 4,
        joinedTables: [
          { id: salon.mesas[1], name: "Mesa 2" },
          { id: salon.mesas[2], name: "Mesa 3" },
        ],
      });

      const principal = await mesaDelSalon(salon, salon.mesas[0]);
      expect(principal).toMatchObject({ state: "occupied", joinedTo: null });
      expect(await mesaDelSalon(salon, salon.mesas[1])).toMatchObject({
        state: "occupied",
        order: principal?.order,
        joinedTo: { orderId: cuenta.id, folio: cuenta.folio, tableName: "Mesa 1" },
      });
      expect(await bitacora(salon, "restaurant.order.join")).toEqual([
        {
          resourceId: cuenta.id,
          userId: salon.duena.userId,
          before: { folio: cuenta.folio, joinedTableId: null },
          after: { folio: cuenta.folio, joinedTableId: salon.mesas[2] },
        },
        {
          resourceId: cuenta.id,
          userId: salon.duena.userId,
          before: { folio: cuenta.folio, joinedTableId: null },
          after: { folio: cuenta.folio, joinedTableId: salon.mesas[1] },
        },
      ]);
    });

    /**
     * F9-RESTO-42 — las mesas unidas van en el orden del salón: por
     * `sort_order` y después por nombre. Por nombre, «Mesa 10» salía antes
     * que «Mesa 2».
     */
    it("«Mesa 2» y «Mesa 10» dadas de alta en serie y unidas salen en el orden del salón; con el mismo orden, por nombre", async () => {
      const salon = await negocioConSalon(prisma);
      await tables.bulkCreate(
        salon.duena,
        TODAS,
        bulkTablesSchema.parse({
          warehouseId: salon.norte,
          count: 10,
          prefix: "Mesa",
          startAt: 1,
          seats: 4,
        }),
      );
      const delNorte = await tables.list(salon.duena, TODAS, { warehouseId: salon.norte });
      const idDe = (name: string) => delNorte.find((m) => m.name === name)?.id ?? "";
      const cuenta = await abrir(salon, salon.mesaNorte);

      await unir(salon, cuenta.id, idDe("Mesa 10"));
      const unida = await unir(salon, cuenta.id, idDe("Mesa 2"));
      expect(unida.joinedTables.map((m) => m.name)).toEqual(["Mesa 2", "Mesa 10"]);

      const mesa10 = delNorte.find((m) => m.name === "Mesa 10");
      await tables.update(
        salon.duena,
        TODAS,
        idDe("Mesa 2"),
        updateTableSchema.parse({ sortOrder: mesa10?.sortOrder }),
      );
      const empatadas = await orders.get(salon.duena, TODAS, cuenta.id);
      expect(empatadas.joinedTables.map((m) => m.name)).toEqual(["Mesa 10", "Mesa 2"]);
    });

    it("la mesa unida lleva el estado de la principal: por cobrar cuando la principal pidió la cuenta", async () => {
      const salon = await negocioConSalon(prisma);
      const tacos = await producto(prisma, salon, { name: "Tacos", price: 90, stock: 10 });
      const cuenta = await abrir(salon, salon.mesas[0]);
      await unir(salon, cuenta.id, salon.mesas[1]);
      const pedida = await pedir(salon, cuenta.id, {
        lines: [{ productId: tacos.productId, quantity: 1, seat: 1 }],
      });
      const [renglon] = pedida.seats.flatMap((s) => s.lines);
      await cuentaAPagar(prisma, salon, cuenta.id, [renglon?.id ?? ""], "open");

      expect(await mesaDelSalon(salon, salon.mesas[1])).toMatchObject({
        state: "billing",
        joinedTo: { orderId: cuenta.id },
      });
    });

    it("abrir una mesa unida, o mudar otra cuenta a ella → 409 restaurant.table_busy con la cuenta PRINCIPAL", async () => {
      const salon = await negocioConSalon(prisma);
      const cuenta = await abrir(salon, salon.mesas[0]);
      await unir(salon, cuenta.id, salon.mesas[1]);
      const otra = await abrir(salon, salon.mesas[2]);

      const ocupada = {
        status: 409,
        response: {
          message: "restaurant.table_busy",
          args: { folio: cuenta.folio },
          folio: cuenta.folio,
          orderId: cuenta.id,
        },
      };
      await expect(abrir(salon, salon.mesas[1])).rejects.toMatchObject(ocupada);
      await expect(
        orders.move(
          salon.duena,
          TODAS,
          otra.id,
          moveOrderSchema.parse({ tableId: salon.mesas[1] }),
          META,
        ),
      ).rejects.toMatchObject(ocupada);
      // Mudar la principal a la mesa que ya es suya tampoco: hay que separarla antes.
      await expect(
        orders.move(
          salon.duena,
          TODAS,
          cuenta.id,
          moveOrderSchema.parse({ tableId: salon.mesas[1] }),
          META,
        ),
      ).rejects.toMatchObject({
        status: 422,
        response: { message: "restaurant.table_already_joined" },
      });
    });

    it("mudar la cuenta principal a otra mesa: sus mesas unidas siguen unidas", async () => {
      const salon = await negocioConSalon(prisma);
      const cuenta = await abrir(salon, salon.mesas[0]);
      await unir(salon, cuenta.id, salon.mesas[1]);

      const movida = await orders.move(
        salon.duena,
        TODAS,
        cuenta.id,
        moveOrderSchema.parse({ tableId: salon.mesas[2] }),
        META,
      );
      expect(movida).toMatchObject({
        table: { id: salon.mesas[2] },
        joinedTables: [{ id: salon.mesas[1], name: "Mesa 2" }],
      });
      expect(await mesaDelSalon(salon, salon.mesas[0])).toMatchObject({ state: "free" });
      expect(await mesaDelSalon(salon, salon.mesas[1])).toMatchObject({
        state: "occupied",
        joinedTo: { orderId: cuenta.id, tableName: "Mesa 3" },
      });
    });

    it("separar: la mesa queda libre, lo pedido se queda en la cuenta; otra vez → 404 restaurant.table_not_joined", async () => {
      const salon = await negocioConSalon(prisma);
      const tacos = await producto(prisma, salon, { name: "Tacos", price: 90, stock: 10 });
      const cuenta = await abrir(salon, salon.mesas[0], 4);
      await unir(salon, cuenta.id, salon.mesas[1]);
      await pedir(salon, cuenta.id, {
        lines: [{ productId: tacos.productId, quantity: 2, seat: 3 }],
      });

      const separada = await separar(salon, cuenta.id, salon.mesas[1]);
      expect(separada).toMatchObject({ joinedTables: [], guests: 4 });
      expect(separada.seats.flatMap((s) => s.lines)).toHaveLength(1);
      expect(await mesaDelSalon(salon, salon.mesas[1])).toMatchObject({
        state: "free",
        order: null,
        joinedTo: null,
      });
      expect(await punteroDe(salon, salon.mesas[1])).toBeNull();
      expect(await bitacora(salon, "restaurant.order.unjoin")).toEqual([
        {
          resourceId: cuenta.id,
          userId: salon.duena.userId,
          before: { folio: cuenta.folio, joinedTableId: salon.mesas[1] },
          after: { folio: cuenta.folio, joinedTableId: null },
        },
      ]);

      const noUnida = { status: 404, response: { message: "restaurant.table_not_joined" } };
      await expect(separar(salon, cuenta.id, salon.mesas[1])).rejects.toMatchObject(noUnida);
      await expect(separar(salon, cuenta.id, salon.mesas[0])).rejects.toMatchObject(noUnida);
      // La mesa separada se abre como cualquier otra.
      await expect(abrir(salon, salon.mesas[1])).resolves.toMatchObject({ status: "open" });
    });
  });

  describe("lo que no se une", () => {
    it("otra sucursal, inactiva, la propia mesa o ya unida → 422; fuera del alcance o de otro negocio → 404", async () => {
      const salon = await negocioConSalon(prisma);
      const cuenta = await abrir(salon, salon.mesas[0]);
      await unir(salon, cuenta.id, salon.mesas[1]);

      const con = (message: string, status = 422) => ({ status, response: { message } });
      await expect(unir(salon, cuenta.id, salon.mesaNorte)).rejects.toMatchObject(
        con("restaurant.table_other_warehouse"),
      );
      await expect(unir(salon, cuenta.id, salon.mesaInactiva)).rejects.toMatchObject(
        con("restaurant.table_inactive"),
      );
      await expect(unir(salon, cuenta.id, salon.mesas[0])).rejects.toMatchObject(
        con("restaurant.table_already_joined"),
      );
      await expect(unir(salon, cuenta.id, salon.mesas[1])).rejects.toMatchObject(
        con("restaurant.table_already_joined"),
      );
      await expect(
        unir(salon, cuenta.id, salon.mesas[2], { warehouseIds: [salon.norte] }),
      ).rejects.toMatchObject(con("restaurant.table_not_found", 404));
      const otro = await negocioConSalon(prisma);
      await expect(unir(salon, cuenta.id, otro.mesas[0])).rejects.toMatchObject(
        con("restaurant.table_not_found", 404),
      );
      await expect(unir(otro, cuenta.id, otro.mesas[0])).rejects.toMatchObject(
        con("restaurant.order_not_found", 404),
      );
    });

    it("una mesa unida a OTRA cuenta abierta → 409 restaurant.table_joined con el folio y el id de esa cuenta", async () => {
      const salon = await negocioConSalon(prisma);
      const primera = await abrir(salon, salon.mesas[0]);
      const segunda = await abrir(salon, salon.mesas[1]);
      await unir(salon, primera.id, salon.mesas[2]);

      await expect(unir(salon, segunda.id, salon.mesas[2])).rejects.toMatchObject({
        status: 409,
        response: {
          message: "restaurant.table_joined",
          args: { folio: primera.folio },
          folio: primera.folio,
          orderId: primera.id,
        },
      });
      expect(await punteroDe(salon, salon.mesas[2])).toBe(primera.id);
    });

    it("una cuenta cerrada o cancelada no une ni separa: 409 restaurant.order_not_open", async () => {
      const salon = await negocioConSalon(prisma);
      const cuenta = await abrir(salon, salon.mesas[0]);
      await unir(salon, cuenta.id, salon.mesas[1]);
      await orders.cancel(salon.duena, TODAS, cuenta.id, reasonSchema.parse({ reason: "x" }), META);

      const noAbierta = { status: 409, response: { message: "restaurant.order_not_open" } };
      await expect(unir(salon, cuenta.id, salon.mesas[2])).rejects.toMatchObject(noAbierta);
      await expect(separar(salon, cuenta.id, salon.mesas[1])).rejects.toMatchObject(noAbierta);
    });
  });

  describe("unir una mesa que ya tiene su cuenta: fusionar", () => {
    let salon: Salon;
    let tacos: Producto;
    let agua: Producto;

    beforeEach(async () => {
      salon = await negocioConSalon(prisma);
      tacos = await producto(prisma, salon, { name: "Tacos", price: 90, stock: 50 });
      agua = await producto(prisma, salon, { name: "Agua", price: 30, stock: 50 });
    });

    const renglones = (orderId: string) =>
      prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.restaurantOrderLine.findMany({
          where: { orderId },
          orderBy: { lineNo: "asc" },
          select: { lineNo: true, productId: true, seat: true, voidedAt: true, checkId: true },
        }),
      );

    it("sus renglones pasan con line_no seguidos, su persona se corre y lo compartido sigue compartido; las personas se suman", async () => {
      const principal = await abrir(salon, salon.mesas[0], 2);
      await pedir(salon, principal.id, {
        lines: [
          { productId: tacos.productId, quantity: 1, seat: 1 },
          { productId: agua.productId, quantity: 1, seat: 2 },
        ],
      });
      const otra = await abrir(salon, salon.mesas[1], 3);
      const pedida = await pedir(salon, otra.id, {
        lines: [
          { productId: tacos.productId, quantity: 2, seat: 1 },
          { productId: agua.productId, quantity: 1, seat: 3 },
          { productId: tacos.productId, quantity: 1, seat: null },
        ],
      });
      // Un renglón anulado también se muda: es la historia de la mesa.
      const anulado = pedida.seats.flatMap((s) => s.lines).find((l) => l.seat === 1);
      await lines.void(salon.duena, TODAS, otra.id, anulado?.id ?? "", { reason: "Se equivocó" });

      const fusionada = await unir(salon, principal.id, salon.mesas[1]);

      expect(fusionada).toMatchObject({
        id: principal.id,
        guests: 5,
        joinedTables: [{ id: salon.mesas[1], name: "Mesa 2" }],
      });
      expect(await renglones(principal.id)).toEqual([
        { lineNo: 1, productId: tacos.productId, seat: 1, voidedAt: null, checkId: null },
        { lineNo: 2, productId: agua.productId, seat: 2, voidedAt: null, checkId: null },
        {
          lineNo: 3,
          productId: tacos.productId,
          seat: 3,
          voidedAt: expect.any(Date),
          checkId: null,
        },
        { lineNo: 4, productId: agua.productId, seat: 5, voidedAt: null, checkId: null },
        { lineNo: 5, productId: tacos.productId, seat: null, voidedAt: null, checkId: null },
      ]);
      expect(await renglones(otra.id)).toEqual([]);
      // La persona 5 ya está en la mesa: pedirle sigue la regla de siempre.
      await expect(
        pedir(salon, principal.id, {
          lines: [{ productId: agua.productId, quantity: 1, seat: 5 }],
        }),
      ).resolves.toMatchObject({ guests: 5 });

      const vieja = await orders.get(salon.duena, TODAS, otra.id);
      expect(vieja).toMatchObject({
        status: "canceled",
        cancelReason: `Se unió a la cuenta ${principal.folio}`,
        seats: [],
        joinedTables: [],
      });
      const guardada = await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.restaurantOrder.findUniqueOrThrow({
          where: { id: otra.id },
          select: { canceledBy: true },
        }),
      );
      expect(guardada.canceledBy).toBe(salon.duena.userId);
      expect(await mesaDelSalon(salon, salon.mesas[1])).toMatchObject({
        state: "occupied",
        order: { id: principal.id, guests: 5 },
        joinedTo: { orderId: principal.id, tableName: "Mesa 1" },
      });
      expect(await bitacora(salon, "restaurant.order.merge")).toEqual([
        {
          resourceId: principal.id,
          userId: salon.duena.userId,
          before: {
            folio: principal.folio,
            guests: 2,
            mergedOrderId: otra.id,
            mergedFolio: otra.folio,
            mergedGuests: 3,
          },
          after: {
            folio: principal.folio,
            guests: 5,
            joinedTableIds: [salon.mesas[1]],
            linesMoved: 3,
          },
        },
      ]);
    });

    /**
     * F9-RESTO-43 — la cuenta que se suma deja su propia línea de «cancelada»
     * en la bitácora, con el molde de cancelar: antes y después, el motivo y
     * la cuenta a la que se sumó. La principal deja su `restaurant.order.merge`.
     */
    it("la sumada deja su restaurant.order.cancel con el motivo y la principal su restaurant.order.merge", async () => {
      const principal = await abrir(salon, salon.mesas[0], 2);
      const otra = await abrir(salon, salon.mesas[1], 2);

      await unir(salon, principal.id, salon.mesas[1]);

      expect(await bitacora(salon, "restaurant.order.cancel")).toEqual([
        {
          resourceId: otra.id,
          userId: salon.duena.userId,
          before: { folio: otra.folio, status: "open" },
          after: {
            status: "canceled",
            reason: `Se unió a la cuenta ${principal.folio}`,
            quotesCanceled: [],
            mergedInto: { orderId: principal.id, folio: principal.folio },
          },
        },
      ]);
      expect((await bitacora(salon, "restaurant.order.merge")).map((l) => l.resourceId)).toEqual([
        principal.id,
      ]);
    });

    it("las mesas que estaban unidas a la fusionada pasan a la principal", async () => {
      const principal = await abrir(salon, salon.mesas[0], 2);
      const otra = await abrir(salon, salon.mesas[1], 2);
      await unir(salon, otra.id, salon.mesas[2]);

      const fusionada = await unir(salon, principal.id, salon.mesas[1]);
      expect(fusionada.joinedTables.map((m) => m.name)).toEqual(["Mesa 2", "Mesa 3"]);
      expect(await punteroDe(salon, salon.mesas[2])).toBe(principal.id);
      expect(await mesaDelSalon(salon, salon.mesas[2])).toMatchObject({
        state: "occupied",
        joinedTo: { orderId: principal.id, tableName: "Mesa 1" },
      });
    });

    it("con una cuenta a pagar pendiente o cobrada → 409 restaurant.join_has_checks y nada cambia; con una cancelada, sí", async () => {
      const principal = await abrir(salon, salon.mesas[0], 2);
      const otra = await abrir(salon, salon.mesas[1], 2);
      const pedida = await pedir(salon, otra.id, {
        lines: [
          { productId: tacos.productId, quantity: 1, seat: 1 },
          { productId: agua.productId, quantity: 1, seat: 2 },
        ],
      });
      const [r1, r2] = pedida.seats.flatMap((s) => s.lines);
      const pendiente = await cuentaAPagar(prisma, salon, otra.id, [r1?.id ?? ""], "open", 1);

      const conCuentas = {
        status: 409,
        response: { message: "restaurant.join_has_checks", args: { folio: otra.folio } },
      };
      await expect(unir(salon, principal.id, salon.mesas[1])).rejects.toMatchObject(conCuentas);

      await cuentaAPagar(prisma, salon, otra.id, [r2?.id ?? ""], "loaded", 2);
      await prisma.withTenantContext(salon.tenantId, (tx) =>
        tx.quote.update({
          where: { id: pendiente.quoteId },
          data: { status: "canceled", canceledAt: new Date(), canceledBy: salon.duena.userId },
        }),
      );
      // Queda una cobrada: tampoco.
      await expect(unir(salon, principal.id, salon.mesas[1])).rejects.toMatchObject(conCuentas);
      expect(await orders.get(salon.duena, TODAS, otra.id)).toMatchObject({
        status: "open",
        guests: 2,
      });
      expect(await orders.get(salon.duena, TODAS, principal.id)).toMatchObject({
        guests: 2,
        joinedTables: [],
      });
      expect(await punteroDe(salon, salon.mesas[1])).toBeNull();

      // Otra mesa cuya única cuenta a pagar se rehízo (cancelada) sí se suma.
      const tercera = await abrir(salon, salon.mesas[2], 1);
      const suya = await pedir(salon, tercera.id, {
        lines: [{ productId: tacos.productId, quantity: 1, seat: 1 }],
      });
      const [r3] = suya.seats.flatMap((s) => s.lines);
      const rehecha = await cuentaAPagar(prisma, salon, tercera.id, [r3?.id ?? ""], "open");
      await prisma.withTenantContext(salon.tenantId, async (tx) => {
        await tx.quote.update({
          where: { id: rehecha.quoteId },
          data: { status: "canceled", canceledAt: new Date(), canceledBy: salon.duena.userId },
        });
        await tx.restaurantCheck.update({
          where: { id: rehecha.checkId },
          data: { canceledAt: new Date() },
        });
      });
      const sumada = await unir(salon, principal.id, salon.mesas[2]);
      expect(sumada.guests).toBe(3);
      expect(sumada.seats.flatMap((s) => s.lines)).toEqual([
        expect.objectContaining({ id: r3?.id, seat: 3, state: "pending", checkId: null }),
      ]);
    });

    it("más de 30 personas entre las dos → 422 restaurant.too_many_guests", async () => {
      const principal = await abrir(salon, salon.mesas[0], 20);
      await abrir(salon, salon.mesas[1], 11);
      await expect(unir(salon, principal.id, salon.mesas[1])).rejects.toMatchObject({
        status: 422,
        response: { message: "restaurant.too_many_guests", args: { max: 30 } },
      });
      // Justo 30 sí.
      await abrir(salon, salon.mesas[2], 10);
      await expect(unir(salon, principal.id, salon.mesas[2])).resolves.toMatchObject({
        guests: 30,
      });
    });

    it("lo comprometido de existencias no cambia al fusionar", async () => {
      const principal = await abrir(salon, salon.mesas[0], 2);
      await pedir(salon, principal.id, {
        lines: [{ productId: tacos.productId, quantity: 3, seat: 1 }],
      });
      const otra = await abrir(salon, salon.mesas[1], 2);
      await pedir(salon, otra.id, {
        lines: [
          { productId: tacos.productId, quantity: 2, seat: 2 },
          { productId: agua.productId, quantity: 4, seat: null },
        ],
      });
      const comprometido = () =>
        prisma.withTenantContext(salon.tenantId, async (tx) =>
          (await renglonesComprometidos(tx, salon.tenantId, salon.centro))
            .map((r) => `${r.id}:${r.productId}:${r.quantityBase.toString()}`)
            .sort(),
        );
      const antes = await comprometido();
      expect(antes).toHaveLength(3);

      await unir(salon, principal.id, salon.mesas[1]);

      expect(await comprometido()).toEqual(antes);
    });

    it("en un negocio de Canadá, el motivo de la fusionada va en inglés, como sus folios", async () => {
      const canada = await negocioConSalon(prisma, { country: "CA", taxMode: "excluded" });
      const principal = await abrir(canada, canada.mesas[0]);
      const otra = await abrir(canada, canada.mesas[1]);
      expect(principal.folio).toBe("TAB-000001");

      await unir(canada, principal.id, canada.mesas[1]);
      expect(await orders.get(canada.duena, TODAS, otra.id)).toMatchObject({
        status: "canceled",
        cancelReason: "Joined to tab TAB-000001",
      });
    });
  });

  describe("la ocupación es derivada", () => {
    it("cancelar la principal libera sus mesas unidas; el puntero viejo no ocupa nada y se limpia al abrir la mesa", async () => {
      const salon = await negocioConSalon(prisma);
      const cuenta = await abrir(salon, salon.mesas[0]);
      await unir(salon, cuenta.id, salon.mesas[1]);
      await unir(salon, cuenta.id, salon.mesas[2]);
      await orders.cancel(
        salon.duena,
        TODAS,
        cuenta.id,
        reasonSchema.parse({ reason: "Se fueron" }),
        META,
      );

      expect((await salonDe(salon)).map((m) => [m.name, m.state, m.joinedTo])).toEqual([
        ["Mesa 1", "free", null],
        ["Mesa 2", "free", null],
        ["Mesa 3", "free", null],
        ["Terraza", "free", null],
      ]);
      // El puntero sigue escrito, pero no ocupa nada.
      expect(await punteroDe(salon, salon.mesas[1])).toBe(cuenta.id);
      expect((await orders.get(salon.duena, TODAS, cuenta.id)).joinedTables).toEqual([]);

      // Abrir la mesa lo limpia; unirla a otra cuenta lo pisa.
      await expect(abrir(salon, salon.mesas[1])).resolves.toMatchObject({ status: "open" });
      expect(await punteroDe(salon, salon.mesas[1])).toBeNull();
      const nueva = await abrir(salon, salon.mesas[0]);
      await expect(unir(salon, nueva.id, salon.mesas[2])).resolves.toMatchObject({
        joinedTables: [{ id: salon.mesas[2] }],
      });
      expect(await punteroDe(salon, salon.mesas[2])).toBe(nueva.id);
    });

    it("el salón cuesta las mismas consultas con una mesa ocupada que con cinco, dos de ellas unidas", async () => {
      const ocupacion = new TableOccupancyService();
      /** Cuántas veces el salón le pregunta a la base para pintar `tableIds`. */
      const consultasDelSalon = async (salon: Salon, tableIds: string[]) => {
        let consultas = 0;
        await prisma.withTenantContext(salon.tenantId, async (tx) => {
          const espia = new Proxy(tx, {
            get(objetivo, nombre) {
              const valor = Reflect.get(objetivo, nombre);
              if (typeof valor === "function") {
                return (...args: unknown[]) => {
                  consultas++;
                  return (valor as (...a: unknown[]) => unknown).apply(objetivo, args);
                };
              }
              if (typeof valor === "object" && valor !== null) {
                return new Proxy(valor, {
                  get(modelo, operacion) {
                    const fn = Reflect.get(modelo, operacion);
                    return typeof fn === "function"
                      ? (...args: unknown[]) => {
                          consultas++;
                          return (fn as (...a: unknown[]) => unknown).apply(modelo, args);
                        }
                      : fn;
                  },
                });
              }
              return valor;
            },
          }) as Prisma.TransactionClient;
          const ocupadas = await ocupacion.occupancyOf(espia, salon.tenantId, tableIds);
          expect(ocupadas.size).toBeGreaterThan(0);
        });
        return consultas;
      };

      const chico = await negocioConSalon(prisma);
      await abrir(chico, chico.mesas[0]);
      const unaOcupada = await consultasDelSalon(chico, [...chico.mesas]);

      const grande = await negocioConSalon(prisma);
      const extra = await prisma.withTenantContext(grande.tenantId, (tx) =>
        Promise.all(
          ["Mesa 4", "Mesa 5"].map((name) =>
            tx.restaurantTable.create({
              data: {
                tenantId: grande.tenantId,
                warehouseId: grande.centro,
                name,
                seats: 4,
                createdBy: grande.duena.userId,
              },
              select: { id: true },
            }),
          ),
        ),
      );
      const [m4, m5] = extra.map((m) => m.id);
      const a = await abrir(grande, grande.mesas[0]);
      const b = await abrir(grande, grande.mesas[1]);
      await abrir(grande, m4 ?? "");
      await unir(grande, a.id, grande.mesas[2]);
      await unir(grande, b.id, m5 ?? "");
      const cincoOcupadas = await consultasDelSalon(grande, [...grande.mesas, m4 ?? "", m5 ?? ""]);

      expect(cincoOcupadas).toBe(unaOcupada);
    });
  });
});
