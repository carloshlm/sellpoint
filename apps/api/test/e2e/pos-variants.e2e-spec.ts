import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { POS_MODEL_RESULTS, type ProductModelDetail } from "@sellpoint/shared";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { TokenService } from "../../src/modules/auth/services/token.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import type { LookupProductItem } from "../../src/modules/pos/lookup.strategies";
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
 * F10-VARIANT-12 — en caja, buscar el modelo y elegir la talla.
 *
 * La caja abre el modelo («Tenis Runner») y pide sus variantes con
 * `GET /pos/lookup/models/:id`. Cada una llega como el MISMO producto que
 * devuelve el buscador de siempre, listo para el carrito, y con las MISMAS
 * reglas de la caja:
 *
 * - la existencia es la del almacén del turno;
 * - lo agotado no se ofrece, salvo con «Vender sin existencias»;
 * - con «Mostrar existencias» apagado, la existencia no viaja.
 *
 * La variante que no llega es la que la caja no vendería: la pantalla la
 * pinta como agotada. Escanear la etiqueta de una variante sigue siendo el
 * buscador de siempre (`pos-lookup.e2e-spec.ts`), sin cambios.
 */
describe("La caja vende por modelo (F10-VARIANT-12)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: TenantFixture;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await startTestApp(app);
    prisma = app.get(PrismaService);

    admin = await registerTenant(app, "pos-variants-admin");
    await makePlatformAdmin(app, prisma, admin);
  });

  afterAll(async () => {
    await app.close();
  });

  type Respuesta = { warehouseId: string; items: LookupProductItem[] };

  const variantesEnCaja = (token: string, modelId: string, query: Record<string, string> = {}) =>
    http().get(`/pos/lookup/models/${modelId}`).query(query).set("Authorization", bearer(token));

  const porSku = (cuerpo: Respuesta) =>
    Object.fromEntries(cuerpo.items.map((item) => [item.sku, item.available]));

  /**
   * Una tienda en la prueba Plus (que incluye los modelos) con el tenis en 3
   * tallas × 2 colores: 5 del 27 Negro y 2 del 26 Blanco; el resto, en cero.
   */
  const tiendaConTenis = async (prefix: string) => {
    const tienda = await registerTenant(app, prefix);
    await setTenantMarket(prisma, tienda.tenantId, "MX");
    const almacen = await almacenInicial(prisma, tienda.tenantId);
    const creado = await http()
      .post("/product-models")
      .set("Authorization", bearer(tienda.token))
      .send({
        code: "TENRUN",
        name: "Tenis Runner",
        axes: [
          { name: "Talla", values: ["26", "27", "28"] },
          { name: "Color", values: ["Negro", "Blanco"] },
        ],
        price: 899,
      })
      .expect(201);
    const modelo = creado.body as ProductModelDetail;
    const variante = (sku: string) => {
      const encontrada = modelo.variants.find((v) => v.sku === sku);
      if (!encontrada) throw new Error(`El modelo no tiene la variante ${sku}`);
      return encontrada;
    };
    await cargarStock(app, tienda.token, almacen, variante("TENRUN-27-NEGRO").id, 5);
    await cargarStock(app, tienda.token, almacen, variante("TENRUN-26-BLANCO").id, 2);
    return { tienda, almacen, modelo, variante };
  };

  const abrirTurno = (token: string, warehouseId: string) =>
    http()
      .post("/pos/session")
      .set("Authorization", bearer(token))
      .send({ warehouseId })
      .expect(201);

  it("el Cajero con turno recibe las variantes con existencia, como las da el buscador", async () => {
    const { tienda, almacen, modelo, variante } = await tiendaConTenis("pos-variants");
    const cajero = await usuarioConRol(app, tienda, "seller", "pos-variants-cajero");
    await abrirTurno(cajero, almacen);

    const res = await variantesEnCaja(cajero, modelo.id).expect(200);
    const cuerpo = res.body as Respuesta;

    expect(cuerpo.warehouseId).toBe(almacen);
    expect(porSku(cuerpo)).toEqual({ "TENRUN-26-BLANCO": "2", "TENRUN-27-NEGRO": "5" });
    const negro27 = cuerpo.items.find((item) => item.sku === "TENRUN-27-NEGRO");
    expect(negro27).toMatchObject({
      type: "product",
      matchedBy: "model",
      id: variante("TENRUN-27-NEGRO").id,
      name: variante("TENRUN-27-NEGRO").name,
      expired: "0",
      matchedPresentationId: null,
    });
    // Lo que el carrito necesita para cobrarla, igual que desde el buscador.
    expect(negro27?.presentations).toEqual([
      expect.objectContaining({ isDefaultSale: true, price: "899", factor: "1" }),
    ]);
  });

  it("con «Vender sin existencias» llegan todas, las agotadas con 0; una talla quitada ya no llega", async () => {
    const { tienda, almacen, modelo } = await tiendaConTenis("pos-variants-negative");
    await prisma.withTenantContext(tienda.tenantId, (tx) =>
      tx.tenant.update({ where: { id: tienda.tenantId }, data: { sellWithoutStock: true } }),
    );
    await http()
      .delete(`/product-models/${modelo.id}/values`)
      .query({ axis: 1, value: "28" })
      .set("Authorization", bearer(tienda.token))
      .expect(200);
    await abrirTurno(tienda.token, almacen);

    const res = await variantesEnCaja(tienda.token, modelo.id).expect(200);

    expect(porSku(res.body as Respuesta)).toEqual({
      "TENRUN-26-NEGRO": "0",
      "TENRUN-26-BLANCO": "2",
      "TENRUN-27-NEGRO": "5",
      "TENRUN-27-BLANCO": "0",
    });
  });

  it("con «Mostrar existencias» apagado, available y expired viajan en null", async () => {
    const { tienda, almacen, modelo } = await tiendaConTenis("pos-variants-hidden");
    await http()
      .patch("/tenants/me")
      .set("Authorization", bearer(tienda.token))
      .send({ posShowsStock: false })
      .expect(200);
    await abrirTurno(tienda.token, almacen);

    const res = await variantesEnCaja(tienda.token, modelo.id).expect(200);
    const cuerpo = res.body as Respuesta;

    // Lo agotado se sigue escondiendo: la regla de qué se vende no cambia.
    expect(cuerpo.items.map((item) => item.sku).sort()).toEqual([
      "TENRUN-26-BLANCO",
      "TENRUN-27-NEGRO",
    ]);
    for (const item of cuerpo.items) {
      expect(item.available).toBeNull();
      expect(item.expired).toBeNull();
    }
  });

  it("sin turno resuelve contra el almacén que se pide (cotizar) y, sin ninguno, es el 409 de la búsqueda", async () => {
    const { tienda, almacen, modelo } = await tiendaConTenis("pos-variants-quote");

    const conAlmacen = await variantesEnCaja(tienda.token, modelo.id, {
      warehouseId: almacen,
    }).expect(200);
    expect((conAlmacen.body as Respuesta).warehouseId).toBe(almacen);
    expect(Object.keys(porSku(conAlmacen.body as Respuesta)).sort()).toEqual([
      "TENRUN-26-BLANCO",
      "TENRUN-27-NEGRO",
    ]);

    const sinNada = await variantesEnCaja(tienda.token, modelo.id).expect(409);
    expect(sinNada.body).toMatchObject({ code: "pos.no_session" });
  });

  it("el modelo de otro negocio no deja nada, y un id que no es uuid es un 400", async () => {
    const { tienda, almacen } = await tiendaConTenis("pos-variants-own");
    const { modelo: ajeno } = await tiendaConTenis("pos-variants-other");
    await abrirTurno(tienda.token, almacen);

    const res = await variantesEnCaja(tienda.token, ajeno.id).expect(200);
    expect((res.body as Respuesta).items).toEqual([]);
    expect(
      ((await variantesEnCaja(tienda.token, randomUUID()).expect(200)).body as Respuesta).items,
    ).toEqual([]);

    const invalido = await variantesEnCaja(tienda.token, "no-es-un-uuid").expect(400);
    expect(invalido.body).toMatchObject({ code: "common.invalid_id" });
  });

  it("sin `pos:sell` es 403", async () => {
    const { tienda, modelo } = await tiendaConTenis("pos-variants-403");
    const soloCatalogo = await app.get(TokenService).signAccessToken({
      sub: tienda.userId,
      tenantId: tienda.tenantId,
      permissions: ["products:read"],
      locale: "es",
    });

    await variantesEnCaja(soloCatalogo, modelo.id).expect(403);
  });

  it("sin el módulo (un negocio en Pro) es 402 billing.module_not_enabled", async () => {
    const negocio = await registerTenant(app, "pos-variants-pro");
    await setTenantMarket(prisma, negocio.tenantId, "MX");
    await http()
      .patch(`/admin/billing/tenants/${negocio.tenantId}/subscription`)
      .set("Authorization", bearer(admin.token))
      .send({ planCode: "pro", reason: "e2e caja sin modelos" })
      .expect(200);

    const res = await variantesEnCaja(negocio.token, randomUUID()).expect(402);
    expect(res.body).toMatchObject({ code: "billing.module_not_enabled" });
  });

  /**
   * F10-VARIANT-14 — buscar el modelo por su nombre deja solo el modelo.
   *
   * La caja manda `groupModels=true` cuando pinta arriba el renglón del modelo
   * con «Elegir». Entonces la búsqueda por texto deja fuera las variantes de
   * los modelos que ese renglón ofrece: la tabla de tallas las muestra mejor, y
   * así no se comen los lugares de la lista (`limit`) que les tocan a los demás
   * productos. Lo que solo encuentra variantes, como un color o el código de
   * una talla, las sigue trayendo.
   */
  describe("buscar el modelo por su nombre deja solo el modelo (F10-VARIANT-14)", () => {
    const buscar = (token: string, query: Record<string, string>) =>
      http().get("/pos/lookup").query(query).set("Authorization", bearer(token));
    const nombres = (res: request.Response) =>
      (res.body as { items: { name: string }[] }).items.map((item) => item.name);

    it("con groupModels, «Runner» no trae sus variantes; sin la marca, las trae como siempre", async () => {
      const { tienda, almacen, variante } = await tiendaConTenis("pos-variants-group");
      await abrirTurno(tienda.token, almacen);

      const agrupada = await buscar(tienda.token, { q: "Runner", groupModels: "true" }).expect(200);
      expect(nombres(agrupada)).toEqual([]);

      const deSiempre = await buscar(tienda.token, { q: "Runner" }).expect(200);
      expect(nombres(deSiempre)).toEqual([
        variante("TENRUN-26-BLANCO").name,
        variante("TENRUN-27-NEGRO").name,
      ]);
    });

    it("lo que solo encuentra variantes las sigue trayendo: un color o el código de una talla", async () => {
      const { tienda, almacen, variante } = await tiendaConTenis("pos-variants-color");
      await abrirTurno(tienda.token, almacen);

      const porColor = await buscar(tienda.token, { q: "Negro", groupModels: "true" }).expect(200);
      expect(nombres(porColor)).toEqual([variante("TENRUN-27-NEGRO").name]);

      const porCodigo = await buscar(tienda.token, {
        q: "TENRUN-27",
        groupModels: "true",
      }).expect(200);
      expect(nombres(porCodigo)).toEqual([variante("TENRUN-27-NEGRO").name]);
    });

    it("las variantes que no salen ya no les quitan su lugar a los demás productos", async () => {
      const { tienda, almacen } = await tiendaConTenis("pos-variants-limit");
      const urbano = await http()
        .post("/products")
        .set("Authorization", bearer(tienda.token))
        .send({ sku: "TENURB", name: "Tenis Urbano", baseUnit: "unit", price: 799 })
        .expect(201);
      await cargarStock(app, tienda.token, almacen, (urbano.body as { id: string }).id, 3);
      await abrirTurno(tienda.token, almacen);

      // Con tres lugares, las variantes del Runner los ocupan antes de llegar al Urbano.
      const deSiempre = await buscar(tienda.token, { q: "Tenis", limit: "3" }).expect(200);
      expect(nombres(deSiempre)).not.toContain("Tenis Urbano");

      const agrupada = await buscar(tienda.token, {
        q: "Tenis",
        limit: "3",
        groupModels: "true",
      }).expect(200);
      expect(nombres(agrupada)).toEqual(["Tenis Urbano"]);
    });

    it("el modelo que ya no cabe arriba deja sus variantes en la lista", async () => {
      const tienda = await registerTenant(app, "pos-variants-many");
      await setTenantMarket(prisma, tienda.tenantId, "MX");
      const almacen = await almacenInicial(prisma, tienda.tenantId);
      await prisma.withTenantContext(tienda.tenantId, (tx) =>
        tx.tenant.update({ where: { id: tienda.tenantId }, data: { sellWithoutStock: true } }),
      );
      // Uno más de los que la caja ofrece arriba: el último por nombre no cabe.
      const letras = Array.from({ length: POS_MODEL_RESULTS + 1 }, (_, i) =>
        String.fromCharCode(65 + i),
      );
      for (const letra of letras) {
        await http()
          .post("/product-models")
          .set("Authorization", bearer(tienda.token))
          .send({
            code: `GORRA${letra}`,
            name: `Gorra ${letra}`,
            axes: [{ name: "Talla", values: ["Única"] }],
            price: 150,
          })
          .expect(201);
      }
      await abrirTurno(tienda.token, almacen);

      const res = await buscar(tienda.token, { q: "Gorra", groupModels: "true" }).expect(200);

      expect(nombres(res)).toEqual([`Gorra ${letras.at(-1)} · Única`]);
    });

    it("una marca que no es true ni false es un 400", async () => {
      const { tienda, almacen } = await tiendaConTenis("pos-variants-flag");
      await abrirTurno(tienda.token, almacen);

      const res = await buscar(tienda.token, { q: "Runner", groupModels: "si" }).expect(400);
      expect(res.body).toMatchObject({ code: "pos.invalid_query" });
    });
  });
});
