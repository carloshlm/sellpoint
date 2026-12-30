import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import type { ProductModelDetail, ProductModelPage, ProductModelStock } from "@sellpoint/shared";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { TokenService } from "../../src/modules/auth/services/token.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import {
  almacenInicial,
  bearer,
  cargarStock,
  makePlatformAdmin,
  registerTenant,
  setTenantMarket,
  type TenantFixture,
} from "./support/billing-scenario";
import { usuarioConRol } from "./support/medical-clinic-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-VARIANT-03 a 06 — los modelos con variantes por HTTP.
 *
 * El módulo `variants` es DE PLAN desde Plus, como el restaurante: lo trae
 * todo negocio en prueba Plus, y un negocio en Pro no lo tiene. Las rutas lo
 * piden con `@RequiresModule`, también las lecturas (402 sin él). El
 * interruptor de Mi perfil (`uses_variants`) NO cierra estas rutas: como el
 * de las mesas, lo usa el menú del web para esconder la pantalla.
 *
 * Cada variante es un producto COMPLETO: aparece en el catálogo, se vende en
 * la caja y lleva su existencia como cualquier otro. El modelo solo las agrupa.
 */
describe("Modelos con variantes por HTTP (F10-VARIANT-03 a 06)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let tokenService: TokenService;
  let admin: TenantFixture;
  const http = () => request(app.getHttpServer());

  /** Un negocio en Pro: el plan lo cambia el dueño de la plataforma, como en producción. */
  const negocioEnPro = async (prefix: string): Promise<TenantFixture> => {
    const negocio = await registerTenant(app, prefix);
    await setTenantMarket(prisma, negocio.tenantId, "MX");
    await http()
      .patch(`/admin/billing/tenants/${negocio.tenantId}/subscription`)
      .set("Authorization", bearer(admin.token))
      .send({ planCode: "pro", reason: "e2e modelos en Pro" })
      .expect(200);
    return negocio;
  };

  /** Un token del mismo dueño con SOLO estos permisos: no es admin, así que lo acota su alcance. */
  const conPermisos = (negocio: TenantFixture, permissions: string[]) =>
    tokenService.signAccessToken({
      sub: negocio.userId,
      tenantId: negocio.tenantId,
      permissions,
      locale: "es",
    });

  const tenis = (code: string) => ({
    code,
    name: "Tenis Runner",
    axes: [
      { name: "Talla", values: ["26", "27", "28"] },
      { name: "Color", values: ["Negro", "Blanco"] },
    ],
    price: 899,
    cost: 450,
  });

  const crearModelo = async (negocio: TenantFixture, cuerpo: object) => {
    const res = await http()
      .post("/product-models")
      .set("Authorization", bearer(negocio.token))
      .send(cuerpo)
      .expect(201);
    return res.body as ProductModelDetail;
  };

  const varianteDe = (modelo: ProductModelDetail, values: string[]) => {
    const variante = modelo.variants.find((v) => v.values.join("|") === values.join("|"));
    if (!variante) throw new Error(`el modelo no tiene la variante ${values.join(" · ")}`);
    return variante;
  };

  const existencia = async (negocio: TenantFixture, modelId: string, token = negocio.token) => {
    const res = await http()
      .get(`/product-models/${modelId}/stock`)
      .set("Authorization", bearer(token))
      .expect(200);
    return res.body as ProductModelStock;
  };

  const cantidadDe = (stock: ProductModelStock, values: string[]) =>
    stock.variants.find((v) => v.values.join("|") === values.join("|"))?.quantity;

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await startTestApp(app);
    prisma = app.get(PrismaService);
    tokenService = app.get(TokenService);

    admin = await registerTenant(app, "models-admin");
    await makePlatformAdmin(app, prisma, admin);
  });

  afterAll(async () => {
    await app.close();
  });

  describe("el módulo y los permisos", () => {
    it("sin el módulo (un negocio en Pro) responde 402 al leer y al crear", async () => {
      const negocio = await negocioEnPro("models-pro");

      const lectura = await http()
        .get("/product-models")
        .set("Authorization", bearer(negocio.token))
        .expect(402);
      expect(lectura.body).toMatchObject({ code: "billing.module_not_enabled" });

      const alta = await http()
        .post("/product-models")
        .set("Authorization", bearer(negocio.token))
        .send(tenis("PRO"))
        .expect(402);
      expect(alta.body).toMatchObject({ code: "billing.module_not_enabled" });

      await http()
        .get(`/product-models/${randomUUID()}/stock`)
        .set("Authorization", bearer(negocio.token))
        .expect(402);
      const productos = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.product.count(),
      );
      expect(productos).toBe(0);
    });

    it("sin permiso responde 403: leer pide products:read y escribir products:manage", async () => {
      const negocio = await registerTenant(app, "models-perm");
      const modelo = await crearModelo(negocio, tenis("PERM"));
      const soloLee = conPermisos(negocio, ["products:read"]);
      const cajero = conPermisos(negocio, ["pos:sell"]);

      await http().get("/product-models").set("Authorization", bearer(soloLee)).expect(200);
      await http()
        .post("/product-models")
        .set("Authorization", bearer(soloLee))
        .send(tenis("PERM2"))
        .expect(403);
      await http()
        .patch(`/product-models/${modelo.id}/prices`)
        .set("Authorization", bearer(soloLee))
        .send({ price: 1 })
        .expect(403);
      await http()
        .post(`/product-models/${modelo.id}/values`)
        .set("Authorization", bearer(soloLee))
        .send({ axis: 1, value: "29" })
        .expect(403);
      await http()
        .delete(`/product-models/${modelo.id}/values`)
        .query({ axis: 1, value: "28" })
        .set("Authorization", bearer(soloLee))
        .expect(403);
      await http()
        .get(`/product-models/${modelo.id}`)
        .set("Authorization", bearer(cajero))
        .expect(403);
    });
  });

  describe("crear un modelo con todas sus variantes (F10-VARIANT-03)", () => {
    it("3 × 2 crea 6 productos que aparecen en el catálogo y se venden en la caja como cualquiera", async () => {
      const negocio = await registerTenant(app, "models-create");
      const modelo = await crearModelo(negocio, tenis("tenrun"));

      expect(modelo.variants.map((v) => v.sku)).toEqual([
        "TENRUN-26-NEGRO",
        "TENRUN-26-BLANCO",
        "TENRUN-27-NEGRO",
        "TENRUN-27-BLANCO",
        "TENRUN-28-NEGRO",
        "TENRUN-28-BLANCO",
      ]);

      const catalogo = await http()
        .get("/products")
        .query({ query: "TENRUN" })
        .set("Authorization", bearer(negocio.token))
        .expect(200);
      expect((catalogo.body as { total: number }).total).toBe(6);

      // La caja ofrece lo que tiene existencia, como a cualquier producto.
      const almacen = await almacenInicial(prisma, negocio.tenantId);
      const negro27 = varianteDe(modelo, ["27", "Negro"]);
      await cargarStock(app, negocio.token, almacen, negro27.id, 3);
      await http()
        .post("/pos/session")
        .set("Authorization", bearer(negocio.token))
        .send({ warehouseId: almacen })
        .expect(201);
      const busqueda = await http()
        .get("/pos/lookup")
        .query({ q: "TENRUN-27-NEGRO" })
        .set("Authorization", bearer(negocio.token))
        .expect(200);
      expect((busqueda.body as { items: { id: string }[] }).items.map((i) => i.id)).toContain(
        negro27.id,
      );
      const venta = await http()
        .post("/pos/sales")
        .set("Authorization", bearer(negocio.token))
        .send({ paymentMethod: "cash", lines: [{ productId: negro27.id, quantity: 1 }] })
        .expect(201);
      expect((venta.body as { total: string }).total).toBe("899");
    });

    it("si una variante choca con un SKU que ya existe, responde 409, dice cuál y no crea nada", async () => {
      const negocio = await registerTenant(app, "models-clash");
      await http()
        .post("/products")
        .set("Authorization", bearer(negocio.token))
        .send({ sku: "CHOCA-27-BLANCO", name: "Suelto", baseUnit: "unit" })
        .expect(201);

      const res = await http()
        .post("/product-models")
        .set("Authorization", bearer(negocio.token))
        .send(tenis("choca"))
        .expect(409);

      expect(res.body).toMatchObject({
        code: "products.model_variant_sku_taken",
        message:
          "Ya tienes productos con el código interno de estas variantes: CHOCA-27-BLANCO. Cambia el código del modelo o esos valores.",
        skus: ["CHOCA-27-BLANCO"],
      });
      const [modelos, productos] = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        Promise.all([tx.productModel.count(), tx.product.count()]),
      );
      expect({ modelos, productos }).toEqual({ modelos: 0, productos: 1 });
    });

    it("rechaza dos ejes con el mismo nombre y más de 200 variantes, con su texto", async () => {
      const negocio = await registerTenant(app, "models-rules");

      const ejes = await http()
        .post("/product-models")
        .set("Authorization", bearer(negocio.token))
        .send({
          ...tenis("EJES"),
          axes: [
            { name: "Talla", values: ["26"] },
            { name: " talla ", values: ["M"] },
          ],
        })
        .expect(400);
      expect(ejes.body).toMatchObject({
        code: "products.model_axis_repeated",
        message: "Dos ejes no pueden llamarse igual.",
      });

      // El idioma del mensaje es el de quien pide: un dueño que habla inglés.
      const enIngles = await registerTenant(app, "models-rules-en", { locale: "en" });
      const valores = (n: number) => Array.from({ length: n }, (_, i) => `V${i + 1}`);
      const enorme = await http()
        .post("/product-models")
        .set("Authorization", bearer(enIngles.token))
        .send({
          ...tenis("MUCHOS"),
          axes: [
            { name: "Talla", values: valores(15) },
            { name: "Color", values: valores(14) },
          ],
        })
        .expect(400);
      expect(enorme.body).toMatchObject({
        code: "products.model_too_many_variants",
        message: "A model can have up to 200 variants. Remove some values from its axes.",
      });
    });
  });

  describe("agregar o quitar una talla o un color (F10-VARIANT-04)", () => {
    it("agrega un valor, no quita un color con existencia (dice cuál) y lo quita sin ella", async () => {
      const negocio = await registerTenant(app, "models-values");
      const modelo = await crearModelo(negocio, tenis("VAL"));
      const almacen = await almacenInicial(prisma, negocio.tenantId);
      await cargarStock(app, negocio.token, almacen, varianteDe(modelo, ["28", "Blanco"]).id, 2);

      const agregado = await http()
        .post(`/product-models/${modelo.id}/values`)
        .set("Authorization", bearer(negocio.token))
        .send({ axis: 1, value: "29" })
        .expect(200);
      expect((agregado.body as ProductModelDetail).axes[0]?.values).toEqual([
        "26",
        "27",
        "28",
        "29",
      ]);

      const conExistencia = await http()
        .delete(`/product-models/${modelo.id}/values`)
        .query({ axis: 2, value: "Blanco" })
        .set("Authorization", bearer(negocio.token))
        .expect(409);
      expect(conExistencia.body).toMatchObject({
        code: "products.model_value_in_stock",
        message:
          "No se puede quitar: estas variantes todavía tienen existencias: VAL-28-BLANCO. Sácalas o ajústalas a cero primero.",
      });

      const quitado = await http()
        .delete(`/product-models/${modelo.id}/values`)
        .query({ axis: 2, value: "Negro" })
        .set("Authorization", bearer(negocio.token))
        .expect(200);
      const detalle = quitado.body as ProductModelDetail;
      expect(detalle.axes[1]?.values).toEqual(["Blanco"]);
      expect(detalle.variants.filter((v) => v.archived)).toHaveLength(4);
    });
  });

  describe("la existencia del modelo por variante (F10-VARIANT-05)", () => {
    it("con una entrada y una venta la celda cambia, y una variante sin movimientos sale en 0", async () => {
      const negocio = await registerTenant(app, "models-stock");
      const modelo = await crearModelo(negocio, tenis("STK"));
      const almacen = await almacenInicial(prisma, negocio.tenantId);
      const negro26 = varianteDe(modelo, ["26", "Negro"]);

      const antes = await existencia(negocio, modelo.id);
      expect(antes.axes).toEqual([
        { name: "Talla", values: ["26", "27", "28"] },
        { name: "Color", values: ["Negro", "Blanco"] },
      ]);
      expect(antes.variants.map((v) => v.quantity)).toEqual(["0", "0", "0", "0", "0", "0"]);

      await cargarStock(app, negocio.token, almacen, negro26.id, 5);
      expect(cantidadDe(await existencia(negocio, modelo.id), ["26", "Negro"])).toBe("5");

      await http()
        .post("/pos/session")
        .set("Authorization", bearer(negocio.token))
        .send({ warehouseId: almacen })
        .expect(201);
      await http()
        .post("/pos/sales")
        .set("Authorization", bearer(negocio.token))
        .send({ paymentMethod: "cash", lines: [{ productId: negro26.id, quantity: 2 }] })
        .expect(201);

      const despues = await existencia(negocio, modelo.id);
      expect(cantidadDe(despues, ["26", "Negro"])).toBe("3");
      expect(cantidadDe(despues, ["27", "Blanco"])).toBe("0");
      expect(despues.warehouseId).toBeNull();
    });

    it("un Encargado de Norte no ve Centro: suma solo su sucursal y pedir Centro es 403", async () => {
      const negocio = await registerTenant(app, "models-scope");
      const modelo = await crearModelo(negocio, tenis("SCP"));
      const centro = await almacenInicial(prisma, negocio.tenantId);
      const norte = (
        await prisma.withTenantContext(negocio.tenantId, (tx) =>
          tx.warehouse.create({
            data: { tenantId: negocio.tenantId, code: "NTE", name: "Norte" },
          }),
        )
      ).id;
      const negro27 = varianteDe(modelo, ["27", "Negro"]);
      await cargarStock(app, negocio.token, centro, negro27.id, 7);
      await cargarStock(app, negocio.token, norte, negro27.id, 2);

      const encargado = await usuarioConRol(app, negocio, "manager", "models-norte");
      const encargadoId = (
        JSON.parse(Buffer.from(encargado.split(".")[1] ?? "", "base64url").toString()) as {
          sub: string;
        }
      ).sub;
      await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.userWarehouseScope.create({
          data: { tenantId: negocio.tenantId, userId: encargadoId, warehouseId: norte },
        }),
      );

      expect(cantidadDe(await existencia(negocio, modelo.id), ["27", "Negro"])).toBe("9");
      expect(cantidadDe(await existencia(negocio, modelo.id, encargado), ["27", "Negro"])).toBe(
        "2",
      );
      const soloNorte = await http()
        .get(`/product-models/${modelo.id}/stock`)
        .query({ warehouseId: norte })
        .set("Authorization", bearer(encargado))
        .expect(200);
      expect((soloNorte.body as ProductModelStock).warehouseId).toBe(norte);

      const centroAjeno = await http()
        .get(`/product-models/${modelo.id}/stock`)
        .query({ warehouseId: centro })
        .set("Authorization", bearer(encargado))
        .expect(403);
      expect(centroAjeno.body).toMatchObject({ code: "inventory.warehouse_out_of_scope" });
    });
  });

  describe("precio y costo del modelo en bloque (F10-VARIANT-06)", () => {
    it("cambia las 6 o solo las 2 elegidas, y un precio con más de dos decimales responde 400, como hoy", async () => {
      const negocio = await registerTenant(app, "models-prices");
      const modelo = await crearModelo(negocio, tenis("PRC"));

      const todas = await http()
        .patch(`/product-models/${modelo.id}/prices`)
        .set("Authorization", bearer(negocio.token))
        .send({ price: 950 })
        .expect(200);
      expect((todas.body as ProductModelDetail).variants.map((v) => v.price)).toEqual([
        "950",
        "950",
        "950",
        "950",
        "950",
        "950",
      ]);

      const grandes = modelo.variants.filter((v) => v.values[0] === "28").map((v) => v.id);
      const elegidas = await http()
        .patch(`/product-models/${modelo.id}/prices`)
        .set("Authorization", bearer(negocio.token))
        .send({ price: 1050, variantIds: grandes })
        .expect(200);
      expect(
        (elegidas.body as ProductModelDetail).variants.map((v) => `${v.values[0]}:${v.price}`),
      ).toEqual(["26:950", "26:950", "27:950", "27:950", "28:1050", "28:1050"]);

      // El producto suelto ya lo rechaza así: la misma regla, el mismo texto.
      const decimales = await http()
        .patch(`/product-models/${modelo.id}/prices`)
        .set("Authorization", bearer(negocio.token))
        .send({ price: 10.555 })
        .expect(400);
      const suelto = await http()
        .patch(`/products/${modelo.variants[0]?.id}`)
        .set("Authorization", bearer(negocio.token))
        .send({ price: 10.555 })
        .expect(400);
      expect(decimales.body).toMatchObject({ code: "products.too_many_decimals" });
      expect((decimales.body as { message: string }).message).toBe(
        (suelto.body as { message: string }).message,
      );
    });
  });

  describe("las lecturas de las pantallas", () => {
    it("el listado busca por nombre o código y deja fuera los archivados", async () => {
      const negocio = await registerTenant(app, "models-list");
      await crearModelo(negocio, tenis("RUN"));
      const playera = await crearModelo(negocio, {
        code: "PLB",
        name: "Playera Básica",
        axes: [{ name: "Talla", values: ["S", "M"] }],
      });
      const archivado = await crearModelo(negocio, {
        code: "VIEJO",
        name: "Playera vieja",
        axes: [{ name: "Talla", values: ["U"] }],
      });
      await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.productModel.update({ where: { id: archivado.id }, data: { archivedAt: new Date() } }),
      );

      const listar = async (query: Record<string, string>) =>
        (
          await http()
            .get("/product-models")
            .query(query)
            .set("Authorization", bearer(negocio.token))
            .expect(200)
        ).body as ProductModelPage;

      const todos = await listar({});
      expect(todos.items.map((m) => m.code)).toEqual(["PLB", "RUN"]);
      expect(todos.items[0]).toEqual({
        id: playera.id,
        code: "PLB",
        name: "Playera Básica",
        axisNames: ["Talla"],
        variantCount: 2,
        archived: false,
      });
      expect((await listar({ query: "playera" })).items.map((m) => m.code)).toEqual(["PLB"]);
      expect((await listar({ query: "ru" })).items.map((m) => m.code)).toEqual(["RUN"]);
      expect(
        (await listar({ query: "playera", includeArchived: "true" })).items.map((m) => m.code),
      ).toEqual(["PLB", "VIEJO"]);
    });

    it("el detalle trae cada variante con id, SKU, valores, nombre, precio, código de barras y archivado", async () => {
      const negocio = await registerTenant(app, "models-detail");
      const modelo = await crearModelo(negocio, tenis("DET"));
      const blanco26 = varianteDe(modelo, ["26", "Blanco"]);
      // Editada desde su ficha, una variante conserva su tope de 200: el nombre
      // lleva también la talla y el color.
      const nombre = async (largo: number, estado: number) =>
        await http()
          .patch(`/products/${blanco26.id}`)
          .set("Authorization", bearer(negocio.token))
          .send({ name: "a".repeat(largo) })
          .expect(estado);
      await nombre(201, 400);
      await nombre(200, 200);
      await http()
        .patch(`/products/${blanco26.id}`)
        .set("Authorization", bearer(negocio.token))
        .send({ name: blanco26.name })
        .expect(200);
      await http()
        .patch(`/products/${blanco26.id}`)
        .set("Authorization", bearer(negocio.token))
        .send({ barcode: "7501055300013" })
        .expect(200);

      const res = await http()
        .get(`/product-models/${modelo.id}`)
        .set("Authorization", bearer(negocio.token))
        .expect(200);
      const detalle = res.body as ProductModelDetail;

      expect(detalle).toMatchObject({ id: modelo.id, code: "DET", name: "Tenis Runner" });
      expect(varianteDe(detalle, ["26", "Blanco"])).toEqual({
        id: blanco26.id,
        sku: "DET-26-BLANCO",
        name: "Tenis Runner · 26 · Blanco",
        values: ["26", "Blanco"],
        price: "899",
        cost: "450",
        barcode: "7501055300013",
        archived: false,
      });

      await http()
        .get(`/product-models/${randomUUID()}`)
        .set("Authorization", bearer(negocio.token))
        .expect(404);
    });
  });

  describe("un producto suelto sigue igual (invariante 2)", () => {
    it("POST /products responde como siempre, sin modelo ni valores", async () => {
      const negocio = await registerTenant(app, "models-solo");

      const res = await http()
        .post("/products")
        .set("Authorization", bearer(negocio.token))
        .send({ sku: "agua-1l", name: "Agua 1 L", baseUnit: "unit", price: 15 })
        .expect(201);

      expect(res.body).toMatchObject({
        sku: "AGUA-1L",
        name: "Agua 1 L",
        modelId: null,
        variantValue1: null,
        variantValue2: null,
        isActive: true,
      });
    });
  });
});
