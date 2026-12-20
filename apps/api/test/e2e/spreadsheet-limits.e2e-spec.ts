import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { serializeSpreadsheet } from "../../src/common/spreadsheet/spreadsheet";
import {
  SPREADSHEET_SLOT_WAIT_MS,
  withSpreadsheetSlot,
} from "../../src/common/spreadsheet/spreadsheet-slot";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { registerTenant, setTenantMarket, type TenantFixture } from "./support/billing-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-SEC2-03 — una importación con más contenido del permitido (columnas o
 * renglones) se rechaza con un mensaje claro y específico, sin importar nada.
 * Se prueba con proveedores (motor de catálogos, 2 MB) y con productos (5 MB):
 * son dos de los tres caminos que comparten `parseSpreadsheet`.
 */
describe("Importación de Excel: topes de contenido (F10-SEC2-03)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let negocio: TenantFixture;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);
    negocio = await registerTenant(app, "sheet-limits");
    await setTenantMarket(prisma, negocio.tenantId, "MX");
  });

  afterAll(async () => {
    await app.close();
  });

  const bearer = (t: string) => `Bearer ${t}`;

  const xlsx = async (rows: string[][]): Promise<string> =>
    (await serializeSpreadsheet(rows, "xlsx")).body.toString("base64");

  const importarProveedores = (content: string) =>
    request(app.getHttpServer())
      .post("/suppliers/import")
      .set("Authorization", bearer(negocio.token))
      .set("Accept-Language", "es")
      .send({ content });

  const importarProductos = (content: string, format: "csv" | "xlsx") =>
    request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(negocio.token))
      .set("Accept-Language", "es")
      .send({ content, format });

  const proveedores = async () =>
    (
      await request(app.getHttpServer())
        .get("/suppliers?pageSize=100")
        .set("Authorization", bearer(negocio.token))
        .expect(200)
    ).body as { rows: { name: string }[] };

  it("proveedores: 101 columnas → 400 con el mensaje de columnas, rápido, y no se importa nada", async () => {
    const encabezado = ["codigo", "nombre", ...Array.from({ length: 99 }, (_, i) => `extra${i}`)];
    const fila = ["", "Proveedor Fantasma", ...Array.from({ length: 99 }, () => "x")];
    expect(encabezado).toHaveLength(101);
    const content = await xlsx([encabezado, fila]);

    const inicio = performance.now();
    const res = await importarProveedores(content).expect(400);
    expect(performance.now() - inicio).toBeLessThan(1000);
    expect(res.body.message).toBe(
      "El archivo tiene más de 100 columnas. Quita las que sobren y vuelve a subirlo.",
    );
    expect((await proveedores()).rows.map((r) => r.name)).not.toContain("Proveedor Fantasma");
  });

  it("proveedores: 10,001 renglones de datos → 400 con el mensaje de renglones, y no se importa nada", async () => {
    const filas = Array.from({ length: 10_001 }, (_, i) => ["", `Proveedor ${i}`]);
    const content = await xlsx([["codigo", "nombre"], ...filas]);

    const res = await importarProveedores(content).expect(400);
    expect(res.body.message).toBe(
      "El archivo tiene más de 10,000 renglones. Divídelo en partes más chicas.",
    );
    expect((await proveedores()).rows).toHaveLength(0);
  });

  it("productos (CSV): 101 columnas → 400 con el mismo mensaje de columnas", async () => {
    const csv = `${Array.from({ length: 101 }, (_, i) => `c${i}`).join(",")}\n`;
    const res = await importarProductos(csv, "csv").expect(400);
    expect(res.body.message).toBe(
      "El archivo tiene más de 100 columnas. Quita las que sobren y vuelve a subirlo.",
    );
  });

  it("lo que ya funcionaba sigue igual: un archivo ilegible da el mensaje de siempre, uno normal se importa", async () => {
    const basura = Buffer.from("esto no es un Excel").toString("base64");
    const ilegible = await importarProveedores(basura).expect(400);
    expect(ilegible.body.message).toBe("No se pudo leer el archivo. ¿Es un Excel válido?");

    const normal = await xlsx([
      ["codigo", "nombre"],
      ["", "Distribuidora Sur"],
    ]);
    await importarProveedores(normal).expect(200);
    expect((await proveedores()).rows.map((r) => r.name)).toContain("Distribuidora Sur");
  });

  it("proveedores: una celda de más de 32,767 caracteres → 400 con el mensaje de celda, y no se importa nada (F10-SEC2-28)", async () => {
    const content = await xlsx([
      ["codigo", "nombre"],
      ["", "Proveedor Larguísimo"],
      ["", "x".repeat(32_768)],
    ]);

    const res = await importarProveedores(content).expect(400);
    expect(res.body).toMatchObject({
      code: "common.import_too_long_cell",
      message:
        "Una celda del archivo tiene más de 32,767 caracteres, el máximo de Excel. Acórtala y vuelve a subirlo.",
    });
    expect((await proveedores()).rows.map((r) => r.name)).not.toContain("Proveedor Larguísimo");
  });

  it("productos: 10,001 renglones de datos se siguen rechazando con el tope de 10,000 (F10-SEC2-28)", async () => {
    const csv = `sku,nombre\n${Array.from({ length: 10_001 }, (_, i) => `P${i},Producto ${i}`).join("\n")}\n`;
    const res = await importarProductos(csv, "csv").expect(400);
    expect(res.body).toMatchObject({
      code: "common.import_too_many_rows",
      message: "El archivo tiene más de 10,000 renglones. Divídelo en partes más chicas.",
    });
  });

  describe("una hoja de cálculo a la vez (F10-SEC2-26)", () => {
    const descargar = () =>
      request(app.getHttpServer())
        .get("/reports/sales/export?format=xlsx")
        .set("Authorization", bearer(negocio.token))
        .set("Accept-Language", "es")
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on("data", (c: Buffer) => chunks.push(c));
          r.on("end", () => cb(null, Buffer.concat(chunks)));
        });

    it("dos exportaciones al mismo tiempo responden las dos, cada una con su Excel completo", async () => {
      const [una, otra] = await Promise.all([descargar(), descargar()]);

      for (const res of [una, otra]) {
        expect(res.status).toBe(200);
        expect(res.headers["content-type"]).toContain("spreadsheetml");
        // Un xlsx es un zip: empieza con «PK».
        expect((res.body as Buffer).subarray(0, 2).toString("latin1")).toBe("PK");
      }
    });

    it("si la fila no avanza a tiempo, la exportación y la importación responden 503 con su mensaje (no «archivo ilegible»)", async () => {
      // El archivo se arma ANTES: armarlo también pide el lugar.
      const contenido = await xlsx([
        ["codigo", "nombre"],
        ["", "Proveedor en fila"],
      ]);
      // Se ocupa el lugar más tiempo del que se espera en la fila.
      let soltar: () => void = () => undefined;
      const ocupado = withSpreadsheetSlot(
        () =>
          new Promise<void>((resolve) => {
            soltar = resolve;
          }),
      );
      try {
        const inicio = performance.now();
        const [exportacion, importacion] = await Promise.all([
          descargar(),
          importarProveedores(contenido),
        ]);
        expect(performance.now() - inicio).toBeGreaterThanOrEqual(SPREADSHEET_SLOT_WAIT_MS - 100);

        expect(importacion.status).toBe(503);
        expect(importacion.body).toMatchObject({
          code: "common.spreadsheet_busy",
          message:
            "Hay otra hoja de cálculo en proceso. Espera unos segundos y vuelve a intentarlo.",
        });
        expect(importacion.headers["retry-after"]).toBe("5");
        expect(exportacion.status).toBe(503);
        expect(JSON.parse((exportacion.body as Buffer).toString("utf8"))).toMatchObject({
          code: "common.spreadsheet_busy",
        });
        expect(exportacion.headers["retry-after"]).toBe("5");
      } finally {
        soltar();
        await ocupado;
      }
      expect((await proveedores()).rows.map((r) => r.name)).not.toContain("Proveedor en fila");

      // Al soltarse el lugar, todo vuelve a la normalidad.
      expect((await descargar()).status).toBe(200);
    }, 30_000);
  });
});
