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
  presentationId: string;
  sku: string;
  name: string;
  presentation: string;
  isDefaultSale: boolean;
  catalogCost: string | null;
  catalogPrice: string | null;
  taxRate: string;
  cost: string | null;
  price: string | null;
  profit: string | null;
  margin: number | null;
  status: string;
}

interface Page {
  rows: Row[];
  summary: { losing: number; withoutCost: number; averageMargin: number | null };
  lowMarginPct: number;
  total: number;
  page: number;
  pageSize: number;
}

interface Presentation {
  name: string;
  factor?: number;
  price?: number | null;
  cost?: number;
  isSellable?: boolean;
  isActive?: boolean;
}

/**
 * S6 — «Costo contra precio» (Carlos, 2026-12-24): «lo que quiero es saber que
 * margen de utilidad se tiene y que se pueda ordenar por porcentaje, también
 * ver si estoy perdiendo en la venta».
 *
 * El negocio cobra con el IVA incluido (16% de fábrica y un grupo Exento) y
 * captura su costo SIN impuesto. Por presentación (precio sin impuesto ·
 * costo · utilidad · margen):
 *
 *  Refresco  Pieza 20 · 15 · 5 · 25%        | Caja 180 · 190 · −10 · −5.6%
 *  Pan       Pieza 10 · 12 · −2 · −20%      | Queso Kilogramo 200 · 200 · 0 · 0%
 *  Arroz     Bolsa 100 · 95 · 5 · 5%        | Paquete (compuesto) 100 · 60 · 40 · 40%
 *  Harina    Costal 50 · 2 kg × 20 comprados = 40 · 10 · 20%
 *  Playera   (variante de un modelo) 50 · 30 · 20 · 40%
 *  Regalo    0 · 5 · −5 · sin margen        | Misterio 50 · sin costo
 *  Insumo    sin precio · 10
 */
