import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { gtinCheckDigit } from "@sellpoint/shared";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { extractTokenFromLink } from "./support/extract-token-from-link";
import { startTestApp } from "./support/start-test-app";

/**
 * F2-PROD / F2-PRESENT / F2-BOM. Cubre el camino completo del catálogo de
 * productos, incluido el ejemplo de Carlos: "1 kg de azúcar alcanza para 50
 * cafés", que se guarda por porción y se calcula contra el stock.
 */
describe("Productos, presentaciones y composición (F2-PROD/PRESENT/BOM)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const OWNER_PASSWORD = "twelve-characters";

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  async function registerAndLogin(
    locale: "es" | "en" = "es",
  ): Promise<{ token: string; tenantId: string }> {
    const email = `owner-${randomUUID()}@example.com`;
    const registered = await request(app.getHttpServer())
      .post("/auth/register-tenant")
      .send({
        tenantName: `Tenant prod ${randomUUID()}`,
        email,
        password: OWNER_PASSWORD,
        firstName: "Ana",
        lastName: "Pérez",
        locale,
      })
      .expect(201);

    const mailer = app.get<NoopMailer>(MAILER);
    const token = extractTokenFromLink(mailer.sent.find((m) => m.to === email)?.vars.link);
    await request(app.getHttpServer()).post("/auth/verify-email").send({ token }).expect(200);

    const login = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ email, password: OWNER_PASSWORD })
      .expect(200);

    return {
      token: (login.body as { accessToken: string }).accessToken,
      tenantId: (registered.body as { tenantId: string }).tenantId,
    };
  }

  const bearer = (token: string) => `Bearer ${token}`;

  function createProduct(token: string, body: Record<string, unknown>) {
    return request(app.getHttpServer())
      .post("/products")
      .set("Authorization", bearer(token))
      .send(body);
  }

  describe("F2-PROD — alta y precio", () => {
    it("F9-SUPPCAT-01: el sku se guarda en MAYÚSCULAS aunque llegue en minúsculas", async () => {
      const { token } = await registerAndLogin();
      const sufijo = randomUUID().slice(0, 6);
      const created = await createProduct(token, {
        sku: `  ref.${sufijo}/a `,
        name: "Con sku en minúsculas",
        baseUnit: "unit",
      }).expect(201);
      // Se recorta y se sube; el punto y la barra son parte del código.
      expect((created.body as { sku: string }).sku).toBe(`REF.${sufijo.toUpperCase()}/A`);
      // El mismo código en otra capitalización es el MISMO producto: 409.
      await createProduct(token, { sku: `REF.${sufijo}/A`, name: "Otro", baseUnit: "unit" }).expect(
        409,
      );
    });

    it("el alta crea la presentación base «Pieza ×1» con el precio del formulario", async () => {
      const { token } = await registerAndLogin();

      const created = await createProduct(token, {
        sku: `PAR-${randomUUID().slice(0, 8)}`,
        name: "Paracetamol 500mg",
        baseUnit: "unit",
        price: 15.5,
        cost: 9,
      }).expect(201);

      const detail = await request(app.getHttpServer())
        .get(`/products/${(created.body as { id: string }).id}`)
        .set("Authorization", bearer(token))
        .expect(200);

      const presentations = (detail.body as { presentations: Record<string, unknown>[] })
        .presentations;
      expect(presentations).toHaveLength(1);
      expect(presentations[0]).toMatchObject({
        name: "Pieza",
        factor: "1",
        isDefaultSale: true,
        price: "15.5",
        cost: "9",
        // `unit` es categoría `count`: no admite decimales.
        allowFractionalInput: false,
      });
    });

    /**
     * ── EL CÓDIGO DE BARRAS EN EL ALTA (2026-08-24, pedido de Carlos) ────
     *
     * «No me gusta que se tenga que hacer dos pasos para dar de alta un
     * producto y asignarle un código de barras después.» Tiene razón, y el
     * camino ya existía: `price` y `cost` viajan en el formulario del PRODUCTO
     * y el service los escribe en la presentación BASE. El código de barras es
     * el mismo caso — para el usuario es «el código del producto», para el
     * modelo es la fila base.
     *
     * Sigue viviendo en la presentación y no en `products`: la caja de 12 y la
     * pieza suelta tienen códigos DISTINTOS, y ahí es donde el POS lo busca
     * para preseleccionar la presentación correcta al escanear.
     */
    it("el alta guarda el código de barras en la presentación base", async () => {
      const { token } = await registerAndLogin();

      const created = await createProduct(token, {
        sku: `OAT-${randomUUID().slice(0, 8)}`,
        name: "Oatmeal Bars",
        baseUnit: "unit",
        price: 20,
        barcode: "064042603179",
      }).expect(201);

      const detail = await request(app.getHttpServer())
        .get(`/products/${(created.body as { id: string }).id}`)
        .set("Authorization", bearer(token))
        .expect(200);

      const presentations = (detail.body as { presentations: Record<string, unknown>[] })
        .presentations;
      expect(presentations[0]).toMatchObject({ isDefaultSale: true, barcode: "064042603179" });
    });

    it("editar el producto corrige el código de barras de su presentación base", async () => {
      const { token } = await registerAndLogin();
      const created = await createProduct(token, {
        sku: `OAT-${randomUUID().slice(0, 8)}`,
        name: "Oatmeal Bars",
        baseUnit: "unit",
        barcode: "111111111117",
      }).expect(201);
      const id = (created.body as { id: string }).id;

      await request(app.getHttpServer())
        .patch(`/products/${id}`)
        .set("Authorization", bearer(token))
        .send({ barcode: "064042603179" })
        .expect(200);

      const detail = await request(app.getHttpServer())
        .get(`/products/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);
      const presentations = (detail.body as { presentations: Record<string, unknown>[] })
        .presentations;
      expect(presentations[0]).toMatchObject({ barcode: "064042603179" });
    });

    it("mandar `barcode: null` lo BORRA, que es distinto de no tocarlo", async () => {
      const { token } = await registerAndLogin();
      const created = await createProduct(token, {
        sku: `OAT-${randomUUID().slice(0, 8)}`,
        name: "Oatmeal Bars",
        baseUnit: "unit",
        barcode: "222222222224",
      }).expect(201);
      const id = (created.body as { id: string }).id;

      await request(app.getHttpServer())
        .patch(`/products/${id}`)
        .set("Authorization", bearer(token))
        .send({ barcode: null })
        .expect(200);

      const detail = await request(app.getHttpServer())
        .get(`/products/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);
      const presentations = (detail.body as { presentations: Record<string, unknown>[] })
        .presentations;
      expect(presentations[0]?.barcode).toBeNull();
    });

    /**
     * ⚠ El código repetido tiene que decir QUÉ se repitió. El `catch` del alta
     * mapeaba TODA violación de unicidad a `products.sku_taken`, así que un
     * código de barras duplicado acusaba al SKU — y el usuario buscaría el
     * problema donde no está.
     */
    it("un código de barras ya usado da 409 nombrando el CÓDIGO, no el SKU", async () => {
      const { token } = await registerAndLogin();
      await createProduct(token, {
        sku: `UNO-${randomUUID().slice(0, 8)}`,
        name: "Primero",
        baseUnit: "unit",
        barcode: "333333333331",
      }).expect(201);

      const res = await createProduct(token, {
        sku: `DOS-${randomUUID().slice(0, 8)}`,
        name: "Segundo",
        baseUnit: "unit",
        barcode: "333333333331",
      }).expect(409);

      // La clave viaja en `code`; `message` trae el texto ya traducido — la
      // convención del resto de los 409 de este archivo.
      expect(res.body).toMatchObject({ code: "products.barcode_taken" });
    });

    it("la presentación base se llama como su UNIDAD, no «Pieza» a secas", async () => {
      // Carlos vio una presentación llamada "Unidad" en un producto medido en
      // gramos: valía 1 gramo y el nombre no lo decía.
      const { token } = await registerAndLogin();
      const created = await createProduct(token, {
        sku: `AZU-${randomUUID().slice(0, 8)}`,
        name: "Azúcar",
        baseUnit: "gr",
        price: 0.02,
      }).expect(201);

      const detail = await request(app.getHttpServer())
        .get(`/products/${(created.body as { id: string }).id}`)
        .set("Authorization", bearer(token))
        .expect(200);

      expect((detail.body as { presentations: { name: string }[] }).presentations[0]?.name).toBe(
        "Gramo",
      );
    });

    it("una unidad base continua deriva allowFractionalInput en true", async () => {
      const { token } = await registerAndLogin();

      const created = await createProduct(token, {
        sku: `LECHE-${randomUUID().slice(0, 8)}`,
        name: "Leche",
        baseUnit: "ml",
      }).expect(201);

      const detail = await request(app.getHttpServer())
        .get(`/products/${(created.body as { id: string }).id}`)
        .set("Authorization", bearer(token))
        .expect(200);

      expect(
        (detail.body as { presentations: { allowFractionalInput: boolean }[] }).presentations[0]
          ?.allowFractionalInput,
      ).toBe(true);
    });

    it("editar el precio del producto edita la presentación predeterminada, no crea otra", async () => {
      const { token } = await registerAndLogin();
      const created = await createProduct(token, {
        sku: `SKU-${randomUUID().slice(0, 8)}`,
        name: "Producto",
        price: 10,
      }).expect(201);
      const id = (created.body as { id: string }).id;

      await request(app.getHttpServer())
        .patch(`/products/${id}`)
        .set("Authorization", bearer(token))
        .send({ price: 22 })
        .expect(200);

      const detail = await request(app.getHttpServer())
        .get(`/products/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);

      const presentations = (detail.body as { presentations: { price: string }[] }).presentations;
      expect(presentations).toHaveLength(1);
      expect(presentations[0]?.price).toBe("22");
    });

    it("un importe con más de dos decimales se rechaza en vez de redondearse solo", async () => {
      // `DECIMAL(14,2)`: sin esta validación Postgres guardaría 15.56 y nadie
      // se enteraría de que el número que se escribió no es el que quedó.
      const { token } = await registerAndLogin();

      await createProduct(token, {
        sku: `DEC-${randomUUID().slice(0, 8)}`,
        name: "Tres decimales",
        price: 15.555,
      }).expect(400);

      const ok = await createProduct(token, {
        sku: `DEC-${randomUUID().slice(0, 8)}`,
        name: "Dos decimales",
        price: 15.55,
        cost: 9.9,
      }).expect(201);

      // La edición cierra la otra mitad de la puerta: sin esto se podría dar de
      // alta bien y ensuciar el precio después.
      await request(app.getHttpServer())
        .patch(`/products/${(ok.body as { id: string }).id}`)
        .set("Authorization", bearer(token))
        .send({ cost: 0.001 })
        .expect(400);
    });

    it("un importe que no cabe en la columna se rechaza diciendo que es GRANDE, no que tiene decimales", async () => {
      // `DECIMAL(14,2)` son 12 enteros: pasarse no se redondea callado como los
      // decimales, lo lanza Postgres como overflow crudo. Y el motivo importa:
      // decir "2 decimales" mandaría a mirar el lugar equivocado.
      const { token } = await registerAndLogin();

      const tooBig = await createProduct(token, {
        sku: `BIG-${randomUUID().slice(0, 8)}`,
        name: "Un billón",
        price: 1000000000000,
      }).expect(400);
      expect(tooBig.body.errors[0]).toMatchObject({
        key: "price",
        code: "products.amount_too_large",
      });

      // El máximo exacto sí entra: el límite es inclusivo.
      await createProduct(token, {
        sku: `MAX-${randomUUID().slice(0, 8)}`,
        name: "El máximo",
        price: 999999999999.99,
      }).expect(201);
    });

    it("el nombre admite 120 caracteres; uno más largo ya guardado se conserva al editar", async () => {
      const { token, tenantId } = await registerAndLogin();
      const sku = () => `N-${randomUUID().slice(0, 8)}`;
      const patch = (id: string, body: Record<string, unknown>) =>
        request(app.getHttpServer())
          .patch(`/products/${id}`)
          .set("Authorization", bearer(token))
          .send(body);
      const demasiado = [
        { key: "name", message: "Máximo 120 caracteres.", code: "validation.max_length" },
      ];

      const nuevo = await createProduct(token, { sku: sku(), name: "a".repeat(121) }).expect(400);
      expect((nuevo.body as { errors: unknown }).errors).toEqual(demasiado);
      const creado = await createProduct(token, { sku: sku(), name: "a".repeat(120) }).expect(201);
      const { id } = creado.body as { id: string };

      // Uno de antes del tope: el nombre viaja en cada guardado de la ficha.
      const viejo = `Jarabe ${"x".repeat(230)}`;
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.product.update({ where: { id }, data: { name: viejo } }),
      );
      const precio = await patch(id, { name: viejo, stockMin: 3 }).expect(200);
      expect(precio.body).toMatchObject({ name: viejo });

      // Cambiarlo sí pide el tope, aunque el nuevo sea más corto que el viejo.
      const cambio = await patch(id, { name: `Otro ${"x".repeat(116)}` }).expect(400);
      expect((cambio.body as { errors: unknown }).errors).toEqual(demasiado);
      await patch(id, { name: "Jarabe corto" }).expect(200);
    });

    it("SKU repetido en el tenant → 409; unidad desconocida → 400", async () => {
      const { token } = await registerAndLogin();
      const sku = `DUP-${randomUUID().slice(0, 8)}`;
      await createProduct(token, { sku, name: "Uno" }).expect(201);

      await createProduct(token, { sku, name: "Otro" }).expect(409);
      await createProduct(token, {
        sku: `X-${randomUUID().slice(0, 8)}`,
        name: "Raro",
        baseUnit: "parsec",
      }).expect(400);
    });

    it("la búsqueda encuentra por SKU, por nombre y por código de barras de una presentación", async () => {
      const { token } = await registerAndLogin();
      const created = await createProduct(token, {
        sku: "IBU-400",
        name: "Ibuprofeno 400mg",
      }).expect(201);
      const id = (created.body as { id: string }).id;
      // Un EAN-13 válido y único: desde 2026-10-30 el alta revisa el verificador.
      const cuerpo = `750${String(Date.now()).slice(-9)}`;
      const barcode = `${cuerpo}${gtinCheckDigit(cuerpo)}`;

      await request(app.getHttpServer())
        .post(`/products/${id}/presentations`)
        .set("Authorization", bearer(token))
        .send({ name: "Caja 20", factor: 20, barcode })
        .expect(201);

      for (const needle of ["ibu", "Ibuprofeno", barcode]) {
        const found = await request(app.getHttpServer())
          .get(`/products?query=${needle}`)
          .set("Authorization", bearer(token))
          .expect(200);
        expect((found.body as { items: unknown[] }).items).toHaveLength(1);
      }
    });

    it("la lista pagina del lado del server", async () => {
      const { token } = await registerAndLogin();
      for (let index = 0; index < 3; index += 1) {
        await createProduct(token, { sku: `P-${index}`, name: `Producto ${index}` }).expect(201);
      }

      const page = await request(app.getHttpServer())
        .get("/products?page=1&pageSize=2")
        .set("Authorization", bearer(token))
        .expect(200);

      expect(page.body).toMatchObject({ total: 3, page: 1, pageSize: 2 });
      expect((page.body as { items: unknown[] }).items).toHaveLength(2);
    });

    /**
     * F10-MANFIX-21 — la lista leía la consulta a mano (`schema.parse()` fuera
     * del pipe): una página que no es número o un tamaño fuera de rango
     * salían como un `ZodError` crudo, que el filtro contestaba 500 y mandaba
     * a Sentry. Es un error de quien llama: 400 con su clave y el campo.
     */
    it.each([
      ["?page=abc", "page"],
      ["?pageSize=500", "pageSize"],
      ["?composite=quizas", "composite"],
    ])(
      "una consulta inválida (%s) es 400 con su clave y el campo, no 500",
      async (query, field) => {
        const { token } = await registerAndLogin();

        const res = await request(app.getHttpServer())
          .get(`/products${query}`)
          .set("Authorization", bearer(token))
          .expect(400);

        const body = res.body as { code: string; errors: { key: string }[] };
        expect(body.code).toBe("products.invalid_list_query");
        expect(body.errors).toEqual([expect.objectContaining({ key: field })]);
      },
    );

    it("los filtros por campo personalizado siguen llegando con una consulta válida", async () => {
      const { token } = await registerAndLogin();
      await createProduct(token, { sku: "P-ATTR", name: "Con atributo" }).expect(201);

      // `attr.*` no es parte del esquema: el pipe no lo tira, y sin un campo con
      // esa clave el filtro no deja fuera a nadie.
      const page = await request(app.getHttpServer())
        .get("/products?attr.marca=x&page=1&pageSize=5")
        .set("Authorization", bearer(token))
        .expect(200);

      expect(page.body).toMatchObject({ page: 1, pageSize: 5 });
    });
  });

  describe("F2-PRESENT — presentaciones", () => {
    it("la presentación tampoco acepta importes de tres decimales", async () => {
      // Misma regla, otra puerta: el precio de una presentación va a la misma
      // columna `DECIMAL(14,2)` que el del producto.
      const { token } = await registerAndLogin();
      const product = await createProduct(token, {
        sku: `PDEC-${randomUUID().slice(0, 8)}`,
        name: "Con presentaciones",
      }).expect(201);
      const id = (product.body as { id: string }).id;

      await request(app.getHttpServer())
        .post(`/products/${id}/presentations`)
        .set("Authorization", bearer(token))
        .send({ name: "Caja", factor: 10, price: 199.999 })
        .expect(400);

      await request(app.getHttpServer())
        .post(`/products/${id}/presentations`)
        .set("Authorization", bearer(token))
        .send({ name: "Caja", factor: 10, price: 199.99 })
        .expect(201);
    });

    /**
     * Borrado y desactivación (decisión de Carlos, 2026-08-17). Una presentación
     * mal cargada —factor equivocado, nombre repetido— se borra de verdad
     * mientras nadie la haya usado. Lo que NO se puede es dejar al producto sin
     * una presentación de venta preseleccionada: el POS de F4 no sabría qué
     * ofrecer, y ese agujero se entra por tres puertas distintas.
     */
    describe("F2-PRESENT — borrar y desactivar", () => {
      async function productWithTwo(token: string) {
        const product = await createProduct(token, {
          sku: `DEL-${randomUUID().slice(0, 8)}`,
          name: "Con presentaciones",
          price: 10,
        }).expect(201);
        const id = (product.body as { id: string }).id;

        const extra = await request(app.getHttpServer())
          .post(`/products/${id}/presentations`)
          .set("Authorization", bearer(token))
          .send({ name: "Bolsa 1 kg", factor: 1000, price: 100 })
          .expect(201);

        return { id, extraId: (extra.body as { id: string }).id };
      }

      it("una presentación que nadie usó se borra de verdad", async () => {
        const { token } = await registerAndLogin();
        const { id, extraId } = await productWithTwo(token);

        await request(app.getHttpServer())
          .delete(`/products/${id}/presentations/${extraId}`)
          .set("Authorization", bearer(token))
          .expect(204);

        const detail = await request(app.getHttpServer())
          .get(`/products/${id}`)
          .set("Authorization", bearer(token))
          .expect(200);
        // Desaparece de verdad: no queda inactiva ensuciando la lista.
        expect((detail.body as { presentations: unknown[] }).presentations).toHaveLength(1);
      });

      it("la PREDETERMINADA no se borra sin nombrar otra antes", async () => {
        const { token } = await registerAndLogin();
        const { id } = await productWithTwo(token);
        const detail = await request(app.getHttpServer())
          .get(`/products/${id}`)
          .set("Authorization", bearer(token))
          .expect(200);
        const base = (
          detail.body as { presentations: { id: string; isDefaultSale: boolean }[] }
        ).presentations.find((item) => item.isDefaultSale);

        const blocked = await request(app.getHttpServer())
          .delete(`/products/${id}/presentations/${base?.id}`)
          .set("Authorization", bearer(token))
          .expect(409);

        expect(blocked.body).toMatchObject({ code: "products.default_presentation_required" });
      });

      it("tampoco se DESACTIVA la predeterminada: es el mismo agujero por otra puerta", async () => {
        // El API ya bloqueaba quitarle la marca de default. Desactivarla dejaba
        // al producto igual de huérfano y pasaba sin chistar.
        const { token } = await registerAndLogin();
        const { id } = await productWithTwo(token);
        const detail = await request(app.getHttpServer())
          .get(`/products/${id}`)
          .set("Authorization", bearer(token))
          .expect(200);
        const base = (
          detail.body as { presentations: { id: string; isDefaultSale: boolean }[] }
        ).presentations.find((item) => item.isDefaultSale);

        const blocked = await request(app.getHttpServer())
          .patch(`/products/${id}/presentations/${base?.id}`)
          .set("Authorization", bearer(token))
          .send({ isActive: false })
          .expect(409);

        expect(blocked.body).toMatchObject({ code: "products.default_presentation_required" });
      });

      it("la ÚLTIMA presentación no se borra: el producto quedaría sin cómo venderse", async () => {
        const { token } = await registerAndLogin();
        const product = await createProduct(token, {
          sku: `SOLO-${randomUUID().slice(0, 8)}`,
          name: "Una sola",
          price: 5,
        }).expect(201);
        const id = (product.body as { id: string }).id;
        const detail = await request(app.getHttpServer())
          .get(`/products/${id}`)
          .set("Authorization", bearer(token))
          .expect(200);
        const only = (detail.body as { presentations: { id: string }[] }).presentations[0];

        await request(app.getHttpServer())
          .delete(`/products/${id}/presentations/${only?.id}`)
          .set("Authorization", bearer(token))
          .expect(409);
      });

      it("borrar una presentación de OTRO producto no se puede: 404", async () => {
        const { token } = await registerAndLogin();
        const { extraId } = await productWithTwo(token);
        const otro = await createProduct(token, {
          sku: `OTRO-${randomUUID().slice(0, 8)}`,
          name: "Otro",
        }).expect(201);

        await request(app.getHttpServer())
          .delete(`/products/${(otro.body as { id: string }).id}/presentations/${extraId}`)
          .set("Authorization", bearer(token))
          .expect(404);
      });
    });

    it("el orden de la tabla NO cambia al editar: dos presentaciones con el mismo factor empatan", async () => {
      // Carlos vio saltar las filas al tocar un checkbox. `ORDER BY factor` a
      // secas no define nada cuando hay empate —sus dos bolsas quedaron en 1000
      // por un error de carga— y Postgres devuelve el orden que le convenga,
      // que cambia después de un UPDATE porque la fila se reubica en el heap.
      const { token, tenantId } = await registerAndLogin();
      const product = await createProduct(token, {
        sku: `ORD-${randomUUID().slice(0, 8)}`,
        name: "Con empate",
        price: 1,
      }).expect(201);
      const id = (product.body as { id: string }).id;

      // Se insertan con `createMany` en UNA sentencia: el `now()` de Postgres
      // es el de la transacción, así que las dos comparten `created_at` al
      // microsegundo —igual que las que crea la importación masiva— y el
      // desempate tiene que caer en el `id`. Los ids se fijan a mano en orden
      // INVERSO al de inserción: sin desempate el motor devuelve el orden del
      // heap (el de inserción) y este test falla, que es justo lo que se quiere.
      const primerId = `1${randomUUID().slice(1)}`;
      const segundoId = `2${randomUUID().slice(1)}`;
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.productPresentation.createMany({
          data: [
            {
              id: segundoId,
              tenantId,
              productId: id,
              name: "Bolsa 2 kg",
              factor: 1000,
              allowFractionalInput: true,
            },
            {
              id: primerId,
              tenantId,
              productId: id,
              name: "Bolsa 1 kg",
              factor: 1000,
              allowFractionalInput: true,
            },
          ],
        }),
      );

      const names = async () => {
        const detail = await request(app.getHttpServer())
          .get(`/products/${id}`)
          .set("Authorization", bearer(token))
          .expect(200);
        return (detail.body as { presentations: { name: string }[] }).presentations.map(
          (item) => item.name,
        );
      };

      const before = await names();
      expect(before).toEqual(["Pieza", "Bolsa 1 kg", "Bolsa 2 kg"]);

      const detail = await request(app.getHttpServer())
        .get(`/products/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);
      const first = (detail.body as { presentations: { id: string; name: string }[] })
        .presentations[1];

      await request(app.getHttpServer())
        .patch(`/products/${id}/presentations/${first?.id}`)
        .set("Authorization", bearer(token))
        .send({ isPurchasable: false })
        .expect(200);

      // La fila editada se queda donde estaba.
      expect(await names()).toEqual(before);

      // El endpoint dedicado ordena igual: si divergieran, la tabla saltaría
      // según qué pantalla la haya cargado.
      const listed = await request(app.getHttpServer())
        .get(`/products/${id}/presentations`)
        .set("Authorization", bearer(token))
        .expect(200);
      expect((listed.body as { name: string }[]).map((item) => item.name)).toEqual(before);
    });

    it("el barcode es único por tenant y el nombre único por producto", async () => {
      const { token } = await registerAndLogin();
      const first = await createProduct(token, { sku: "A", name: "A" }).expect(201);
      const second = await createProduct(token, { sku: "B", name: "B" }).expect(201);
      const cuerpo = `999${String(Date.now()).slice(-9)}`;
      const barcode = `${cuerpo}${gtinCheckDigit(cuerpo)}`;

      await request(app.getHttpServer())
        .post(`/products/${(first.body as { id: string }).id}/presentations`)
        .set("Authorization", bearer(token))
        .send({ name: "Caja", factor: 10, barcode })
        .expect(201);

      // Mismo barcode en OTRO producto del mismo tenant: rechazado.
      await request(app.getHttpServer())
        .post(`/products/${(second.body as { id: string }).id}/presentations`)
        .set("Authorization", bearer(token))
        .send({ name: "Caja", factor: 10, barcode })
        .expect(409);

      // Mismo nombre en el MISMO producto: rechazado.
      await request(app.getHttpServer())
        .post(`/products/${(first.body as { id: string }).id}/presentations`)
        .set("Authorization", bearer(token))
        .send({ name: "Caja", factor: 5 })
        .expect(409);
    });

    it("marcar una presentación como predeterminada desmarca la anterior", async () => {
      const { token } = await registerAndLogin();
      const product = await createProduct(token, { sku: "C", name: "C" }).expect(201);
      const id = (product.body as { id: string }).id;

      await request(app.getHttpServer())
        .post(`/products/${id}/presentations`)
        .set("Authorization", bearer(token))
        // F10-NOPRICE: la predeterminada de venta necesita precio.
        .send({ name: "Caja", factor: 10, isDefaultSale: true, price: 100 })
        .expect(201);

      const list = await request(app.getHttpServer())
        .get(`/products/${id}/presentations`)
        .set("Authorization", bearer(token))
        .expect(200);

      const defaults = (list.body as { isDefaultSale: boolean }[]).filter(
        (presentation) => presentation.isDefaultSale,
      );
      expect(defaults).toHaveLength(1);
    });

    it("no se puede dejar al producto SIN presentación predeterminada", async () => {
      const { token } = await registerAndLogin();
      const product = await createProduct(token, { sku: "D", name: "D" }).expect(201);
      const id = (product.body as { id: string }).id;
      const list = await request(app.getHttpServer())
        .get(`/products/${id}/presentations`)
        .set("Authorization", bearer(token))
        .expect(200);
      const base = (list.body as { id: string }[])[0];

      await request(app.getHttpServer())
        .patch(`/products/${id}/presentations/${base?.id}`)
        .set("Authorization", bearer(token))
        .send({ isDefaultSale: false })
        .expect(409);
    });
  });

  describe("F2-BOM — composición", () => {
    /** El ejemplo de Carlos: azúcar (en gr) que alcanza para N cafés. */
    async function setupCafe(token: string, tenantId: string) {
      const azucar = await createProduct(token, {
        sku: `AZU-${randomUUID().slice(0, 8)}`,
        name: "Azúcar",
        baseUnit: "gr",
        cost: 40,
      }).expect(201);
      const cafe = await createProduct(token, {
        sku: `CAF-${randomUUID().slice(0, 8)}`,
        name: "Café Regular",
        isComposite: true,
      }).expect(201);

      const azucarId = (azucar.body as { id: string }).id;
      const cafeId = (cafe.body as { id: string }).id;

      // "1 kg alcanza para 50 cafés" → cada café lleva 20 gr.
      await request(app.getHttpServer())
        .post(`/products/${cafeId}/composition`)
        .set("Authorization", bearer(token))
        .send({ lines: [{ componentId: azucarId, quantity: 20 }] })
        .expect(200);

      // 1 kg de azúcar en stock (F3 lo va a mover; acá se siembra).
      const warehouse = await prisma.withTenantContext(tenantId, (tx) =>
        tx.warehouse.create({
          data: {
            tenantId,
            code: `WH-${Math.random().toString(36).slice(2, 10)}`,
            name: `Central ${randomUUID()}`,
          },
        }),
      );
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.stockByWarehouse.create({
          data: { tenantId, productId: azucarId, warehouseId: warehouse.id, quantity: 1000 },
        }),
      );

      return { azucarId, cafeId, warehouseId: warehouse.id };
    }

    /**
     * Una compra REAL asentada en el libro mayor, que es de donde el promedio
     * ponderado saca sus números. Va directo a `stock_movements` —sin pasar
     * por el documento de F3— porque lo que se prueba acá es el COSTEO, no el
     * flujo de captura: el `unit_cost` es el dato, el papeleo es ruido.
     */
    async function comprar(
      tenantId: string,
      input: { warehouseId: string; productId: string; quantity: number; unitCost: number },
    ) {
      await prisma.withTenantContext(tenantId, async (tx) => {
        const owner = await tx.user.findFirstOrThrow({ where: { tenantId } });
        const document = await tx.inventoryDocument.create({
          data: {
            tenantId,
            folio: `ENT-${randomUUID().slice(0, 6)}`,
            type: "entry",
            status: "confirmed",
            warehouseId: input.warehouseId,
            reasonCode: "invoice",
            createdBy: owner.id,
            confirmedBy: owner.id,
            confirmedAt: new Date(),
          },
        });
        await tx.stockMovement.create({
          data: {
            tenantId,
            documentId: document.id,
            productId: input.productId,
            warehouseId: input.warehouseId,
            direction: "entry",
            reasonCode: "invoice",
            quantity: input.quantity.toString(),
            unitCost: input.unitCost.toString(),
            createdBy: owner.id,
          },
        });
      });
    }

    it("«alcanza para N» se CALCULA contra el stock, con su componente limitante", async () => {
      const { token, tenantId } = await registerAndLogin();
      const { azucarId, cafeId } = await setupCafe(token, tenantId);

      const availability = await request(app.getHttpServer())
        .get(`/products/${cafeId}/availability`)
        .set("Authorization", bearer(token))
        .expect(200);

      // 1000 gr ÷ 20 gr = 50 cafés. Exactamente el ejemplo de Carlos.
      expect(availability.body).toMatchObject({
        units: 50,
        limitedBy: { productId: azucarId, name: "Azúcar" },
      });
    });

    it("la merma reduce las unidades armables", async () => {
      const { token, tenantId } = await registerAndLogin();
      const { azucarId, cafeId } = await setupCafe(token, tenantId);

      // 25% de merma: cada café consume 25 gr efectivos → 40 unidades.
      await request(app.getHttpServer())
        .post(`/products/${cafeId}/composition`)
        .set("Authorization", bearer(token))
        .send({ lines: [{ componentId: azucarId, quantity: 20, wastePercentage: 25 }] })
        .expect(200);

      const availability = await request(app.getHttpServer())
        .get(`/products/${cafeId}/availability`)
        .set("Authorization", bearer(token))
        .expect(200);

      expect(availability.body).toMatchObject({ units: 40 });
    });

    /**
     * El fallback de F5-COST-02, y la contraprueba de no-regresión: sin
     * historial de compras el número tiene que seguir siendo EXACTAMENTE el
     * de F2. Un componente que nunca se compró no puede empeorar la
     * estimación por haber sumado el promedio ponderado.
     */
    it("el costo estimado sale del costo por unidad base del componente", async () => {
      const { token, tenantId } = await registerAndLogin();
      const { cafeId } = await setupCafe(token, tenantId);

      const estimate = await request(app.getHttpServer())
        .get(`/products/${cafeId}/cost-estimate`)
        .set("Authorization", bearer(token))
        .expect(200);

      // La presentación base del azúcar cuesta 40 con factor 1 (gr) → 40/gr;
      // 20 gr por café = 800.
      expect(estimate.body).toMatchObject({ total: "800.00" });
    });

    /**
     * F9-COSTMODE-09 — el negocio captura el costo CON impuesto: el costo de
     * lista del azúcar (40 con IVA adentro) se desimpuesta con el grupo del
     * COMPONENTE antes de sumarse — el promedio ponderado ya es neto y las
     * dos fuentes tienen que hablar la misma base. 40 / 1.16 = 34.48 → × 20.
     */
    it("capturando el costo CON impuesto, el estimado usa el neto del componente", async () => {
      const { token, tenantId } = await registerAndLogin();
      const { cafeId } = await setupCafe(token, tenantId);
      await request(app.getHttpServer())
        .put("/tenants/me/taxes")
        .set("Authorization", bearer(token))
        .send({
          costMode: "included",
          groups: [
            {
              code: "VAT16",
              name: "IVA 16%",
              isDefault: true,
              isActive: true,
              rates: [{ code: "IVA", name: "IVA 16%", rate: "16" }],
            },
          ],
        })
        .expect(200);

      const estimate = await request(app.getHttpServer())
        .get(`/products/${cafeId}/cost-estimate`)
        .set("Authorization", bearer(token))
        .expect(200);

      expect(estimate.body).toMatchObject({ total: "689.60" });
    });

    /**
     * F5-COST-02 — el origen del número viaja POR COMPONENTE.
     *
     * Sin esto, «$800» es un número sin procedencia: quien lo lee no sabe si
     * salió de compras reales o de un precio de lista que alguien tecleó hace
     * seis meses. Y es por componente, no por documento, porque un compuesto
     * mezcla los dos casos: el azúcar con historial y el vaso sin comprar
     * nunca.
     */
    it("sin compras, cada componente declara que el número salió de la presentación", async () => {
      const { token, tenantId } = await registerAndLogin();
      const { cafeId } = await setupCafe(token, tenantId);

      const estimate = await request(app.getHttpServer())
        .get(`/products/${cafeId}/cost-estimate`)
        .set("Authorization", bearer(token))
        .expect(200);

      const lines = (estimate.body as { lines: { source: string }[] }).lines;
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.every((l) => l.source === "presentation")).toBe(true);
    });

    /**
     * ⚠ La merma en el COSTO (Carlos, 2026-08-24).
     *
     * `availability` y el `composition-expander` —el que descuenta stock de
     * verdad al vender— calculan `cantidad × (1 + merma/100)`. `costEstimate`
     * nació antes de que la merma existiera (F2-BOM-02) y se quedó fuera de
     * esa familia.
     *
     * La consecuencia es concreta: un café con 20 gr de azúcar y 10% de merma
     * SACA 22 gr del almacén, pero su costo se calculaba sobre 20. El número
     * salía barato justo donde alguien lo usa para fijar el precio de venta.
     *
     * El test viejo de arriba no lo cazaba porque su fixture tiene merma 0:
     * con la merma en cero los dos cálculos coinciden, así que hacía falta
     * este caso para fijar el arreglo.
     */
    it("el costo incluye la merma: se cobra lo que SALE del almacén, no lo que entra al producto", async () => {
      const { token, tenantId } = await registerAndLogin();
      const { cafeId, azucarId } = await setupCafe(token, tenantId);

      // Los mismos 20 gr, ahora con 10% de merma → consume 22 gr.
      await request(app.getHttpServer())
        .post(`/products/${cafeId}/composition`)
        .set("Authorization", bearer(token))
        .send({ lines: [{ componentId: azucarId, quantity: 20, wastePercentage: 10 }] })
        .expect(200);

      const estimate = await request(app.getHttpServer())
        .get(`/products/${cafeId}/cost-estimate`)
        .set("Authorization", bearer(token))
        .expect(200);

      // 40/gr × 22 gr = 880. Sin merma daría 800, que es lo que devolvía.
      expect(estimate.body).toMatchObject({ total: "880.00" });
    });

    /**
     * La merma y el promedio ponderado son ORTOGONALES: uno dice cuánto SALE
     * del almacén y el otro cuánto costó cada unidad. El test existe porque
     * los dos se implementaron por separado y es fácil que uno pise al otro
     * —quedarse con el precio de lista al aplicar la merma, o perder la merma
     * al meter el ponderado—: acá los dos efectos tienen que verse en el mismo
     * número.
     */
    it("merma y promedio ponderado se componen sin pisarse", async () => {
      const { token, tenantId } = await registerAndLogin();
      const { cafeId, azucarId, warehouseId } = await setupCafe(token, tenantId);

      await request(app.getHttpServer())
        .post(`/products/${cafeId}/composition`)
        .set("Authorization", bearer(token))
        .send({ lines: [{ componentId: azucarId, quantity: 20, wastePercentage: 10 }] })
        .expect(200);

      // 100 gr a $10 y 300 a $30 → $25 el gramo.
      await comprar(tenantId, { warehouseId, productId: azucarId, quantity: 100, unitCost: 10 });
      await comprar(tenantId, { warehouseId, productId: azucarId, quantity: 300, unitCost: 30 });

      const estimate = await request(app.getHttpServer())
        .get(`/products/${cafeId}/cost-estimate`)
        .set("Authorization", bearer(token))
        .expect(200);

      // 25/gr × 22 gr = 550.
      expect(estimate.body).toMatchObject({ total: "550.00" });
    });

    it("con compras reales, el componente usa el promedio ponderado y lo declara", async () => {
      const { token, tenantId } = await registerAndLogin();
      const { cafeId, azucarId, warehouseId } = await setupCafe(token, tenantId);

      // Dos compras del azúcar a precios distintos: 100 gr a $10 y 300 a $30
      // → (1000 + 9000) / 400 = $25 por gramo. Bien distinto del 40 de lista,
      // justamente para que el test no pueda confundir los dos caminos.
      await comprar(tenantId, { warehouseId, productId: azucarId, quantity: 100, unitCost: 10 });
      await comprar(tenantId, { warehouseId, productId: azucarId, quantity: 300, unitCost: 30 });

      const estimate = await request(app.getHttpServer())
        .get(`/products/${cafeId}/cost-estimate`)
        .set("Authorization", bearer(token))
        .expect(200);

      const body = estimate.body as {
        total: string;
        lines: { productId: string; cost: string; source: string }[];
      };
      const azucar = body.lines.find((l) => l.productId === azucarId);

      // 25/gr × 20 gr = 500, contra los 800 del precio de lista.
      expect(azucar?.source).toBe("weighted");
      expect(azucar?.cost).toBe("500.00");
      expect(body.total).toBe("500.00");
    });

    it("un ciclo INDIRECTO se rechaza nombrando el camino", async () => {
      const { token } = await registerAndLogin();
      const a = await createProduct(token, { sku: "CA", name: "A" }).expect(201);
      const b = await createProduct(token, { sku: "CB", name: "B" }).expect(201);
      const aId = (a.body as { id: string }).id;
      const bId = (b.body as { id: string }).id;

      await request(app.getHttpServer())
        .post(`/products/${aId}/composition`)
        .set("Authorization", bearer(token))
        .send({ lines: [{ componentId: bId, quantity: 1 }] })
        .expect(200);

      // B lleva A cerraría el círculo: el CHECK de la DB no lo ve, el DFS sí.
      const blocked = await request(app.getHttpServer())
        .post(`/products/${bId}/composition`)
        .set("Authorization", bearer(token))
        .send({ lines: [{ componentId: aId, quantity: 1 }] })
        .expect(409);

      expect(blocked.body).toMatchObject({
        code: "products.composition_cycle",
      });
    });

    it("una merma fuera de rango dice QUÉ campo y CUÁL es el límite, en el idioma del usuario", async () => {
      // El caso exacto que Carlos vio: escribió 1000 en Merma % y el formulario
      // le devolvió `products.invalid_body`, sin campo ni motivo.
      const { token, tenantId } = await registerAndLogin();
      const { cafeId, azucarId } = await setupCafe(token, tenantId);

      const es = await request(app.getHttpServer())
        .post(`/products/${cafeId}/composition`)
        .set("Authorization", bearer(token))
        .set("Accept-Language", "es")
        .send({ lines: [{ componentId: azucarId, quantity: 20, wastePercentage: 1000 }] })
        .expect(400);

      expect(es.body.errors).toEqual([
        {
          // La ruta completa: el formulario sabe qué fila pintar.
          key: "lines.0.wastePercentage",
          code: "validation.max",
          message: "Debe ser 100 o menos.",
        },
      ]);

      // En un request AUTENTICADO el idioma sale del claim `locale` del JWT y
      // NO del header (cascada de `i18n/request-locale.ts`): mandar
      // `Accept-Language: en` con el token de una cuenta en español seguiría
      // devolviendo español, y el test pasaría por el motivo equivocado.
      expect(es.body.errors[0].message).not.toContain("{max}");
    });

    it("borrar un producto que es COMPONENTE de otro se bloquea diciendo quién lo usa", async () => {
      const { token, tenantId } = await registerAndLogin();
      const { azucarId } = await setupCafe(token, tenantId);

      const blocked = await request(app.getHttpServer())
        .delete(`/products/${azucarId}`)
        .set("Authorization", bearer(token))
        .expect(409);

      expect(blocked.body).toMatchObject({
        code: "products.is_component",
      });
    });

    it("cambiar la unidad base de un componente de otro producto se bloquea", async () => {
      const { token, tenantId } = await registerAndLogin();
      const { azucarId } = await setupCafe(token, tenantId);

      await request(app.getHttpServer())
        .patch(`/products/${azucarId}`)
        .set("Authorization", bearer(token))
        .send({ baseUnit: "kg" })
        .expect(409);
    });
  });

  /**
   * F3-LOTS-01 — el opt-in por producto al control de lote y caducidad.
   *
   * **Encender siempre se puede; apagar con saldo por lote, no.** La asimetría
   * es a propósito: al encenderlo, el saldo previo queda "sin lote" y se
   * asigna después por inventario físico. Al apagarlo con saldo, en cambio,
   * las filas de `stock_lots` quedarían huérfanas y se rompería la invariante
   * `Σ stock_lots == stock_by_warehouse` que el ledger sostiene.
   */
  describe("F3-LOTS-01 — control por lote", () => {
    async function crearConLotes(token: string) {
      const created = await createProduct(token, {
        sku: `LOT-${randomUUID().slice(0, 8)}`,
        name: "Suero con caducidad",
        baseUnit: "unit",
        tracksLots: true,
      }).expect(201);
      return (created.body as { id: string }).id;
    }

    it("un producto nace SIN control de lote salvo que se pida", async () => {
      const { token } = await registerAndLogin();

      const created = await createProduct(token, {
        sku: `NL-${randomUUID().slice(0, 8)}`,
        name: "Sin lotes",
        baseUnit: "unit",
      }).expect(201);

      expect((created.body as { tracksLots: boolean }).tracksLots).toBe(false);
    });

    it("se puede crear ya con control de lote", async () => {
      const { token } = await registerAndLogin();

      const id = await crearConLotes(token);
      const detail = await request(app.getHttpServer())
        .get(`/products/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);

      expect((detail.body as { tracksLots: boolean }).tracksLots).toBe(true);
    });

    it("encenderlo sobre un producto que ya existía siempre se puede", async () => {
      const { token } = await registerAndLogin();
      const created = await createProduct(token, {
        sku: `ON-${randomUUID().slice(0, 8)}`,
        name: "Se enciende después",
        baseUnit: "unit",
      }).expect(201);
      const id = (created.body as { id: string }).id;

      const updated = await request(app.getHttpServer())
        .patch(`/products/${id}`)
        .set("Authorization", bearer(token))
        .send({ tracksLots: true })
        .expect(200);

      expect((updated.body as { tracksLots: boolean }).tracksLots).toBe(true);
    });

    it("apagarlo SIN saldo por lote se puede", async () => {
      const { token } = await registerAndLogin();
      const id = await crearConLotes(token);

      const updated = await request(app.getHttpServer())
        .patch(`/products/${id}`)
        .set("Authorization", bearer(token))
        .send({ tracksLots: false })
        .expect(200);

      expect((updated.body as { tracksLots: boolean }).tracksLots).toBe(false);
    });

    it("apagarlo CON saldo por lote da 409 y dice cuánto hay en cada lote", async () => {
      const { token, tenantId } = await registerAndLogin();
      const id = await crearConLotes(token);

      await prisma.withTenantContext(tenantId, async (tx) => {
        const warehouse = await tx.warehouse.create({
          data: {
            tenantId,
            code: `WH-${Math.random().toString(36).slice(2, 10)}`,
            name: `Central lots ${randomUUID().slice(0, 8)}`,
          },
        });
        const lot = await tx.productLot.create({
          data: { tenantId, productId: id, lotCode: "st10", expiresAt: new Date("2026-07-01") },
        });
        await tx.stockLot.create({
          data: { tenantId, lotId: lot.id, warehouseId: warehouse.id, quantity: 7 },
        });
      });

      const rejected = await request(app.getHttpServer())
        .patch(`/products/${id}`)
        .set("Authorization", bearer(token))
        .send({ tracksLots: false })
        .expect(409);

      const body = rejected.body as {
        message: string;
        lots?: { lotCode: string; quantity: string }[];
      };
      expect(body.message).toContain("lote");
      // El payload dice DÓNDE está el saldo: sin eso, "no se puede apagar" deja
      // a quien lo intenta sin saber qué mover para poder hacerlo.
      expect(body.lots).toEqual([expect.objectContaining({ lotCode: "st10", quantity: "7" })]);
    });

    /** Un lote agotado no bloquea: lo que estorba es el SALDO, no el registro. */
    it("un lote en cero no impide apagarlo", async () => {
      const { token, tenantId } = await registerAndLogin();
      const id = await crearConLotes(token);

      await prisma.withTenantContext(tenantId, async (tx) => {
        const warehouse = await tx.warehouse.create({
          data: {
            tenantId,
            code: `WH-${Math.random().toString(36).slice(2, 10)}`,
            name: `Vacío ${randomUUID().slice(0, 8)}`,
          },
        });
        const lot = await tx.productLot.create({
          data: { tenantId, productId: id, lotCode: "agotado" },
        });
        await tx.stockLot.create({
          data: { tenantId, lotId: lot.id, warehouseId: warehouse.id, quantity: 0 },
        });
      });

      await request(app.getHttpServer())
        .patch(`/products/${id}`)
        .set("Authorization", bearer(token))
        .send({ tracksLots: false })
        .expect(200);
    });

    /**
     * El formulario necesita saber si el checkbox va deshabilitado ANTES de
     * que el usuario lo intente: un 409 después es explicar tarde algo que la
     * pantalla podía haber dicho de entrada.
     */
    it("el detalle dice si hay saldo por lote (`hasLotStock`)", async () => {
      const { token, tenantId } = await registerAndLogin();
      const id = await crearConLotes(token);

      const sinSaldo = await request(app.getHttpServer())
        .get(`/products/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);
      expect((sinSaldo.body as { hasLotStock: boolean }).hasLotStock).toBe(false);

      await prisma.withTenantContext(tenantId, async (tx) => {
        const warehouse = await tx.warehouse.create({
          data: {
            tenantId,
            code: `WH-${Math.random().toString(36).slice(2, 10)}`,
            name: `Con saldo ${randomUUID().slice(0, 8)}`,
          },
        });
        const lot = await tx.productLot.create({
          data: { tenantId, productId: id, lotCode: "st30" },
        });
        await tx.stockLot.create({
          data: { tenantId, lotId: lot.id, warehouseId: warehouse.id, quantity: 3 },
        });
      });

      const conSaldo = await request(app.getHttpServer())
        .get(`/products/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);
      expect((conSaldo.body as { hasLotStock: boolean }).hasLotStock).toBe(true);
    });
  });

  /**
   * ── LA UBICACIÓN DE REFERENCIA (Carlos, 2026-08-30) ───────────────────
   *
   * Dónde SUELE estar el producto. Lo importante es lo que NO es: **no parte
   * el saldo**. Llevar existencias por ubicación es lo que hacen los lotes
   * (`stock_lots` tiene clave lote+almacén+ubicación) y convertiría cada
   * venta en "¿de qué estante lo saco?" — un WMS que exige una disciplina
   * que un negocio chico no sostiene, y sin ella el dato se vuelve basura
   * con apariencia de precisión.
   *
   * Sirve para dos cosas concretas: encontrarlo, y ordenar la hoja del
   * inventario físico por recorrido del almacén.
   */
  describe("ubicación de referencia del producto", () => {
    it("se guarda al crear y viaja en el detalle", async () => {
      const { token } = await registerAndLogin();

      const creado = await createProduct(token, {
        sku: `UBI-${randomUUID().slice(0, 8)}`,
        name: "Con ubicación",
        baseUnit: "unit",
        price: 10,
        location: "Pasillo 3 · Estante B",
      }).expect(201);

      const detalle = await request(app.getHttpServer())
        .get(`/products/${(creado.body as { id: string }).id}`)
        .set("Authorization", bearer(token))
        .expect(200);
      expect((detalle.body as { location: string }).location).toBe("Pasillo 3 · Estante B");
    });

    it("se puede editar y VACIAR: dejarla en blanco es «no sé dónde está»", async () => {
      const { token } = await registerAndLogin();
      const creado = await createProduct(token, {
        sku: `UBI2-${randomUUID().slice(0, 8)}`,
        name: "Se muda",
        baseUnit: "unit",
        price: 10,
        location: "A-1",
      }).expect(201);
      const id = (creado.body as { id: string }).id;

      const movido = await request(app.getHttpServer())
        .patch(`/products/${id}`)
        .set("Authorization", bearer(token))
        .send({ location: "C-9" })
        .expect(200);
      expect((movido.body as { location: string }).location).toBe("C-9");

      const vaciado = await request(app.getHttpServer())
        .patch(`/products/${id}`)
        .set("Authorization", bearer(token))
        .send({ location: null })
        .expect(200);
      expect((vaciado.body as { location: string | null }).location).toBeNull();
    });

    it("es opcional: un producto sin ubicación se crea igual", async () => {
      const { token } = await registerAndLogin();

      const creado = await createProduct(token, {
        sku: `UBI3-${randomUUID().slice(0, 8)}`,
        name: "Sin ubicación",
        baseUnit: "unit",
        price: 10,
      }).expect(201);

      expect((creado.body as { location: string | null }).location).toBeNull();
    });
  });

  /**
   * ── UN PRODUCTO INACTIVO CON STOCK ES INVENTARIO FANTASMA ─────────────
   *
   * Carlos (2026-08-29): «para poder deshabilitar un producto no debe tener
   * stock en ningún almacén».
   *
   * Tiene razón y la consecuencia es contable: la plantilla del conteo
   * físico excluye los inactivos, así que ese saldo deja de aparecer en el
   * inventario — nadie lo cuenta, nadie lo ajusta, y el almacén tiene
   * mercancía que el sistema ya no menciona. En sandbox había un producto
   * desactivado con 285.5 unidades repartidas en dos almacenes.
   *
   * Es la misma familia que `products.lots_in_stock`: apagar algo que
   * todavía tiene existencias exige sacarlas primero.
   */
  describe("desactivar exige que no quede stock (2026-08-29)", () => {
    async function productoConStock(token: string, tenantId: string, cantidad: number) {
      const creado = await createProduct(token, {
        sku: `DESACT-${randomUUID().slice(0, 8)}`,
        name: "Producto con saldo",
        baseUnit: "unit",
        price: 10,
      }).expect(201);
      const productId = (creado.body as { id: string }).id;

      const almacen = await prisma.withTenantContext(tenantId, (tx) =>
        tx.warehouse.findFirstOrThrow({ select: { id: true } }),
      );
      const doc = await request(app.getHttpServer())
        .post("/inventory/documents")
        .set("Authorization", bearer(token))
        .send({ type: "entry", warehouseId: almacen.id })
        .expect(201);
      const docId = (doc.body as { id: string }).id;
      await request(app.getHttpServer())
        .patch(`/inventory/documents/${docId}`)
        .set("Authorization", bearer(token))
        .send({ reasonCode: "adjustment", reasonNote: "carga" })
        .expect(200);
      await request(app.getHttpServer())
        .post(`/inventory/documents/${docId}/lines`)
        .set("Authorization", bearer(token))
        .send({ productId, quantity: cantidad })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/inventory/documents/${docId}/confirm`)
        .set("Authorization", bearer(token))
        .send({})
        .expect(201);

      return { productId, warehouseId: almacen.id };
    }

    const desactivar = (token: string, productId: string) =>
      request(app.getHttpServer())
        .patch(`/products/${productId}`)
        .set("Authorization", bearer(token))
        .send({ isActive: false });

    it("con existencias se rechaza, y dice EN QUÉ almacén y cuánto", async () => {
      const { token, tenantId } = await registerAndLogin();
      const { productId } = await productoConStock(token, tenantId, 30);

      const rechazo = await desactivar(token, productId).expect(409);

      expect(rechazo.body).toMatchObject({ code: "products.stock_in_warehouses" });
      // El TEXTO, no solo el código: sin `args` el mensaje mostraría la llave
      // "{count}" cruda y un aserto por `code` no lo delataría.
      expect((rechazo.body as { message: string }).message).toContain("1 sucursal");
      expect((rechazo.body as { message: string }).message).not.toContain("{");
      // El dato, no solo el texto: sin saber DÓNDE está, el usuario no sabe
      // qué salida capturar para poder desactivarlo.
      const almacenes = (rechazo.body as { warehouses: { name: string; quantity: string }[] })
        .warehouses;
      expect(almacenes).toHaveLength(1);
      expect(Number(almacenes[0]?.quantity)).toBe(30);
      expect(almacenes[0]?.name).toEqual(expect.any(String));
    });

    it("sin existencias se desactiva sin problema", async () => {
      const { token } = await registerAndLogin();
      const creado = await createProduct(token, {
        sku: `LIMPIO-${randomUUID().slice(0, 8)}`,
        name: "Sin saldo",
        baseUnit: "unit",
        price: 10,
      }).expect(201);

      await desactivar(token, (creado.body as { id: string }).id).expect(200);
    });

    /**
     * Un saldo NEGATIVO tampoco deja apagar: es una deuda de inventario por
     * resolver, y desactivar el producto la volvería invisible para siempre.
     */
    it("un saldo negativo también lo impide", async () => {
      const { token, tenantId } = await registerAndLogin();
      const { productId, warehouseId } = await productoConStock(token, tenantId, 5);
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.stockByWarehouse.updateMany({
          where: { productId, warehouseId },
          data: { quantity: -2 },
        }),
      );

      const rechazo = await desactivar(token, productId).expect(409);
      expect(
        Number((rechazo.body as { warehouses: { quantity: string }[] }).warehouses[0]?.quantity),
      ).toBe(-2);
    });

    it("con el saldo en CERO sí se desactiva: la fila existe pero no hay nada", async () => {
      const { token, tenantId } = await registerAndLogin();
      const { productId, warehouseId } = await productoConStock(token, tenantId, 5);
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.stockByWarehouse.updateMany({
          where: { productId, warehouseId },
          data: { quantity: 0 },
        }),
      );

      await desactivar(token, productId).expect(200);
    });

    /** REACTIVAR siempre se puede: nada que sacar antes de encender. */
    it("volver a activarlo no exige nada", async () => {
      const { token, tenantId } = await registerAndLogin();
      const { productId, warehouseId } = await productoConStock(token, tenantId, 7);
      await prisma.withTenantContext(tenantId, async (tx) => {
        await tx.stockByWarehouse.updateMany({
          where: { productId, warehouseId },
          data: { quantity: 0 },
        });
        await tx.product.update({ where: { id: productId }, data: { isActive: false } });
      });

      await request(app.getHttpServer())
        .patch(`/products/${productId}`)
        .set("Authorization", bearer(token))
        .send({ isActive: true })
        .expect(200);
    });
  });
  /**
   * F10-QUICKCAT-02 — la consulta de la carga rápida contra los dos catálogos.
   *
   * El catálogo global NO viaja en el repositorio (son 953,969 filas que se
   * cargan por ambiente), así que esta prueba siembra las suyas y las borra.
   * Lo que sí está sembrado por migración es `gs1_prefix_ranges`, y por eso el
   * caso de la etiqueta de báscula prueba el filtro REAL.
   */
  describe("F10-QUICKCAT — consulta de código de barras", () => {
    const EN_CATALOGO = "7509999000006";
    const NUEVO_PARA_TODOS = "7509999000013";
    const BASCULA = "2000000000015";
    // Cada prueba que APORTA usa el suyo: el aporte solo inserta, así que dos
    // pruebas sobre el mismo código se pisarían por orden de ejecución.
    const PARA_ALTA = "7509999000037";
    const PARA_RECHAZO = "7509999000044";
    const PARA_APORTE = "7509999000051";
    /** Un producto que el catálogo global solo tiene en francés. */
    const SOLO_FRANCES = "7509999000112";

    const lookup = (token: string, code: string) =>
      request(app.getHttpServer())
        .get(`/products/barcode-lookup?code=${encodeURIComponent(code)}`)
        .set("Authorization", bearer(token));

    beforeAll(async () => {
      await prisma.globalBarcodeCatalog.upsert({
        where: { gtin14: "07509999000006" },
        update: {},
        create: {
          gtin14: "07509999000006",
          productName: "Refresco de prueba 600 ml",
          brand: "Marca Prueba",
          unitSize: "600 ml",
          countryCode: "MX",
          search: "refresco de prueba 600 ml",
          source: "open_food_facts",
          confirmations: 3,
          nameEs: "Refresco de prueba 600 ml",
          nameEn: "Test soft drink 600 ml",
          nameLang: "es",
        },
      });
      // F10-LANG — el caso de Carlos: un producto que Open Food Facts SOLO
      // tiene en francés. Es el que decide si la pantalla disimula o avisa.
      await prisma.globalBarcodeCatalog.upsert({
        where: { gtin14: "07509999000112" },
        update: {},
        create: {
          gtin14: "07509999000112",
          productName: "Huile d'olive vierge extra",
          brand: "Terra Prueba",
          countryCode: "MX",
          search: "huile d'olive vierge extra",
          source: "open_food_facts",
          confirmations: 1,
          nameLang: "fr",
        },
      });
    });

    afterAll(async () => {
      // Por rango y no por lista: cada prueba usa su propio código del bloque
      // 07509999xxxxxx y agregar una no puede olvidarse de limpiar el suyo.
      await prisma.globalBarcodeCatalog.deleteMany({
        where: {
          OR: [
            { gtin14: { startsWith: "07509999" } },
            { gtin14: { in: ["02000000000015", "00000000000390"] } },
          ],
        },
      });
    });

    it("la ruta NO la atrapa `:id`: responde la consulta, no un uuid inválido", async () => {
      const { token } = await registerAndLogin();
      await lookup(token, NUEVO_PARA_TODOS).expect(200);
    });

    it("lo que el catálogo global conoce vuelve con su nombre sugerido", async () => {
      const { token } = await registerAndLogin();
      const encontrado = await lookup(token, EN_CATALOGO).expect(200);

      expect(encontrado.body).toMatchObject({
        status: "global",
        gtin14: "07509999000006",
        global: { name: "Refresco de prueba 600 ml", brand: "Marca Prueba" },
        contributable: false,
      });
    });

    it("lo que el negocio YA tiene gana, aunque se escanee con otra longitud", async () => {
      const { token } = await registerAndLogin();
      await createProduct(token, {
        sku: "REFRESCO-1",
        name: "Refresco como lo llamo yo",
        price: 18.5,
        barcode: EN_CATALOGO,
      }).expect(201);

      // Se escanea la forma de 14 dígitos: es el MISMO producto.
      const encontrado = await lookup(token, `0${EN_CATALOGO}`).expect(200);

      expect(encontrado.body).toMatchObject({
        status: "tenant",
        tenant: { name: "Refresco como lo llamo yo", price: "18.5" },
        global: null,
      });
    });

    it("lo que nadie conoce se puede aportar; la etiqueta de báscula, nunca", async () => {
      const { token } = await registerAndLogin();

      const nuevo = await lookup(token, NUEVO_PARA_TODOS).expect(200);
      expect(nuevo.body).toMatchObject({ status: "unknown", contributable: true });

      // Prefijo 200-299: circulación restringida. El código vale para este
      // negocio y no significa nada en el de enfrente.
      const bascula = await lookup(token, BASCULA).expect(200);
      expect(bascula.body).toMatchObject({
        status: "unknown",
        gtin14: "02000000000015",
        contributable: false,
      });
    });

    const quick = (token: string, lines: Record<string, unknown>[]) =>
      request(app.getHttpServer())
        .post("/products/quick")
        .set("Authorization", bearer(token))
        .send({ lines });

    it("el borrador completo se da de alta y queda listo para vender", async () => {
      const { token } = await registerAndLogin();

      const alta = await quick(token, [
        { code: PARA_ALTA, name: "Galletas de prueba", price: 24.9 },
        { code: EN_CATALOGO, name: "Refresco de prueba 600 ml", price: 18.5 },
      ]).expect(200);

      expect(alta.body).toEqual({ created: 2, updated: 0, contributed: 1 });

      // Lo que se dio de alta se encuentra escaneando, con su precio.
      const encontrado = await lookup(token, PARA_ALTA).expect(200);
      expect(encontrado.body).toMatchObject({
        status: "tenant",
        tenant: { sku: PARA_ALTA, name: "Galletas de prueba", price: "24.9" },
      });
    });

    it("volver a escanear lo mismo actualiza el PRECIO y respeta el nombre del negocio", async () => {
      const { token } = await registerAndLogin();
      await quick(token, [
        { code: EN_CATALOGO, name: "Refresco como lo llamo yo", price: 18.5 },
      ]).expect(200);

      const segunda = await quick(token, [
        // El catálogo global lo llama distinto: el nombre del negocio gana.
        { code: `0${EN_CATALOGO}`, name: "Refresco de prueba 600 ml", price: 21 },
      ]).expect(200);

      expect(segunda.body).toEqual({ created: 0, updated: 1, contributed: 0 });
      const encontrado = await lookup(token, EN_CATALOGO).expect(200);
      expect(encontrado.body).toMatchObject({
        tenant: { name: "Refresco como lo llamo yo", price: "21" },
      });
    });

    it("una línea mala no guarda NINGUNA, y el error dice cuál y por qué", async () => {
      const { token } = await registerAndLogin();

      const rechazo = await quick(token, [
        { code: PARA_RECHAZO, name: "Galletas de prueba", price: 24.9 },
        { code: `0${PARA_RECHAZO}`, name: "Las mismas galletas", price: 25 },
      ]).expect(422);

      expect(rechazo.body).toMatchObject({
        errors: [{ line: 2, itemCode: `0${PARA_RECHAZO}`, field: "code" }],
      });
      // El mensaje llega TRADUCIDO y nombra la línea donde ya estaba.
      expect((rechazo.body as { errors: { message: string }[] }).errors[0]?.message).toContain(
        "línea 1",
      );

      // Ni la línea buena se guardó.
      const encontrado = await lookup(token, PARA_RECHAZO).expect(200);
      expect(encontrado.body).toMatchObject({ status: "unknown", tenant: null });
    });

    it("lo que nadie conocía se le regala al catálogo global, sellado y ubicado", async () => {
      const { token, tenantId } = await registerAndLogin();

      const alta = await quick(token, [
        { code: PARA_APORTE, name: "Galletas de prueba", price: 24.9 },
        // Etiqueta de báscula: el producto SÍ se crea, el aporte NUNCA ocurre.
        { code: BASCULA, name: "Carne al peso", price: 180 },
        // RCN-8: lo mismo, por la otra puerta.
        { code: "00000390", name: "Marca blanca de la tienda", price: 35 },
      ]).expect(200);

      expect(alta.body).toEqual({ created: 3, updated: 0, contributed: 1 });

      const aportado = await prisma.globalBarcodeCatalog.findUnique({
        where: { gtin14: `0${PARA_APORTE}` },
      });
      expect(aportado).toMatchObject({
        productName: "Galletas de prueba",
        // Sin acentos ni mayúsculas: es lo que se compara al buscar.
        search: "galletas de prueba",
        source: "tenant_contributed",
        // El país se sella desde el prefijo GS1 (750 = México), no desde TS.
        countryCode: "MX",
        confirmations: 1,
        contributedByTenantId: tenantId,
      });

      // Lo restringido no entró por ninguna de las dos puertas.
      const restringidos = await prisma.globalBarcodeCatalog.count({
        where: { gtin14: { in: ["02000000000015", "00000000000390"] } },
      });
      expect(restringidos).toBe(0);
    });

    it("un código que el catálogo global YA tenía no se edita: ni el nombre ni el contador", async () => {
      const { token } = await registerAndLogin();

      const alta = await quick(token, [
        { code: EN_CATALOGO, name: "Como lo llamo yo en mi tienda", price: 18.5 },
      ]).expect(200);

      expect(alta.body).toEqual({ created: 1, updated: 0, contributed: 0 });

      const global = await prisma.globalBarcodeCatalog.findUnique({
        where: { gtin14: "07509999000006" },
      });
      expect(global).toMatchObject({
        productName: "Refresco de prueba 600 ml",
        confirmations: 3,
        source: "open_food_facts",
        contributedByTenantId: null,
      });
    });

    /**
     * F10-LANG (2026-09-16) — Carlos escaneó un aceite en Canadá y la pantalla
     * le sugirió el francés. El nombre correcto existía en Open Food Facts; el
     * volcado CSV del que salió el catálogo no lo publicaba.
     */
    it("cada negocio recibe el nombre en SU idioma", async () => {
      const espanol = await registerAndLogin("es");
      const ingles = await registerAndLogin("en");

      const enEspanol = await lookup(espanol.token, EN_CATALOGO).expect(200);
      expect(enEspanol.body).toMatchObject({
        global: { name: "Refresco de prueba 600 ml", lang: "es" },
      });

      const enIngles = await lookup(ingles.token, EN_CATALOGO).expect(200);
      expect(enIngles.body).toMatchObject({
        global: { name: "Test soft drink 600 ml", lang: "en" },
      });
    });

    it("sin nombre en tu idioma se sugiere el que hay, diciendo cuál es", async () => {
      const { token } = await registerAndLogin("en");

      const encontrado = await lookup(token, SOLO_FRANCES).expect(200);

      expect(encontrado.body).toMatchObject({
        status: "global",
        global: { name: "Huile d'olive vierge extra", lang: "fr", brand: "Terra Prueba" },
      });
    });

    /**
     * El camino que más vale de F10-LANG: de los productos canadienses en
     * francés, solo un tercio tiene inglés en Open Food Facts. Los otros dos
     * tercios los teclea el negocio que los vende — y ese tecleo se queda.
     */
    it("lo que teclea un negocio llena la casilla VACÍA de su idioma", async () => {
      const { token, tenantId } = await registerAndLogin("en");

      const alta = await quick(token, [
        { code: SOLO_FRANCES, name: "Extra Virgin Olive Oil", price: 240 },
      ]).expect(200);
      expect(alta.body).toMatchObject({ created: 1 });

      const fila = await prisma.globalBarcodeCatalog.findUnique({
        where: { gtin14: `0${SOLO_FRANCES}` },
      });
      // La casilla vacía se llenó…
      expect(fila?.nameEn).toBe("Extra Virgin Olive Oil");
      // …y NADA de lo que ya estaba escrito se movió: ni el nombre original,
      // ni la fuente, ni el contador. La fila sigue siendo de Open Food Facts.
      expect(fila).toMatchObject({
        productName: "Huile d'olive vierge extra",
        nameEs: null,
        source: "open_food_facts",
        confirmations: 1,
        contributedByTenantId: null,
      });

      // Y desde ese momento, el siguiente negocio en inglés ya lo ve bien.
      const otro = await registerAndLogin("en");
      const encontrado = await lookup(otro.token, SOLO_FRANCES).expect(200);
      expect(encontrado.body).toMatchObject({
        global: { name: "Extra Virgin Olive Oil", lang: "en" },
      });
      expect(tenantId).toBeTruthy();
    });

    it("una casilla que ya tiene nombre no la pisa nadie", async () => {
      const { token } = await registerAndLogin("es");

      await quick(token, [{ code: EN_CATALOGO, name: "Como lo llamo yo", price: 18.5 }]).expect(
        200,
      );

      const fila = await prisma.globalBarcodeCatalog.findUnique({
        where: { gtin14: `0${EN_CATALOGO}` },
      });
      // `name_es` ya tenía valor: se queda el que estaba.
      expect(fila?.nameEs).toBe("Refresco de prueba 600 ml");
    });

    /**
     * El borde. La pantalla ya no deja entrar estos códigos, pero la regla
     * tiene que vivir también acá: los tres los encontró Carlos dados de alta
     * en su borrador el 2026-09-16.
     */
    it.each([
      "658723675843268975432785",
      "adsadasdsad",
      "SELECT * FROM global_barcode_catalog",
      "12345",
    ])("el alta rechaza «%s»: no es un código de barras", async (codigo) => {
      const { token } = await registerAndLogin();

      const rechazo = await quick(token, [
        { code: codigo, name: "Producto Error", price: 10 },
      ]).expect(400);

      // El filtro sube la clave ESPECÍFICA al mensaje principal, así que quien
      // lo recibe lee qué pasó y no un «los datos no son válidos».
      expect(rechazo.body).toMatchObject({ code: "products.invalid_barcode" });
      expect(rechazo.body.message).toContain("6 y 14 dígitos");
    });

    /** Carlos (2026-10-30): un EAN con un dígito cambiado tampoco entra. */
    it("el alta rechaza un EAN con el dígito verificador equivocado", async () => {
      const { token } = await registerAndLogin();

      const rechazo = await quick(token, [
        { code: "7509999000212", name: "Producto Error", price: 10 },
      ]).expect(400);

      expect(rechazo.body).toMatchObject({ code: "products.barcode_check_digit" });
    });

    /**
     * Desde 2026-10-30 el alta ya no acepta letras en el código de barras, pero
     * los productos de antes siguen ahí con su «INTERNO-42», y la consulta los
     * tiene que seguir encontrando: el código se siembra directo, como dato viejo.
     */
    it("un código interno del negocio se busca literal, con su guion y todo", async () => {
      const { token, tenantId } = await registerAndLogin();
      const creado = await createProduct(token, {
        sku: "INTERNO-1",
        name: "Producto sin código de barras",
      }).expect(201);
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.productPresentation.updateMany({
          where: { productId: (creado.body as { id: string }).id },
          data: { barcode: "INTERNO-42" },
        }),
      );

      const encontrado = await lookup(token, "INTERNO-42").expect(200);
      expect(encontrado.body).toMatchObject({
        status: "tenant",
        gtin14: null,
        tenant: { name: "Producto sin código de barras" },
      });
    });
  });
  /**
   * Carlos (2026-10-30): un negocio dio de alta «CUBREADULTOAZUL» como código
   * de barras, y el 7503010020615 de una farmacia no le aparecía a otro negocio
   * en la Carga rápida: solo ESA pantalla aportaba al catálogo compartido.
   * Ahora todo alta valida el código y aporta los GTIN de la unidad base.
   */
  describe("el código de barras se valida y se aporta en toda alta (2026-10-30)", () => {
    const APORTA_ALTA = "7509999000211";
    const APORTA_EDICION = "7509999000228";
    const CAJA = "7509999000235";

    afterAll(async () => {
      await prisma.globalBarcodeCatalog.deleteMany({
        where: { gtin14: { in: [APORTA_ALTA, APORTA_EDICION, CAJA].map((c) => `0${c}`) } },
      });
    });

    const presentacion = (token: string, productId: string, body: Record<string, unknown>) =>
      request(app.getHttpServer())
        .post(`/products/${productId}/presentations`)
        .set("Authorization", bearer(token))
        .send(body);

    it("el alta rechaza un código con letras: un código propio va en el código interno", async () => {
      const { token } = await registerAndLogin();

      const res = await createProduct(token, {
        sku: `CUB-${randomUUID().slice(0, 8)}`,
        name: "Cubrebocas adulto azul 1 pza",
        baseUnit: "unit",
        barcode: "CUBREADULTOAZUL",
      }).expect(400);

      expect(res.body).toMatchObject({ code: "products.invalid_barcode" });
    });

    it("el alta rechaza un EAN con el dígito verificador equivocado", async () => {
      const { token } = await registerAndLogin();

      const res = await createProduct(token, {
        sku: `EAN-${randomUUID().slice(0, 8)}`,
        name: "Aceite de coco c/50 ml",
        baseUnit: "unit",
        barcode: "7509999000212",
      }).expect(400);

      expect(res.body).toMatchObject({ code: "products.barcode_check_digit" });
    });

    /**
     * Los 34 códigos con letras que ya existen no se tocan: el formulario
     * reenvía el código en cada guardado, y bloquearlo dejaría esos productos
     * sin poder cambiarles ni el precio.
     */
    it("editar un producto que YA tenía un código con letras no lo bloquea", async () => {
      const { token, tenantId } = await registerAndLogin();
      const created = await createProduct(token, {
        sku: `LEG-${randomUUID().slice(0, 8)}`,
        name: "Ajolotius caramelo",
        baseUnit: "unit",
      }).expect(201);
      const id = (created.body as { id: string }).id;
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.productPresentation.updateMany({
          where: { productId: id },
          data: { barcode: "AJOLOCARAMELO" },
        }),
      );

      await request(app.getHttpServer())
        .patch(`/products/${id}`)
        .set("Authorization", bearer(token))
        .send({ barcode: "AJOLOCARAMELO", price: 12 })
        .expect(200);
    });

    it("cambiar el código a uno inválido al editar da 400 y no lo guarda", async () => {
      const { token, tenantId } = await registerAndLogin();
      const created = await createProduct(token, {
        sku: `EDT-${randomUUID().slice(0, 8)}`,
        name: "Aceite de trigo c/50 ml",
        baseUnit: "unit",
      }).expect(201);
      const id = (created.body as { id: string }).id;

      const res = await request(app.getHttpServer())
        .patch(`/products/${id}`)
        .set("Authorization", bearer(token))
        .send({ barcode: "75916565T" })
        .expect(400);

      expect(res.body).toMatchObject({ code: "products.invalid_barcode" });
      const base = await prisma.withTenantContext(tenantId, (tx) =>
        tx.productPresentation.findFirst({ where: { productId: id } }),
      );
      expect(base?.barcode).toBeNull();
    });

    it("un alta con un código que nadie conocía lo aporta al catálogo de todos", async () => {
      const { token, tenantId } = await registerAndLogin();

      await createProduct(token, {
        sku: APORTA_ALTA,
        name: "Aceite de hueso de mamey c/50 ml",
        baseUnit: "unit",
        barcode: APORTA_ALTA,
      }).expect(201);

      const fila = await prisma.globalBarcodeCatalog.findUnique({
        where: { gtin14: `0${APORTA_ALTA}` },
      });
      expect(fila).toMatchObject({
        source: "tenant_contributed",
        nameEs: "Aceite de hueso de mamey c/50 ml",
        contributedByTenantId: tenantId,
      });
    });

    it("corregir el código al editar también lo aporta", async () => {
      const { token } = await registerAndLogin();
      const created = await createProduct(token, {
        sku: `COR-${randomUUID().slice(0, 8)}`,
        name: "Aceite de romero c/50 ml",
        baseUnit: "unit",
      }).expect(201);
      const id = (created.body as { id: string }).id;

      await request(app.getHttpServer())
        .patch(`/products/${id}`)
        .set("Authorization", bearer(token))
        .send({ barcode: APORTA_EDICION })
        .expect(200);

      const fila = await prisma.globalBarcodeCatalog.findUnique({
        where: { gtin14: `0${APORTA_EDICION}` },
      });
      expect(fila?.nameEs).toBe("Aceite de romero c/50 ml");
    });

    /**
     * El código de una CAJA no lleva el nombre de la pieza: aportarlo con
     * «Aceite de romero c/50 ml» le sugeriría la pieza a quien escanea la caja.
     */
    it("una presentación de varias piezas no aporta su código", async () => {
      const { token } = await registerAndLogin();
      const created = await createProduct(token, {
        sku: `CJA-${randomUUID().slice(0, 8)}`,
        name: "Aceite de oso c/50 ml",
        baseUnit: "unit",
      }).expect(201);
      const id = (created.body as { id: string }).id;

      await presentacion(token, id, { name: "Caja c/12", factor: 12, barcode: CAJA }).expect(201);

      const fila = await prisma.globalBarcodeCatalog.findUnique({ where: { gtin14: `0${CAJA}` } });
      expect(fila).toBeNull();
    });

    it("una presentación con un código inválido se rechaza", async () => {
      const { token } = await registerAndLogin();
      const created = await createProduct(token, {
        sku: `PRS-${randomUUID().slice(0, 8)}`,
        name: "Aceite de almendras c/50 ml",
        baseUnit: "unit",
      }).expect(201);
      const id = (created.body as { id: string }).id;

      const res = await presentacion(token, id, {
        name: "Caja c/6",
        factor: 6,
        barcode: "AJOLOCARAMELO-ME-EU",
      }).expect(400);

      expect(res.body).toMatchObject({ code: "products.invalid_barcode" });
    });
  });
});
