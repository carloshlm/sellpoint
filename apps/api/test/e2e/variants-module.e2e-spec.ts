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
 * F10-VARIANT-08 — los modelos con tallas y colores por HTTP: tenerlos y
 * encenderlos, «como las mesas» (Carlos, 2026-12-06).
 *
 * El módulo `variants` es DE PLAN desde Plus, así que lo trae todo negocio en
 * prueba, también una farmacia. Por eso, además de tenerlo, el negocio lo
 * ENCIENDE con «Usar modelos con tallas y colores»: nace apagado, solo se
 * enciende con el módulo (402 si no) y apagarlo siempre se puede. El
 * backoffice lo enciende a un negocio en particular, sin mirar su tipo.
 */
describe("Modelos con variantes: tener el módulo y encenderlo (F10-VARIANT-08)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: TenantFixture;
  const http = () => request(app.getHttpServer());

  const usesVariantsDe = async (token: string) => {
    const perfil = await http().get("/tenants/me").set("Authorization", bearer(token)).expect(200);
    const me = await http().get("/me").set("Authorization", bearer(token)).expect(200);
    return {
      perfil: (perfil.body as { usesVariants: boolean }).usesVariants,
      me: (me.body as { tenant: { usesVariants: boolean } }).tenant.usesVariants,
    };
  };

  /** Un negocio en Pro: el plan lo cambia el dueño de la plataforma, como en producción. */
  const negocioEnPro = async (prefix: string): Promise<TenantFixture> => {
    const negocio = await registerTenant(app, prefix);
    await setTenantMarket(prisma, negocio.tenantId, "MX");
    await http()
      .patch(`/admin/billing/tenants/${negocio.tenantId}/subscription`)
      .set("Authorization", bearer(admin.token))
      .send({ planCode: "pro", reason: "e2e variantes en Pro" })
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

    admin = await registerTenant(app, "variants-admin");
    await makePlatformAdmin(app, prisma, admin);
  });

  afterAll(async () => {
    await app.close();
  });

  describe("«Usar modelos con tallas y colores» en Mi perfil", () => {
    it("nace apagado aunque el negocio en prueba Plus ya tenga el módulo", async () => {
      const negocio = await registerTenant(app, "variants-off");
      const me = await http().get("/me").set("Authorization", bearer(negocio.token)).expect(200);
      expect((me.body as { subscription: { modules: string[] } }).subscription.modules).toContain(
        "variants",
      );
      expect(await usesVariantsDe(negocio.token)).toEqual({ perfil: false, me: false });
    });

    it("con el módulo, PATCH lo enciende y GET /tenants/me y /me lo traen; apagarlo lo deja en false", async () => {
      const negocio = await registerTenant(app, "variants-on");

      const encendido = await http()
        .patch("/tenants/me")
        .set("Authorization", bearer(negocio.token))
        .send({ usesVariants: true })
        .expect(200);
      expect(encendido.body).toMatchObject({ usesVariants: true, usesRestaurant: false });
      expect(await usesVariantsDe(negocio.token)).toEqual({ perfil: true, me: true });

      await http()
        .patch("/tenants/me")
        .set("Authorization", bearer(negocio.token))
        .send({ usesVariants: false })
        .expect(200);
      expect(await usesVariantsDe(negocio.token)).toEqual({ perfil: false, me: false });
    });

    it("un negocio en Pro sin pacto no lo enciende: 402 billing.module_not_enabled y sigue apagado", async () => {
      const negocio = await negocioEnPro("variants-pro");

      const res = await http()
        .patch("/tenants/me")
        .set("Authorization", bearer(negocio.token))
        .send({ usesVariants: true })
        .expect(402);
      expect(res.body).toMatchObject({ code: "billing.module_not_enabled" });
      expect(await usesVariantsDe(negocio.token)).toEqual({ perfil: false, me: false });

      // Apagarlo no pide el módulo: el asistente lo manda en `false` a todos.
      await http()
        .patch("/tenants/me")
        .set("Authorization", bearer(negocio.token))
        .send({ usesVariants: false })
        .expect(200);
    });

    it("cambiar el tipo de negocio no lo apaga", async () => {
      const negocio = await registerTenant(app, "variants-type");
      await http()
        .patch("/tenants/me")
        .set("Authorization", bearer(negocio.token))
        .send({ businessType: "clothing", usesVariants: true })
        .expect(200);

      await http()
        .patch("/tenants/me")
        .set("Authorization", bearer(negocio.token))
        .send({ businessType: "pharmacy" })
        .expect(200);

      expect(await usesVariantsDe(negocio.token)).toEqual({ perfil: true, me: true });
    });
  });

  /**
   * El molde de F9-RESTO-34: el backoffice enciende los modelos a un negocio
   * en particular, sin mirar su tipo. Solo exige que el negocio tenga el
   * módulo, por su plan o pactado.
   */
  describe("el backoffice los enciende a un negocio", () => {
    const interruptor = (tenantId: string) =>
      `/admin/billing/tenants/${tenantId}/modules/variants/switch`;

    const encender = (tenantId: string, on: boolean, reason = "La papelería vende por color") =>
      http()
        .patch(interruptor(tenantId))
        .set("Authorization", bearer(admin.token))
        .send({ on, reason });

    it("un negocio en Plus queda encendido, /me lo trae y el expediente lo dice", async () => {
      const negocio = await registerTenant(app, "variants-switch-plus");

      const res = await encender(negocio.tenantId, true).expect(200);

      expect(res.body).toEqual({ usesVariants: true });
      expect(await usesVariantsDe(negocio.token)).toEqual({ perfil: true, me: true });
      const expediente = await http()
        .get(`/admin/tenants/${negocio.tenantId}/overview`)
        .set("Authorization", bearer(admin.token))
        .expect(200);
      expect((expediente.body as { tenant: { usesVariants: boolean } }).tenant.usesVariants).toBe(
        true,
      );
    });

    it("un negocio en Pro, con el pacto, queda encendido en un paso", async () => {
      const negocio = await negocioEnPro("variants-switch-pact");

      const pacto = await http()
        .post(`/admin/billing/tenants/${negocio.tenantId}/modules`)
        .set("Authorization", bearer(admin.token))
        .send({ moduleKey: "variants", reason: "Vende tenis por talla" })
        .expect(201);

      expect(pacto.body).toContain("variants");
      expect(await usesVariantsDe(negocio.token)).toEqual({ perfil: true, me: true });
    });

    it("un negocio sin el módulo → 409 billing.module_not_enabled y sigue apagado", async () => {
      const negocio = await negocioEnPro("variants-switch-sin");

      const res = await encender(negocio.tenantId, true).expect(409);

      expect(res.body).toMatchObject({ code: "billing.module_not_enabled" });
      expect(await usesVariantsDe(negocio.token)).toEqual({ perfil: false, me: false });
    });

    it("el motivo es obligatorio: sin él, 400", async () => {
      const negocio = await registerTenant(app, "variants-switch-reason");
      await encender(negocio.tenantId, true, "  ").expect(400);
      await http()
        .patch(interruptor(negocio.tenantId))
        .set("Authorization", bearer(admin.token))
        .send({ on: true })
        .expect(400);
    });

    it("un negocio no se los enciende con el interruptor del backoffice: 403", async () => {
      const negocio = await registerTenant(app, "variants-switch-self");
      await http()
        .patch(interruptor(negocio.tenantId))
        .set("Authorization", bearer(negocio.token))
        .send({ on: true, reason: "me lo enciendo yo" })
        .expect(403);
    });

    it("apagarlo deja el rastro con el administrador y el motivo", async () => {
      const negocio = await registerTenant(app, "variants-switch-off");
      await encender(negocio.tenantId, true).expect(200);

      await encender(negocio.tenantId, false, "Ya no vende por color").expect(200);

      expect(await usesVariantsDe(negocio.token)).toEqual({ perfil: false, me: false });
      const rastro = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.auditLog.findMany({
          where: { tenantId: negocio.tenantId, action: "tenant.variants_switch" },
          orderBy: { createdAt: "asc" },
          select: { userId: true, before: true, after: true },
        }),
      );
      expect(rastro).toEqual([
        {
          userId: admin.userId,
          before: { usesVariants: false },
          after: {
            usesVariants: true,
            reason: "La papelería vende por color",
            actor: { platformAdmin: true },
          },
        },
        {
          userId: admin.userId,
          before: { usesVariants: true },
          after: {
            usesVariants: false,
            reason: "Ya no vende por color",
            actor: { platformAdmin: true },
          },
        },
      ]);
    });
  });
});
