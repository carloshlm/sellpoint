import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import {
  bearer,
  makePlatformAdmin,
  registerTenant,
  setTenantMarket,
  type TenantFixture,
} from "./support/billing-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F9-RESTO — el módulo Restaurante por HTTP: tenerlo y encenderlo.
 *
 * El módulo es DE PLAN desde Plus (F9-RESTO-02), así que lo trae todo negocio
 * en prueba, también una farmacia. Por eso, además de tenerlo, el negocio lo
 * ENCIENDE con «Usar mesas y cuentas» (F9-RESTO-32): nace apagado, solo se
 * enciende con el módulo (402 si no) y apagarlo siempre se puede.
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
});
