import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import {
  almacenInicial,
  bearer,
  cargarStock,
  crearProducto,
  registerTenant,
  type TenantFixture,
} from "./support/billing-scenario";
import { usuarioConRol } from "./support/medical-clinic-scenario";
import {
  abrirCuenta,
  cobrar,
  conPlazo,
  crearMesa,
  dividir,
  encenderMesas,
  esperarEnFila,
  paraVender,
  pedirRonda,
  retenerCandado,
  retenerCuenta,
} from "./support/restaurant-http";
import { startTestApp } from "./support/start-test-app";

/**
 * F9-RESTO-35 y 36 — cambiar las personas de una cuenta abierta y unir
 * mesas, por HTTP.
 *
 * Carlos (2026-11-28): «Y que tal si el cliente quiere juntar dos mesas? […]
 * O que tal si es la misma mesa pero arriman otra silla para que quepa una
 * persona extra». Los lugares de la mesa son referencia: la cuenta acepta de
 * 1 a 30 personas, y no se quita a una persona que tiene algo pedido (lo
 * cuida el `FOR UPDATE` de la cuenta, el mismo candado con que la ronda
 * revisa la persona). Unir una mesa la deja ocupada por la cuenta principal
 * hasta que esa cuenta se cierre o se cancele; si tenía su propia cuenta, se
 * suma a esta.
 *
 * Las carreras se fuerzan sin pausas a ciegas: otra transacción retiene la
 * fila que las dos peticiones van a pedir, la prueba espera a verlas formadas
 * detrás de ella (`esperarEnFila`) y la suelta.
 */
