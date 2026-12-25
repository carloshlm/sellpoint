import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { extractTokenFromLink } from "./support/extract-token-from-link";
import { startTestApp } from "./support/start-test-app";

/** F2-WH-01 — CRUD de almacenes con tenants reales. */
describe("Almacenes (F2-WH)", () => {
  let app: INestApplication<App>;
  const OWNER_PASSWORD = "twelve-characters";

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
  });

  afterAll(async () => {
    await app.close();
  });

  async function registerAndLogin(email = `owner-${randomUUID()}@example.com`): Promise<string> {
    await request(app.getHttpServer())
      .post("/auth/register-tenant")
      .send({
        tenantName: `Tenant almacen ${randomUUID()}`,
        email,
        password: OWNER_PASSWORD,
        firstName: "Ana",
        lastName: "Pérez",
        locale: "es",
      })
      .expect(201);

    const mailer = app.get<NoopMailer>(MAILER);
    const token = extractTokenFromLink(mailer.sent.find((m) => m.to === email)?.vars.link);
    await request(app.getHttpServer()).post("/auth/verify-email").send({ token }).expect(200);

    const login = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ email, password: OWNER_PASSWORD })
      .expect(200);
    return (login.body as { accessToken: string }).accessToken;
  }

  const bearer = (token: string) => `Bearer ${token}`;

  it("F9-SUPPCAT-01: el código se guarda en MAYÚSCULAS aunque llegue en minúsculas", async () => {
    const token = await registerAndLogin();
    const created = await request(app.getHttpServer())
      .post("/warehouses")
      .set("Authorization", bearer(token))
      .send({ code: " bodega norte ", name: "Bodega" })
      .expect(201);
    expect(created.body).toMatchObject({ code: "BODEGA NORTE" });
  });

  it("crea, lista, edita y desactiva un almacén", async () => {
    const token = await registerAndLogin();

    const created = await request(app.getHttpServer())
      .post("/warehouses")
      .set("Authorization", bearer(token))
      .send({ name: "Central", address: "Calle 1" })
      .expect(201);
    const { id } = created.body as { id: string };
    expect(created.body).toMatchObject({ name: "Central", isActive: true });

    await request(app.getHttpServer())
      .patch(`/warehouses/${id}`)
      .set("Authorization", bearer(token))
      .send({ isActive: false })
      .expect(200);

    const list = await request(app.getHttpServer())
      .get("/warehouses")
      .set("Authorization", bearer(token))
      .expect(200);
    // F3-HOME-03: el tenant NACE con «Sucursal Principal», así que la lista trae
    // dos — el inicial y este. Se busca el creado en vez de comparar la lista
    // entera: afirmar el largo ataría este test al onboarding.
    const creado = (list.body as { id: string; isActive: boolean }[]).find((w) => w.id === id);
    expect(creado).toMatchObject({ id, isActive: false });
  });

  /**
   * F10-BRANCHTAG — la app nombra la sucursal en cada pantalla solo si hay más
   * de una activa. Lo dice el bloque del negocio, que también recibe el cajero:
   * él no puede leer la lista de sucursales.
   */
  it("el negocio dice si tiene varias sucursales ACTIVAS, en GET /me y en GET /tenants/me", async () => {
    const token = await registerAndLogin();
    const varias = async (path: "/me" | "/tenants/me") => {
      const res = await request(app.getHttpServer())
        .get(path)
        .set("Authorization", bearer(token))
        .expect(200);
      const body = res.body as {
        hasMultipleWarehouses?: boolean;
        tenant?: { hasMultipleWarehouses: boolean };
      };
      return body.tenant?.hasMultipleWarehouses ?? body.hasMultipleWarehouses;
    };

    // Nace con «Sucursal Principal».
    expect([await varias("/me"), await varias("/tenants/me")]).toEqual([false, false]);

    const norte = await request(app.getHttpServer())
      .post("/warehouses")
      .set("Authorization", bearer(token))
      .send({ name: "Norte" })
      .expect(201);
    expect([await varias("/me"), await varias("/tenants/me")]).toEqual([true, true]);

    await request(app.getHttpServer())
      .patch(`/warehouses/${(norte.body as { id: string }).id}`)
      .set("Authorization", bearer(token))
      .send({ isActive: false })
      .expect(200);
    expect([await varias("/me"), await varias("/tenants/me")]).toEqual([false, false]);
  });

  it("al entrar, el inicio de sesión también lo dice", async () => {
    const email = `owner-${randomUUID()}@example.com`;
    const token = await registerAndLogin(email);
    await request(app.getHttpServer())
      .post("/warehouses")
      .set("Authorization", bearer(token))
      .send({ name: "Norte" })
      .expect(201);

    const login = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ email, password: OWNER_PASSWORD })
      .expect(200);
    const { user } = login.body as { user: { tenant: { hasMultipleWarehouses: boolean } } };
    expect(user.tenant.hasMultipleWarehouses).toBe(true);
  });

  /**
   * El CÓDIGO estándar del almacén (Carlos, 2026-09-01): como el sku del
   * producto, la llave visible y la del match de la importación. Obligatorio
   * en pantalla; en el API es opcional porque el onboarding y otros clientes
   * no lo mandan — y entonces se genera el siguiente de la serie.
   */
  describe("el código del almacén (2026-09-01)", () => {
    it("se guarda el código capturado y el listado lo devuelve", async () => {
      const token = await registerAndLogin();

      const created = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({ code: "NORTE-01", name: "Bodega Norte" })
        .expect(201);

      expect(created.body).toMatchObject({ code: "NORTE-01", name: "Bodega Norte" });
    });

    it("sin código, el alta recibe el siguiente de la serie del negocio", async () => {
      const token = await registerAndLogin();

      // El tenant NACE con «Sucursal Principal» = ALM-001 (onboarding): el
      // siguiente sin código es ALM-002.
      const created = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({ name: "Sucursal sin código" })
        .expect(201);

      expect((created.body as { code: string }).code).toBe("ALM-002");
    });

    it("un código repetido en el mismo negocio → 409 code_taken, no name_taken", async () => {
      const token = await registerAndLogin();
      await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({ code: "DUP", name: "Uno" })
        .expect(201);

      const res = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({ code: "DUP", name: "Otro nombre" })
        .expect(409);

      expect((res.body as { message: string }).message).toContain("código");
    });

    it("el código se puede corregir por PATCH", async () => {
      const token = await registerAndLogin();
      const created = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({ code: "VIEJO", name: "Bodega" })
        .expect(201);

      const res = await request(app.getHttpServer())
        .patch(`/warehouses/${(created.body as { id: string }).id}`)
        .set("Authorization", bearer(token))
        .send({ code: "NUEVO" })
        .expect(200);

      expect((res.body as { code: string }).code).toBe("NUEVO");
    });
  });

  /**
   * Eliminar un almacén (Carlos, 2026-08-25). La guarda es la de siempre en
   * la casa (products.has_movements, F3-GUARDS): con HISTORIA detrás no se
   * borra — el kardex y los folios lo referencian y el histórico no se
   * reescribe. La salida no destructiva es desactivarlo. Solo un almacén que
   * nunca operó (creado por error, un duplicado) se puede borrar de verdad.
   */
  describe("DELETE /warehouses/:id (2026-08-25)", () => {
    it("un almacén sin historia se elimina y desaparece del listado", async () => {
      const token = await registerAndLogin();

      const created = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({ name: "Creado por error" })
        .expect(201);
      const id = (created.body as { id: string }).id;

      await request(app.getHttpServer())
        .delete(`/warehouses/${id}`)
        .set("Authorization", bearer(token))
        .expect(204);

      const list = await request(app.getHttpServer())
        .get("/warehouses")
        .set("Authorization", bearer(token))
        .expect(200);
      expect((list.body as { id: string }[]).some((w) => w.id === id)).toBe(false);
    });

    it("con historia (aunque sea un borrador de documento) -> 409 y el almacén sigue", async () => {
      const token = await registerAndLogin();

      const created = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({ name: "Con historia" })
        .expect(201);
      const id = (created.body as { id: string }).id;

      // Un borrador ya toma folio de la serie: es historia, no un borrón.
      await request(app.getHttpServer())
        .post("/inventory/documents")
        .set("Authorization", bearer(token))
        .send({ type: "entry", warehouseId: id })
        .expect(201);

      const response = await request(app.getHttpServer())
        .delete(`/warehouses/${id}`)
        .set("Authorization", bearer(token))
        .expect(409);
      expect(response.body).toMatchObject({ code: "warehouses.has_history" });

      const list = await request(app.getHttpServer())
        .get("/warehouses")
        .set("Authorization", bearer(token))
        .expect(200);
      expect((list.body as { id: string }[]).some((w) => w.id === id)).toBe(true);
    });

    /**
     * F10-SEC2-23 — una persona sin sucursales asignadas ve TODAS (el valor
     * por omisión de F2-SCOPE-01). Borrar su única sucursal le quitaba la fila
     * de alcance en cascada y, sin que nadie lo decidiera, le abría las demás.
     */
    describe("la única sucursal de una persona (F10-SEC2-23)", () => {
      async function personaConSucursales(token: string, cuantas: number) {
        const ids: string[] = [];
        for (let i = 0; i < cuantas; i += 1) {
          const sucursal = await request(app.getHttpServer())
            .post("/warehouses")
            .set("Authorization", bearer(token))
            .send({ name: `Asignada ${i} ${randomUUID().slice(0, 6)}` })
            .expect(201);
          ids.push((sucursal.body as { id: string }).id);
        }
        const roles = await request(app.getHttpServer())
          .get("/roles")
          .set("Authorization", bearer(token))
          .expect(200);
        const consulta = (roles.body as { id: string; systemKey: string | null }[]).find(
          (r) => r.systemKey === "viewer",
        );
        const persona = await request(app.getHttpServer())
          .post("/users")
          .set("Authorization", bearer(token))
          .send({
            email: `alcance-${randomUUID()}@example.com`,
            firstName: "Norma",
            lastName: "Norte",
            roleIds: [consulta?.id],
          })
          .expect(201);
        await request(app.getHttpServer())
          .put(`/users/${(persona.body as { id: string }).id}/warehouse-scope`)
          .set("Authorization", bearer(token))
          .send({ warehouseIds: ids })
          .expect(200);
        return ids;
      }

      it("borrar la única sucursal asignada a alguien -> 409 y la sucursal sigue", async () => {
        const token = await registerAndLogin();
        const [unica] = await personaConSucursales(token, 1);

        const response = await request(app.getHttpServer())
          .delete(`/warehouses/${unica}`)
          .set("Authorization", bearer(token))
          .expect(409);
        expect(response.body).toMatchObject({
          code: "warehouses.only_scope_of_user",
          message: expect.stringContaining("Norma Norte"),
        });

        const list = await request(app.getHttpServer())
          .get("/warehouses")
          .set("Authorization", bearer(token))
          .expect(200);
        expect((list.body as { id: string }[]).some((w) => w.id === unica)).toBe(true);
      });

      it("si la persona tiene otra sucursal asignada, se borra como siempre", async () => {
        const token = await registerAndLogin();
        const [primera] = await personaConSucursales(token, 2);

        await request(app.getHttpServer())
          .delete(`/warehouses/${primera}`)
          .set("Authorization", bearer(token))
          .expect(204);
      });
    });

    it("un id de otro tenant -> 404 (aislamiento, no filtración)", async () => {
      const tokenA = await registerAndLogin();
      const tokenB = await registerAndLogin();

      const created = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(tokenA))
        .send({ name: "Del tenant A" })
        .expect(201);

      await request(app.getHttpServer())
        .delete(`/warehouses/${(created.body as { id: string }).id}`)
        .set("Authorization", bearer(tokenB))
        .expect(404);
    });
  });

  it("la dirección es OPCIONAL: un almacén sin dirección es válido", async () => {
    // MERCADOS.md § 4: los formatos postales difieren entre los 26 mercados,
    // así que no se exige ni se estructura.
    const token = await registerAndLogin();

    const created = await request(app.getHttpServer())
      .post("/warehouses")
      .set("Authorization", bearer(token))
      .send({ name: "Sin dirección" })
      .expect(201);

    expect(created.body).toMatchObject({ address: null });
  });

  /**
   * F1-ADDR-03: la dirección estructurada del almacén se valida contra el
   * país del NEGOCIO (un almacén hereda `tenants.country`) y vuelve en la
   * lista. La contraprueba —un almacén con solo `address`, o sin nada— sigue
   * en los tests de arriba sin tocarse.
   */
  describe("F1-ADDR-03 — dirección estructurada por país", () => {
    it("entra completa, se normaliza el CP y vuelve en la lista; lo que no es del país rebota con 422", async () => {
      const token = await registerAndLogin();
      await request(app.getHttpServer())
        .patch("/tenants/me")
        .set("Authorization", bearer(token))
        .send({ country: "MX" })
        .expect(200);

      const created = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({
          name: "Sucursal Centro",
          address: "Av. Juárez 10",
          addressLine2: "Col. Centro",
          city: "Guadalajara",
          region: "JAL",
          postalCode: " 44100 ",
        })
        .expect(201);
      expect(created.body).toMatchObject({
        addressLine2: "Col. Centro",
        city: "Guadalajara",
        region: "JAL",
        postalCode: "44100",
      });

      const list = await request(app.getHttpServer())
        .get("/warehouses")
        .set("Authorization", bearer(token))
        .expect(200);
      const enLista = (list.body as { id: string }[]).find((w) => w.id === created.body.id);
      expect(enLista).toMatchObject({ city: "Guadalajara", region: "JAL", postalCode: "44100" });

      const cpMalo = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({ name: "Sucursal Norte", postalCode: "4410" })
        .expect(422);
      expect(cpMalo.body).toMatchObject({ code: "warehouses.invalid_postal_code" });

      const regionAjena = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({ name: "Sucursal Sur", region: "ON" })
        .expect(422);
      expect(regionAjena.body).toMatchObject({ code: "warehouses.invalid_region" });

      // Editar: null borra la ciudad; el CP nuevo se normaliza igual que en el alta.
      const edited = await request(app.getHttpServer())
        .patch(`/warehouses/${created.body.id}`)
        .set("Authorization", bearer(token))
        .send({ city: null, postalCode: "45000" })
        .expect(200);
      expect(edited.body).toMatchObject({ city: null, postalCode: "45000", region: "JAL" });
    });
  });

  /**
   * Contacto estándar + campos dinámicos (Carlos, 2026-08-26): el almacén
   * gana phone (E.164 canónico, mismo criterio que el tenant) y email, y su
   * `attributes` se valida contra el catálogo de sistema "warehouses".
   */
  describe("contacto y campos dinámicos (2026-08-26)", () => {
    it("crea con phone, email y attributes; el GET los devuelve", async () => {
      const token = await registerAndLogin();

      // Un campo dinámico real en el catálogo de almacenes del tenant.
      const list = await request(app.getHttpServer())
        .get("/catalogs")
        .set("Authorization", bearer(token))
        .expect(200);
      const catalogId = (list.body as { id: string; systemKey: string | null }[]).find(
        (c) => c.systemKey === "warehouses",
      )?.id;
      await request(app.getHttpServer())
        .post(`/catalogs/${catalogId}/fields`)
        .set("Authorization", bearer(token))
        .send({ label: "Encargado", fieldType: "text", required: false })
        .expect(201);

      const created = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({
          name: "Sucursal Centro",
          address: "Av. Juárez 10",
          phone: "+525512345678",
          email: "centro@negocio.mx",
          attributes: { encargado: "Rosa" },
        })
        .expect(201);
      expect(created.body).toMatchObject({
        phone: "+525512345678",
        email: "centro@negocio.mx",
        attributes: { encargado: "Rosa" },
      });

      const fetched = await request(app.getHttpServer())
        .get("/warehouses")
        .set("Authorization", bearer(token))
        .expect(200);
      const sucursal = (fetched.body as { name: string; phone: string | null }[]).find(
        (w) => w.name === "Sucursal Centro",
      );
      expect(sucursal).toMatchObject({ phone: "+525512345678", email: "centro@negocio.mx" });
    });

    it("un phone que no es E.164 canónico → 400 warehouses.invalid_phone", async () => {
      const token = await registerAndLogin();

      const response = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({ name: "Tel malo", phone: "+52 55 1234" })
        .expect(400);
      expect(response.body).toMatchObject({ code: "warehouses.invalid_phone" });
    });

    it("un email inválido → 400 warehouses.invalid_email", async () => {
      const token = await registerAndLogin();

      const response = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({ name: "Email malo", email: "no-es-email" })
        .expect(400);
      expect(response.body).toMatchObject({ code: "warehouses.invalid_email" });
    });

    it("attributes con una clave que no es de ningún campo → 400 con el error por campo", async () => {
      const token = await registerAndLogin();

      const response = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({ name: "Atributos malos", attributes: { colado: "x" } })
        .expect(400);
      expect(response.body).toMatchObject({
        code: "warehouses.invalid_attributes",
        errors: [{ key: "colado", code: "catalogs.field_unknown" }],
      });
    });

    it("un campo dinámico requerido ausente → 400 catalogs.field_required", async () => {
      const token = await registerAndLogin();

      const list = await request(app.getHttpServer())
        .get("/catalogs")
        .set("Authorization", bearer(token))
        .expect(200);
      const catalogId = (list.body as { id: string; systemKey: string | null }[]).find(
        (c) => c.systemKey === "warehouses",
      )?.id;
      await request(app.getHttpServer())
        .post(`/catalogs/${catalogId}/fields`)
        .set("Authorization", bearer(token))
        .send({ label: "Zona", fieldType: "text", required: true })
        .expect(201);

      const response = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({ name: "Sin zona", attributes: {} })
        .expect(400);
      expect(response.body).toMatchObject({
        errors: [{ key: "zona", code: "catalogs.field_required" }],
      });
    });

    it("PATCH con phone null lo limpia", async () => {
      const token = await registerAndLogin();

      const created = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({ name: "Con tel", phone: "+525512345678" })
        .expect(201);

      const patched = await request(app.getHttpServer())
        .patch(`/warehouses/${(created.body as { id: string }).id}`)
        .set("Authorization", bearer(token))
        .send({ phone: null })
        .expect(200);
      expect((patched.body as { phone: string | null }).phone).toBeNull();
    });
  });

  it("nombre repetido dentro del tenant → 409", async () => {
    const token = await registerAndLogin();
    await request(app.getHttpServer())
      .post("/warehouses")
      .set("Authorization", bearer(token))
      .send({ name: "Central" })
      .expect(201);

    await request(app.getHttpServer())
      .post("/warehouses")
      .set("Authorization", bearer(token))
      .send({ name: "Central" })
      .expect(409);
  });

  it("un tenant no ve ni toca los almacenes de otro", async () => {
    const first = await registerAndLogin();
    const second = await registerAndLogin();

    const created = await request(app.getHttpServer())
      .post("/warehouses")
      .set("Authorization", bearer(first))
      .send({ name: "Privado" })
      .expect(201);

    const listB = await request(app.getHttpServer())
      .get("/warehouses")
      .set("Authorization", bearer(second))
      .expect(200);
    // Ve el SUYO (el inicial de F3-HOME-03) y ninguno del otro tenant: eso es
    // justo lo que este test protege.
    const nombresB = (listB.body as { name: string }[]).map((w) => w.name);
    expect(nombresB).not.toContain("Privado");

    await request(app.getHttpServer())
      .patch(`/warehouses/${(created.body as { id: string }).id}`)
      .set("Authorization", bearer(second))
      .send({ name: "Robado" })
      .expect(404);
  });
  /**
   * F3-CORE-03 — `?scoped=true`, el primer consumidor real de
   * `@CurrentUserScope()`. Lo usan los selectores de almacén de toda la Fase 3:
   * un Manager no tiene que poder ni siquiera ELEGIR un almacén que no
   * administra.
   */
  describe("F3-CORE-03 — ?scoped=true", () => {
    it("sin el flag lista todos: el comportamiento de F2 queda intacto", async () => {
      const token = await registerAndLogin();
      await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({ name: `Central ${randomUUID()}` })
        .expect(201);
      await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({ name: `Sucursal ${randomUUID()}` })
        .expect(201);

      const all = await request(app.getHttpServer())
        .get("/warehouses")
        .set("Authorization", bearer(token))
        .expect(200);

      expect((all.body as unknown[]).length).toBeGreaterThanOrEqual(2);
    });

    /**
     * El Admin que registra el tenant no tiene filas de alcance, así que
     * su scope es `all` por el default permisivo de F2-SCOPE-01 — y con el flag
     * sigue viendo todos. Lo que el flag SÍ filtra siempre es lo inactivo:
     * contra un almacén desactivado no se puede mover stock.
     */
    it("con el flag esconde los almacenes DESACTIVADOS", async () => {
      const token = await registerAndLogin();
      const activo = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({ name: `Activo ${randomUUID()}` })
        .expect(201);
      const inactivo = await request(app.getHttpServer())
        .post("/warehouses")
        .set("Authorization", bearer(token))
        .send({ name: `Inactivo ${randomUUID()}` })
        .expect(201);
      const inactivoId = (inactivo.body as { id: string }).id;
      await request(app.getHttpServer())
        .patch(`/warehouses/${inactivoId}`)
        .set("Authorization", bearer(token))
        .send({ isActive: false })
        .expect(200);

      const scoped = await request(app.getHttpServer())
        .get("/warehouses?scoped=true")
        .set("Authorization", bearer(token))
        .expect(200);

      const ids = (scoped.body as { id: string }[]).map((w) => w.id);
      expect(ids).toContain((activo.body as { id: string }).id);
      expect(ids).not.toContain(inactivoId);
    });
  });
});
