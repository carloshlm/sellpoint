import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import type { ProductModelDetail, ProductModelStock } from "@sellpoint/shared";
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
  registerTenant,
  setTenantMarket,
  type TenantFixture,
} from "./support/billing-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-VARIANT-13 — la tienda de ropa de punta a punta, por HTTP: crear un
 * modelo, darle entrada a dos tallas, vender una por la caja y ver la
 * existencia del modelo.
 *
 * No hay nada nuevo en el motor: cada variante es un producto completo, así
 * que la entrada y la venta son las de siempre. Esta prueba fija justo eso.
 */
describe("Modelos con variantes de punta a punta (F10-VARIANT-13)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let tienda: TenantFixture;
  let almacen: string;
  let modelo: ProductModelDetail;
  const http = () => request(app.getHttpServer());

  /** La variante con estos valores, en el orden de los ejes. */
  const variante = (valores: string[]) => {
    const encontrada = modelo.variants.find((v) => v.values.join("·") === valores.join("·"));
    if (!encontrada) {
      throw new Error(`El modelo no tiene la variante ${valores.join(" · ")}`);
    }
    return encontrada;
  };

  const existencia = async (): Promise<Record<string, number>> => {
    const res = await http()
      .get(`/product-models/${modelo.id}/stock`)
      .query({ warehouseId: almacen })
      .set("Authorization", bearer(tienda.token))
      .expect(200);
    const cuerpo = res.body as ProductModelStock;
    return Object.fromEntries(cuerpo.variants.map((v) => [v.values.join("·"), Number(v.quantity)]));
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleFixture.createNestApplication<INestApplication<App>>();
    await startTestApp(app);
    prisma = app.get(PrismaService);

    // Un negocio nuevo nace en la prueba Plus, que ya incluye los modelos.
    tienda = await registerTenant(app, "ropa");
    await setTenantMarket(prisma, tienda.tenantId, "MX");
    almacen = await almacenInicial(prisma, tienda.tenantId);
  });

  afterAll(async () => {
    await app.close();
  });

  it("crea el modelo, le da entrada, vende una talla y la existencia baja solo en esa", async () => {
    const creado = await http()
      .post("/product-models")
      .set("Authorization", bearer(tienda.token))
      .send({
        code: "RUNNER",
        name: "Tenis Runner",
        axes: [
          { name: "Talla", values: ["26", "27", "28"] },
          { name: "Color", values: ["Negro", "Blanco"] },
        ],
        price: 899,
        cost: 450,
      })
      .expect(201);
    modelo = creado.body as ProductModelDetail;
    expect(modelo.variants).toHaveLength(6);

    const negro27 = variante(["27", "Negro"]);
    const blanco26 = variante(["26", "Blanco"]);
    await cargarStock(app, tienda.token, almacen, negro27.id, 5);
    await cargarStock(app, tienda.token, almacen, blanco26.id, 2);

    expect(await existencia()).toEqual({
      "26·Negro": 0,
      "26·Blanco": 2,
      "27·Negro": 5,
      "27·Blanco": 0,
      "28·Negro": 0,
      "28·Blanco": 0,
    });

    await http()
      .post("/pos/session")
      .set("Authorization", bearer(tienda.token))
      .send({})
      .expect(201);
    const venta = await http()
      .post("/pos/sales")
      .set("Authorization", bearer(tienda.token))
      .send({ paymentMethod: "cash", lines: [{ productId: negro27.id, quantity: 2 }] })
      .expect(201);
    expect((venta.body as { total: unknown }).total).toBeDefined();

    expect(await existencia()).toEqual({
      "26·Negro": 0,
      "26·Blanco": 2,
      "27·Negro": 3,
      "27·Blanco": 0,
      "28·Negro": 0,
      "28·Blanco": 0,
    });
  });

  it("el listado de productos muestra las seis variantes con su modelo", async () => {
    const res = await http()
      .get("/products")
      .query({ modelId: modelo.id, pageSize: 50 })
      .set("Authorization", bearer(tienda.token))
      .expect(200);
    const cuerpo = res.body as { items: { sku: string; model?: { code: string } | null }[] };

    expect(cuerpo.items).toHaveLength(6);
    expect(new Set(cuerpo.items.map((p) => p.model?.code))).toEqual(new Set(["RUNNER"]));
  });
});
