import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import {
  BILLING_TEST_PASSWORD,
  bearer,
  makePlatformAdmin,
  registerTenant,
  type TenantFixture,
} from "./support/billing-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-BIZTYPE-08 — el tipo de negocio de punta a punta.
 *
 * Lo que fija:
 *  - el alta: el paso 1 del asistente guarda el tipo en el mismo
 *    `PATCH /tenants/me` y el bloque del negocio lo devuelve igual en
 *    `GET /tenants/me`, `GET /me` y `POST /auth/login`;
 *  - el backoffice filtra la lista por un tipo y por «sin tipo» (`none`);
 *  - un negocio viejo sin tipo (o con un código que ya no existe) entra y
 *    trabaja igual que hoy: el tipo es un dato del perfil, no del motor.
 */
describe("El tipo de negocio (F10-BIZTYPE-08)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: TenantFixture;

  const http = () => request(app.getHttpServer());

  /** Lo que manda «Continuar» en el paso 1, con el tipo después del país. */
  const pasoUno = (businessType: string) => ({
    country: "MX",
    businessType,
    region: "CMX",
    legalName: "Fonda Doña Rosa",
    name: "Fonda Doña Rosa",
    taxId: "FDR010101AB1",
    address: "Av. Juárez 10",
    addressLine2: null,
    city: "Ciudad de México",
    postalCode: "06000",
    timezone: "America/Mexico_City",
    currency: "MXN",
  });

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);

    admin = await registerTenant(app, "biztype-admin");
    await makePlatformAdmin(app, prisma, admin);
  });

  afterAll(async () => {
    await app.close();
  });

  it("el alta guarda el tipo y el bloque del negocio lo devuelve en sus tres emisores", async () => {
    const negocio = await registerTenant(app, "biztype-alta");

    const paso = await http()
      .patch("/tenants/me")
      .set("Authorization", bearer(negocio.token))
      .send(pasoUno("restaurant"))
      .expect(200);
    expect(paso.body).toMatchObject({ businessType: "restaurant", country: "MX" });
    await http()
      .post("/tenants/me/complete-onboarding")
      .set("Authorization", bearer(negocio.token))
      .expect(200);

    const fila = await prisma.tenant.findUniqueOrThrow({
      where: { id: negocio.tenantId },
      select: { businessType: true, onboarded: true },
    });
    expect(fila).toEqual({ businessType: "restaurant", onboarded: true });

    const perfil = await http()
      .get("/tenants/me")
      .set("Authorization", bearer(negocio.token))
      .expect(200);
    const me = await http().get("/me").set("Authorization", bearer(negocio.token)).expect(200);
    const login = await http()
      .post("/auth/login")
      .send({ email: negocio.email, password: BILLING_TEST_PASSWORD })
      .expect(200);
    expect(perfil.body.businessType).toBe("restaurant");
    expect(me.body.tenant.businessType).toBe("restaurant");
    expect(login.body.user.tenant.businessType).toBe("restaurant");
  });

  it("el backoffice filtra por un tipo y por «sin tipo»; un filtro inventado -> 400", async () => {
    const cafe = await registerTenant(app, "biztype-cafe");
    const farmacia = await registerTenant(app, "biztype-farmacia");
    const sinTipo = await registerTenant(app, "biztype-sin-tipo");
    await http()
      .patch("/tenants/me")
      .set("Authorization", bearer(cafe.token))
      .send({ businessType: "cafe" })
      .expect(200);
    await http()
      .patch("/tenants/me")
      .set("Authorization", bearer(farmacia.token))
      .send({ businessType: "pharmacy" })
      .expect(200);
    const nuestros = new Set([cafe.tenantId, farmacia.tenantId, sinTipo.tenantId]);
    const lista = async (query: string) => {
      const res = await http()
        .get(`/admin/billing/tenants${query}`)
        .set("Authorization", bearer(admin.token))
        .expect(200);
      return (res.body.tenants as { tenantId: string; businessType: string | null }[])
        .filter((fila) => nuestros.has(fila.tenantId))
        .map((fila) => [fila.tenantId, fila.businessType])
        .sort();
    };

    expect(await lista("")).toEqual(
      [
        [cafe.tenantId, "cafe"],
        [farmacia.tenantId, "pharmacy"],
        [sinTipo.tenantId, null],
      ].sort(),
    );
    expect(await lista("?businessType=cafe")).toEqual([[cafe.tenantId, "cafe"]]);
    expect(await lista("?businessType=none")).toEqual([[sinTipo.tenantId, null]]);

    await http()
      .get("/admin/billing/tenants?businessType=taqueria")
      .set("Authorization", bearer(admin.token))
      .expect(400);
    // Un dueño normal no lee la lista del backoffice, con o sin filtro.
    await http()
      .get("/admin/billing/tenants?businessType=cafe")
      .set("Authorization", bearer(cafe.token))
      .expect(403);

    const expediente = await http()
      .get(`/admin/tenants/${farmacia.tenantId}/overview`)
      .set("Authorization", bearer(admin.token))
      .expect(200);
    expect(expediente.body.tenant.businessType).toBe("pharmacy");
  });

  it("un negocio viejo sin tipo entra y trabaja igual: login, perfil, otro dato y el cierre del asistente", async () => {
    const viejo = await registerTenant(app, "biztype-viejo");

    const login = await http()
      .post("/auth/login")
      .send({ email: viejo.email, password: BILLING_TEST_PASSWORD })
      .expect(200);
    expect(login.body.user.tenant.businessType).toBeNull();

    const cambio = await http()
      .patch("/tenants/me")
      .set("Authorization", bearer(viejo.token))
      .send({ legalName: "Negocio de antes" })
      .expect(200);
    expect(cambio.body).toMatchObject({ legalName: "Negocio de antes", businessType: null });
    await http()
      .post("/tenants/me/complete-onboarding")
      .set("Authorization", bearer(viejo.token))
      .expect(200);

    const fila = await prisma.tenant.findUniqueOrThrow({
      where: { id: viejo.tenantId },
      select: { businessType: true, onboarded: true },
    });
    expect(fila).toEqual({ businessType: null, onboarded: true });
  });

  it("un código guardado que ya no existe se lee como sin tipo y no revienta el login", async () => {
    const raro = await registerTenant(app, "biztype-raro");
    // Sin CHECK en la base, a propósito: un tipo que se retire de la lista
    // deja filas con su código viejo.
    await prisma.tenant.update({
      where: { id: raro.tenantId },
      data: { businessType: "taqueria" },
    });

    const login = await http()
      .post("/auth/login")
      .send({ email: raro.email, password: BILLING_TEST_PASSWORD })
      .expect(200);
    expect(login.body.user.tenant.businessType).toBeNull();
    const me = await http().get("/me").set("Authorization", bearer(raro.token)).expect(200);
    expect(me.body.tenant.businessType).toBeNull();

    const sinTipo = await http()
      .get("/admin/billing/tenants?businessType=none")
      .set("Authorization", bearer(admin.token))
      .expect(200);
    expect(
      (sinTipo.body.tenants as { tenantId: string }[]).some((f) => f.tenantId === raro.tenantId),
    ).toBe(true);
  });
});
