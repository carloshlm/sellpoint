import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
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
  registerTenant,
  type TenantFixture,
} from "./support/billing-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * S7.3 a S7.5 — desactivar un producto lo saca de donde se TRABAJA y no de la
 * historia (Carlos, 2026-12-24): «que pueda desactivar productos del catálogo
 * para que no le salga en agotados o inventario, o catálogo de productos, sólo
 * se puede desactivar si tiene existencias cero».
 */
describe("Productos desactivados (S7)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let tokenService: TokenService;
  let tenant: TenantFixture;
  let warehouseId: string;

  const http = (method: "get" | "post" | "patch", url: string, token = tenant.token) =>
    request(app.getHttpServer())[method](url).set("Authorization", bearer(token));
  const tokenWith = (permissions: string[], locale: "es" | "en" = "es") =>
    tokenService.signAccessToken({
      sub: tenant.userId,
      tenantId: tenant.tenantId,
      permissions,
      locale,
    });
  const createProduct = async (name: string, extra: object = {}, token = tenant.token) => {
    const sku =
      `${name.toUpperCase().replace(/\W/g, "")}-${randomUUID().slice(0, 6)}`.toUpperCase();
    const { body } = await http("post", "/products", token)
      .send({ sku, name, baseUnit: "unit", price: 10, ...extra })
      .expect(201);
    return { id: (body as { id: string }).id, sku, name };
  };
  const readIsActive = async (id: string, tenantId = tenant.tenantId) =>
    (
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.product.findUniqueOrThrow({ where: { id }, select: { isActive: true } }),
      )
    ).isActive;
  const listProducts = async (query: string) =>
    (await http("get", `/products?${query}`).expect(200)).body as {
      total: number;
      items: { id: string; sku: string; isActive: boolean }[];
    };
  /** Vende una pieza de verdad y devuelve el id de la venta. */
  const sellOne = async (productId: string) =>
    (
      (
        await http("post", "/pos/sales")
          .send({ paymentMethod: "cash", lines: [{ productId, quantity: 1 }] })
          .expect(201)
      ).body as { id: string }
    ).id;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);
    tokenService = app.get(TokenService);

    tenant = await registerTenant(app, "desactivados");
    warehouseId = await almacenInicial(prisma, tenant.tenantId);
    await http("post", "/pos/session").send({ warehouseId }).expect(201);
  });

  afterAll(async () => {
    await app.close();
  });

  describe("GET /products", () => {
    const prefix = `LISTA${randomUUID().slice(0, 6).toUpperCase()}`;
    const ids: Record<string, string> = {};
    let modelId: string;

    beforeAll(async () => {
      await prisma.withTenantContext(tenant.tenantId, async (tx) => {
        const { tenantId } = tenant;
        const model = await tx.productModel.create({
          data: { tenantId, code: prefix, name: "Playera", axis1Name: "Talla" },
        });
        modelId = model.id;
        const addProduct = async (key: string, attributes: object) => {
          const p = await tx.product.create({
            data: { tenantId, sku: `${prefix}-${key}`, name: `${prefix} ${key}`, ...attributes },
          });
          ids[key] = p.id;
        };
        await addProduct("A", {});
        await addProduct("B", { isActive: false });
        await addProduct("CHICA", { modelId, variantValue1: "Chica" });
        await addProduct("GRANDE", { modelId, variantValue1: "Grande", isActive: false });
        await addProduct("COMBO", { isComposite: true });
        await addProduct("COMBOVIEJO", { isComposite: true, isActive: false });
      });
    });

    const listKeys = async (query: string) => {
      const { items, total } = await listProducts(`query=${prefix}&${query}`);
      expect(total).toBe(items.length);
      return items.map((i) => i.sku.slice(prefix.length + 1)).sort();
    };

    /**
     * De este listado salen el catálogo y los buscadores de compras, pedidos,
     * entradas, salidas, traspasos y componentes: ninguno manda `status`.
     */
    it("sin decir nada trae solo los activos: también variantes y compuestos", async () => {
      expect(await listKeys("")).toEqual(["A", "CHICA", "COMBO"]);
      expect(await listKeys("composite=true")).toEqual(["COMBO"]);
      expect(await listKeys(`modelId=${modelId}`)).toEqual(["CHICA"]);
    });

    it("`status=inactive` trae solo los desactivados, y se suma a los demás filtros", async () => {
      expect(await listKeys("status=inactive")).toEqual(["B", "COMBOVIEJO", "GRANDE"]);
      expect(await listKeys("status=inactive&composite=true")).toEqual(["COMBOVIEJO"]);
      expect(await listKeys(`status=inactive&modelId=${modelId}`)).toEqual(["GRANDE"]);
    });

    it("`status=all` trae los dos, y otro valor es 400", async () => {
      expect(await listKeys("status=all")).toHaveLength(6);
      await http("get", "/products?status=archived").expect(400);
    });

    it("el código exacto de un desactivado no lo encuentra", async () => {
      expect(await listProducts(`query=${prefix}-B`)).toMatchObject({ total: 0, items: [] });
    });
  });

  it("sale del catálogo y su Excel, de los agotados, de las existencias, del conteo y de la caja, y vuelve al reactivarlo", async () => {
    // La caja solo enseña lo que no tiene existencias si se vende sin ellas.
    await prisma.tenant.update({
      where: { id: tenant.tenantId },
      data: { sellWithoutStock: true },
    });
    const p = await createProduct("Descontinuado", { stockMin: 5 });
    const neighbor = await createProduct("Vigente", { stockMin: 5 });
    await prisma.withTenantContext(tenant.tenantId, (tx) =>
      tx.stockByWarehouse.createMany({
        data: [p, neighbor].map(({ id }) => ({
          tenantId: tenant.tenantId,
          productId: id,
          warehouseId,
          quantity: 0,
        })),
      }),
    );
    const placesShowing = async (sku: string) => {
      const places: Record<string, string> = {
        catalog: `/products?query=${sku}`,
        "out of stock": `/reports/out-of-stock?search=${sku}`,
        stock: `/reports/stock?search=${sku}`,
        "stock below minimum": `/reports/stock?search=${sku}&belowMin=true`,
        "stock export": `/reports/stock/export?search=${sku}&format=csv`,
        "count sheet": `/inventory/documents/template?type=physical_count&warehouseId=${warehouseId}&format=csv`,
        pos: `/pos/lookup?q=${sku}&warehouseId=${warehouseId}`,
        "catalog export": "/reports/products/export?format=csv",
        "import template": "/products/import/template?format=csv",
      };
      const found: string[] = [];
      for (const [place, url] of Object.entries(places)) {
        const response = await http("get", url).expect(200);
        if ((response.text ?? "").includes(sku)) {
          found.push(place);
        }
      }
      return found;
    };
    const everywhere = [
      "catalog",
      "out of stock",
      "stock",
      "stock below minimum",
      "stock export",
      "count sheet",
      "pos",
      "catalog export",
      "import template",
    ];

    expect(await placesShowing(p.sku)).toEqual(everywhere);
    await http("patch", `/products/${p.id}`).send({ isActive: false }).expect(200);
    expect(await placesShowing(p.sku)).toEqual([]);
    // El de junto sigue en todos lados: el filtro no se lleva de más.
    expect(await placesShowing(neighbor.sku)).toEqual(everywhere);
    await http("patch", `/products/${p.id}`).send({ isActive: true }).expect(200);
    expect(await placesShowing(p.sku)).toEqual(everywhere);
  });

  /**
   * Se oculta porque está en cero. Si la mercancía vuelve —se cancela la venta,
   * se anula una salida, se recibe un traspaso—, esconderlo sería perderla de
   * vista: el reporte de existencias lo trae otra vez, dicho como desactivado.
   */
  describe("si la mercancía vuelve después de desactivarlo", () => {
    interface StockPage {
      total: number;
      rows: { warehouseId: string; quantity: string; isActive: boolean; lotCode?: string }[];
    }
    const readStock = async (query: string) =>
      (await http("get", `/reports/stock?${query}`).expect(200)).body as StockPage;

    it("cancelar su venta lo regresa a las existencias y a su Excel, y no a «Solo bajo mínimo»", async () => {
      const p = await createProduct("Regresado", { stockMin: 5 });
      await cargarStock(app, tenant.token, warehouseId, p.id, 1);
      // En cero en otra sucursal: ahí no hay nada que enseñar.
      const { id: otherWarehouseId } = await prisma.withTenantContext(tenant.tenantId, (tx) =>
        tx.warehouse.create({
          data: { tenantId: tenant.tenantId, code: `WH-${p.sku}`, name: "Norte" },
        }),
      );
      await prisma.withTenantContext(tenant.tenantId, (tx) =>
        tx.stockByWarehouse.create({
          data: {
            tenantId: tenant.tenantId,
            productId: p.id,
            warehouseId: otherWarehouseId,
            quantity: 0,
          },
        }),
      );
      const saleId = await sellOne(p.id);
      await http("patch", `/products/${p.id}`).send({ isActive: false }).expect(200);
      expect(await readStock(`search=${p.sku}`)).toMatchObject({ total: 0, rows: [] });

      await http("post", `/pos/sales/${saleId}/cancel`).send({ reason: "e2e" }).expect(200);

      const page = await readStock(`search=${p.sku}`);
      expect(page.total).toBe(1);
      expect(page.rows).toEqual([
        expect.objectContaining({ warehouseId, quantity: "1", isActive: false }),
      ]);
      const file = await http("get", `/reports/stock/export?search=${p.sku}&format=csv`).expect(
        200,
      );
      expect(file.text.split(p.sku)).toHaveLength(2);
      expect(await readStock(`search=${p.sku}&warehouseId=${otherWarehouseId}`)).toMatchObject({
        total: 0,
      });
      // Bajo mínimo es una alarma de compra, y un producto retirado no se compra.
      expect(await readStock(`search=${p.sku}&belowMin=true`)).toMatchObject({ total: 0 });
      // En el catálogo sigue retirado: reactivarlo es decisión de la persona.
      expect(await listProducts(`query=${p.sku}`)).toMatchObject({ total: 0 });
    });

    it("el detalle por lote lo trae mientras tenga existencias en un lote", async () => {
      const p = await createProduct("Con lote", { tracksLots: true });
      const lotId = await prisma.withTenantContext(tenant.tenantId, async (tx) => {
        const { tenantId } = tenant;
        const lot = await tx.productLot.create({
          data: { tenantId, productId: p.id, lotCode: `L-${p.sku}` },
        });
        await tx.stockLot.create({
          data: { tenantId, lotId: lot.id, warehouseId, location: "", quantity: 0 },
        });
        await tx.stockByWarehouse.create({
          data: { tenantId, productId: p.id, warehouseId, quantity: 0 },
        });
        return lot.id;
      });
      await http("patch", `/products/${p.id}`).send({ isActive: false }).expect(200);
      const query = `detail=lots&search=${p.sku}`;
      expect(await readStock(query)).toMatchObject({ total: 0, rows: [] });

      await prisma.withTenantContext(tenant.tenantId, async (tx) => {
        await tx.stockLot.updateMany({ where: { lotId }, data: { quantity: 4 } });
        await tx.stockByWarehouse.updateMany({ where: { productId: p.id }, data: { quantity: 4 } });
      });

      const page = await readStock(query);
      expect(page.total).toBe(1);
      expect(page.rows).toEqual([
        expect.objectContaining({ lotCode: `L-${p.sku}`, quantity: "4", isActive: false }),
      ]);
    });

    it("un producto activo se dice activo, en los dos modos", async () => {
      const p = await createProduct("Vigente con lote", { tracksLots: true });
      await prisma.withTenantContext(tenant.tenantId, (tx) =>
        tx.stockByWarehouse.create({
          data: { tenantId: tenant.tenantId, productId: p.id, warehouseId, quantity: 2 },
        }),
      );

      expect((await readStock(`search=${p.sku}`)).rows).toMatchObject([{ isActive: true }]);
      expect((await readStock(`detail=lots&search=${p.sku}`)).rows).toMatchObject([
        { isActive: true },
      ]);
    });
  });

  /**
   * La plantilla ya no los trae, pero un archivo de antes sí. Lo que pasa al
   * subirlo no cambió: la llave es el código, activo o no.
   */
  describe("importar un archivo que nombra a un desactivado", () => {
    const importCsv = async (content: string, dryRun: boolean) =>
      (await http("post", "/products/import").send({ content, dryRun }).expect(200)).body as {
        created: number;
        updated: number;
        imported: number;
        errors: { field?: string; code?: string }[];
      };

    it("con su código interno actualiza sus datos y lo deja desactivado", async () => {
      const p = await createProduct("Importado");
      await http("patch", `/products/${p.id}`).send({ isActive: false }).expect(200);
      const content = `sku,nombre,precio\n${p.sku},Importado otra vez,25`;

      expect(await importCsv(content, true)).toMatchObject({ created: 0, updated: 1, errors: [] });
      expect(await importCsv(content, false)).toMatchObject({ updated: 1, imported: 1 });

      const { body } = await http("get", `/products/${p.id}`).expect(200);
      expect(body).toMatchObject({ name: "Importado otra vez", isActive: false });
      const { items } = await listProducts(`status=inactive&query=${p.sku}`);
      expect(items).toMatchObject([{ id: p.id, price: "25" }]);
    });

    it("con su código de barras en otro producto, la fila se rechaza", async () => {
      const barcode = "7501001234560";
      const p = await createProduct("Con barras", { barcode });
      await http("patch", `/products/${p.id}`).send({ isActive: false }).expect(200);
      const sku = `NUEVO-${randomUUID().slice(0, 6)}`.toUpperCase();

      const report = await importCsv(`sku,nombre,codigo_de_barras\n${sku},Nuevo,${barcode}`, true);

      expect(report).toMatchObject({
        created: 0,
        updated: 0,
        errors: [{ field: "codigo_de_barras", code: "products.barcode_taken" }],
      });
    });
  });

  it("la historia no se toca: su ficha, su kardex y lo que ya se vendió siguen ahí", async () => {
    const p = await createProduct("Con historia");
    await cargarStock(app, tenant.token, warehouseId, p.id, 1);
    await sellOne(p.id);
    await http("patch", `/products/${p.id}`).send({ isActive: false }).expect(200);

    const detail = await http("get", `/products/${p.id}`).expect(200);
    expect(detail.body).toMatchObject({ sku: p.sku, isActive: false });
    const kardex = await http("get", `/products/${p.id}/kardex`).expect(200);
    expect(kardex.text).toContain("sale");
    const topSold = await http("get", "/reports/items?view=top-sold&pageSize=100").expect(200);
    expect((topSold.body as { rows: { itemId: string }[] }).rows.map((r) => r.itemId)).toContain(
      p.id,
    );
  });

  const readAudit = (ids: string[]) =>
    prisma.withTenantContext(tenant.tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { action: "products.update", resourceId: { in: ids } },
        select: { resourceId: true, userId: true, before: true, after: true },
        orderBy: { createdAt: "asc" },
      }),
    );

  it("el rastro dice si se desactivó o se reactivó, y solo cuando eso cambió", async () => {
    const p = await createProduct("Auditado");
    for (const change of [
      { isActive: false },
      { isActive: true },
      // Reenviar el mismo estado, o corregir otra cosa, no es un cambio de estado.
      { isActive: true },
      { name: "Auditado 2" },
    ]) {
      await http("patch", `/products/${p.id}`).send(change).expect(200);
    }

    expect((await readAudit([p.id])).map(({ before, after }) => ({ before, after }))).toEqual([
      {
        before: { sku: p.sku, name: p.name, isActive: true },
        after: { sku: p.sku, name: p.name, isActive: false },
      },
      {
        before: { sku: p.sku, name: p.name, isActive: false },
        after: { sku: p.sku, name: p.name, isActive: true },
      },
      { before: { sku: p.sku, name: p.name }, after: { sku: p.sku, name: p.name } },
      { before: { sku: p.sku, name: p.name }, after: { sku: p.sku, name: "Auditado 2" } },
    ]);
  });

  describe("POST /products/deactivate", () => {
    const deactivate = (ids: unknown, token = tenant.token) =>
      http("post", "/products/deactivate", token).send({ ids });
    interface Result {
      deactivated: { id: string; sku: string; name: string }[];
      rejected: {
        id: string;
        sku: string | null;
        name: string | null;
        code: string;
        message: string;
        warehouses?: { name: string; quantity: string }[];
      }[];
    }

    it("desactiva los que puede y dice por nombre cuáles no y por qué", async () => {
      const [a, withStock, b] = [
        await createProduct("Uno"),
        await createProduct("Con existencias"),
        await createProduct("Dos"),
      ];
      await cargarStock(app, tenant.token, warehouseId, withStock.id, 3);

      const { body } = await deactivate([a.id, withStock.id, b.id]).expect(200);

      const result = body as Result;
      expect(result.deactivated).toEqual([a, b]);
      expect(result.rejected).toHaveLength(1);
      expect(result.rejected[0]).toMatchObject({
        ...withStock,
        code: "products.stock_in_warehouses",
        warehouses: [{ name: expect.any(String), quantity: "3" }],
      });
      expect(result.rejected[0]?.message).toContain("1 sucursal");
      expect([
        await readIsActive(a.id),
        await readIsActive(withStock.id),
        await readIsActive(b.id),
      ]).toEqual([false, true, false]);
    });

    it("deja el mismo rastro que desactivarlos de uno en uno", async () => {
      const products = [await createProduct("Rastro uno"), await createProduct("Rastro dos")];
      await deactivate(products.map((p) => p.id)).expect(200);

      const entries = await readAudit(products.map((p) => p.id));
      expect(entries).toEqual(
        products.map((p) => ({
          resourceId: p.id,
          userId: tenant.userId,
          before: { sku: p.sku, name: p.name, isActive: true },
          after: { sku: p.sku, name: p.name, isActive: false },
        })),
      );
    });

    it("el producto de otro negocio no existe para este, y no se toca", async () => {
      const other = await registerTenant(app, "desactivados-otro");
      const foreign = await createProduct("Ajeno", {}, other.token);
      const own = await createProduct("Propio");

      const { body } = await deactivate([foreign.id, own.id]).expect(200);

      expect((body as Result).deactivated).toEqual([own]);
      expect((body as Result).rejected).toEqual([
        {
          id: foreign.id,
          sku: null,
          name: null,
          code: "products.not_found",
          message: expect.any(String),
        },
      ]);
      expect(await readIsActive(foreign.id, other.tenantId)).toBe(true);
    });

    it("el motivo sale en el idioma de quien lo pide", async () => {
      const p = await createProduct("In stock");
      await cargarStock(app, tenant.token, warehouseId, p.id, 2);

      const { body } = await deactivate([p.id], tokenWith(["products:manage"], "en")).expect(200);

      expect((body as Result).rejected[0]?.message).toContain("Cannot deactivate");
    });

    it("un id repetido se atiende una vez; sin ids, con más de 100 o con basura es 400", async () => {
      const p = await createProduct("Repetido");

      const { body } = await deactivate([p.id, p.id]).expect(200);

      expect((body as Result).deactivated).toHaveLength(1);
      await deactivate([]).expect(400);
      await deactivate(["no-es-un-id"]).expect(400);
      await deactivate(Array.from({ length: 101 }, () => randomUUID())).expect(400);
    });

    it("pide `products:manage`, como editar un producto", async () => {
      const p = await createProduct("Sin permiso");

      await deactivate([p.id], tokenWith(["products:read", "reports:read"])).expect(403);
      expect(await readIsActive(p.id)).toBe(true);
    });
  });
});
