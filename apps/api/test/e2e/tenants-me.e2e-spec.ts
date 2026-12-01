import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaClient } from "../../src/generated/prisma/client";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { TokenService } from "../../src/modules/auth/services/token.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { TenantTransactionsGate } from "../../src/modules/tenants/tenant-transactions.gate";
import { extractTokenFromLink } from "./support/extract-token-from-link";
import { startTestApp } from "./support/start-test-app";

const PASSWORD = "twelve-characters";

/**
 * e2e de F1-WEB-ONBOARD-01: `GET/PATCH /tenants/me`,
 * `POST /tenants/me/complete-onboarding`, el bloque `tenant` de
 * `POST /auth/login` y `GET /me` (A1 del design), y la data migration de
 * `tenants:manage`.
 */
describe("/tenants/me (e2e, F1-WEB-ONBOARD-01)", () => {
  let app: INestApplication<App>;
  let mailer: NoopMailer;
  let tokenService: TokenService;
  let prisma: PrismaService;
  let gate: TenantTransactionsGate;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();

    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    mailer = app.get<NoopMailer>(MAILER);
    tokenService = app.get(TokenService);
    prisma = app.get(PrismaService);
    gate = app.get(TenantTransactionsGate);
  });

  afterAll(async () => {
    await app.close();
  });

  function bearer(token: string) {
    return `Bearer ${token}`;
  }

  async function registerActiveOwner(): Promise<{
    tenantId: string;
    userId: string;
    email: string;
    accessToken: string;
  }> {
    const email = `owner-${randomUUID()}@example.com`;
    const registerResponse = await request(app.getHttpServer())
      .post("/auth/register-tenant")
      .send({
        tenantName: `Acme ${randomUUID()}`,
        email,
        password: PASSWORD,
        firstName: "Ana",
        lastName: "Pérez",
        locale: "es",
      })
      .expect(201);

    const sentMail = mailer.sent.find((m) => m.to === email);
    const token = extractTokenFromLink(sentMail?.vars.link);
    await request(app.getHttpServer()).post("/auth/verify-email").send({ token }).expect(200);

    const login = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ email, password: PASSWORD })
      .expect(200);

    const body = registerResponse.body as { tenantId: string; userId: string };
    return { ...body, email, accessToken: login.body.accessToken as string };
  }

  describe("PATCH /tenants/me", () => {
    it("sin tenants:manage -> 403", async () => {
      const owner = await registerActiveOwner();
      // Token propio (mismo tenant) pero SIN tenants:manage — mismo patrón
      // que rbac-users-roles-matrix.e2e-spec.ts: firmar el JWT directo, sin
      // pasar por una invitación real.
      const noPermToken = tokenService.signAccessToken({
        sub: randomUUID(),
        tenantId: owner.tenantId,
        permissions: [],
        locale: "es",
      });

      const response = await request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", bearer(noPermToken))
        .send({ legalName: "Acme SA de CV" })
        .expect(403);

      expect(response.body).toMatchObject({ statusCode: 403 });
    });

    // 01.5: el guard se ejercita con el mock AISLADO (mockResolvedValueOnce +
    // mockRestore) — el caso real (F1: hasTransactions siempre false) se
    // prueba en un test APARTE, sin tocar el mock, para que un mock que
    // quede pegado no maquille un falso verde.
    it("moneda bloqueada: TenantCurrencyChangeableGuard con hasTransactions=true -> 403 tenants.currency_locked", async () => {
      const owner = await registerActiveOwner();
      const spy = jest.spyOn(gate, "hasTransactions").mockResolvedValueOnce(true);

      try {
        const response = await request(app.getHttpServer())
          .patch("/tenants/me")
          .set("Authorization", bearer(owner.accessToken))
          .send({ currency: "USD" })
          .expect(403);

        expect(response.body).toMatchObject({ code: "tenants.currency_locked" });
      } finally {
        spy.mockRestore();
      }
    });

    it("moneda editable en F1 (real, SIN mock — hasTransactions siempre false hoy): PATCH currency responde 200", async () => {
      const owner = await registerActiveOwner();

      const response = await request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .send({ currency: "USD" })
        .expect(200);

      expect(response.body).toMatchObject({ currency: "USD" });
    });

    // Ad-hoc post-Fase 1 (2026-08-16, MERCADOS.md §2): `country` es ISO
    // 3166-1 alpha-2, validado contra `isCountryCode` (`@sellpoint/shared`)
    // — mismo catálogo que el selector del front, sin CHECK SQL.
    it("país válido: PATCH country persiste y un GET posterior lo refleja", async () => {
      const owner = await registerActiveOwner();

      const patchResponse = await request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .send({ country: "MX" })
        .expect(200);

      expect(patchResponse.body).toMatchObject({ country: "MX" });

      const getResponse = await request(app.getHttpServer())
        .get("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .expect(200);

      expect(getResponse.body).toMatchObject({ country: "MX" });
    });

    /**
     * F9-PO-02 (Carlos, 2026-09-11): «Usar órdenes de compra» es un ajuste del
     * negocio, como `usesLocations`. Nace apagado; se enciende desde Mi perfil
     * y viaja en el TenantBlock para que el menú lo lea.
     */
    it("usesPurchaseOrders: nace apagado, PATCH lo enciende y GET /me lo trae", async () => {
      const owner = await registerActiveOwner();

      const antes = await request(app.getHttpServer())
        .get("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .expect(200);
      expect(antes.body).toMatchObject({ usesPurchaseOrders: false });

      await request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .send({ usesPurchaseOrders: true })
        .expect(200);

      const despues = await request(app.getHttpServer())
        .get("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .expect(200);
      expect(despues.body).toMatchObject({ usesPurchaseOrders: true });
      const me = await request(app.getHttpServer())
        .get("/me")
        .set("Authorization", bearer(owner.accessToken))
        .expect(200);
      expect((me.body as { tenant: { usesPurchaseOrders: boolean } }).tenant).toMatchObject({
        usesPurchaseOrders: true,
      });
    });

    /**
     * F10-TIPCALC (Carlos, 2026-12-01): la propina no se registra; este
     * ajuste solo enciende la calculadora del cobro. Nace apagado.
     */
    it("showsTipCalculator: nace apagado, PATCH lo enciende y GET /me lo trae", async () => {
      const owner = await registerActiveOwner();

      const antes = await request(app.getHttpServer())
        .get("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .expect(200);
      expect(antes.body).toMatchObject({ showsTipCalculator: false });

      await request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .send({ showsTipCalculator: true })
        .expect(200);

      const despues = await request(app.getHttpServer())
        .get("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .expect(200);
      expect(despues.body).toMatchObject({ showsTipCalculator: true });
      const me = await request(app.getHttpServer())
        .get("/me")
        .set("Authorization", bearer(owner.accessToken))
        .expect(200);
      expect((me.body as { tenant: { showsTipCalculator: boolean } }).tenant).toMatchObject({
        showsTipCalculator: true,
      });
    });

    it("showsTipCalculator no acepta otra cosa que un booleano", async () => {
      const owner = await registerActiveOwner();

      await request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .send({ showsTipCalculator: "sí" })
        .expect(400);
    });

    it("país en formato inválido (minúsculas) -> 400 tenants.invalid_country", async () => {
      const owner = await registerActiveOwner();

      const response = await request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .send({ country: "mx" })
        .expect(400);

      expect(response.body).toMatchObject({ code: "tenants.invalid_country" });
    });

    it("país inexistente ('XX' no está en el catálogo) -> 400 tenants.invalid_country", async () => {
      const owner = await registerActiveOwner();

      const response = await request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .send({ country: "XX" })
        .expect(400);

      expect(response.body).toMatchObject({ code: "tenants.invalid_country" });
    });

    it("actualización parcial exitosa: persiste y un GET posterior refleja los cambios", async () => {
      const owner = await registerActiveOwner();

      const patchResponse = await request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .send({
          legalName: "Acme SA de CV",
          taxId: "ACM010101AAA",
          address: "Av. Siempre Viva 123",
          timezone: "America/Monterrey",
        })
        .expect(200);

      expect(patchResponse.body).toMatchObject({
        legalName: "Acme SA de CV",
        taxId: "ACM010101AAA",
        address: "Av. Siempre Viva 123",
        timezone: "America/Monterrey",
      });

      const getResponse = await request(app.getHttpServer())
        .get("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .expect(200);

      expect(getResponse.body).toMatchObject({
        legalName: "Acme SA de CV",
        taxId: "ACM010101AAA",
        address: "Av. Siempre Viva 123",
        timezone: "America/Monterrey",
      });
    });

    // W4 (verify-report #357, revierte Deviation 6): `warehouseStepSeen`
    // existió y se eliminó — el DTO ya no lo acepta, así que enviarlo
    // (junto con `legalName`, para que el body no quede vacío) simplemente
    // se ignora, sin 400 ni columna que persistir.
    it("W4: warehouseStepSeen ya NO es un campo del DTO — se ignora silenciosamente", async () => {
      const owner = await registerActiveOwner();

      const patchResponse = await request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .send({ legalName: "Acme SA de CV", warehouseStepSeen: true })
        .expect(200);

      expect(patchResponse.body).toMatchObject({ legalName: "Acme SA de CV" });
      expect(patchResponse.body).not.toHaveProperty("warehouseStepSeen");
    });

    /**
     * Teléfono del negocio (Carlos, 2026-08-25): editable desde "Mi perfil",
     * NO desde el wizard. Es el único campo del tenant que se puede BORRAR
     * (null): el wizard nunca lo pidió, así que exigirlo una vez capturado
     * sería atrapar al usuario con un dato que siempre fue opcional.
     */
    describe("monthlySalesGoal (F5-DASH-02, 2026-08-31)", () => {
      // La meta mensual de ventas: el número contra el que el dashboard pinta
      // su barra de «85% alcanzado». Nullable como phone — quitarla es tan
      // válido como ponerla.
      it("PATCH con meta la persiste y un GET posterior la refleja", async () => {
        const owner = await registerActiveOwner();

        const patchResponse = await request(app.getHttpServer())
          .patch("/tenants/me")
          .set("Authorization", bearer(owner.accessToken))
          .send({ monthlySalesGoal: 800000 })
          .expect(200);

        expect(patchResponse.body).toMatchObject({ monthlySalesGoal: "800000" });

        const getResponse = await request(app.getHttpServer())
          .get("/tenants/me")
          .set("Authorization", bearer(owner.accessToken))
          .expect(200);

        expect(getResponse.body).toMatchObject({ monthlySalesGoal: "800000" });
      });

      it("null la BORRA: un negocio puede dejar de perseguir un número", async () => {
        const owner = await registerActiveOwner();
        await request(app.getHttpServer())
          .patch("/tenants/me")
          .set("Authorization", bearer(owner.accessToken))
          .send({ monthlySalesGoal: 500000 })
          .expect(200);

        const res = await request(app.getHttpServer())
          .patch("/tenants/me")
          .set("Authorization", bearer(owner.accessToken))
          .send({ monthlySalesGoal: null })
          .expect(200);

        expect(res.body).toMatchObject({ monthlySalesGoal: null });
      });

      it("una meta negativa -> 400 (contraprueba)", async () => {
        const owner = await registerActiveOwner();

        await request(app.getHttpServer())
          .patch("/tenants/me")
          .set("Authorization", bearer(owner.accessToken))
          .send({ monthlySalesGoal: -100 })
          .expect(400);
      });

      it("una meta con más de 2 decimales -> 400: es dinero, no ciencia", async () => {
        const owner = await registerActiveOwner();

        await request(app.getHttpServer())
          .patch("/tenants/me")
          .set("Authorization", bearer(owner.accessToken))
          .send({ monthlySalesGoal: 1000.555 })
          .expect(400);
      });
    });

    describe("phone (Mi perfil, 2026-08-25)", () => {
      it("PATCH phone en E.164 canónico persiste y un GET posterior lo refleja", async () => {
        const owner = await registerActiveOwner();

        const patchResponse = await request(app.getHttpServer())
          .patch("/tenants/me")
          .set("Authorization", bearer(owner.accessToken))
          .send({ phone: "+525512345678" })
          .expect(200);

        expect(patchResponse.body).toMatchObject({ phone: "+525512345678" });

        const getResponse = await request(app.getHttpServer())
          .get("/tenants/me")
          .set("Authorization", bearer(owner.accessToken))
          .expect(200);

        expect(getResponse.body).toMatchObject({ phone: "+525512345678" });
      });

      it("phone: null lo BORRA (es opcional también después de capturarlo)", async () => {
        const owner = await registerActiveOwner();

        await request(app.getHttpServer())
          .patch("/tenants/me")
          .set("Authorization", bearer(owner.accessToken))
          .send({ phone: "+525512345678" })
          .expect(200);

        const cleared = await request(app.getHttpServer())
          .patch("/tenants/me")
          .set("Authorization", bearer(owner.accessToken))
          .send({ phone: null })
          .expect(200);

        expect(cleared.body).toMatchObject({ phone: null });
      });

      /**
       * Solo E.164 CANÓNICO (2026-08-25, segunda pasada): la UI compone
       * país + número y manda `+525512345678`; aceptar separadores acá
       * invitaría a que la base acumule cinco formatos del mismo teléfono.
       * La forma bonita es de quien pinta, no de quien guarda.
       */
      it.each([
        ["con separadores", "+52 55 1234 5678"],
        ["sin el prefijo +", "525512345678"],
        ["con letras", "+52ABC512345"],
        ["más largo que el máximo ITU (15 dígitos)", "+5255123456789012"],
        ["más corto que un número marcable", "+5255123"],
      ])("phone NO canónico (%s) -> 400", async (_label, phone) => {
        const owner = await registerActiveOwner();

        await request(app.getHttpServer())
          .patch("/tenants/me")
          .set("Authorization", bearer(owner.accessToken))
          .send({ phone })
          .expect(400);
      });
    });

    /**
     * El tema inicial del wizard (Carlos, 2026-08-25): el paso 3 guarda la
     * elección aunque los ESTILOS lleguen después — la columna existe para
     * que la preferencia no se pierda entre el wizard y el selector de
     * Mi perfil. Valores cerrados, mismo criterio de validación que
     * currency (enum en el DTO, sin CHECK SQL).
     */
    describe("theme (wizard de temas, 2026-08-25)", () => {
      // Carlos, 2026-09-26: el tema de la marca es el default del producto, y
      // la base lo pone al nacer el negocio (DEFAULT de la columna): quien
      // abandona el wizard antes del paso 3 ya tiene su tema guardado.
      it("un negocio recién registrado nace con el tema SellPointy", async () => {
        const owner = await registerActiveOwner();

        const response = await request(app.getHttpServer())
          .get("/tenants/me")
          .set("Authorization", bearer(owner.accessToken))
          .expect(200);
        expect(response.body).toMatchObject({ theme: "sellpointy" });
      });

      it("PATCH theme válido persiste y un GET posterior lo refleja", async () => {
        const owner = await registerActiveOwner();

        const patchResponse = await request(app.getHttpServer())
          .patch("/tenants/me")
          .set("Authorization", bearer(owner.accessToken))
          .send({ theme: "sand" })
          .expect(200);
        expect(patchResponse.body).toMatchObject({ theme: "sand" });

        const getResponse = await request(app.getHttpServer())
          .get("/tenants/me")
          .set("Authorization", bearer(owner.accessToken))
          .expect(200);
        expect(getResponse.body).toMatchObject({ theme: "sand" });
      });

      it("todos los temas del catálogo (los quince del 2026-10-30) persisten", async () => {
        const owner = await registerActiveOwner();

        for (const theme of [
          "light",
          "dark",
          "cabin",
          "cotton",
          "sellpointy",
          "sellpointy-light",
          "espresso",
          "jade",
          "forest",
          "cotton-night",
          "violet",
          "amethyst",
          "sky",
          "marine",
        ]) {
          const response = await request(app.getHttpServer())
            .patch("/tenants/me")
            .set("Authorization", bearer(owner.accessToken))
            .send({ theme })
            .expect(200);
          expect(response.body).toMatchObject({ theme });
        }
      });

      it("un theme fuera del catálogo -> 400", async () => {
        const owner = await registerActiveOwner();

        await request(app.getHttpServer())
          .patch("/tenants/me")
          .set("Authorization", bearer(owner.accessToken))
          .send({ theme: "pink" })
          .expect(400);
      });

      // Carlos, 2026-10-22: Uva, Esmeralda y Carbón se retiraron, y Niebla
      // Cobalto y Grafito Líquido se volvieron el estilo de Claro y Oscuro.
      it("los cinco temas retirados el 2026-10-22 -> 400", async () => {
        const owner = await registerActiveOwner();

        for (const theme of ["grape", "emerald", "charcoal", "cobalt", "liquid"]) {
          await request(app.getHttpServer())
            .patch("/tenants/me")
            .set("Authorization", bearer(owner.accessToken))
            .send({ theme })
            .expect(400);
        }
      });

      /**
       * La data migration del catálogo: un negocio que tuviera un tema
       * retirado pasa al que más se le parece, y uno con un tema vigente no
       * se toca. Mismo molde de replay que las otras: el SQL REAL, dos veces.
       */
      it("la migración lleva cada tema retirado al que más se le parece, y es idempotente", async () => {
        const antes: Record<string, string> = {
          cobalt: "light",
          grape: "light",
          liquid: "dark",
          charcoal: "dark",
          emerald: "jade",
          sand: "sand",
        };
        const creados = await Promise.all(
          Object.keys(antes).map((theme) =>
            prisma.tenant.create({ data: { name: `Tema ${theme} ${randomUUID()}`, theme } }),
          ),
        );

        const adminConnectionString = process.env.DATABASE_URL_ADMIN ?? process.env.DATABASE_URL;
        if (!adminConnectionString) {
          throw new Error("Falta DATABASE_URL_ADMIN (o DATABASE_URL) para replayar la migración");
        }
        const adminPrisma = new PrismaClient({
          adapter: new PrismaPg({ connectionString: adminConnectionString }),
        });
        try {
          const migrationSql = readFileSync(
            join(
              __dirname,
              "../../prisma/migrations/20261022100000_f10_theme_catalog_consolidation/migration.sql",
            ),
            "utf-8",
          );
          const statements = migrationSql
            .split("\n")
            .filter((line) => !line.trim().startsWith("--"))
            .join("\n")
            .split(";")
            .map((s) => s.trim())
            .filter((s) => s.length > 0);
          for (let vuelta = 0; vuelta < 2; vuelta++) {
            for (const statement of statements) {
              await adminPrisma.$executeRawUnsafe(statement);
            }
          }
        } finally {
          await adminPrisma.$disconnect();
        }

        for (const tenant of creados) {
          const despues = await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } });
          expect(despues.theme).toBe(antes[tenant.theme ?? ""]);
        }
      });
    });

    it("F4-TAX-18: la provincia viaja con el país; ajena al país rebota con 422; otro país la limpia", async () => {
      const owner = await registerActiveOwner();
      const patch = (body: Record<string, unknown>) =>
        request(app.getHttpServer())
          .patch("/tenants/me")
          .set("Authorization", bearer(owner.accessToken))
          .send(body);

      const conProvincia = await patch({ country: "CA", region: "BC" }).expect(200);
      expect(conProvincia.body).toMatchObject({ country: "CA", region: "BC" });

      const ajena = await patch({ country: "CA", region: "TX" }).expect(422);
      expect(ajena.body).toMatchObject({ code: "tenants.tax_invalid_region" });
      await patch({ region: "TX" }).expect(422);
      await patch({ country: "MX", region: "BC" }).expect(422);

      // La región sola se valida contra el país guardado (CA).
      const sola = await patch({ region: "ON" }).expect(200);
      expect(sola.body).toMatchObject({ country: "CA", region: "ON" });

      const otroPais = await patch({ country: "MX" }).expect(200);
      expect(otroPais.body).toMatchObject({ country: "MX", region: null });

      const me = await request(app.getHttpServer())
        .get("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .expect(200);
      expect(me.body).toMatchObject({
        country: "MX",
        region: null,
        taxMode: "included",
        costTaxMode: "excluded",
      });
    });

    /**
     * F10-BIZTYPE-03 — el tipo de negocio viaja en el mismo PATCH del perfil.
     * Lo cambia solo quien tiene `tenants:manage`, y cada negocio cambia el
     * suyo: el de al lado no se entera.
     */
    describe("businessType (F10-BIZTYPE-03)", () => {
      const patchMe = (token: string, body: Record<string, unknown>) =>
        request(app.getHttpServer())
          .patch("/tenants/me")
          .set("Authorization", bearer(token))
          .send(body);

      it("un código de la lista general se guarda; uno inventado -> 422 y no toca el guardado", async () => {
        const owner = await registerActiveOwner();

        const ok = await patchMe(owner.accessToken, { businessType: "cafe" }).expect(200);
        expect(ok.body).toMatchObject({ businessType: "cafe" });

        const malo = await patchMe(owner.accessToken, { businessType: "taqueria" }).expect(422);
        expect(malo.body).toMatchObject({ code: "tenants.invalid_business_type" });

        const row = await prisma.tenant.findUniqueOrThrow({
          where: { id: owner.tenantId },
          select: { businessType: true },
        });
        expect(row.businessType).toBe("cafe");
      });

      it("sin tenants:manage -> 403 y el tipo no cambia", async () => {
        const owner = await registerActiveOwner();
        await patchMe(owner.accessToken, { businessType: "pharmacy" }).expect(200);
        const noPermToken = tokenService.signAccessToken({
          sub: randomUUID(),
          tenantId: owner.tenantId,
          permissions: [],
          locale: "es",
        });

        await patchMe(noPermToken, { businessType: "restaurant" }).expect(403);

        const row = await prisma.tenant.findUniqueOrThrow({
          where: { id: owner.tenantId },
          select: { businessType: true },
        });
        expect(row.businessType).toBe("pharmacy");
      });

      it("un negocio no cambia el tipo de otro", async () => {
        const a = await registerActiveOwner();
        const b = await registerActiveOwner();
        await patchMe(b.accessToken, { businessType: "hardware" }).expect(200);

        await patchMe(a.accessToken, { businessType: "restaurant" }).expect(200);

        const rows = await prisma.tenant.findMany({
          where: { id: { in: [a.tenantId, b.tenantId] } },
          select: { id: true, businessType: true },
        });
        expect(Object.fromEntries(rows.map((r) => [r.id, r.businessType]))).toEqual({
          [a.tenantId]: "restaurant",
          [b.tenantId]: "hardware",
        });
      });
    });

    it("body vacío -> 400 tenants.invalid_body", async () => {
      const owner = await registerActiveOwner();

      const response = await request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .send({})
        .expect(400);

      expect(response.body).toMatchObject({ code: "tenants.invalid_body" });
    });

    it("sin Authorization -> 401 (secure by default)", () => {
      return request(app.getHttpServer()).patch("/tenants/me").send({ legalName: "x" }).expect(401);
    });

    // 01.7: registra tenant.updated en audit_logs.
    it("audita tenant.updated", async () => {
      const owner = await registerActiveOwner();

      await request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .send({ legalName: "Acme Auditada SA" })
        .expect(200);

      const audit = await prisma.withTenantContext(owner.tenantId, (tx) =>
        tx.auditLog.findFirst({
          where: { tenantId: owner.tenantId, action: "tenant.updated" },
          orderBy: { createdAt: "desc" },
        }),
      );
      expect(audit).toMatchObject({ resourceType: "tenant", resourceId: owner.tenantId });
    });
  });

  describe("POST /tenants/me/complete-onboarding", () => {
    it("marca onboarded=true; llamarlo 2 veces es idempotente (sin error)", async () => {
      const owner = await registerActiveOwner();

      const first = await request(app.getHttpServer())
        .post("/tenants/me/complete-onboarding")
        .set("Authorization", bearer(owner.accessToken))
        .expect(200);
      expect(first.body).toMatchObject({ onboarded: true });

      const second = await request(app.getHttpServer())
        .post("/tenants/me/complete-onboarding")
        .set("Authorization", bearer(owner.accessToken))
        .expect(200);
      expect(second.body).toMatchObject({ onboarded: true });
    });

    it("F4-TAX-19: terminar el wizard siembra el catálogo fiscal del país y la región, una sola vez", async () => {
      type Vista = {
        mode: string;
        groups: { code: string; isDefault: boolean; rates: { code: string }[] }[];
      };
      const terminar = async (pais?: Record<string, unknown>) => {
        const owner = await registerActiveOwner();
        const auth = bearer(owner.accessToken);
        if (pais) {
          await request(app.getHttpServer())
            .patch("/tenants/me")
            .set("Authorization", auth)
            .send(pais)
            .expect(200);
        }
        const hecho = await request(app.getHttpServer())
          .post("/tenants/me/complete-onboarding")
          .set("Authorization", auth)
          .expect(200);
        const vista = await request(app.getHttpServer())
          .get("/tenants/me/taxes")
          .set("Authorization", auth)
          .expect(200);
        return {
          auth,
          bloque: hecho.body as { taxMode: string; costTaxMode: string },
          vista: vista.body as Vista,
        };
      };
      const porDefecto = (v: Vista) => v.groups.find((g) => g.isDefault);

      // México: IVA 16% incluido, y el bloque que vuelve ya trae el modo.
      const mx = await terminar({ country: "MX" });
      expect(mx.bloque.taxMode).toBe("included");
      // F9-COSTMODE-02: el precio mexicano va con IVA, el COSTO se captura sin él.
      expect(mx.bloque.costTaxMode).toBe("excluded");
      expect(mx.vista.mode).toBe("included");
      expect(porDefecto(mx.vista)?.code).toBe("VAT16");
      expect(mx.vista.groups.map((g) => g.code).sort()).toEqual([
        "EXEMPT",
        "VAT0",
        "VAT16",
        "VAT8",
      ]);

      // Segunda vez: idempotente, ni un grupo más.
      await request(app.getHttpServer())
        .post("/tenants/me/complete-onboarding")
        .set("Authorization", mx.auth)
        .expect(200);
      const otraVez = await request(app.getHttpServer())
        .get("/tenants/me/taxes")
        .set("Authorization", mx.auth)
        .expect(200);
      expect((otraVez.body as Vista).groups).toHaveLength(4);

      // Columbia Británica: GST + PST excluidos, dos componentes.
      const bc = await terminar({ country: "CA", region: "BC" });
      expect(bc.vista.mode).toBe("excluded");
      expect(porDefecto(bc.vista)?.code).toBe("GST_PST");
      expect(porDefecto(bc.vista)?.rates.map((r) => r.code)).toEqual(["GST", "PST"]);

      // Oregón: sin impuesto estatal.
      const orRegion = await terminar({ country: "US", region: "OR" });
      expect(orRegion.vista.mode).toBe("excluded");
      expect(porDefecto(orRegion.vista)?.code).toBe("NO_TAX");

      // Sin país: sin impuesto, con precio final.
      const sinPais = await terminar();
      expect(sinPais.vista.mode).toBe("included");
      expect(porDefecto(sinPais.vista)?.code).toBe("NO_TAX");
    });

    it("sin tenants:manage -> 403", async () => {
      const owner = await registerActiveOwner();
      const noPermToken = tokenService.signAccessToken({
        sub: randomUUID(),
        tenantId: owner.tenantId,
        permissions: [],
        locale: "es",
      });

      await request(app.getHttpServer())
        .post("/tenants/me/complete-onboarding")
        .set("Authorization", bearer(noPermToken))
        .expect(403);
    });
  });

  // 01.9: mismo shape entre LoginResult.user.tenant y MeProfile.tenant (A1
  // del design) — el riesgo explícito es que diverjan con el tiempo.
  /**
   * F1-ADDR-03 — la dirección estructurada. Aditiva: `address` sigue siendo
   * la línea 1 y los tres campos nuevos nacen en null. AQUÍ SÍ se valida por
   * país —la dirección y el país son del negocio—, a diferencia del nombre de
   * persona; y la región de México, que hoy rebotaba con 422 porque solo
   * Canadá y Estados Unidos la tenían, entra como código ISO 3166-2.
   */
  describe("F1-ADDR-03 — dirección estructurada por país", () => {
    const patchMe = (token: string, body: Record<string, unknown>) =>
      request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", bearer(token))
        .send(body);

    it("México: colonia, ciudad, estado ISO y CP de cinco dígitos entran y vuelven en el GET", async () => {
      const owner = await registerActiveOwner();
      const patch = await patchMe(owner.accessToken, {
        country: "MX",
        address: "Av. Juárez 10",
        addressLine2: "Col. Centro",
        city: "Guadalajara",
        region: "JAL",
        postalCode: "44100",
      }).expect(200);
      expect(patch.body).toMatchObject({
        address: "Av. Juárez 10",
        addressLine2: "Col. Centro",
        city: "Guadalajara",
        region: "JAL",
        postalCode: "44100",
      });

      const get = await request(app.getHttpServer())
        .get("/tenants/me")
        .set("Authorization", bearer(owner.accessToken))
        .expect(200);
      expect(get.body).toMatchObject({
        addressLine2: "Col. Centro",
        city: "Guadalajara",
        region: "JAL",
        postalCode: "44100",
      });
    });

    it("un CP que no cumple la regla del país rebota con 422, también contra el país YA guardado", async () => {
      const owner = await registerActiveOwner();
      await patchMe(owner.accessToken, { country: "MX" }).expect(200);
      const res = await patchMe(owner.accessToken, { postalCode: "4410" }).expect(422);
      expect(res.body).toMatchObject({ code: "tenants.invalid_postal_code" });
    });

    /** F1-TAXID-02: el registro fiscal se valida por país, normalizado, y solo cuando viene. */
    it("un registro fiscal que no cumple la regla del país rebota con 422; Canadá se guarda normalizado", async () => {
      const owner = await registerActiveOwner();
      await patchMe(owner.accessToken, { country: "MX" }).expect(200);
      const res = await patchMe(owner.accessToken, { taxId: "CINCO8507223N4" }).expect(422);
      expect(res.body).toMatchObject({ code: "tenants.invalid_tax_id" });
      // El wizard manda país y registro JUNTOS: se valida contra el que viene.
      const ca = await patchMe(owner.accessToken, {
        country: "CA",
        taxId: "123456789rt0001",
      }).expect(200);
      expect((ca.body as { taxId: string }).taxId).toBe("123456789 RT0001");
      // Lo ya guardado no se exige hasta tocarlo: cambiar el teléfono no revalida.
      await patchMe(owner.accessToken, { phone: "+14165550123" }).expect(200);
    });

    it("una región de otro país rebota con 422: ON no es un estado mexicano", async () => {
      const owner = await registerActiveOwner();
      await patchMe(owner.accessToken, { country: "MX" }).expect(200);
      const res = await patchMe(owner.accessToken, { region: "ON" }).expect(422);
      expect(res.body).toMatchObject({ code: "tenants.tax_invalid_region" });
    });

    it("Canadá: el código postal se guarda normalizado, en mayúsculas y con su espacio", async () => {
      const owner = await registerActiveOwner();
      const res = await patchMe(owner.accessToken, {
        country: "CA",
        region: "ON",
        postalCode: "m5v3l9",
      }).expect(200);
      expect(res.body).toMatchObject({ region: "ON", postalCode: "M5V 3L9" });
    });

    it("sin país no hay regla: el código postal entra tal cual (recortado y en mayúsculas)", async () => {
      const owner = await registerActiveOwner();
      const res = await patchMe(owner.accessToken, { postalCode: " sw1a 1aa " }).expect(200);
      expect(res.body).toMatchObject({ postalCode: "SW1A 1AA" });
    });

    it("null BORRA: la línea 2, la ciudad y el CP se pueden quitar, como el teléfono", async () => {
      const owner = await registerActiveOwner();
      await patchMe(owner.accessToken, {
        addressLine2: "Interior 3",
        city: "Toluca",
        postalCode: "50000",
      }).expect(200);
      const res = await patchMe(owner.accessToken, {
        addressLine2: null,
        city: null,
        postalCode: null,
      }).expect(200);
      expect(res.body).toMatchObject({ addressLine2: null, city: null, postalCode: null });
    });
  });

  describe("Contrato: tenant en POST /auth/login === tenant en GET /me (A1)", () => {
    it("las mismas keys y los mismos valores en ambos endpoints", async () => {
      const email = `owner-${randomUUID()}@example.com`;
      const registerResponse = await request(app.getHttpServer())
        .post("/auth/register-tenant")
        .send({
          tenantName: `Acme ${randomUUID()}`,
          email,
          password: PASSWORD,
          firstName: "Ana",
          lastName: "Pérez",
          locale: "es",
        })
        .expect(201);
      const sentMail = mailer.sent.find((m) => m.to === email);
      const token = extractTokenFromLink(sentMail?.vars.link);
      await request(app.getHttpServer()).post("/auth/verify-email").send({ token }).expect(200);

      const loginResponse = await request(app.getHttpServer())
        .post("/auth/login")
        .send({ email, password: PASSWORD })
        .expect(200);

      const meResponse = await request(app.getHttpServer())
        .get("/me")
        .set("Authorization", bearer(loginResponse.body.accessToken as string))
        .expect(200);

      const loginTenant = loginResponse.body.user.tenant;
      const meTenant = meResponse.body.tenant;

      expect(loginTenant).toBeDefined();
      expect(meTenant).toBeDefined();
      expect(Object.keys(loginTenant).sort()).toEqual(Object.keys(meTenant).sort());
      expect(loginTenant).toEqual(meTenant);
      const body = registerResponse.body as { tenantId: string };
      expect(loginTenant).toMatchObject({ id: body.tenantId, onboarded: false });
    });
  });

  /**
   * Data migration de phone (2026-08-25, segunda pasada): el primer despliegue
   * aceptó teléfonos con separadores ("+52 55 1234 5678") y este endurecimiento
   * a E.164 canónico no puede dejar atrás filas que el propio API ya no
   * aceptaría. Mismo molde de replay que la data migration de tenants:manage:
   * se ejecuta el SQL REAL del archivo, dos veces, para probar contenido e
   * idempotencia de una sola pasada.
   */
  describe("Data migration: los phone guardados con separadores quedan canónicos", () => {
    it("normaliza al replay del SQL real y es idempotente", async () => {
      const dirty = await prisma.tenant.create({
        data: { name: `Sucio ${randomUUID()}`, phone: "+52 55 1234 5678" },
      });

      const adminConnectionString = process.env.DATABASE_URL_ADMIN ?? process.env.DATABASE_URL;
      if (!adminConnectionString) {
        throw new Error("Falta DATABASE_URL_ADMIN (o DATABASE_URL) para replayar la migración");
      }
      const adminPrisma = new PrismaClient({
        adapter: new PrismaPg({ connectionString: adminConnectionString }),
      });

      try {
        const migrationSql = readFileSync(
          join(__dirname, "../../prisma/migrations/20260825230000_tenant_phone_e164/migration.sql"),
          "utf-8",
        );
        const statements = migrationSql
          .split("\n")
          .filter((line) => !line.trim().startsWith("--"))
          .join("\n")
          .split(";")
          .map((s) => s.trim())
          .filter((s) => s.length > 0);

        for (const statement of statements) {
          await adminPrisma.$executeRawUnsafe(statement);
        }
        for (const statement of statements) {
          await adminPrisma.$executeRawUnsafe(statement);
        }
      } finally {
        await adminPrisma.$disconnect();
      }

      const normalized = await prisma.tenant.findUniqueOrThrow({ where: { id: dirty.id } });
      expect(normalized.phone).toBe("+525512345678");
    });
  });

  /**
   * Data migration del rename de roles (Carlos, 2026-08-26):
   * TenantAdmin -> Admin y POS_Seller -> Seller para tenants ya
   * provisionados. Mismo molde de replay que las otras: el SQL REAL, dos
   * veces. La guarda NOT EXISTS respeta a un tenant que ya creó su propio
   * "Admin": su rol inicial conserva el nombre viejo en vez de chocar con
   * el unique(tenant_id, name).
   */
  describe("Data migration: los roles iniciales se renombran (2026-08-26)", () => {
    async function replayRename() {
      const adminConnectionString = process.env.DATABASE_URL_ADMIN ?? process.env.DATABASE_URL;
      if (!adminConnectionString) {
        throw new Error("Falta DATABASE_URL_ADMIN (o DATABASE_URL) para replayar la migración");
      }
      const adminPrisma = new PrismaClient({
        adapter: new PrismaPg({ connectionString: adminConnectionString }),
      });
      try {
        const migrationSql = readFileSync(
          join(
            __dirname,
            "../../prisma/migrations/20260826050000_rename_initial_roles/migration.sql",
          ),
          "utf-8",
        );
        const statements = migrationSql
          .split("\n")
          .filter((line) => !line.trim().startsWith("--"))
          .join("\n")
          .split(";")
          .map((s) => s.trim())
          .filter((s) => s.length > 0);
        for (const statement of statements) {
          await adminPrisma.$executeRawUnsafe(statement);
        }
        for (const statement of statements) {
          await adminPrisma.$executeRawUnsafe(statement);
        }
      } finally {
        await adminPrisma.$disconnect();
      }
    }

    it("renombra los roles viejos al replay del SQL real, idempotente", async () => {
      const tenant = await prisma.tenant.create({ data: { name: `Legacy roles ${randomUUID()}` } });
      await prisma.withTenantContext(tenant.id, async (tx) => {
        await tx.role.create({ data: { tenantId: tenant.id, name: "TenantAdmin" } });
        await tx.role.create({ data: { tenantId: tenant.id, name: "POS_Seller" } });
      });

      await replayRename();

      const nombres = await prisma.withTenantContext(tenant.id, (tx) =>
        tx.role.findMany({ where: { tenantId: tenant.id }, select: { name: true } }),
      );
      expect(nombres.map((r) => r.name).sort()).toEqual(["Admin", "Seller"]);
    });

    it("un tenant que YA tenía su propio rol «Admin» no choca: el inicial conserva el nombre viejo", async () => {
      const tenant = await prisma.tenant.create({ data: { name: `Conflicto ${randomUUID()}` } });
      await prisma.withTenantContext(tenant.id, async (tx) => {
        await tx.role.create({ data: { tenantId: tenant.id, name: "TenantAdmin" } });
        await tx.role.create({ data: { tenantId: tenant.id, name: "Admin" } });
      });

      await replayRename();

      const nombres = await prisma.withTenantContext(tenant.id, (tx) =>
        tx.role.findMany({ where: { tenantId: tenant.id }, select: { name: true } }),
      );
      expect(nombres.map((r) => r.name).sort()).toEqual(["Admin", "TenantAdmin"]);
    });
  });

  // 01.11/01.12: la data migration otorga `tenants:manage` a TenantAdmin de
  // tenants YA EXISTENTES (creados antes de que la migración corriera), sin
  // duplicar el grant. Se simula el estado "pre-migración" a mano (un tenant
  // + rol TenantAdmin SIN el permiso) y se re-ejecuta el SQL real de la
  // migración — así el test cae si alguien edita el archivo y rompe el
  // ON CONFLICT DO NOTHING.
  describe("Data migration: tenants:manage llega a TenantAdmin existentes", () => {
    it("otorga el permiso sin duplicar al re-aplicar el mismo SQL dos veces", async () => {
      // El tenant/rol "legacy" se crea con el cliente RUNTIME (sellpoint_app,
      // sujeto a RLS) — así nace cualquier tenant real.
      const tenant = await prisma.tenant.create({
        data: { name: `Legacy ${randomUUID()}` },
      });
      const role = await prisma.withTenantContext(tenant.id, (tx) =>
        tx.role.create({ data: { tenantId: tenant.id, name: "TenantAdmin" } }),
      );

      // La migración real corre con DATABASE_URL_ADMIN (superuser: bypasea
      // RLS — ver prisma.config.ts). Replayarla con el cliente RUNTIME
      // (sujeto a RLS) daría 0 filas en el `SELECT ... FROM roles` — un
      // falso rojo que no refleja cómo corre `prisma migrate deploy` de
      // verdad. Mismo cliente admin que `prisma/seed.ts`.
      const adminConnectionString = process.env.DATABASE_URL_ADMIN ?? process.env.DATABASE_URL;
      if (!adminConnectionString) {
        throw new Error("Falta DATABASE_URL_ADMIN (o DATABASE_URL) para replayar la migración");
      }
      const adminPrisma = new PrismaClient({
        adapter: new PrismaPg({ connectionString: adminConnectionString }),
      });

      try {
        const migrationSql = readFileSync(
          join(
            __dirname,
            "../../prisma/migrations/20260815021155_tenants_manage_permission/migration.sql",
          ),
          "utf-8",
        );
        const sqlWithoutComments = migrationSql
          .split("\n")
          .filter((line) => !line.trim().startsWith("--"))
          .join("\n");
        const statements = sqlWithoutComments
          .split(";")
          .map((s) => s.trim())
          .filter((s) => s.length > 0);

        for (const statement of statements) {
          await adminPrisma.$executeRawUnsafe(statement);
        }
        // Segunda pasada: el ON CONFLICT DO NOTHING no debe romper ni duplicar.
        for (const statement of statements) {
          await adminPrisma.$executeRawUnsafe(statement);
        }
      } finally {
        await adminPrisma.$disconnect();
      }

      const grants = await prisma.withTenantContext(tenant.id, (tx) =>
        tx.rolePermission.findMany({
          where: { roleId: role.id, permission: { code: "tenants:manage" } },
        }),
      );
      expect(grants).toHaveLength(1);
    });
  });
});
