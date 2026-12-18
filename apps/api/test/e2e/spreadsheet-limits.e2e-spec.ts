import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { serializeSpreadsheet } from "../../src/common/spreadsheet/spreadsheet";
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
});
