import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import type { ProductModelDetail, ProductModelRef } from "@sellpoint/shared";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { bearer, registerTenant, type TenantFixture } from "./support/billing-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-VARIANT-11 — el listado de productos sabe de modelos.
 *
 * Cada variante es un producto completo y sale en el listado como cualquier
 * otro; lo nuevo es que `GET /products` dice de qué modelo es cada una
 * (`model`, o `null` si no tiene) y acepta `?modelId=` para dejar solo las
 * variantes de un modelo. Un producto sin modelo se lista igual que antes
 * (invariante 2).
 */
describe("El listado de productos sabe de modelos (F10-VARIANT-11)", () => {
  let app: INestApplication<App>;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await startTestApp(app);
  });

  afterAll(async () => {
    await app.close();
  });

  type Listed = { id: string; sku: string; name: string; model: ProductModelRef | null };
  type Page = { total: number; items: Listed[] };

  const crearModelo = async (negocio: TenantFixture, cuerpo: object) => {
    const res = await http()
      .post("/product-models")
      .set("Authorization", bearer(negocio.token))
      .send(cuerpo)
      .expect(201);
    return res.body as ProductModelDetail;
  };

  const listar = async (negocio: TenantFixture, query: Record<string, string | number> = {}) => {
    const res = await http()
      .get("/products")
      .query({ pageSize: 100, ...query })
      .set("Authorization", bearer(negocio.token))
      .expect(200);
    return res.body as Page;
  };

  /** Un negocio con un producto suelto, el tenis en 3 tallas × 2 colores y una playera. */
  const negocioConModelos = async (prefix: string) => {
    const negocio = await registerTenant(app, prefix);
    await http()
      .post("/products")
      .set("Authorization", bearer(negocio.token))
      .send({ sku: "AGUA-1L", name: "Agua natural 1 L", price: 15 })
      .expect(201);
    const tenis = await crearModelo(negocio, {
      code: "TENRUN",
      name: "Tenis Runner",
      axes: [
        { name: "Talla", values: ["26", "27", "28"] },
        { name: "Color", values: ["Negro", "Blanco"] },
      ],
      price: 899,
    });
    const playera = await crearModelo(negocio, {
      code: "PLB",
      name: "Playera Básica",
      axes: [{ name: "Talla", values: ["CH", "M"] }],
      price: 199,
    });
    return { negocio, tenis, playera };
  };

  it("cada variante trae su modelo, con id, código y nombre; un producto sin modelo trae null", async () => {
    const { negocio, tenis } = await negocioConModelos("list-models");

    const pagina = await listar(negocio);

    expect(pagina.total).toBe(9);
    const agua = pagina.items.find((item) => item.sku === "AGUA-1L");
    expect(agua?.model).toBeNull();
    const variante = pagina.items.find((item) => item.sku === "TENRUN-27-NEGRO");
    expect(variante?.model).toEqual({ id: tenis.id, code: "TENRUN", name: "Tenis Runner" });
    expect(pagina.items.filter((item) => item.model?.id === tenis.id)).toHaveLength(6);
  });

  it("el filtro por modelo deja sus 6 variantes, y se suma a la búsqueda", async () => {
    const { negocio, tenis } = await negocioConModelos("list-models-filter");

    const delTenis = await listar(negocio, { modelId: tenis.id });
    expect(delTenis.total).toBe(6);
    expect(delTenis.items.map((item) => item.sku).sort()).toEqual(
      tenis.variants.map((variant) => variant.sku).sort(),
    );
    expect(delTenis.items.every((item) => item.model?.id === tenis.id)).toBe(true);

    const negros = await listar(negocio, { modelId: tenis.id, query: "negro" });
    expect(negros.items.map((item) => item.sku).sort()).toEqual([
      "TENRUN-26-NEGRO",
      "TENRUN-27-NEGRO",
      "TENRUN-28-NEGRO",
    ]);
  });

  it("el modelo de otro negocio no deja nada, y un id que no es uuid es un 400", async () => {
    const { negocio } = await negocioConModelos("list-models-own");
    const { tenis: ajeno } = await negocioConModelos("list-models-other");

    expect((await listar(negocio, { modelId: ajeno.id })).total).toBe(0);
    expect((await listar(negocio, { modelId: randomUUID() })).total).toBe(0);

    const res = await http()
      .get("/products")
      .query({ modelId: "no-es-un-uuid" })
      .set("Authorization", bearer(negocio.token))
      .expect(400);
    expect(res.body).toMatchObject({ code: "common.invalid_id" });
  });

  it("sin el filtro, el listado sigue igual: todos los productos, con o sin modelo", async () => {
    const { negocio } = await negocioConModelos("list-models-same");

    const pagina = await listar(negocio, { query: "agua" });

    expect(pagina.total).toBe(1);
    expect(pagina.items[0]).toMatchObject({
      sku: "AGUA-1L",
      name: "Agua natural 1 L",
      model: null,
    });
  });
});
