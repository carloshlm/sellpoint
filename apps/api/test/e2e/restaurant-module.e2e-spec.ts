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
  makePlatformAdmin,
  registerTenant,
  setTenantMarket,
  type TenantFixture,
} from "./support/billing-scenario";
import { usuarioConRol } from "./support/medical-clinic-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F9-RESTO — el módulo Restaurante por HTTP: tenerlo y encenderlo.
 *
 * El módulo es DE PLAN desde Plus (F9-RESTO-02), así que lo trae todo negocio
 * en prueba, también una farmacia. Por eso, además de tenerlo, el negocio lo
 * ENCIENDE con «Usar mesas y cuentas» (F9-RESTO-32): nace apagado, solo se
 * enciende con el módulo (402 si no) y apagarlo siempre se puede.
 *
 * Sin el MÓDULO, cada ruta del módulo responde 402, también las lecturas
 * (ley 5). Con el módulo y el interruptor apagado, las mesas y la
 * configuración se siguen leyendo y configurando (molde de las órdenes de
 * compra): el interruptor lo exige el menú del web y, en el API, abrir una
 * cuenta (F9-RESTO-09).
 */
describe("Restaurante: tener el módulo y encenderlo (F9-RESTO)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: TenantFixture;
  const http = () => request(app.getHttpServer());

  const usesRestaurantDe = async (token: string) => {
    const perfil = await http().get("/tenants/me").set("Authorization", bearer(token)).expect(200);
    const me = await http().get("/me").set("Authorization", bearer(token)).expect(200);
    return {
      perfil: (perfil.body as { usesRestaurant: boolean }).usesRestaurant,
      me: (me.body as { tenant: { usesRestaurant: boolean } }).tenant.usesRestaurant,
    };
  };

  /** Un negocio en Pro: el plan lo cambia el dueño de la plataforma, como en producción. */
  const negocioEnPro = async (prefix: string): Promise<TenantFixture> => {
    const negocio = await registerTenant(app, prefix);
    await setTenantMarket(prisma, negocio.tenantId, "MX");
    await http()
      .patch(`/admin/billing/tenants/${negocio.tenantId}/subscription`)
      .set("Authorization", bearer(admin.token))
      .send({ planCode: "pro", reason: "e2e restaurante en Pro" })
      .expect(200);
    return negocio;
  };

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await startTestApp(app);
    prisma = app.get(PrismaService);

    admin = await registerTenant(app, "resto-admin");
    await makePlatformAdmin(app, prisma, admin);
  });

  afterAll(async () => {
    await app.close();
  });

  describe("«Usar mesas y cuentas» (F9-RESTO-32)", () => {
    it("nace apagado aunque el negocio en prueba Plus ya tenga el módulo", async () => {
      const negocio = await registerTenant(app, "resto-off");
      const me = await http().get("/me").set("Authorization", bearer(negocio.token)).expect(200);
      expect((me.body as { subscription: { modules: string[] } }).subscription.modules).toContain(
        "restaurant",
      );
      expect(await usesRestaurantDe(negocio.token)).toEqual({ perfil: false, me: false });
    });

    it("con el módulo, PATCH lo enciende y GET /tenants/me y /me lo traen; apagarlo lo deja en false", async () => {
      const negocio = await registerTenant(app, "resto-on");

      const encendido = await http()
        .patch("/tenants/me")
        .set("Authorization", bearer(negocio.token))
        .send({ usesRestaurant: true })
        .expect(200);
      expect(encendido.body).toMatchObject({ usesRestaurant: true });
      expect(await usesRestaurantDe(negocio.token)).toEqual({ perfil: true, me: true });

      await http()
        .patch("/tenants/me")
        .set("Authorization", bearer(negocio.token))
        .send({ usesRestaurant: false })
        .expect(200);
      expect(await usesRestaurantDe(negocio.token)).toEqual({ perfil: false, me: false });
    });

    it("un negocio en Pro sin pacto no lo enciende: 402 billing.module_not_enabled y sigue apagado", async () => {
      const negocio = await negocioEnPro("resto-pro");

      const res = await http()
        .patch("/tenants/me")
        .set("Authorization", bearer(negocio.token))
        .send({ usesRestaurant: true })
        .expect(402);
      expect(res.body).toMatchObject({ code: "billing.module_not_enabled" });
      expect(await usesRestaurantDe(negocio.token)).toEqual({ perfil: false, me: false });

      // Apagarlo no pide el módulo: el asistente lo manda en `false` a todos.
      await http()
        .patch("/tenants/me")
        .set("Authorization", bearer(negocio.token))
        .send({ usesRestaurant: false })
        .expect(200);
    });
  });
  describe("las mesas por HTTP (F9-RESTO-06)", () => {
    const almacenDe = (negocio: TenantFixture) => almacenInicial(prisma, negocio.tenantId);

    it("sin el módulo (un Pro sin pacto) responde 402 también al LEER, y al dar de alta", async () => {
      const negocio = await negocioEnPro("resto-tables-pro");
      const almacen = await almacenDe(negocio);

      const lectura = await http()
        .get("/restaurant/tables")
        .set("Authorization", bearer(negocio.token))
        .expect(402);
      expect(lectura.body).toMatchObject({ code: "billing.module_not_enabled" });

      // La lista de sucursales del salón va detrás de la misma puerta.
      const sucursales = await http()
        .get("/restaurant/warehouses")
        .set("Authorization", bearer(negocio.token))
        .expect(402);
      expect(sucursales.body).toMatchObject({ code: "billing.module_not_enabled" });

      await http()
        .post("/restaurant/tables")
        .set("Authorization", bearer(negocio.token))
        .send({ warehouseId: almacen, name: "Mesa 1", seats: 4 })
        .expect(402);
    });

    it("la dueña arma el salón; el Cajero lo ve (200) pero no da de alta mesas (403)", async () => {
      const duena = await registerTenant(app, "resto-tables");
      const cajero = await usuarioConRol(app, duena, "seller", "resto-tables-cajero");
      const almacen = await almacenDe(duena);

      const alta = await http()
        .post("/restaurant/tables")
        .set("Authorization", bearer(duena.token))
        .send({ warehouseId: almacen, name: " Terraza ", seats: 6 })
        .expect(201);
      expect(alta.body).toEqual({
        id: expect.any(String),
        warehouseId: almacen,
        name: "Terraza",
        seats: 6,
        sortOrder: 1,
        isActive: true,
        state: "free",
        order: null,
        joinedTo: null,
      });

      const serie = await http()
        .post("/restaurant/tables/bulk")
        .set("Authorization", bearer(duena.token))
        .send({ warehouseId: almacen, count: 3, prefix: "Mesa", startAt: 1, seats: 4 })
        .expect(201);
      expect((serie.body as { created: { name: string }[] }).created.map((m) => m.name)).toEqual([
        "Mesa 1",
        "Mesa 2",
        "Mesa 3",
      ]);

      const salon = await http()
        .get(`/restaurant/tables?warehouseId=${almacen}&active=true`)
        .set("Authorization", bearer(cajero))
        .expect(200);
      expect((salon.body as { name: string }[]).map((m) => m.name)).toEqual([
        "Terraza",
        "Mesa 1",
        "Mesa 2",
        "Mesa 3",
      ]);

      const negada = await http()
        .post("/restaurant/tables")
        .set("Authorization", bearer(cajero))
        .send({ warehouseId: almacen, name: "Barra", seats: 2 })
        .expect(403);
      expect(negada.body).toMatchObject({ code: "auth.forbidden" });

      const borrada = await http()
        .delete(`/restaurant/tables/${(alta.body as { id: string }).id}`)
        .set("Authorization", bearer(duena.token))
        .expect(200);
      expect(borrada.body).toEqual({ outcome: "deleted" });
    });

    it("apagar «Usar mesas y cuentas» no borra las mesas: el salón sigue ahí al volver a encenderlo", async () => {
      const duena = await registerTenant(app, "resto-tables-switch");
      const almacen = await almacenDe(duena);
      const cambiar = (usesRestaurant: boolean) =>
        http()
          .patch("/tenants/me")
          .set("Authorization", bearer(duena.token))
          .send({ usesRestaurant })
          .expect(200);

      await cambiar(true);
      await http()
        .post("/restaurant/tables/bulk")
        .set("Authorization", bearer(duena.token))
        .send({ warehouseId: almacen, count: 2, prefix: "Mesa", startAt: 1, seats: 4 })
        .expect(201);
      await cambiar(false);
      await cambiar(true);

      const salon = await http()
        .get(`/restaurant/tables?warehouseId=${almacen}`)
        .set("Authorization", bearer(duena.token))
        .expect(200);
      expect((salon.body as { name: string }[]).map((m) => m.name)).toEqual(["Mesa 1", "Mesa 2"]);
    });
  });
  describe("la configuración por HTTP (F9-RESTO-07)", () => {
    it("el Cajero la lee (200) y no la cambia (403); la dueña sí, con un canal suyo", async () => {
      const duena = await registerTenant(app, "resto-settings");
      const cajero = await usuarioConRol(app, duena, "seller", "resto-settings-cajero");

      const deFabrica = await http()
        .get("/restaurant/settings")
        .set("Authorization", bearer(cajero))
        .expect(200);
      // F9-RESTO-34: la lectura trae `offered` (sin tipo, apagado y sin mesas: no).
      expect(deFabrica.body).toEqual({ useSeats: true, dineInChannelId: null, offered: false });

      const negada = await http()
        .put("/restaurant/settings")
        .set("Authorization", bearer(cajero))
        .send({ useSeats: false })
        .expect(403);
      expect(negada.body).toMatchObject({ code: "auth.forbidden" });

      const canal = await http()
        .post("/pos/sale-channels")
        .set("Authorization", bearer(duena.token))
        .send({ name: "En mesa", kind: "dine_in" })
        .expect(201);
      const canalId = (canal.body as { id: string }).id;
      const cambiada = await http()
        .put("/restaurant/settings")
        .set("Authorization", bearer(duena.token))
        .send({ dineInChannelId: canalId })
        .expect(200);
      expect(cambiada.body).toEqual({ useSeats: true, dineInChannelId: canalId });

      const leida = await http()
        .get("/restaurant/settings")
        .set("Authorization", bearer(cajero))
        .expect(200);
      expect(leida.body).toEqual({ useSeats: true, dineInChannelId: canalId, offered: false });
    });

    it("sin el módulo, leerla también es 402", async () => {
      const negocio = await negocioEnPro("resto-settings-pro");
      const res = await http()
        .get("/restaurant/settings")
        .set("Authorization", bearer(negocio.token))
        .expect(402);
      expect(res.body).toMatchObject({ code: "billing.module_not_enabled" });
    });
  });

  describe("la cuenta abierta por HTTP (F9-RESTO-09 a 13)", () => {
    /** Un negocio en prueba Plus con el interruptor encendido y una mesa en su sucursal. */
    const restauranteConMesa = async (prefix: string) => {
      const duena = await registerTenant(app, prefix);
      await http()
        .patch("/tenants/me")
        .set("Authorization", bearer(duena.token))
        .send({ usesRestaurant: true })
        .expect(200);
      const almacen = await almacenInicial(prisma, duena.tenantId);
      const mesa = await http()
        .post("/restaurant/tables")
        .set("Authorization", bearer(duena.token))
        .send({ warehouseId: almacen, name: "Mesa 1", seats: 4 })
        .expect(201);
      return { duena, almacen, mesaId: (mesa.body as { id: string }).id };
    };

    it("sin el módulo, la lista y la apertura responden 402", async () => {
      const negocio = await negocioEnPro("resto-orders-pro");
      const lista = await http()
        .get("/restaurant/orders")
        .set("Authorization", bearer(negocio.token))
        .expect(402);
      expect(lista.body).toMatchObject({ code: "billing.module_not_enabled" });
      await http()
        .post("/restaurant/orders")
        .set("Authorization", bearer(negocio.token))
        .send({ tableId: "6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d", guests: 2 })
        .expect(402);
    });

    it("con el módulo y el interruptor apagado, abrir una cuenta es 409 restaurant.not_enabled", async () => {
      const duena = await registerTenant(app, "resto-orders-off");
      const almacen = await almacenInicial(prisma, duena.tenantId);
      const mesa = await http()
        .post("/restaurant/tables")
        .set("Authorization", bearer(duena.token))
        .send({ warehouseId: almacen, name: "Mesa 1", seats: 4 })
        .expect(201);

      const res = await http()
        .post("/restaurant/orders")
        .set("Authorization", bearer(duena.token))
        .send({ tableId: (mesa.body as { id: string }).id, guests: 2 })
        .expect(409);
      expect(res.body).toMatchObject({
        code: "restaurant.not_enabled",
        message: "Este negocio no usa mesas y cuentas. Enciéndelas en Mi perfil.",
      });
    });

    it("el Cajero abre la cuenta (201) y el salón la ve ocupada; la misma mesa otra vez es 409 con el folio; el Viewer lee y no abre", async () => {
      const { duena, almacen, mesaId } = await restauranteConMesa("resto-orders");
      const cajero = await usuarioConRol(app, duena, "seller", "resto-orders-cajero");
      const viewer = await usuarioConRol(app, duena, "viewer", "resto-orders-viewer");

      const abierta = await http()
        .post("/restaurant/orders")
        .set("Authorization", bearer(cajero))
        .send({ tableId: mesaId, guests: 3 })
        .expect(201);
      const cuenta = abierta.body as { id: string; folio: string; guests: number; status: string };
      expect(cuenta).toMatchObject({ folio: "CTA-000001", guests: 3, status: "open" });

      const salon = await http()
        .get(`/restaurant/tables?warehouseId=${almacen}`)
        .set("Authorization", bearer(cajero))
        .expect(200);
      expect(salon.body).toEqual([
        expect.objectContaining({
          id: mesaId,
          state: "occupied",
          order: expect.objectContaining({ id: cuenta.id, folio: "CTA-000001", guests: 3 }),
        }),
      ]);

      const ocupada = await http()
        .post("/restaurant/orders")
        .set("Authorization", bearer(duena.token))
        .send({ tableId: mesaId, guests: 2 })
        .expect(409);
      expect(ocupada.body).toMatchObject({
        code: "restaurant.table_busy",
        message: "La mesa ya tiene abierta la cuenta CTA-000001.",
        folio: "CTA-000001",
        orderId: cuenta.id,
      });

      const leida = await http()
        .get(`/restaurant/orders/${cuenta.id}`)
        .set("Authorization", bearer(viewer))
        .expect(200);
      expect(leida.body).toMatchObject({ id: cuenta.id, folio: "CTA-000001" });
      const lista = await http()
        .get("/restaurant/orders?status=open")
        .set("Authorization", bearer(viewer))
        .expect(200);
      expect((lista.body as { items: { id: string }[] }).items.map((c) => c.id)).toEqual([
        cuenta.id,
      ]);
      const negada = await http()
        .post("/restaurant/orders")
        .set("Authorization", bearer(viewer))
        .send({ tableId: mesaId, guests: 2 })
        .expect(403);
      expect(negada.body).toMatchObject({ code: "auth.forbidden" });
    });

    it("el Cajero pide una ronda (201) por persona; una persona que no está en la mesa rechaza la ronda entera con 422; pedir no mueve el inventario (F9-RESTO-10)", async () => {
      const { duena, almacen, mesaId } = await restauranteConMesa("resto-round");
      const cajero = await usuarioConRol(app, duena, "seller", "resto-round-cajero");
      const platillo = await crearProducto(app, duena.token, 120);
      await cargarStock(app, duena.token, almacen, platillo.id, 20);
      const movimientos = () =>
        prisma.withTenantContext(duena.tenantId, (tx) =>
          tx.stockMovement.count({ where: { tenantId: duena.tenantId } }),
        );
      const antes = await movimientos();

      const abierta = await http()
        .post("/restaurant/orders")
        .set("Authorization", bearer(cajero))
        .send({ tableId: mesaId, guests: 3 })
        .expect(201);
      const orderId = (abierta.body as { id: string }).id;

      const ronda = await http()
        .post(`/restaurant/orders/${orderId}/lines`)
        .set("Authorization", bearer(cajero))
        .send({
          lines: [
            { productId: platillo.id, quantity: 2, seat: 1, note: "sin cebolla" },
            { productId: platillo.id, quantity: 1 },
          ],
        })
        .expect(201);
      expect(ronda.body).toMatchObject({
        id: orderId,
        estimatedTotal: "360.00",
        seats: [
          { seat: 1, estimatedTotal: "240.00", lines: [{ lineNo: 1, note: "sin cebolla" }] },
          { seat: null, estimatedTotal: "120.00", lines: [{ lineNo: 2 }] },
        ],
      });

      const rechazada = await http()
        .post(`/restaurant/orders/${orderId}/lines`)
        .set("Authorization", bearer(cajero))
        .send({
          lines: [
            { productId: platillo.id, quantity: 1, seat: 2 },
            { productId: platillo.id, quantity: 1, seat: 9 },
          ],
        })
        .expect(422);
      expect(rechazada.body).toMatchObject({
        code: "restaurant.seat_out_of_range",
        message: "La persona 9 no está en la mesa: la cuenta es de 3 personas.",
      });
      const leida = await http()
        .get(`/restaurant/orders/${orderId}`)
        .set("Authorization", bearer(cajero))
        .expect(200);
      expect(
        (leida.body as { seats: { lines: unknown[] }[] }).seats.flatMap((g) => g.lines),
      ).toHaveLength(2);
      expect(await movimientos()).toBe(antes);
    });

    it("corregir y anular un renglón por HTTP: PATCH cambia la cantidad; anular sin motivo es 422 y con motivo 200 (F9-RESTO-12)", async () => {
      const { duena, almacen, mesaId } = await restauranteConMesa("resto-fix");
      const cajero = await usuarioConRol(app, duena, "seller", "resto-fix-cajero");
      const platillo = await crearProducto(app, duena.token, 80);
      await cargarStock(app, duena.token, almacen, platillo.id, 10);
      const abierta = await http()
        .post("/restaurant/orders")
        .set("Authorization", bearer(cajero))
        .send({ tableId: mesaId, guests: 2 })
        .expect(201);
      const orderId = (abierta.body as { id: string }).id;
      const ronda = await http()
        .post(`/restaurant/orders/${orderId}/lines`)
        .set("Authorization", bearer(cajero))
        .send({ lines: [{ productId: platillo.id, quantity: 1, seat: 1 }] })
        .expect(201);
      const lineId = (ronda.body as { seats: { lines: { id: string }[] }[] }).seats[0]?.lines[0]
        ?.id as string;

      const corregida = await http()
        .patch(`/restaurant/orders/${orderId}/lines/${lineId}`)
        .set("Authorization", bearer(cajero))
        .send({ quantity: 3, note: "para llevar" })
        .expect(200);
      expect(corregida.body).toMatchObject({
        estimatedTotal: "240.00",
        seats: [{ seat: 1, lines: [{ id: lineId, quantity: "3", note: "para llevar" }] }],
      });

      const sinMotivo = await http()
        .post(`/restaurant/orders/${orderId}/lines/${lineId}/void`)
        .set("Authorization", bearer(cajero))
        .send({})
        .expect(422);
      expect(sinMotivo.body).toMatchObject({
        code: "restaurant.void_reason_required",
        message: "Explica por qué se anula el renglón.",
      });
      const anulada = await http()
        .post(`/restaurant/orders/${orderId}/lines/${lineId}/void`)
        .set("Authorization", bearer(cajero))
        .send({ reason: "Se equivocó de platillo" })
        .expect(200);
      expect(anulada.body).toMatchObject({
        estimatedTotal: "0.00",
        seats: [
          {
            seat: 1,
            lines: [{ id: lineId, state: "voided", voided: { reason: "Se equivocó de platillo" } }],
          },
        ],
      });
    });

    it("cambiar de mesa y cancelar por HTTP: la mesa vieja queda libre; cancelar sin motivo es 422 y con motivo libera la mesa (F9-RESTO-13)", async () => {
      const { duena, almacen, mesaId } = await restauranteConMesa("resto-move");
      const cajero = await usuarioConRol(app, duena, "seller", "resto-move-cajero");
      const otraMesa = (
        (
          await http()
            .post("/restaurant/tables")
            .set("Authorization", bearer(duena.token))
            .send({ warehouseId: almacen, name: "Mesa 2", seats: 4 })
            .expect(201)
        ).body as { id: string }
      ).id;
      const abierta = await http()
        .post("/restaurant/orders")
        .set("Authorization", bearer(cajero))
        .send({ tableId: mesaId, guests: 2 })
        .expect(201);
      const orderId = (abierta.body as { id: string }).id;

      const movida = await http()
        .post(`/restaurant/orders/${orderId}/move`)
        .set("Authorization", bearer(cajero))
        .send({ tableId: otraMesa })
        .expect(200);
      expect(movida.body).toMatchObject({ id: orderId, table: { id: otraMesa, name: "Mesa 2" } });
      const estados = async () =>
        (
          (
            await http()
              .get(`/restaurant/tables?warehouseId=${almacen}`)
              .set("Authorization", bearer(cajero))
              .expect(200)
          ).body as { name: string; state: string }[]
        ).map((m) => [m.name, m.state]);
      expect(await estados()).toEqual([
        ["Mesa 1", "free"],
        ["Mesa 2", "occupied"],
      ]);

      const sinMotivo = await http()
        .post(`/restaurant/orders/${orderId}/cancel`)
        .set("Authorization", bearer(cajero))
        .send({})
        .expect(422);
      expect(sinMotivo.body).toMatchObject({
        code: "restaurant.cancel_reason_required",
        message: "Explica por qué se cancela la cuenta.",
      });
      const cancelada = await http()
        .post(`/restaurant/orders/${orderId}/cancel`)
        .set("Authorization", bearer(cajero))
        .send({ reason: "Se fueron" })
        .expect(200);
      expect(cancelada.body).toMatchObject({ status: "canceled", cancelReason: "Se fueron" });
      expect(await estados()).toEqual([
        ["Mesa 1", "free"],
        ["Mesa 2", "free"],
      ]);
    });

    it("lo comprometido en otra mesa cuenta: lo que ya no alcanza es 422 con el nombre del producto (F9-RESTO-11)", async () => {
      const { duena, almacen, mesaId } = await restauranteConMesa("resto-committed");
      const otraMesa = await http()
        .post("/restaurant/tables")
        .set("Authorization", bearer(duena.token))
        .send({ warehouseId: almacen, name: "Mesa 2", seats: 4 })
        .expect(201);
      const platillo = await crearProducto(app, duena.token, 50);
      await cargarStock(app, duena.token, almacen, platillo.id, 3);
      const abrirEn = async (tableId: string) =>
        (
          (
            await http()
              .post("/restaurant/orders")
              .set("Authorization", bearer(duena.token))
              .send({ tableId, guests: 2 })
              .expect(201)
          ).body as { id: string }
        ).id;
      const pedirEn = (orderId: string, quantity: number) =>
        http()
          .post(`/restaurant/orders/${orderId}/lines`)
          .set("Authorization", bearer(duena.token))
          .send({ lines: [{ productId: platillo.id, quantity }] });

      await pedirEn(await abrirEn(mesaId), 3).expect(201);
      const rechazada = await pedirEn(
        await abrirEn((otraMesa.body as { id: string }).id),
        1,
      ).expect(422);
      expect(rechazada.body).toMatchObject({
        code: "restaurant.not_enough_stock",
        message:
          "Ya no alcanza «Paracetamol 500mg»: lo demás está comprometido en cuentas abiertas.",
        productId: platillo.id,
      });
    });
  });

  /**
   * F9-RESTO-34 — el backoffice enciende las mesas de un negocio en
   * particular: la ferretería que cobra por mesa no necesita cambiar de giro.
   * El API no mira el tipo de negocio; solo exige que el negocio tenga el
   * módulo, por su plan o pactado.
   */
  describe("el backoffice enciende las mesas (F9-RESTO-34)", () => {
    const interruptor = (tenantId: string) =>
      `/admin/billing/tenants/${tenantId}/modules/restaurant/switch`;

    const ferreteria = async (negocio: TenantFixture) => {
      await http()
        .patch("/tenants/me")
        .set("Authorization", bearer(negocio.token))
        .send({ businessType: "hardware" })
        .expect(200);
      return negocio;
    };

    const encender = (tenantId: string, on: boolean, reason = "La ferretería cobra en su barra") =>
      http()
        .patch(interruptor(tenantId))
        .set("Authorization", bearer(admin.token))
        .send({ on, reason });

    it("una ferretería en Plus queda encendida, su menú tiene el módulo y el expediente lo dice", async () => {
      const negocio = await ferreteria(await registerTenant(app, "resto-hardware-plus"));

      const res = await encender(negocio.tenantId, true).expect(200);

      expect(res.body).toEqual({ usesRestaurant: true });
      const me = await http().get("/me").set("Authorization", bearer(negocio.token)).expect(200);
      const cuerpo = me.body as {
        tenant: { usesRestaurant: boolean; businessType: string };
        subscription: { modules: string[] };
      };
      // Lo que pinta el menú «Restaurante»: el módulo y el interruptor.
      expect(cuerpo.tenant).toMatchObject({ usesRestaurant: true, businessType: "hardware" });
      expect(cuerpo.subscription.modules).toContain("restaurant");
      const expediente = await http()
        .get(`/admin/tenants/${negocio.tenantId}/overview`)
        .set("Authorization", bearer(admin.token))
        .expect(200);
      expect(
        (expediente.body as { tenant: { usesRestaurant: boolean } }).tenant.usesRestaurant,
      ).toBe(true);
    });

    it("una ferretería en Pro, con el pacto, queda encendida en un paso", async () => {
      const negocio = await ferreteria(await negocioEnPro("resto-hardware-pro"));

      const pacto = await http()
        .post(`/admin/billing/tenants/${negocio.tenantId}/modules`)
        .set("Authorization", bearer(admin.token))
        .send({ moduleKey: "restaurant", reason: "Cobra por mesa en su cafetería interna" })
        .expect(201);

      expect(pacto.body).toContain("restaurant");
      expect(await usesRestaurantDe(negocio.token)).toEqual({ perfil: true, me: true });
    });

    it("un negocio sin el módulo → 409 billing.module_not_enabled y sigue apagado", async () => {
      const negocio = await ferreteria(await negocioEnPro("resto-hardware-sin"));

      const res = await encender(negocio.tenantId, true).expect(409);

      expect(res.body).toMatchObject({ code: "billing.module_not_enabled" });
      expect(await usesRestaurantDe(negocio.token)).toEqual({ perfil: false, me: false });
    });

    it("el motivo es obligatorio: sin él, 400", async () => {
      const negocio = await registerTenant(app, "resto-switch-reason");
      await encender(negocio.tenantId, true, "  ").expect(400);
      await http()
        .patch(interruptor(negocio.tenantId))
        .set("Authorization", bearer(admin.token))
        .send({ on: true })
        .expect(400);
    });

    it("un negocio no se enciende las mesas con el interruptor del backoffice: 403", async () => {
      const negocio = await registerTenant(app, "resto-switch-self");
      await http()
        .patch(interruptor(negocio.tenantId))
        .set("Authorization", bearer(negocio.token))
        .send({ on: true, reason: "me lo enciendo yo" })
        .expect(403);
    });

    it("apagar no borra mesas, y el rastro guarda al administrador y el motivo", async () => {
      const negocio = await ferreteria(await registerTenant(app, "resto-hardware-off"));
      await encender(negocio.tenantId, true).expect(200);
      const almacen = await almacenInicial(prisma, negocio.tenantId);
      await http()
        .post("/restaurant/tables")
        .set("Authorization", bearer(negocio.token))
        .send({ warehouseId: almacen, name: "Barra 1", seats: 2 })
        .expect(201);

      await encender(negocio.tenantId, false, "Ya no cobra en la barra").expect(200);

      const mesas = await http()
        .get("/restaurant/tables")
        .set("Authorization", bearer(negocio.token))
        .expect(200);
      expect((mesas.body as { name: string }[]).map((m) => m.name)).toEqual(["Barra 1"]);
      const rastro = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.auditLog.findMany({
          where: { tenantId: negocio.tenantId, action: "tenant.restaurant_switch" },
          orderBy: { createdAt: "asc" },
          select: { userId: true, before: true, after: true },
        }),
      );
      expect(rastro).toEqual([
        {
          userId: admin.userId,
          before: { usesRestaurant: false },
          after: {
            usesRestaurant: true,
            reason: "La ferretería cobra en su barra",
            actor: { platformAdmin: true },
          },
        },
        {
          userId: admin.userId,
          before: { usesRestaurant: true },
          after: {
            usesRestaurant: false,
            reason: "Ya no cobra en la barra",
            actor: { platformAdmin: true },
          },
        },
      ]);
      // Mi perfil le sigue ofreciendo la tarjeta: ya tiene mesas (F9-RESTO-34, d).
      const configuracion = await http()
        .get("/restaurant/settings")
        .set("Authorization", bearer(negocio.token))
        .expect(200);
      expect(configuracion.body).toMatchObject({ offered: true });
    });

    it("GET /restaurant/settings dice offered: una ferretería apagada y sin mesas no; un restaurante sí", async () => {
      const ferre = await ferreteria(await registerTenant(app, "resto-offered-no"));
      const deFerre = await http()
        .get("/restaurant/settings")
        .set("Authorization", bearer(ferre.token))
        .expect(200);
      expect(deFerre.body).toEqual({ useSeats: true, dineInChannelId: null, offered: false });

      const fonda = await registerTenant(app, "resto-offered-si");
      await http()
        .patch("/tenants/me")
        .set("Authorization", bearer(fonda.token))
        .send({ businessType: "restaurant" })
        .expect(200);
      const deFonda = await http()
        .get("/restaurant/settings")
        .set("Authorization", bearer(fonda.token))
        .expect(200);
      expect(deFonda.body).toMatchObject({ offered: true });
    });
  });
});
