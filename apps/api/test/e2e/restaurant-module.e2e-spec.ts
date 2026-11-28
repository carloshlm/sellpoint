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
      expect(deFabrica.body).toEqual({ useSeats: true, dineInChannelId: null });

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
      expect(leida.body).toEqual({ useSeats: true, dineInChannelId: canalId });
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
});