describe("GET /reports/margins (S6)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let tokenService: TokenService;
  let tenant: TenantFixture;
  let warehouseId: string;
  const ids: Record<string, string> = {};
  const skus: Record<string, string> = {};

  const get = (token: string, url: string) =>
    request(app.getHttpServer()).get(url).set("Authorization", bearer(token));
  const post = (url: string, body: object = {}) =>
    request(app.getHttpServer()).post(url).set("Authorization", bearer(tenant.token)).send(body);
  const fetchPage = async (query = "", token = tenant.token): Promise<Page> =>
    (await get(token, `/reports/margins?${query}`).expect(200)).body as Page;
  const labels = (p: Page) => p.rows.map((row) => `${row.name} · ${row.presentation}`);
  const findRow = (p: Page, name: string, presentation?: string) =>
    p.rows.find(
      (row) =>
        row.name === name && (presentation === undefined || row.presentation === presentation),
    );
  const tokenWith = (permissions: string[], locale: "es" | "en" = "es") =>
    tokenService.signAccessToken({
      sub: tenant.userId,
      tenantId: tenant.tenantId,
      permissions,
      locale,
    });
  const setTaxes = (change: object) =>
    request(app.getHttpServer())
      .put("/tenants/me/taxes")
      .set("Authorization", bearer(tenant.token))
      .send(change)
      .expect(200);

  async function readSheet(url: string, token = tenant.token) {
    const response = await get(token, url)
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
      rows.push((row.values as unknown[]).slice(1));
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

    tenant = await registerTenant(app, "costo-contra-precio");
    warehouseId = await almacenInicial(prisma, tenant.tenantId);
    await setTaxes({
      mode: "included",
      costMode: "excluded",
      groups: [
        {
          code: "VAT16",
          name: "IVA 16%",
          isDefault: true,
          rates: [{ code: "VAT", name: "IVA 16%", rate: "16" }],
        },
        { code: "EXEMPT", name: "Exento", rates: [] },
      ],
    });

    await prisma.withTenantContext(tenant.tenantId, async (tx) => {
      const tenantId = tenant.tenantId;
      const exempt = await tx.taxGroup.findFirstOrThrow({ where: { tenantId, code: "EXEMPT" } });

      const createProduct = async (
        name: string,
        presentations: Presentation[],
        extra: {
          taxGroupId?: string;
          isActive?: boolean;
          isComposite?: boolean;
          baseUnit?: string;
          modelId?: string;
          variantValue1?: string;
        } = { taxGroupId: exempt.id },
      ) => {
        const sku = `${name.toUpperCase()}-${randomUUID().slice(0, 6)}`;
        const p = await tx.product.create({ data: { tenantId, sku, name, ...extra } });
        ids[name] = p.id;
        skus[name] = sku;
        for (const [i, pr] of presentations.entries()) {
          const created = await tx.productPresentation.create({
            data: {
              tenantId,
              productId: p.id,
              name: pr.name,
              factor: pr.factor ?? 1,
              allowFractionalInput: false,
              isDefaultSale: i === 0,
              isSellable: pr.isSellable ?? true,
              isActive: pr.isActive ?? true,
              price: pr.price ?? null,
              ...(pr.cost !== undefined && { cost: pr.cost }),
            },
          });
          ids[`${name}/${pr.name}`] = created.id;
        }
        await tx.stockByWarehouse.create({
          data: { tenantId, productId: p.id, warehouseId, quantity: 100 },
        });
      };

      // Con IVA incluido: $23.20 son $20.00 sin impuesto; $208.80, $180.00.
      await createProduct(
        "Refresco",
        [
          { name: "Pieza", price: 23.2, cost: 15 },
          { name: "Caja", factor: 12, price: 208.8, cost: 190 },
          // Solo para compras, y una dada de baja: ninguna se vende.
          { name: "Tarima", factor: 480, cost: 7000, isSellable: false },
          { name: "Sixpack", factor: 6, price: 120, cost: 80, isActive: false },
        ],
        {},
      );
      await createProduct("Pan", [{ name: "Pieza", price: 10, cost: 12 }]);
      await createProduct("Queso", [{ name: "Kilogramo", price: 200, cost: 200 }]);
      await createProduct("Arroz", [{ name: "Bolsa", price: 100, cost: 95 }]);
      await createProduct("Harina", [{ name: "Costal", factor: 2, price: 50 }]);
      await createProduct("Regalo", [{ name: "Pieza", price: 0, cost: 5 }]);
      await createProduct("Misterio", [{ name: "Pieza", price: 50 }]);
      // Un producto sin precio nace solo para compras: falta ponérselo.
      await createProduct("Insumo", [{ name: "Pieza", cost: 10, isSellable: false }]);
      await createProduct("Retirado", [{ name: "Pieza", price: 50, cost: 10 }], {
        taxGroupId: exempt.id,
        isActive: false,
      });
      await createProduct("Paquete", [{ name: "Pieza", price: 100, cost: 60 }], {
        taxGroupId: exempt.id,
        isComposite: true,
      });
      const model = await tx.productModel.create({
        data: {
          tenantId,
          code: `MOD-${randomUUID().slice(0, 6)}`,
          name: "Playera",
          axis1Name: "Talla",
        },
      });
      await createProduct("Playera", [{ name: "Pieza", price: 50, cost: 30 }], {
        taxGroupId: exempt.id,
        modelId: model.id,
        variantValue1: "M",
      });

      // La harina no tiene costo en su ficha: vale lo que se pagó al comprarla,
      // $20 por kilo en promedio (10 kg a $18 y 10 kg a $22).
      const document = await tx.inventoryDocument.create({
        data: {
          tenantId,
          folio: `ENT-${String(Date.now()).slice(-6)}`,
          type: "entry",
          status: "confirmed",
          warehouseId,
          reasonCode: "invoice",
          createdBy: tenant.userId,
          confirmedBy: tenant.userId,
          confirmedAt: new Date(),
        },
      });
      for (const unitCost of ["18", "22"]) {
        await tx.stockMovement.create({
          data: {
            tenantId,
            documentId: document.id,
            productId: ids.Harina as string,
            warehouseId,
            direction: "entry",
            reasonCode: "invoice",
            quantity: "10",
            unitCost,
            createdBy: tenant.userId,
          },
        });
      }
    });
  });

  afterAll(async () => {
    await app.close();
  });

  describe("un renglón por presentación que se vende", () => {
    it("trae las de los productos activos, compuestos y variantes también; no las de solo compra ni las de baja", async () => {
      const p = await fetchPage("sortBy=name");

      expect([...labels(p)].sort()).toEqual(
        [
          "Arroz · Bolsa",
          "Harina · Costal",
          "Insumo · Pieza",
          "Misterio · Pieza",
          "Pan · Pieza",
          "Paquete · Pieza",
          "Playera · Pieza",
          "Queso · Kilogramo",
          "Refresco · Caja",
          "Refresco · Pieza",
          "Regalo · Pieza",
        ].sort(),
      );
      expect(p.total).toBe(11);
    });

    it("compara el precio y el costo sin impuesto, con su utilidad, su margen y su estado", async () => {
      const p = await fetchPage();

      expect(findRow(p, "Refresco", "Pieza")).toEqual({
        productId: ids.Refresco,
        presentationId: ids["Refresco/Pieza"],
        sku: skus.Refresco,
        name: "Refresco",
        presentation: "Pieza",
        isDefaultSale: true,
        // Lo capturado, con lo que abre «Editar»: el precio va con IVA.
        catalogCost: "15.00",
        catalogPrice: "23.20",
        taxRate: "16.0000",
        cost: "15.00",
        price: "20.00",
        profit: "5.00",
        margin: 25,
        status: "healthy",
      });
      // La caja no es la que edita la ficha del producto: la pantalla manda a otra pestaña.
      expect(findRow(p, "Refresco", "Caja")?.isDefaultSale).toBe(false);
      const byLabel = Object.fromEntries(
        p.rows.map((row) => [
          `${row.name} · ${row.presentation}`,
          [row.price, row.cost, row.profit, row.margin, row.status],
        ]),
      );
      expect(byLabel).toEqual({
        "Refresco · Pieza": ["20.00", "15.00", "5.00", 25, "healthy"],
        "Refresco · Caja": ["180.00", "190.00", "-10.00", -5.6, "loss"],
        "Pan · Pieza": ["10.00", "12.00", "-2.00", -20, "loss"],
        "Queso · Kilogramo": ["200.00", "200.00", "0.00", 0, "break-even"],
        "Arroz · Bolsa": ["100.00", "95.00", "5.00", 5, "low"],
        "Harina · Costal": ["50.00", "40.00", "10.00", 20, "healthy"],
        "Paquete · Pieza": ["100.00", "60.00", "40.00", 40, "healthy"],
        "Playera · Pieza": ["50.00", "30.00", "20.00", 40, "healthy"],
        // Regalado pierde todo su costo, pero sobre $0 no hay porcentaje.
        "Regalo · Pieza": ["0.00", "5.00", "-5.00", null, "loss"],
        "Misterio · Pieza": ["50.00", null, null, null, "no-cost"],
        "Insumo · Pieza": [null, "10.00", null, null, "no-price"],
      });
      expect(p.lowMarginPct).toBe(10);
      // Vale su promedio de compras, pero en su ficha no hay costo: no se inventa.
      expect(findRow(p, "Harina")).toMatchObject({ cost: "40.00", catalogCost: null });
      expect(findRow(p, "Insumo")).toMatchObject({ price: null, catalogPrice: null });
      // Exento: no hay impuesto que quitar.
      expect(Number(findRow(p, "Pan")?.taxRate)).toBe(0);
    });

    it("no trae los productos de otro negocio", async () => {
      const other = await registerTenant(app, "costo-contra-precio-otro");
      const p = await fetchPage("", other.token);
      expect(p).toMatchObject({
        rows: [],
        total: 0,
        summary: { losing: 0, withoutCost: 0, averageMargin: null },
      });
    });
  });

  describe("el orden", () => {
    const withMargin = [
      ["Pan · Pieza", -20],
      ["Refresco · Caja", -5.6],
      ["Queso · Kilogramo", 0],
      ["Arroz · Bolsa", 5],
      ["Harina · Costal", 20],
      ["Refresco · Pieza", 25],
      ["Paquete · Pieza", 40],
      ["Playera · Pieza", 40],
    ];
    const withoutMargin = ["Insumo · Pieza", "Misterio · Pieza", "Regalo · Pieza"];

    it("por omisión va del margen más chico al más grande, con lo que no tiene margen al final", async () => {
      const p = await fetchPage();
      expect(
        p.rows.slice(0, 8).map((row) => [`${row.name} · ${row.presentation}`, row.margin]),
      ).toEqual(withMargin);
      expect(labels(p).slice(8)).toEqual(withoutMargin);
      expect(await fetchPage("sortBy=margin&sortDir=asc")).toEqual(p);
    });

    it("al revés también deja al final lo que no tiene margen", async () => {
      const p = await fetchPage("sortBy=margin&sortDir=desc");
      expect(p.rows.slice(0, 8).map((row) => row.margin)).toEqual([
        40, 40, 25, 20, 5, 0, -5.6, -20,
      ]);
      expect(labels(p).slice(8)).toEqual(withoutMargin);
    });

    it("por utilidad, en los dos sentidos", async () => {
      const ascending = await fetchPage("sortBy=profit&sortDir=asc");
      expect(ascending.rows.slice(0, 8).map((row) => row.profit)).toEqual([
        "-10.00",
        "-2.00",
        "0.00",
        "5.00",
        "5.00",
        "10.00",
        "20.00",
        "40.00",
      ]);
      expect(labels(ascending).slice(8).sort()).toEqual(withoutMargin);
      const descending = await fetchPage("sortBy=profit&sortDir=desc");
      expect(descending.rows[0]).toMatchObject({ name: "Paquete", profit: "40.00" });
      expect(labels(descending).slice(8).sort()).toEqual(withoutMargin);
    });

    it("por nombre, en los dos sentidos", async () => {
      const ascending = await fetchPage("sortBy=name&sortDir=asc");
      expect(ascending.rows.slice(0, 8).map((row) => row.name)).toEqual([
        "Arroz",
        "Harina",
        "Pan",
        "Paquete",
        "Playera",
        "Queso",
        "Refresco",
        "Refresco",
      ]);
      const descending = await fetchPage("sortBy=name&sortDir=desc");
      expect(descending.rows[0]?.name).toBe("Refresco");
      expect(descending.rows[7]?.name).toBe("Arroz");
      expect(labels(descending).slice(8).sort()).toEqual(withoutMargin);
    });

    it("pagina sin repetir renglones y el resumen no depende de la página", async () => {
      const full = await fetchPage();
      const parts = await Promise.all([1, 2, 3, 4].map((n) => fetchPage(`page=${n}&pageSize=4`)));
      expect(parts.map((p) => p.rows.length)).toEqual([4, 4, 3, 0]);
      expect(parts.flatMap((p) => p.rows)).toEqual(full.rows);
      for (const part of parts) {
        expect(part.total).toBe(11);
        expect(part.summary).toEqual(full.summary);
      }
    });
  });

  describe("los filtros y el resumen de lo filtrado", () => {
    it("el resumen dice cuántos pierden, cuántos no tienen costo y el margen promedio", async () => {
      const p = await fetchPage();
      // Vender uno de cada uno con margen: $710 de precio y $642 de costo.
      expect(p.summary).toEqual({ losing: 3, withoutCost: 1, averageMargin: 9.6 });
    });

    it("busca por nombre o por código, y un «%» es un texto", async () => {
      expect(labels(await fetchPage("search=refres"))).toEqual([
        "Refresco · Caja",
        "Refresco · Pieza",
      ]);
      expect(labels(await fetchPage(`search=${skus.Pan}`))).toEqual(["Pan · Pieza"]);
      expect((await fetchPage("search=%25")).total).toBe(0);
      expect((await fetchPage("search=refres")).summary).toEqual({
        losing: 1,
        withoutCost: 0,
        averageMargin: -2.5,
      });
    });

    it.each([
      ["loss", ["Pan · Pieza", "Refresco · Caja", "Regalo · Pieza"]],
      ["break-even", ["Queso · Kilogramo"]],
      ["low", ["Arroz · Bolsa"]],
      ["healthy", ["Harina · Costal", "Refresco · Pieza", "Paquete · Pieza", "Playera · Pieza"]],
      ["no-cost", ["Misterio · Pieza"]],
      ["no-price", ["Insumo · Pieza"]],
    ])("filtra por estado: %s", async (status, expected) => {
      const p = await fetchPage(`status=${status}`);
      expect(labels(p)).toEqual(expected);
      expect(p.total).toBe(expected.length);
    });

    it("«margen menor que» deja solo los que tienen margen y es menor", async () => {
      expect(labels(await fetchPage("maxMargin=20"))).toEqual([
        "Pan · Pieza",
        "Refresco · Caja",
        "Queso · Kilogramo",
        "Arroz · Bolsa",
      ]);
      expect((await fetchPage("maxMargin=20.1")).total).toBe(5);
      expect(labels(await fetchPage("maxMargin=0"))).toEqual(["Pan · Pieza", "Refresco · Caja"]);
      expect(labels(await fetchPage("maxMargin=-10"))).toEqual(["Pan · Pieza"]);
    });

    it("un filtro o un orden que no existe responde 400", async () => {
      for (const invalid of [
        "status=barato",
        "sortBy=cost",
        "sortDir=up",
        "maxMargin=mucho",
        "maxMargin=",
        "pageSize=101",
        "warehouse=x",
      ]) {
        const { status } = await get(tenant.token, `/reports/margins?${invalid}`);
        expect({ invalid, status }).toEqual({ invalid, status: 400 });
      }
    });
  });

  it("pide `reports:read`, en la pantalla y en el Excel", async () => {
    const without = tokenWith(["products:manage", "products:read", "inventory:read"]);
    await get(without, "/reports/margins").expect(403);
    await get(without, "/reports/margins/export").expect(403);
    await get(tokenWith(["reports:read"]), "/reports/margins").expect(200);
  });

  describe("la exportación", () => {
    it("el Excel trae lo de la pantalla, en su orden, con los montos como número", async () => {
      const { sheetName, rows, disposition } = await readSheet("/reports/margins/export");

      expect(sheetName).toBe("Costo contra precio");
      expect(disposition).toContain("costo-contra-precio");
      expect(rows[0]).toEqual([
        "Código interno",
        "Producto",
        "Presentación",
        "Costo sin impuesto",
        "Precio sin impuesto",
        "Utilidad",
        "Margen %",
        "Estado",
      ]);
      expect(rows).toHaveLength(12);
      expect(rows[1]).toEqual([skus.Pan, "Pan", "Pieza", 12, 10, -2, -20, "Pierdes"]);
      // Sin costo, las celdas quedan VACÍAS: un 0 se leería como dato.
      const mystery = rows.find((row) => row[1] === "Misterio") as unknown[];
      expect([mystery[3] ?? "", mystery[4], mystery[5] ?? "", mystery[6] ?? ""]).toEqual([
        "",
        50,
        "",
        "",
      ]);
      expect(mystery[7]).toBe("Sin costo");
      expect(rows.slice(1).map((row) => row[7])).toEqual([
        "Pierdes",
        "Pierdes",
        "Sin ganancia",
        "Margen bajo",
        "Bien",
        "Bien",
        "Bien",
        "Bien",
        "Sin precio",
        "Sin costo",
        "Pierdes",
      ]);
    });

    it("lleva los mismos filtros y el mismo orden que la pantalla", async () => {
      const { rows } = await readSheet(
        "/reports/margins/export?maxMargin=20&sortBy=margin&sortDir=desc",
      );
      expect(rows.slice(1).map((row) => row[1])).toEqual(["Arroz", "Queso", "Refresco", "Pan"]);
    });

    it("sale en inglés para quien lee en inglés", async () => {
      const { sheetName, rows, disposition } = await readSheet(
        "/reports/margins/export?status=loss",
        tokenWith(["reports:read"], "en"),
      );
      expect(sheetName).toBe("Cost vs. price");
      expect(disposition).toContain("cost-vs-price");
      expect(rows[0]).toEqual([
        "Internal code",
        "Product",
        "Presentation",
        "Cost before tax",
        "Price before tax",
        "Profit",
        "Margin %",
        "Status",
      ]);
      expect(rows[1]?.[7]).toBe("Losing money");
    });
  });

  /**
   * Los dos reportes no se pueden contradecir: lo que aquí dice «Pierdes»,
   * vendido hoy, tiene que salir en «Vendidos bajo su costo» con los mismos
   * números. Por eso se compara contra ventas de VERDAD.
   */
  describe("dice lo mismo que la venta", () => {
    const soldNames = ["Refresco", "Pan", "Queso", "Arroz", "Harina", "Playera", "Misterio"];

    async function compareWithSale(context: string) {
      const before = await fetchPage("pageSize=100");
      const { id } = (
        await post("/pos/sales", {
          paymentMethod: "cash",
          lines: soldNames.map((name) => ({ productId: ids[name], quantity: 1 })),
        }).expect(201)
      ).body as { id: string };
      const sold = (
        await get(tenant.token, "/reports/items?view=top-sold&pageSize=100").expect(200)
      ).body as {
        rows: {
          itemId: string;
          revenue: string;
          cost: string | null;
          profit: string | null;
          margin: number | null;
        }[];
      };
      // Cada comparación parte de cero: una venta cancelada no cuenta.
      await post(`/pos/sales/${id}/cancel`, { reason: "e2e" }).expect(200);

      const firstRow = (name: string) =>
        before.rows.find((row) => row.productId === ids[name] && row.presentation !== "Caja");
      expect({
        context,
        rows: soldNames.map((name) => {
          const row = firstRow(name);
          return [name, row?.price, row?.cost, row?.profit, row?.margin];
        }),
      }).toEqual({
        context,
        rows: soldNames.map((name) => {
          const v = sold.rows.find((row) => row.itemId === ids[name]);
          return [name, v?.revenue, v?.cost, v?.profit, v?.margin];
        }),
      });
      return before;
    }

    it("con cualquier combinación de impuesto en el precio y en el costo", async () => {
      await post("/pos/session", { warehouseId }).expect(201);

      await compareWithSale("precio con impuesto, costo sin él");

      await setTaxes({ costMode: "included" });
      const withCostTax = await compareWithSale("precio y costo con impuesto");
      // $15 pagados en el mostrador son $12.93 sin su IVA.
      expect(findRow(withCostTax, "Refresco", "Pieza")).toMatchObject({
        price: "20.00",
        cost: "12.93",
        profit: "7.07",
        margin: 35.4,
      });

      await setTaxes({ mode: "excluded", costMode: "excluded" });
      const withoutTax = await compareWithSale("precio y costo sin impuesto");
      expect(findRow(withoutTax, "Refresco", "Pieza")).toMatchObject({
        price: "23.20",
        cost: "15.00",
        profit: "8.20",
        margin: 35.3,
      });

      await setTaxes({ mode: "included", costMode: "excluded" });
    });
  });

  /** Carlos (2026-12-24): «que se pueda editar el costo y el precio de venta» desde el reporte. */
  describe("corregir el costo y el precio de un renglón", () => {
    let other: TenantFixture;
    let productId: string;
    let piece: string;
    let box: string;

    const send = (method: "post" | "patch", url: string, body: object) =>
      request(app.getHttpServer())
        [method](url)
        .set("Authorization", bearer(other.token))
        .send(body);
    const readRow = async (presentation: string) =>
      findRow(await fetchPage("", other.token), "Galletas", presentation);
    const audit = (action: string, resourceId: string) =>
      prisma.withTenantContext(other.tenantId, (tx) =>
        tx.auditLog.findMany({
          where: { action, resourceId },
          select: { userId: true, before: true, after: true },
          orderBy: { createdAt: "asc" },
        }),
      );

    beforeAll(async () => {
      other = await registerTenant(app, "corregir-margen");
      const product = await send("post", "/products", {
        sku: "GAL-1",
        name: "Galletas",
        baseUnit: "unit",
        price: 20,
        cost: 25,
      }).expect(201);
      productId = product.body.id;
      const created = await send("post", `/products/${productId}/presentations`, {
        name: "Caja",
        factor: 12,
        price: 200,
      }).expect(201);
      box = created.body.id;
      piece = (await readRow("Pieza"))?.presentationId as string;
    });

    it("la caja recibe su costo, y deja de decir «Sin costo»", async () => {
      expect(await readRow("Caja")).toMatchObject({ catalogCost: null, status: "no-cost" });

      await send("patch", `/products/${productId}/presentations/${box}`, {
        cost: 100,
        price: 220,
      }).expect(200);

      expect(await readRow("Caja")).toMatchObject({
        catalogCost: "100.00",
        catalogPrice: "220.00",
        status: "healthy",
      });
      // La pieza no se toca.
      expect(await readRow("Pieza")).toMatchObject({ catalogCost: "25.00", status: "loss" });
    });

    it("la bitácora dice quién lo cambió y de cuánto a cuánto", async () => {
      expect(await audit("products.presentation_update", box)).toEqual([
        {
          userId: other.userId,
          before: { name: "Caja", isActive: true, price: "200.00", cost: null },
          after: { name: "Caja", isActive: true, price: "220.00", cost: "100.00" },
        },
      ]);
    });

    it("solo anota el importe que cambió, y nada si se corrige otra cosa", async () => {
      const url = `/products/${productId}/presentations/${piece}`;
      await send("patch", url, { price: 30, cost: 25 }).expect(200);
      await send("patch", url, { name: "Pza" }).expect(200);

      expect(
        (await audit("products.presentation_update", piece)).map(({ before, after }) => [
          before,
          after,
        ]),
      ).toEqual([
        [
          { name: "Pieza", isActive: true, price: "20.00" },
          { name: "Pieza", isActive: true, price: "30.00" },
        ],
        [
          { name: "Pieza", isActive: true },
          { name: "Pza", isActive: true },
        ],
      ]);
    });

    it("desde la ficha del producto queda el mismo rastro", async () => {
      await send("patch", `/products/${productId}`, { cost: 18.5 }).expect(200);

      expect((await audit("products.update", productId)).at(-1)).toEqual({
        userId: other.userId,
        before: { sku: "GAL-1", name: "Galletas", cost: "25.00" },
        after: { sku: "GAL-1", name: "Galletas", cost: "18.50" },
      });
    });
  });
});
