import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import type {
  PriceSnapshotPresentation,
  PriceSnapshotProduct,
  PriceSnapshotResponse,
} from "@sellpoint/shared";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { PriceSnapshotService } from "../../src/modules/pos/price-snapshot.service";
import {
  almacenInicial,
  bearer,
  cargarStock,
  registerTenant,
  setTenantMarket,
  type TenantFixture,
} from "./support/billing-scenario";
import { usuarioConRol } from "./support/medical-clinic-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-OFFLINE-01 — la copia del catálogo para consultar precios sin conexión.
 *
 * Lo que sale de aquí se GUARDA en el equipo y sin red lo ve cualquiera que lo
 * tenga en la mano. Por eso la primera prueba compara las llaves exactas: un
 * campo nuevo del catálogo no llega al equipo sin que alguien lo decida.
 */
describe("La copia de precios para consultar sin conexión (F10-OFFLINE-01)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let mx: TenantFixture;
  let sellerToken: string;
  let mainWarehouseId: string;
  const http = () => request(app.getHttpServer());

  const requestSnapshot = (token: string, query: Record<string, string> = {}) =>
    http().get("/pos/price-snapshot").query(query).set("Authorization", bearer(token));

  const fetchSnapshot = async (token: string, query: Record<string, string> = {}) =>
    (await requestSnapshot(token, query).expect(200)).body as PriceSnapshotResponse;

  /** Un producto por el camino real, con lo que la prueba necesite. */
  const createProduct = async (token: string, overrides: Record<string, unknown> = {}) => {
    const res = await http()
      .post("/products")
      .set("Authorization", bearer(token))
      .send({
        sku: `SNAP-${randomUUID().slice(0, 8)}`,
        name: "Jabón de tocador",
        baseUnit: "unit",
        price: 25,
        ...overrides,
      });
    expect(res.status).toBe(201);
    return res.body as { id: string; sku: string };
  };

  const rowOf = (payload: PriceSnapshotResponse, id: string): PriceSnapshotProduct => {
    const found = payload.products.find((p) => p.id === id);
    if (found === undefined) throw new Error(`la copia no trae el producto ${id}`);
    return found;
  };

  const onlyPresentation = (product: PriceSnapshotProduct): PriceSnapshotPresentation => {
    expect(product.presentations).toHaveLength(1);
    return product.presentations[0] as PriceSnapshotPresentation;
  };

  /**
   * Manda todo el catálogo del negocio una hora al pasado: sin esto, lo recién
   * creado por la prueba siempre contaría como «cambió desde `since`».
   */
  const ageCatalog = async (tenantId: string) => {
    const updatedAt = new Date(Date.now() - 60 * 60_000);
    await prisma.tenant.update({ where: { id: tenantId }, data: { updatedAt } });
    await prisma.withTenantContext(tenantId, async (tx) => {
      await tx.product.updateMany({ where: { tenantId }, data: { updatedAt } });
      await tx.productPresentation.updateMany({ where: { tenantId }, data: { updatedAt } });
      await tx.productModel.updateMany({ where: { tenantId }, data: { updatedAt } });
      await tx.taxGroup.updateMany({ where: { tenantId }, data: { updatedAt } });
    });
  };

  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

  const setDefaultTax = (tenantId: string, rates: { code: string; rate: string }[]) =>
    prisma.withTenantContext(tenantId, async (tx) => {
      await tx.taxGroup.updateMany({ where: { tenantId }, data: { isDefault: false } });
      return tx.taxGroup.create({
        data: {
          tenantId,
          code: `G_${rates.map((r) => r.code).join("_")}`,
          name: rates.map((r) => `${r.code} ${r.rate}%`).join(" + "),
          isDefault: true,
          rates: {
            create: rates.map((r, sortOrder) => ({
              tenantId,
              code: r.code,
              name: r.code,
              rate: r.rate,
              sortOrder,
            })),
          },
        },
      });
    });

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await startTestApp(app);
    prisma = app.get(PrismaService);

    mx = await registerTenant(app, "snapshot-mx");
    await setTenantMarket(prisma, mx.tenantId, "MX");
    mainWarehouseId = await almacenInicial(prisma, mx.tenantId);
    sellerToken = await usuarioConRol(app, mx, "seller", "snapshot-cajero");
  });

  afterAll(async () => {
    await app.close();
  });

  describe("qué lleva", () => {
    it("los campos son EXACTAMENTE los de la lista, sin costo ni existencias", async () => {
      const product = await createProduct(mx.token, { cost: 11.37, barcode: "7501055300075" });
      await cargarStock(app, mx.token, mainWarehouseId, product.id, 7331);

      const response = await requestSnapshot(sellerToken).expect(200);
      const payload = response.body as PriceSnapshotResponse;
      const row = rowOf(payload, product.id);

      expect(Object.keys(payload).sort()).toEqual([
        "currency",
        "full",
        "generatedAt",
        "products",
        "removedProductIds",
        "taxMode",
      ]);
      expect(Object.keys(row).sort()).toEqual([
        "baseUnit",
        "id",
        "location",
        "model",
        "name",
        "presentations",
        "sku",
        "variantValues",
      ]);
      expect(Object.keys(onlyPresentation(row)).sort()).toEqual([
        "barcode",
        "code",
        "factor",
        "id",
        "name",
        "price",
      ]);
      // Ni con otro nombre: los dos números no aparecen en ninguna parte.
      expect(response.text).not.toContain("11.37");
      expect(response.text).not.toContain("7331");
      expect(payload).toMatchObject({ full: true, taxMode: "included", currency: "MXN" });
      expect(onlyPresentation(row).barcode).toBe("7501055300075");
    });

    it("la respuesta no se queda en la caché del navegador", async () => {
      const response = await requestSnapshot(sellerToken).expect(200);
      expect(response.headers["cache-control"]).toBe("no-store");
    });

    it("la ubicación solo viaja con «Ubicaciones» encendido", async () => {
      const product = await createProduct(mx.token, { location: "Pasillo 3" });

      await prisma.tenant.update({ where: { id: mx.tenantId }, data: { usesLocations: false } });
      expect(rowOf(await fetchSnapshot(sellerToken), product.id).location).toBeNull();

      await prisma.tenant.update({ where: { id: mx.tenantId }, data: { usesLocations: true } });
      expect(rowOf(await fetchSnapshot(sellerToken), product.id).location).toBe("Pasillo 3");
    });

    it("solo trae las presentaciones que se venden; la que no tiene precio va en null", async () => {
      const product = await createProduct(mx.token, { price: 25 });
      const createPresentation = (overrides: Record<string, unknown>) =>
        prisma.withTenantContext(mx.tenantId, (tx) =>
          tx.productPresentation.create({
            data: {
              tenantId: mx.tenantId,
              productId: product.id,
              name: "x",
              factor: 12,
              allowFractionalInput: false,
              ...overrides,
            },
          }),
        );
      await createPresentation({ name: "Caja sin precio", factor: 12, price: null });
      await createPresentation({ name: "Regalo", factor: 13, price: 0 });
      await createPresentation({ name: "Solo compra", factor: 24, price: 1, isSellable: false });
      await createPresentation({ name: "Desactivada", factor: 48, price: 1, isActive: false });

      const row = rowOf(await fetchSnapshot(sellerToken), product.id);

      expect(row.presentations.map((p) => [p.name, p.price])).toEqual([
        [expect.any(String), "25"],
        ["Caja sin precio", null],
        // Un cero escrito sí es precio (F10-NOPRICE).
        ["Regalo", "0"],
      ]);
    });

    it("un producto que no se vende sale con su ubicación y sin presentaciones", async () => {
      const product = await createProduct(mx.token, { price: undefined, location: "Bodega" });
      const row = rowOf(await fetchSnapshot(sellerToken), product.id);
      expect(row.presentations).toEqual([]);
      expect(row.location).toBe("Bodega");
    });
  });

  describe("quién la pide", () => {
    it("otro negocio no ve nada de este", async () => {
      const mine = await createProduct(mx.token);
      const otherTenant = await registerTenant(app, "snapshot-otro");

      const payload = await fetchSnapshot(otherTenant.token);

      expect(payload.products).toEqual([]);
      expect(payload.removedProductIds).toEqual([]);
      expect(JSON.stringify(payload)).not.toContain(mine.id);
    });

    it("sin «Vender en caja» responde 403, y sin sesión 401", async () => {
      const viewerToken = await usuarioConRol(app, mx, "viewer", "snapshot-consulta");
      await requestSnapshot(viewerToken).expect(403);
      await http().get("/pos/price-snapshot").expect(401);
    });

    it("un `since` que no es una fecha responde 400", async () => {
      await requestSnapshot(sellerToken, { since: "ayer" }).expect(400);
    });
  });

  describe("solo lo que cambió (`since`)", () => {
    it("trae el precio cambiado y el producto desactivado, y nada más", async () => {
      const repriced = await createProduct(mx.token, { price: 10 });
      const deactivated = await createProduct(mx.token);
      const unchanged = await createProduct(mx.token);
      await ageCatalog(mx.tenantId);

      // El precio vive en la presentación: cambiarlo no toca `products.updated_at`.
      await prisma.withTenantContext(mx.tenantId, (tx) =>
        tx.productPresentation.updateMany({
          where: { productId: repriced.id },
          data: { price: 12 },
        }),
      );
      await http()
        .patch(`/products/${deactivated.id}`)
        .set("Authorization", bearer(mx.token))
        .send({ isActive: false })
        .expect(200);

      const payload = await fetchSnapshot(sellerToken, { since: minutesAgo(15) });

      expect(payload.full).toBe(false);
      expect(payload.products.map((p) => p.id)).toEqual([repriced.id]);
      expect(onlyPresentation(rowOf(payload, repriced.id)).price).toBe("12");
      expect(payload.removedProductIds).toEqual([deactivated.id]);
      expect(JSON.stringify(payload)).not.toContain(unchanged.id);
      // La completa tampoco trae el desactivado.
      expect((await fetchSnapshot(sellerToken)).products.map((p) => p.id)).not.toContain(
        deactivated.id,
      );
    });

    it("renombrar un modelo trae sus variantes, con sus valores", async () => {
      const { variant } = await prisma.withTenantContext(mx.tenantId, async (tx) => {
        const createdModel = await tx.productModel.create({
          data: {
            tenantId: mx.tenantId,
            code: `M${randomUUID().slice(0, 6)}`,
            name: "Tenis Runner",
            axis1Name: "Talla",
            axis2Name: "Color",
          },
        });
        const created = await tx.product.create({
          data: {
            tenantId: mx.tenantId,
            sku: `V-${randomUUID().slice(0, 8)}`,
            name: "Tenis Runner · 26 · Negro",
            modelId: createdModel.id,
            variantValue1: "26",
            variantValue2: "Negro",
          },
        });
        return { variant: created };
      });
      await ageCatalog(mx.tenantId);
      await prisma.withTenantContext(mx.tenantId, (tx) =>
        tx.productModel.update({
          where: { id: variant.modelId as string },
          data: { name: "Tenis Correr" },
        }),
      );

      const payload = await fetchSnapshot(sellerToken, { since: minutesAgo(15) });

      expect(payload.products.map((p) => p.id)).toEqual([variant.id]);
      expect(rowOf(payload, variant.id)).toMatchObject({
        model: { name: "Tenis Correr" },
        variantValues: ["26", "Negro"],
      });
    });

    it("lo que se guardó justo antes de `since` también viaja", async () => {
      // Una transacción pone la hora al escribir y se ve al terminar: la copia
      // que se armó en medio no la vio, y su `generatedAt` ya la dejó atrás.
      const product = await createProduct(mx.token);
      await ageCatalog(mx.tenantId);
      await prisma.withTenantContext(mx.tenantId, (tx) =>
        tx.product.update({
          where: { id: product.id },
          data: { updatedAt: new Date(Date.now() - 20_000) },
        }),
      );

      const payload = await fetchSnapshot(sellerToken, { since: new Date().toISOString() });

      expect(payload.products.map((p) => p.id)).toEqual([product.id]);
    });

    it("sin cambios no trae nada; si cambian los impuestos o la configuración, trae todo", async () => {
      const product = await createProduct(mx.token, { price: 100 });
      await ageCatalog(mx.tenantId);
      expect(await fetchSnapshot(sellerToken, { since: minutesAgo(15) })).toMatchObject({
        full: false,
        products: [],
        removedProductIds: [],
      });

      // Ningún producto cambió, pero su precio final sí.
      const group = await setDefaultTax(mx.tenantId, [{ code: "VAT", rate: "16" }]);
      const withTax = await fetchSnapshot(sellerToken, { since: minutesAgo(15) });
      expect(withTax.full).toBe(true);
      expect(withTax.products.map((p) => p.id)).toContain(product.id);
      expect(group.id).toEqual(expect.any(String));

      await ageCatalog(mx.tenantId);
      await prisma.tenant.update({ where: { id: mx.tenantId }, data: { usesLocations: true } });
      expect((await fetchSnapshot(sellerToken, { since: minutesAgo(15) })).full).toBe(true);
    });
  });

  describe("el precio es el que paga el cliente", () => {
    /** Vende UNA y compara el total cobrado con el precio de la copia. */
    const chargedTotal = async (store: TenantFixture, productId: string) => {
      const sale = await http()
        .post("/pos/sales")
        .set("Authorization", bearer(store.token))
        .send({ paymentMethod: "cash", lines: [{ productId, quantity: 1 }] })
        .expect(201);
      return (sale.body as { total: string }).total;
    };

    const openStore = async (
      market: "MX" | "CA",
      taxMode: "included" | "excluded",
      rates: { code: string; rate: string }[],
    ) => {
      const fixture = await registerTenant(app, `snapshot-${taxMode}`);
      await setTenantMarket(prisma, fixture.tenantId, market);
      await prisma.tenant.update({ where: { id: fixture.tenantId }, data: { taxMode } });
      await setDefaultTax(fixture.tenantId, rates);
      const warehouseId = await almacenInicial(prisma, fixture.tenantId);
      await http()
        .post("/pos/session")
        .set("Authorization", bearer(fixture.token))
        .send({})
        .expect(201);
      return { fixture, warehouseId };
    };

    it("con el impuesto incluido, el precio del catálogo es el que se cobra", async () => {
      const { fixture, warehouseId } = await openStore("MX", "included", [
        { code: "VAT", rate: "16" },
      ]);
      const product = await createProduct(fixture.token, { price: 116.55 });
      await cargarStock(app, fixture.token, warehouseId, product.id, 5);

      const payload = await fetchSnapshot(fixture.token);
      const finalPrice = onlyPresentation(rowOf(payload, product.id)).price;

      expect(payload.taxMode).toBe("included");
      expect(finalPrice).toBe("116.55");
      expect(await chargedTotal(fixture, product.id)).toBe(finalPrice);
    });

    it("sin el impuesto incluido, el precio trae sumado cada impuesto como en la venta", async () => {
      const { fixture, warehouseId } = await openStore("CA", "excluded", [
        { code: "GST", rate: "5" },
        { code: "QST", rate: "9.975" },
      ]);
      const taxed = await createProduct(fixture.token, { price: 19.99 });
      const exempt = await createProduct(fixture.token, { price: 19.99 });
      await prisma.withTenantContext(fixture.tenantId, async (tx) => {
        const group = await tx.taxGroup.create({
          data: { tenantId: fixture.tenantId, code: "EXEMPT", name: "Exempt" },
        });
        await tx.product.update({ where: { id: exempt.id }, data: { taxGroupId: group.id } });
      });
      await cargarStock(app, fixture.token, warehouseId, taxed.id, 5);
      await cargarStock(app, fixture.token, warehouseId, exempt.id, 5);

      const payload = await fetchSnapshot(fixture.token);
      const finalPrice = onlyPresentation(rowOf(payload, taxed.id)).price;

      expect(payload).toMatchObject({ taxMode: "excluded", currency: "CAD" });
      // 19.99 + 1.00 (GST) + 1.99 (QST).
      expect(finalPrice).toBe("22.98");
      expect(await chargedTotal(fixture, taxed.id)).toBe(finalPrice);
      expect(onlyPresentation(rowOf(payload, exempt.id)).price).toBe("19.99");
      expect(await chargedTotal(fixture, exempt.id)).toBe("19.99");
    });
  });

  it("un catálogo más grande que la tanda llega entero y sin repetidos", async () => {
    const store = await registerTenant(app, "snapshot-tandas");
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) ids.push((await createProduct(store.token)).id);

    const payload = await app
      .get(PriceSnapshotService)
      .snapshot(store.tenantId, undefined, { batchSize: 2 });

    expect(payload.products.map((p) => p.id).sort()).toEqual([...ids].sort());
  });
});