describe("Restaurante: personas de la cuenta y unir mesas (F9-RESTO-35 y 36)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());

  interface Restaurante {
    duena: TenantFixture;
    almacen: string;
    productoId: string;
  }

  /** Un negocio en prueba Plus con mesas encendidas y un platillo con existencias. */
  async function restaurante(prefijo: string): Promise<Restaurante> {
    const duena = await registerTenant(app, prefijo);
    await encenderMesas(app, duena.token);
    const almacen = await almacenInicial(prisma, duena.tenantId);
    const productoId = (await crearProducto(app, duena.token, 90)).id;
    await cargarStock(app, duena.token, almacen, productoId, 100);
    return { duena, almacen, productoId };
  }

  const cambiarPersonas = (token: string, orderId: string, guests: unknown) =>
    http()
      .patch(`/restaurant/orders/${orderId}/guests`)
      .set("Authorization", bearer(token))
      .send({ guests });

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await startTestApp(app);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  describe("cambiar las personas", () => {
    it("el Cajero arrima una silla (200) y la ronda ya acepta a la persona nueva; el Viewer no (403); 31 es 400", async () => {
      const r = await restaurante("resto-guests");
      const cajero = await usuarioConRol(app, r.duena, "seller", "resto-guests-cajero");
      const viewer = await usuarioConRol(app, r.duena, "viewer", "resto-guests-viewer");
      const mesa = await crearMesa(app, r.duena.token, r.almacen);
      const orderId = await abrirCuenta(app, cajero, mesa, 2);

      const subida = await cambiarPersonas(cajero, orderId, 3).expect(200);
      expect(subida.body).toMatchObject({ id: orderId, guests: 3, joinedTables: [] });
      await pedirRonda(app, cajero, orderId, [{ productId: r.productoId, quantity: 1, seat: 3 }]);

      const negada = await cambiarPersonas(viewer, orderId, 4).expect(403);
      expect(negada.body).toMatchObject({ code: "auth.forbidden" });
      const fuera = await cambiarPersonas(cajero, orderId, 31).expect(400);
      expect(fuera.body).toMatchObject({ code: "restaurant.invalid_body" });
      await cambiarPersonas(cajero, orderId, 0).expect(400);
    });

    it("quitar a la persona que tiene algo pedido es 422 con su texto, y la cuenta sigue con sus personas", async () => {
      const r = await restaurante("resto-guests-422");
      const mesa = await crearMesa(app, r.duena.token, r.almacen);
      const orderId = await abrirCuenta(app, r.duena.token, mesa, 3);
      await pedirRonda(app, r.duena.token, orderId, [
        { productId: r.productoId, quantity: 1, seat: 3 },
      ]);

      const res = await cambiarPersonas(r.duena.token, orderId, 2).expect(422);
      expect(res.body).toMatchObject({
        code: "restaurant.guests_below_seats",
        message: "Hay cosas pedidas para la persona 3: pásalas a otra persona antes de quitarla.",
      });
      const leida = await http()
        .get(`/restaurant/orders/${orderId}`)
        .set("Authorization", bearer(r.duena.token))
        .expect(200);
      expect((leida.body as { guests: number }).guests).toBe(3);
    });

    /** F10-BRANCHTAG: el mesero no puede leer las sucursales; la cuenta le dice la suya. */
    it("la cuenta dice el nombre de su sucursal", async () => {
      const r = await restaurante("resto-order-branch");
      const mesa = await crearMesa(app, r.duena.token, r.almacen);
      const orderId = await abrirCuenta(app, r.duena.token, mesa, 2);
      const { name } = await prisma.withTenantContext(r.duena.tenantId, (tx) =>
        tx.warehouse.findUniqueOrThrow({ where: { id: r.almacen }, select: { name: true } }),
      );

      const leida = await http()
        .get(`/restaurant/orders/${orderId}`)
        .set("Authorization", bearer(r.duena.token))
        .expect(200);
      expect(leida.body).toMatchObject({ warehouseId: r.almacen, warehouseName: name });
    });

    /**
     * La ronda para la persona 3 y quitar a la persona 3 llegan juntas. Otra
     * transacción retiene la cuenta: la ronda llega primero a su candado y
     * quitar la persona se forma detrás. Al soltar, la ronda guarda su
     * renglón y quitar la persona lo VE bajo el candado: 422. Si quitar la
     * persona revisara los renglones antes de tomar la cuenta, contestaría
     * 200 y dejaría un renglón de una persona que ya no está en la mesa.
     */
    it("una ronda para la persona 3 y bajar a 2 al mismo tiempo: se forman en la cuenta y bajar responde 422", async () => {
      const r = await restaurante("resto-guests-race");
      const mesa = await crearMesa(app, r.duena.token, r.almacen);
      const orderId = await abrirCuenta(app, r.duena.token, mesa, 3);

      const candado = await retenerCuenta(prisma, r.duena.tenantId, orderId);
      const ronda = http()
        .post(`/restaurant/orders/${orderId}/lines`)
        .set("Authorization", bearer(r.duena.token))
        .send({ lines: [{ productId: r.productoId, quantity: 1, seat: 3 }] })
        .then((res) => res);
      await esperarEnFila(prisma, candado.pid, 1);
      const bajar = cambiarPersonas(r.duena.token, orderId, 2).then((res) => res);
      await esperarEnFila(prisma, candado.pid, 2);
      await candado.soltar();
      const [rr, rb] = await conPlazo(Promise.all([ronda, bajar]), 15_000, "la ronda y bajar");

      expect({
        ronda: rr.status,
        bajar: rb.status,
        codigo: (rb.body as { code?: string }).code,
      }).toEqual({ ronda: 201, bajar: 422, codigo: "restaurant.guests_below_seats" });
      const guardada = await prisma.withTenantContext(r.duena.tenantId, (tx) =>
        tx.restaurantOrder.findUniqueOrThrow({
          where: { id: orderId },
          select: { guests: true, lines: { select: { seat: true } } },
        }),
      );
      expect(guardada).toEqual({ guests: 3, lines: [{ seat: 3 }] });
    }, 60_000);
  });

  describe("unir mesas (F9-RESTO-36)", () => {
    const unir = (token: string, orderId: string, tableId: string) =>
      http()
        .post(`/restaurant/orders/${orderId}/join`)
        .set("Authorization", bearer(token))
        .send({ tableId });
    const salon = async (r: Restaurante) =>
      (
        await http()
          .get(`/restaurant/tables?warehouseId=${r.almacen}`)
          .set("Authorization", bearer(r.duena.token))
          .expect(200)
      ).body as {
        id: string;
        name: string;
        state: string;
        order: { id: string } | null;
        joinedTo: { orderId: string; folio: string; tableName: string } | null;
      }[];
    const puntero = async (r: Restaurante, tableId: string) =>
      (
        await prisma.withTenantContext(r.duena.tenantId, (tx) =>
          tx.restaurantTable.findUniqueOrThrow({
            where: { id: tableId },
            select: { joinedToOrderId: true },
          }),
        )
      ).joinedToOrderId;
    const abiertasEn = (r: Restaurante, tableId: string) =>
      prisma.withTenantContext(r.duena.tenantId, (tx) =>
        tx.restaurantOrder.count({ where: { tableId, status: "open" } }),
      );

    it("el Cajero une (200) y el salón pinta «Unida a Mesa 1»; abrirla es 409 con la principal; separar (200) la libera; el Viewer no une (403)", async () => {
      const r = await restaurante("resto-join");
      const cajero = await usuarioConRol(app, r.duena, "seller", "resto-join-cajero");
      const viewer = await usuarioConRol(app, r.duena, "viewer", "resto-join-viewer");
      const m1 = await crearMesa(app, r.duena.token, r.almacen, "Mesa 1");
      const m2 = await crearMesa(app, r.duena.token, r.almacen, "Mesa 2");
      const orderId = await abrirCuenta(app, cajero, m1, 2);

      const unida = await unir(cajero, orderId, m2).expect(200);
      expect(unida.body).toMatchObject({
        id: orderId,
        folio: "CTA-000001",
        joinedTables: [{ id: m2, name: "Mesa 2" }],
      });
      expect(await salon(r)).toEqual([
        expect.objectContaining({ id: m1, state: "occupied", joinedTo: null }),
        expect.objectContaining({
          id: m2,
          state: "occupied",
          order: expect.objectContaining({ id: orderId, folio: "CTA-000001" }),
          joinedTo: { orderId, folio: "CTA-000001", tableName: "Mesa 1" },
        }),
      ]);

      const ocupada = await http()
        .post("/restaurant/orders")
        .set("Authorization", bearer(cajero))
        .send({ tableId: m2, guests: 2 })
        .expect(409);
      expect(ocupada.body).toMatchObject({
        code: "restaurant.table_busy",
        message: "La mesa ya tiene abierta la cuenta CTA-000001.",
        folio: "CTA-000001",
        orderId,
      });
      await unir(viewer, orderId, m2).expect(403);

      const separada = await http()
        .delete(`/restaurant/orders/${orderId}/join/${m2}`)
        .set("Authorization", bearer(cajero))
        .expect(200);
      expect(separada.body).toMatchObject({ joinedTables: [] });
      expect((await salon(r)).find((m) => m.id === m2)).toMatchObject({
        state: "free",
        joinedTo: null,
      });
      const otraVez = await http()
        .delete(`/restaurant/orders/${orderId}/join/${m2}`)
        .set("Authorization", bearer(cajero))
        .expect(404);
      expect(otraVez.body).toMatchObject({
        code: "restaurant.table_not_joined",
        message: "Esa mesa no está unida a esta cuenta.",
      });
    });

    it("sus 409 y 422 llegan con su texto: unida a otra cuenta, ya pidió la cuenta, más de 30 personas", async () => {
      const r = await restaurante("resto-join-err");
      const [m1, m2, m3, m4] = [
        await crearMesa(app, r.duena.token, r.almacen, "Mesa 1"),
        await crearMesa(app, r.duena.token, r.almacen, "Mesa 2"),
        await crearMesa(app, r.duena.token, r.almacen, "Mesa 3"),
        await crearMesa(app, r.duena.token, r.almacen, "Mesa 4"),
      ];
      const a = await abrirCuenta(app, r.duena.token, m1, 20);
      const b = await abrirCuenta(app, r.duena.token, m2, 2);
      await unir(r.duena.token, a, m3).expect(200);

      const unidaAOtra = await unir(r.duena.token, b, m3).expect(409);
      expect(unidaAOtra.body).toMatchObject({
        code: "restaurant.table_joined",
        message: "La mesa ya está unida a la cuenta CTA-000001.",
        folio: "CTA-000001",
        orderId: a,
      });

      await pedirRonda(app, r.duena.token, b, [{ productId: r.productoId, quantity: 1, seat: 1 }]);
      await dividir(app, r.duena.token, b, { mode: "single" });
      const conCuenta = await unir(r.duena.token, a, m2).expect(409);
      expect(conCuenta.body).toMatchObject({
        code: "restaurant.join_has_checks",
        message:
          "La cuenta CTA-000002 de esa mesa ya pidió la cuenta: cóbrala o rehaz su división antes de unirla.",
      });

      await abrirCuenta(app, r.duena.token, m4, 11);
      const muchas = await unir(r.duena.token, a, m4).expect(422);
      expect(muchas.body).toMatchObject({
        code: "restaurant.too_many_guests",
        message: "Una cuenta es de 30 personas como mucho.",
      });
    });

    it("la venta de la última cuenta a pagar cierra la principal y sus mesas unidas quedan libres solas", async () => {
      const r = await restaurante("resto-join-sale");
      const m1 = await crearMesa(app, r.duena.token, r.almacen, "Mesa 1");
      const m2 = await crearMesa(app, r.duena.token, r.almacen, "Mesa 2");
      await http()
        .post("/pos/session")
        .set("Authorization", bearer(r.duena.token))
        .send({})
        .expect(201);
      const a = await abrirCuenta(app, r.duena.token, m1, 2);
      await pedirRonda(app, r.duena.token, a, [{ productId: r.productoId, quantity: 1, seat: 1 }]);
      // La mesa 2 trae su propia cuenta y se suma: su renglón se cobra en la misma cuenta.
      const b = await abrirCuenta(app, r.duena.token, m2, 2);
      await pedirRonda(app, r.duena.token, b, [{ productId: r.productoId, quantity: 2, seat: 2 }]);
      await unir(r.duena.token, a, m2).expect(200);

      const cuenta = await dividir(app, r.duena.token, a, { mode: "single" });
      expect((await salon(r)).map((m) => [m.id, m.state])).toEqual([
        [m1, "billing"],
        [m2, "billing"],
      ]);
      const carga = await paraVender(app, r.duena.token, cuenta.checks[0]?.folio ?? "");
      expect(carga.lines.map((l) => l.quantity)).toEqual(["1", "2"]);
      await cobrar(app, r.duena.token, carga).expect(201);

      expect((await salon(r)).map((m) => [m.id, m.state, m.joinedTo])).toEqual([
        [m1, "free", null],
        [m2, "free", null],
      ]);
      const leida = await http()
        .get(`/restaurant/orders/${a}`)
        .set("Authorization", bearer(r.duena.token))
        .expect(200);
      expect(leida.body).toMatchObject({ status: "closed", joinedTables: [] });
      // Lo que se cobró de cada renglón suma lo que cobró la cuenta a pagar.
      const cerrada = leida.body as {
        seats: { lines: { chargedTotal: string | null }[] }[];
        checks: { total: string }[];
      };
      const cobrados = cerrada.seats.flatMap((s) => s.lines.map((l) => l.chargedTotal));
      expect(cobrados.every((c) => c !== null)).toBe(true);
      expect(cobrados.reduce((suma, c) => suma + Number(c), 0).toFixed(2)).toBe(
        cerrada.checks[0]?.total,
      );
      // La mesa 2 se abre como cualquier otra: el puntero viejo se limpia.
      await abrirCuenta(app, r.duena.token, m2, 2);
      expect(await puntero(r, m2)).toBeNull();
    }, 60_000);

    /**
     * Dos meseros unen A←B y B←A al mismo tiempo. Otra transacción retiene
     * las dos cuentas: los dos se forman detrás de ella. Como cada uno toma
     * las dos cuentas en orden de id, se forman en la MISMA; el primero suma
     * B a A y el segundo encuentra la suya ya cancelada: 409. Si cada uno
     * tomara primero la suya, tendrían una cada uno y esperarían la del otro:
     * Postgres abortaría a uno (40P01) y alguien recibiría un 500.
     */
    it("A←B contra B←A al mismo tiempo: uno suma las cuentas (200) y el otro recibe 409 restaurant.order_not_open, nunca 500", async () => {
      const r = await restaurante("resto-join-cruce");
      const ta = await crearMesa(app, r.duena.token, r.almacen, "Mesa 1");
      const tb = await crearMesa(app, r.duena.token, r.almacen, "Mesa 2");
      const a = await abrirCuenta(app, r.duena.token, ta, 2);
      const b = await abrirCuenta(app, r.duena.token, tb, 2);
      await pedirRonda(app, r.duena.token, a, [{ productId: r.productoId, quantity: 1, seat: 1 }]);
      await pedirRonda(app, r.duena.token, b, [{ productId: r.productoId, quantity: 1, seat: 2 }]);

      const candado = await retenerCandado(
        prisma,
        r.duena.tenantId,
        (tx) =>
          tx.$queryRaw`SELECT id FROM restaurant_orders WHERE id IN (${a}::uuid, ${b}::uuid) ORDER BY id FOR UPDATE`,
      );
      const primero = unir(r.duena.token, a, tb).then((res) => res);
      await esperarEnFila(prisma, candado.pid, 1);
      const segundo = unir(r.duena.token, b, ta).then((res) => res);
      await esperarEnFila(prisma, candado.pid, 2);
      await candado.soltar();
      const [r1, r2] = await conPlazo(Promise.all([primero, segundo]), 15_000, "los dos meseros");

      expect({
        primero: r1.status,
        segundo: r2.status,
        codigo: (r2.body as { code?: string }).code,
      }).toEqual({ primero: 200, segundo: 409, codigo: "restaurant.order_not_open" });
      const cuentas = await prisma.withTenantContext(r.duena.tenantId, (tx) =>
        tx.restaurantOrder.findMany({
          where: { id: { in: [a, b] } },
          select: { id: true, status: true, guests: true, lines: { select: { seat: true } } },
        }),
      );
      expect(cuentas.find((c) => c.id === a)).toMatchObject({
        status: "open",
        guests: 4,
        lines: expect.arrayContaining([{ seat: 1 }, { seat: 4 }]),
      });
      expect(cuentas.find((c) => c.id === b)).toMatchObject({ status: "canceled", lines: [] });
      expect(await puntero(r, tb)).toBe(a);
      expect(await puntero(r, ta)).toBeNull();
    }, 60_000);

    /**
     * Abrir la mesa B y unirla a la cuenta A llegan juntas. Otra transacción
     * retiene la fila de la mesa: abrir la toma ANTES de insertar su cuenta,
     * así que el que llega segundo lee lo que dejó el primero. Nunca queda la
     * mesa con su propia cuenta y unida a otra a la vez.
     */
    const carreras = [
      { primero: "unir", unir: 200, abrir: 409 },
      { primero: "abrir", unir: 409, abrir: 201 },
    ] as const;
    for (const caso of carreras) {
      it(`abrir la mesa B contra unirla a A, con ${caso.primero} primero: ${caso.primero} gana y el otro recibe 409 restaurant.table_busy`, async () => {
        const r = await restaurante(`resto-join-abrir-${caso.primero}`);
        const ta = await crearMesa(app, r.duena.token, r.almacen, "Mesa 1");
        const tb = await crearMesa(app, r.duena.token, r.almacen, "Mesa 2");
        const a = await abrirCuenta(app, r.duena.token, ta, 2);

        const candado = await retenerCandado(
          prisma,
          r.duena.tenantId,
          (tx) => tx.$queryRaw`SELECT id FROM restaurant_tables WHERE id = ${tb}::uuid FOR UPDATE`,
        );
        const pedirUnir = () => unir(r.duena.token, a, tb).then((res) => res);
        const pedirAbrir = () =>
          http()
            .post("/restaurant/orders")
            .set("Authorization", bearer(r.duena.token))
            .send({ tableId: tb, guests: 2 })
            .then((res) => res);
        const primera = caso.primero === "unir" ? pedirUnir() : pedirAbrir();
        await esperarEnFila(prisma, candado.pid, 1);
        const segunda = caso.primero === "unir" ? pedirAbrir() : pedirUnir();
        await esperarEnFila(prisma, candado.pid, 2);
        await candado.soltar();
        const [p, s2] = await conPlazo(Promise.all([primera, segunda]), 15_000, "abrir y unir");
        const [ru, ra] = caso.primero === "unir" ? [p, s2] : [s2, p];

        expect({ unir: ru.status, abrir: ra.status }).toEqual({
          unir: caso.unir,
          abrir: caso.abrir,
        });
        const perdedora = caso.primero === "unir" ? ra : ru;
        const ganadoraId = caso.primero === "unir" ? a : (ra.body as { id: string }).id;
        expect(perdedora.body).toMatchObject({
          code: "restaurant.table_busy",
          orderId: ganadoraId,
        });
        const [abiertas, apunta] = [await abiertasEn(r, tb), await puntero(r, tb)];
        expect({ abiertas, apunta }).toEqual(
          caso.primero === "unir" ? { abiertas: 0, apunta: a } : { abiertas: 1, apunta: null },
        );
      }, 60_000);
    }

    /**
     * F9-RESTO-41 — desactivar (o borrar) la mesa B y unirla a la cuenta A
     * llegan juntas. Otra transacción retiene la fila de la mesa: desactivar y
     * borrar la toman ANTES de leer su ocupación, y unir revisa bajo ella que
     * siga activa, así que el que llega segundo lee lo que dejó el primero. La
     * mesa nunca queda unida e inactiva. Para borrar, B ya tuvo una cuenta (la
     * canceló): con historial, borrar la desactiva.
     */
    const contraUnir = [
      { accion: "desactivar", primero: "unir", unir: 200, otra: 409 },
      { accion: "desactivar", primero: "desactivar", unir: 422, otra: 200 },
      { accion: "borrar", primero: "unir", unir: 200, otra: 409 },
      { accion: "borrar", primero: "borrar", unir: 422, otra: 200 },
    ] as const;
    for (const caso of contraUnir) {
      const codigo =
        caso.primero === "unir" ? "restaurant.table_occupied" : "restaurant.table_inactive";
      it(`${caso.accion} la mesa B contra unirla a A, con ${caso.primero} primero: el otro recibe ${caso.primero === "unir" ? caso.otra : caso.unir} ${codigo}`, async () => {
        const r = await restaurante(`resto-join-${caso.accion}-${caso.primero}`);
        const ta = await crearMesa(app, r.duena.token, r.almacen, "Mesa 1");
        const tb = await crearMesa(app, r.duena.token, r.almacen, "Mesa 2");
        if (caso.accion === "borrar") {
          const vieja = await abrirCuenta(app, r.duena.token, tb, 1);
          await http()
            .post(`/restaurant/orders/${vieja}/cancel`)
            .set("Authorization", bearer(r.duena.token))
            .send({ reason: "se fueron sin pedir" })
            .expect(200);
        }
        const a = await abrirCuenta(app, r.duena.token, ta, 2);

        const candado = await retenerCandado(
          prisma,
          r.duena.tenantId,
          (tx) => tx.$queryRaw`SELECT id FROM restaurant_tables WHERE id = ${tb}::uuid FOR UPDATE`,
        );
        const pedirUnir = () => unir(r.duena.token, a, tb).then((res) => res);
        const pedirOtra = () =>
          (caso.accion === "desactivar"
            ? http()
                .patch(`/restaurant/tables/${tb}`)
                .set("Authorization", bearer(r.duena.token))
                .send({ isActive: false })
            : http().delete(`/restaurant/tables/${tb}`).set("Authorization", bearer(r.duena.token))
          ).then((res) => res);
        const primera = caso.primero === "unir" ? pedirUnir() : pedirOtra();
        await esperarEnFila(prisma, candado.pid, 1);
        const segunda = caso.primero === "unir" ? pedirOtra() : pedirUnir();
        await esperarEnFila(prisma, candado.pid, 2);
        await candado.soltar();
        const [p, s2] = await conPlazo(
          Promise.all([primera, segunda]),
          15_000,
          `${caso.accion} y unir`,
        );
        const [ru, ro] = caso.primero === "unir" ? [p, s2] : [s2, p];

        expect({ unir: ru.status, otra: ro.status }).toEqual({ unir: caso.unir, otra: caso.otra });
        expect((caso.primero === "unir" ? ro : ru).body).toMatchObject({ code: codigo });
        if (caso.accion === "borrar" && caso.primero === "borrar") {
          expect(ro.body).toMatchObject({ outcome: "deactivated" });
        }
        const mesa = await prisma.withTenantContext(r.duena.tenantId, (tx) =>
          tx.restaurantTable.findUniqueOrThrow({
            where: { id: tb },
            select: { isActive: true, joinedToOrderId: true },
          }),
        );
        expect(mesa).toEqual(
          caso.primero === "unir"
            ? { isActive: true, joinedToOrderId: a }
            : { isActive: false, joinedToOrderId: null },
        );
      }, 60_000);
    }
  });
});
