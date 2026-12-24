import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import ExcelJS from "exceljs";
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
  registerTenant,
  type TenantFixture,
} from "./support/billing-scenario";
import { startTestApp } from "./support/start-test-app";

interface Row {
  productId: string;
  sku: string;
  name: string;
  baseUnit: string;
  lastSaleOn: string | null;
  soldLast30Days: string;
  stockMin: string;
}

interface Page {
  rows: Row[];
  total: number;
  page: number;
  pageSize: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * S7.1 y S7.2 — «Agotados» (Carlos, 2026-12-24): «Crea un Reporte de Agotados
 * y que pueda desactivar productos del catálogo para que no le salga en
 * agotados o inventario, o catálogo de productos».
 *
 * No es el filtro «Agotados» de «Stock por sucursal»: aquel pide un mínimo
 * mayor que cero y una fila de existencias. Aquí sale todo lo que no tiene
 * existencias, también lo que nunca se surtió, porque es lo que se retira.
 */
describe("GET /reports/out-of-stock (S7)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let tokenService: TokenService;
  let tenant: TenantFixture;
  let centralId: string;
  let northId: string;
  let timezone: string;
  const ids: Record<string, string> = {};
  const skus: Record<string, string> = {};

  const get = (url: string, token = tenant.token) =>
    request(app.getHttpServer()).get(url).set("Authorization", bearer(token));
  const fetchPage = async (query = "", token = tenant.token): Promise<Page> =>
    (await get(`/reports/out-of-stock?${query}`, token).expect(200)).body as Page;
  const names = (p: Page) => p.rows.map((row) => row.name);
  const findRow = (p: Page, name: string) => p.rows.find((row) => row.name === name);
  const tokenWith = (permissions: string[], locale: "es" | "en" = "es") =>
    tokenService.signAccessToken({
      sub: tenant.userId,
      tenantId: tenant.tenantId,
      permissions,
      locale,
    });
  const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);
  /** El día del NEGOCIO, no el de UTC: es el que la persona recuerda. */
  const localDay = (date: Date) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: timezone, dateStyle: "short" }).format(date);

  async function withScope<T>(warehouseIds: string[], run: () => Promise<T>): Promise<T> {
    const { tenantId, userId } = tenant;
    await prisma.withTenantContext(tenantId, (tx) =>
      tx.userWarehouseScope.createMany({
        data: warehouseIds.map((warehouseId) => ({ tenantId, userId, warehouseId })),
      }),
    );
    try {
      return await run();
    } finally {
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.userWarehouseScope.deleteMany({ where: { userId } }),
      );
    }
  }

  async function readSheet(url: string, token = tenant.token) {
    const response = await get(url, token)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on("data", (c: Buffer) => chunks.push(c));
        r.on("end", () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    const workbook = new ExcelJS.Workbook();
    type XlsxInput = Parameters<typeof workbook.xlsx.load>[0];
    await workbook.xlsx.load(response.body as unknown as XlsxInput);
    const sheet = workbook.worksheets[0];
    if (sheet === undefined) {
      throw new Error("sin hoja");
    }
    const rows: unknown[][] = [];
    sheet.eachRow({ includeEmpty: true }, (row) => {
      // Una celda vacía es un hueco del arreglo: se lee como «».
      rows.push(Array.from((row.values as unknown[]).slice(1), (cell) => cell ?? ""));
    });
    return { sheetName: sheet.name, rows, disposition: response.headers["content-disposition"] };
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);
    tokenService = app.get(TokenService);

    tenant = await registerTenant(app, "agotados");
    centralId = await almacenInicial(prisma, tenant.tenantId);
    await request(app.getHttpServer())
      .post("/pos/session")
      .set("Authorization", bearer(tenant.token))
      .send({ warehouseId: centralId })
      .expect(201);

    await prisma.withTenantContext(tenant.tenantId, async (tx) => {
      const { tenantId, userId } = tenant;
      timezone = (await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } })).timezone;
      const session = await tx.cashboxSession.findFirstOrThrow({ where: { tenantId } });
      northId = (
        await tx.warehouse.create({
          data: { tenantId, code: `WH-${randomUUID().slice(0, 8)}`, name: "Norte" },
        })
      ).id;
      const model = await tx.productModel.create({
        data: {
          tenantId,
          code: `GORRA-${randomUUID().slice(0, 6)}`,
          name: "Gorra",
          axis1Name: "Talla",
        },
      });

      const createProduct = async (
        name: string,
        attributes: {
          stockMin?: string;
          isActive?: boolean;
          isComposite?: boolean;
          baseUnit?: string;
          modelId?: string;
          variantValue1?: string;
        } = {},
        balances: [string, string][] = [],
      ) => {
        const sku = `${name.toUpperCase().replace(/\W/g, "")}-${randomUUID().slice(0, 6)}`;
        const p = await tx.product.create({ data: { tenantId, sku, name, ...attributes } });
        ids[name] = p.id;
        skus[name] = sku;
        for (const [warehouseId, quantity] of balances) {
          await tx.stockByWarehouse.create({
            data: { tenantId, productId: p.id, warehouseId, quantity },
          });
        }
      };
      const recordSale = async (
        name: string,
        quantity: string,
        createdAt: Date,
        extra: { warehouseId?: string; canceled?: boolean; parent?: string } = {},
      ) => {
        const warehouseId = extra.warehouseId ?? centralId;
        const sale = await tx.sale.create({
          data: {
            tenantId,
            folio: `V-${randomUUID().slice(0, 12)}`,
            warehouseId,
            cashboxSessionId: session.id,
            paymentMethod: "cash",
            ...(extra.canceled === true && {
              status: "canceled" as const,
              canceledBy: userId,
              canceledAt: createdAt,
              cancelReason: "e2e",
            }),
            subtotal: 0,
            discount: 0,
            total: 0,
            createdBy: userId,
            createdAt,
          },
        });
        await tx.stockMovement.create({
          data: {
            tenantId,
            productId: ids[name] as string,
            warehouseId,
            direction: "exit",
            reasonCode: "sale",
            saleId: sale.id,
            ...(extra.parent !== undefined && { parentProductId: ids[extra.parent] as string }),
            quantity,
            createdBy: userId,
            createdAt,
          },
        });
      };

      // Nunca se surtió: no tiene ni fila de existencias, ni mínimo, ni ventas.
      await createProduct("Aceite");
      // En cero en las dos sucursales, con mínimo y con ventas en las dos.
      await createProduct("Bujía", { stockMin: "10" }, [
        [centralId, "0"],
        [northId, "0"],
      ]);
      // Con «Vender sin existencias», un saldo negativo tampoco tiene nada.
      await createProduct("Clavo", {}, [[centralId, "-2"]]);
      // En cero en la Central y con existencia en el Norte.
      await createProduct("Disco", {}, [
        [centralId, "0"],
        [northId, "4"],
      ]);
      await createProduct("Estufa", { stockMin: "10" }, [[centralId, "3"]]);
      // Su única venta se canceló: no cuenta como vendido.
      await createProduct("Foco", {}, [[centralId, "0"]]);
      await createProduct("Gorra 26", { modelId: model.id, variantValue1: "26" });
      // Se vende por peso y como componente de un compuesto.
      await createProduct("Harina", { baseUnit: "kg" }, [[centralId, "0"]]);
      await createProduct("Inactivo", { isActive: false }, [[centralId, "0"]]);
      await createProduct("Juego armado", { isComposite: true });

      await recordSale("Bujía", "5", daysAgo(3));
      await recordSale("Bujía", "2", daysAgo(10), { warehouseId: northId });
      await recordSale("Bujía", "100", daysAgo(40));
      await recordSale("Clavo", "8", daysAgo(45));
      await recordSale("Foco", "3", daysAgo(2), { canceled: true });
      await recordSale("Harina", "1.25", daysAgo(1), { parent: "Juego armado" });
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it("trae lo activo y no compuesto sin existencias, por nombre, también lo que nunca se surtió", async () => {
    const p = await fetchPage();

    expect(names(p)).toEqual(["Aceite", "Bujía", "Clavo", "Foco", "Gorra 26", "Harina"]);
    expect(p).toMatchObject({ total: 6, page: 1, pageSize: 20 });
  });

  it("cada fila dice su última venta, lo vendido en 30 días y su mínimo", async () => {
    const p = await fetchPage();

    expect(findRow(p, "Bujía")).toEqual({
      productId: ids.Bujía,
      sku: skus.Bujía,
      name: "Bujía",
      baseUnit: "unit",
      lastSaleOn: localDay(daysAgo(3)),
      // 5 en la Central y 2 en el Norte; los 100 de hace 40 días ya no cuentan.
      soldLast30Days: "7",
      stockMin: "10",
    });
    // Vendió, pero hace más de 30 días: la fecha se dice igual.
    expect(findRow(p, "Clavo")).toMatchObject({
      lastSaleOn: localDay(daysAgo(45)),
      soldLast30Days: "0",
      stockMin: "0",
    });
    expect(findRow(p, "Aceite")).toMatchObject({ lastSaleOn: null, soldLast30Days: "0" });
  });

  it("una venta cancelada no cuenta, y lo que salió dentro de un compuesto sí", async () => {
    const p = await fetchPage();

    expect(findRow(p, "Foco")).toMatchObject({ lastSaleOn: null, soldLast30Days: "0" });
    expect(findRow(p, "Harina")).toMatchObject({
      baseUnit: "kg",
      lastSaleOn: localDay(daysAgo(1)),
      soldLast30Days: "1.25",
    });
  });

  it("con una sucursal, mira solo las existencias y las ventas de esa sucursal", async () => {
    const central = await fetchPage(`warehouseId=${centralId}`);
    const north = await fetchPage(`warehouseId=${northId}`);

    expect(names(central)).toContain("Disco");
    expect(names(north)).not.toContain("Disco");
    // La Estufa solo tiene existencia en la Central: en el Norte no hay.
    expect(names(central)).not.toContain("Estufa");
    expect(names(north)).toContain("Estufa");
    expect(findRow(central, "Bujía")).toMatchObject({ soldLast30Days: "5" });
    expect(findRow(north, "Bujía")).toMatchObject({
      soldLast30Days: "2",
      lastSaleOn: localDay(daysAgo(10)),
    });
  });

  it("quien solo tiene una sucursal ve lo de esa, y pedir otra es 403", async () => {
    await withScope([northId], async () => {
      const token = tokenWith(["reports:read"]);
      const p = await fetchPage("", token);

      expect(names(p)).toContain("Estufa");
      expect(names(p)).not.toContain("Disco");
      expect(findRow(p, "Bujía")).toMatchObject({ soldLast30Days: "2" });
      await get(`/reports/out-of-stock?warehouseId=${centralId}`, token).expect(403);
      await get(`/reports/out-of-stock/export?warehouseId=${centralId}`, token).expect(403);
    });
  });

  it("busca por nombre y por código, y un «%» es un «%»", async () => {
    expect(names(await fetchPage("search=bUJ"))).toEqual(["Bujía"]);
    expect(names(await fetchPage(`search=${skus.Clavo}`))).toEqual(["Clavo"]);
    expect(await fetchPage("search=%25")).toMatchObject({ rows: [], total: 0 });
  });

  it("pagina en el servidor sin repetir ni perder renglones", async () => {
    const pages = await Promise.all([1, 2, 3].map((n) => fetchPage(`pageSize=2&page=${n}`)));

    expect(pages.flatMap(names)).toEqual([
      "Aceite",
      "Bujía",
      "Clavo",
      "Foco",
      "Gorra 26",
      "Harina",
    ]);
    expect(pages.every((p) => p.total === 6)).toBe(true);
    // Pasada la última página no hay renglones, pero el total no se pierde.
    expect(await fetchPage("pageSize=2&page=9")).toMatchObject({ rows: [], total: 6 });
  });

  it("pide `reports:read`, y un filtro que no existe es 400", async () => {
    await get("/reports/out-of-stock", tokenWith(["products:read"])).expect(403);
    await get("/reports/out-of-stock/export", tokenWith(["products:read"])).expect(403);
    await get("/reports/out-of-stock?belowMin=true").expect(400);
    await get("/reports/out-of-stock?warehouseId=norte").expect(400);
    await get("/reports/out-of-stock?pageSize=101").expect(400);
    await get("/reports/out-of-stock/export?page=2").expect(400);
  });

  it("otro negocio no ve nada de este", async () => {
    const other = await registerTenant(app, "agotados-otro");

    expect(await fetchPage("", other.token)).toMatchObject({ rows: [], total: 0 });
  });

  describe("Excel", () => {
    it("trae los mismos renglones, con las cantidades como número y lo que falta vacío", async () => {
      const { sheetName, rows, disposition } = await readSheet("/reports/out-of-stock/export");

      expect(sheetName).toBe("Agotados");
      expect(disposition).toContain("agotados");
      expect(rows[0]).toEqual([
        "Código interno",
        "Producto",
        "Última venta",
        "Vendido en 30 días",
        "Unidad",
        "Mínimo",
      ]);
      expect(rows.slice(1).map((row) => row[1])).toEqual(names(await fetchPage()));
      expect(rows[1]).toEqual([skus.Aceite, "Aceite", "", 0, "Pieza", 0]);
      expect(rows[2]).toEqual([skus.Bujía, "Bujía", localDay(daysAgo(3)), 7, "Pieza", 10]);
    });

    it("lleva los mismos filtros que la pantalla", async () => {
      const { rows } = await readSheet(
        `/reports/out-of-stock/export?warehouseId=${centralId}&search=disco`,
      );

      expect(rows.slice(1).map((row) => row[1])).toEqual(["Disco"]);
    });

    it("sale en inglés para quien lee en inglés", async () => {
      const { sheetName, rows, disposition } = await readSheet(
        "/reports/out-of-stock/export",
        tokenWith(["reports:read"], "en"),
      );

      expect(sheetName).toBe("Out of stock");
      expect(disposition).toContain("out-of-stock");
      expect(rows[0]).toEqual([
        "Internal code",
        "Product",
        "Last sale",
        "Sold in 30 days",
        "Unit",
        "Minimum",
      ]);
    });
  });
});
