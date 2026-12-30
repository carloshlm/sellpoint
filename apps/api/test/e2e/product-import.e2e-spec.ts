import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test, type TestingModule } from "@nestjs/testing";
import { isValidBarcode } from "@sellpoint/shared";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import type { ImportRowError } from "../../src/modules/products/import.service";
import { extractTokenFromLink } from "./support/extract-token-from-link";
import { startTestApp } from "./support/start-test-app";

/**
 * F2-IMPORT. El flujo obligatorio es dos pasos: dry-run que reporta fila por
 * fila, y recién después la importación real.
 */
describe("Importación de productos (F2-IMPORT)", () => {
  let prisma: PrismaService;
  let app: INestApplication<App> & NestExpressApplication;
  const OWNER_PASSWORD = "twelve-characters";

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication<NestExpressApplication>();
    // Los parsers de body los pone `startTestApp` (los mismos de producción).
    await startTestApp(app);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  async function registerAndLogin(): Promise<{ token: string; tenantId: string }> {
    const email = `owner-${randomUUID()}@example.com`;
    const registered = await request(app.getHttpServer())
      .post("/auth/register-tenant")
      .send({
        tenantName: `Tenant import ${randomUUID()}`,
        email,
        password: OWNER_PASSWORD,
        firstName: "Ana",
        lastName: "Pérez",
        locale: "es",
      })
      .expect(201);

    const mailer = app.get<NoopMailer>(MAILER);
    const token = extractTokenFromLink(mailer.sent.find((m) => m.to === email)?.vars.link);
    await request(app.getHttpServer()).post("/auth/verify-email").send({ token }).expect(200);

    const login = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ email, password: OWNER_PASSWORD })
      .expect(200);
    return {
      token: (login.body as { accessToken: string }).accessToken,
      tenantId: (registered.body as { tenantId: string }).tenantId,
    };
  }

  const bearer = (token: string) => `Bearer ${token}`;

  it("la plantilla incluye los campos VIGENTES del catálogo", async () => {
    const { token } = await registerAndLogin();
    const catalogs = await request(app.getHttpServer())
      .get("/catalogs")
      .set("Authorization", bearer(token))
      .expect(200);
    const productsCatalog = (catalogs.body as { id: string; systemKey: string | null }[]).find(
      (catalog) => catalog.systemKey === "products",
    );

    await request(app.getHttpServer())
      .post(`/catalogs/${productsCatalog?.id}/fields`)
      .set("Authorization", bearer(token))
      .send({ label: "Laboratorio", fieldType: "text" })
      .expect(201);

    const template = await request(app.getHttpServer())
      .get("/products/import/template")
      .set("Authorization", bearer(token))
      .expect(200);

    // La columna nueva aparece sin que nadie mantenga una lista aparte, y con
    // la ETIQUETA que puso el negocio (Carlos, 2026-09-12).
    expect(template.text).toContain("Laboratorio");
    expect(template.text).toContain("sku");
    // BOM para que Excel muestre bien los acentos.
    expect(template.text.charCodeAt(0)).toBe(0xfeff);
    // La fila de ejemplo enseña el formato: su código de barras tiene que
    // pasar el dígito verificador, o quien la copie choca con un error.
    const exampleBarcodes = template.text.match(/\b\d{13}\b/g) ?? [];
    expect(exampleBarcodes.length).toBeGreaterThan(0);
    for (const code of exampleBarcodes) {
      expect({ code, valid: isValidBarcode(code) }).toEqual({ code, valid: true });
    }
  });

  it("el dry-run reporta sin escribir NADA", async () => {
    const { token } = await registerAndLogin();
    const content = "sku,nombre\nPAR-500,Paracetamol\n,,\nSIN-NOMBRE,";

    const report = await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({ content, dryRun: true })
      .expect(200);

    expect(report.body).toMatchObject({ valid: 1, failed: 1, imported: 0 });

    const list = await request(app.getHttpServer())
      .get("/products")
      .set("Authorization", bearer(token))
      .expect(200);
    expect((list.body as { total: number }).total).toBe(0);
  });

  it("sin skipErrors es TODO O NADA: un archivo con errores no importa nada", async () => {
    const { token } = await registerAndLogin();
    const content = "sku,nombre\nOK-1,Bueno\nSIN-NOMBRE,";

    await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({ content })
      .expect(400);

    const list = await request(app.getHttpServer())
      .get("/products")
      .set("Authorization", bearer(token))
      .expect(200);
    expect((list.body as { total: number }).total).toBe(0);
  });

  it("con skipErrors importa las válidas y reporta las fallidas", async () => {
    const { token } = await registerAndLogin();
    const content = "sku,nombre,precio\nOK-1,Bueno,10\nSIN-NOMBRE,\nOK-2,Otro,20";

    const result = await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({ content, skipErrors: true })
      .expect(200);

    expect(result.body).toMatchObject({ imported: 2, failed: 1 });

    const list = await request(app.getHttpServer())
      .get("/products")
      .set("Authorization", bearer(token))
      .expect(200);
    expect((list.body as { total: number }).total).toBe(2);
  });

  it("detecta SKU repetido DENTRO del archivo, no solo contra la base", async () => {
    // La DB no lo vería hasta el segundo INSERT, y para entonces el primero
    // ya entró.
    const { token } = await registerAndLogin();
    const content = "sku,nombre\nDUP,Uno\nDUP,Dos";

    const report = await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({ content, dryRun: true })
      .expect(200);

    expect(report.body).toMatchObject({ valid: 1, failed: 1 });
    expect((report.body as { errors: { row: number }[] }).errors[0]?.row).toBe(3);
  });

  /**
   * Carlos (2026-10-30): la planilla tampoco deja entrar un código de barras
   * con letras ni un EAN mal tecleado. El error es de SU fila y dice la columna.
   */
  it("un código de barras inválido es error de su fila, en su columna", async () => {
    const { token } = await registerAndLogin();
    const content =
      "sku,nombre,codigo_de_barras\nOK-1,Bueno,7501055300013\nMAL-1,Malo,CUBREADULTOAZUL\nMAL-2,Otro,7509999000243";

    const report = await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({ content, dryRun: true })
      .expect(200);

    expect(report.body).toMatchObject({ valid: 1, failed: 2 });
    const errors = (report.body as { errors: ImportRowError[] }).errors;
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          row: 3,
          field: "codigo_de_barras",
          code: "products.invalid_barcode",
        }),
        expect.objectContaining({
          row: 4,
          field: "codigo_de_barras",
          code: "products.barcode_check_digit",
        }),
      ]),
    );
  });

  /** Volver a subir la planilla de siempre no castiga un código que ya estaba. */
  it("re-importar un producto con su mismo código viejo no lo rechaza", async () => {
    const { token, tenantId } = await registerAndLogin();
    await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({ content: "sku,nombre\nLEG-1,Legado" })
      .expect(200);
    await prisma.withTenantContext(tenantId, (tx) =>
      tx.productPresentation.updateMany({
        where: { product: { sku: "LEG-1" } },
        data: { barcode: "AJOLOTETE" },
      }),
    );

    const report = await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({ content: "sku,nombre,codigo_de_barras\nLEG-1,Legado,AJOLOTETE", dryRun: true })
      .expect(200);

    expect(report.body).toMatchObject({ valid: 1, failed: 0 });
  });

  it("un producto importado aporta su código al catálogo compartido", async () => {
    const { token, tenantId } = await registerAndLogin();
    const codigo = "7509999000259";
    try {
      await request(app.getHttpServer())
        .post("/products/import")
        .set("Authorization", bearer(token))
        .send({ content: `sku,nombre,codigo_de_barras\nIMP-1,Aceite de coco c/50 ml,${codigo}` })
        .expect(200);

      const fila = await prisma.globalBarcodeCatalog.findUnique({
        where: { gtin14: `0${codigo}` },
      });
      expect(fila).toMatchObject({
        source: "tenant_contributed",
        nameEs: "Aceite de coco c/50 ml",
        contributedByTenantId: tenantId,
      });
    } finally {
      await prisma.globalBarcodeCatalog.deleteMany({ where: { gtin14: `0${codigo}` } });
    }
  });

  /**
   * El mismo GTIN en sus dos escrituras (EAN-13 y con el cero al frente) son
   * dos filas para la tienda, pero UNA clave del catálogo. Sin quitar el
   * repetido, el INSERT … ON CONFLICT toca la misma fila dos veces, Postgres
   * rechaza la sentencia entera y la planilla no aporta NADA.
   */
  it("el mismo GTIN escrito de dos formas se aporta una vez, sin perder el resto", async () => {
    const { token } = await registerAndLogin();
    const codigo = "7509999000266";
    try {
      await request(app.getHttpServer())
        .post("/products/import")
        .set("Authorization", bearer(token))
        .send({
          content: `sku,nombre,codigo_de_barras\nDOS-1,Aceite de oso c/50 ml,${codigo}\nDOS-2,Aceite de oso c/50 ml (caja),0${codigo}`,
        })
        .expect(200);

      const fila = await prisma.globalBarcodeCatalog.findUnique({
        where: { gtin14: `0${codigo}` },
      });
      expect(fila?.nameEs).toBe("Aceite de oso c/50 ml");
    } finally {
      await prisma.globalBarcodeCatalog.deleteMany({ where: { gtin14: `0${codigo}` } });
    }
  });

  it("el número de fila que se reporta es el que el usuario ve en Excel", async () => {
    const { token } = await registerAndLogin();
    // Fila 1 = encabezado, fila 2 = primer producto, fila 3 = el que falla.
    const content = "sku,nombre\nOK,Bueno\n,Sin sku";

    const report = await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({ content, dryRun: true })
      .expect(200);

    expect((report.body as { errors: { row: number }[] }).errors[0]?.row).toBe(3);
  });

  it("un archivo de más de 5 MB se rechaza con 413", async () => {
    const { token } = await registerAndLogin();
    const huge = `sku,nombre\n${"X".repeat(5 * 1024 * 1024 + 10)},Grande`;

    await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({ content: huge, dryRun: true })
      .expect(413);
  });

  it("la plantilla trae los productos ya dados de alta, no solo los encabezados", async () => {
    const { token } = await registerAndLogin();
    await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({ content: "sku,nombre,precio\nEXIST-1,Ya existe,33.50" })
      .expect(200);

    const template = await request(app.getHttpServer())
      .get("/products/import/template")
      .set("Authorization", bearer(token))
      .expect(200);

    expect(template.text).toContain("EXIST-1");
    expect(template.text).toContain("Ya existe");
    // El precio vive en la presentación default: si no viajara, bajar la
    // plantilla y volver a subirla borraría los precios.
    expect(template.text).toContain("33.5");
  });

  it("F9-SUPPCAT-01: una planilla con el sku en minúsculas ACTUALIZA el existente, no duplica", async () => {
    const { token } = await registerAndLogin();
    await request(app.getHttpServer())
      .post("/products")
      .set("Authorization", bearer(token))
      .send({ sku: "MAYUS-1", name: "Antes", baseUnit: "unit" })
      .expect(201);

    const report = await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({ content: "sku,nombre\nmayus-1,Después" })
      .expect(200);
    expect(report.body).toMatchObject({ created: 0, updated: 1 });

    const list = await request(app.getHttpServer())
      .get("/products?search=MAYUS-1")
      .set("Authorization", bearer(token))
      .expect(200);
    const items = (list.body as { items: { sku: string; name: string }[] }).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ sku: "MAYUS-1", name: "Después" });
  });

  it("volver a subir la plantilla ACTUALIZA en vez de fallar por SKU repetido", async () => {
    const { token } = await registerAndLogin();
    await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({ content: "sku,nombre,precio\nUP-1,Nombre viejo,10" })
      .expect(200);

    const result = await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({ content: "sku,nombre,precio\nUP-1,Nombre nuevo,25" })
      .expect(200);

    // Se reconoce como actualización ANTES de escribir: el usuario lo ve en el
    // dry-run, no se entera después.
    expect(result.body).toMatchObject({ created: 0, updated: 1, imported: 1 });

    const list = await request(app.getHttpServer())
      .get("/products")
      .set("Authorization", bearer(token))
      .expect(200);
    const body = list.body as { total: number; items: { name: string; price: string }[] };
    // Sigue habiendo UNO: se actualizó, no se duplicó.
    expect(body.total).toBe(1);
    expect(body.items[0]?.name).toBe("Nombre nuevo");
    expect(body.items[0]?.price).toBe("25");
  });

  it("la plantilla xlsx se descarga y se vuelve a subir tal cual (round-trip binario)", async () => {
    const { token } = await registerAndLogin();
    await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({ content: "sku,nombre,precio\nXLS-1,Producto Excel,15" })
      .expect(200);

    const template = await request(app.getHttpServer())
      .get("/products/import/template?format=xlsx")
      .set("Authorization", bearer(token))
      .responseType("blob")
      .expect(200);

    expect(template.headers["content-type"]).toContain("spreadsheetml");
    // Firma de un ZIP: un .xlsx es un ZIP. Si saliera CSV, esto no coincide.
    expect((template.body as Buffer).subarray(0, 2).toString()).toBe("PK");

    const report = await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({
        content: (template.body as Buffer).toString("base64"),
        format: "xlsx",
        dryRun: true,
      })
      .expect(200);

    // La fila del producto existente se lee y se reconoce como actualización.
    expect(report.body).toMatchObject({ valid: 1, failed: 0, created: 0, updated: 1 });
  });

  /**
   * Carlos (2026-10-31): en el xlsx, costo, precio, stock mínimo y los campos
   * propios de tipo número llevan NÚMEROS; los códigos, el nombre, la
   * ubicación y los campos de texto, formato Texto. Y el viaje de ida y
   * vuelta no pierde nada: el 8.5 vuelve como 8.5 y el sku conserva sus ceros
   * —si los perdiera, volver a subir la plantilla daría de alta OTRO producto—.
   */
  it("el xlsx lleva números en las columnas numéricas, texto en las demás, y se reimporta igual", async () => {
    const { token, tenantId } = await registerAndLogin();
    const codigo = "07509999000280";
    const catalogs = await request(app.getHttpServer())
      .get("/catalogs")
      .set("Authorization", bearer(token))
      .expect(200);
    const productsCatalog = (catalogs.body as { id: string; systemKey: string | null }[]).find(
      (catalog) => catalog.systemKey === "products",
    );
    for (const campo of [
      { label: "Sustancia activa", fieldType: "text" },
      { label: "Piezas por caja", fieldType: "number" },
    ]) {
      await request(app.getHttpServer())
        .post(`/catalogs/${productsCatalog?.id}/fields`)
        .set("Authorization", bearer(token))
        .send(campo)
        .expect(201);
    }

    try {
      await request(app.getHttpServer())
        .post("/products/import")
        .set("Authorization", bearer(token))
        .send({
          content: [
            "codigo_de_barras,sku,nombre,unidad_base,costo,precio,stock_minimo,ubicacion,Sustancia activa,Piezas por caja",
            `${codigo},001000000018,Paracetamol 500mg,unit,8.5,15.5,3,0042,Paracetamol,12`,
          ].join("\n"),
        })
        .expect(200);

      const template = await request(app.getHttpServer())
        .get("/products/import/template?format=xlsx")
        .set("Authorization", bearer(token))
        .responseType("blob")
        .expect(200);

      const ExcelJS = (await import("exceljs")).default;
      const workbook = new ExcelJS.Workbook();
      type XlsxInput = Parameters<typeof workbook.xlsx.load>[0];
      await workbook.xlsx.load(template.body as unknown as XlsxInput);
      const sheet = workbook.worksheets[0];
      if (sheet === undefined) {
        throw new Error("sin hoja");
      }
      const encabezado = sheet.getRow(1).values as unknown[];
      const celda = (nombre: string) => sheet.getRow(2).getCell(encabezado.indexOf(nombre));

      for (const [nombre, valor] of [
        ["costo", 8.5],
        ["precio", 15.5],
        ["stock_minimo", 3],
        ["Piezas por caja", 12],
      ] as const) {
        expect({ nombre, type: celda(nombre)?.type, value: celda(nombre)?.value }).toEqual({
          nombre,
          type: ExcelJS.ValueType.Number,
          value: valor,
        });
      }
      for (const [nombre, valor] of [
        ["codigo_de_barras", codigo],
        ["sku", "001000000018"],
        ["nombre", "Paracetamol 500mg"],
        ["unidad_base", "unit"],
        ["ubicacion", "0042"],
        ["controla_lotes", "NO"],
        ["es_compuesto", "NO"],
        ["Sustancia activa", "Paracetamol"],
      ] as const) {
        expect({ nombre, value: celda(nombre)?.value, numFmt: celda(nombre)?.numFmt }).toEqual({
          nombre,
          value: valor,
          numFmt: "@",
        });
      }
      // El impuesto viene vacío (hereda el default), pero su columna es texto.
      expect(celda("impuesto")?.numFmt).toBe("@");

      // De vuelta, tal cual se descargó: actualiza el MISMO producto.
      const report = await request(app.getHttpServer())
        .post("/products/import")
        .set("Authorization", bearer(token))
        .send({ content: (template.body as Buffer).toString("base64"), format: "xlsx" })
        .expect(200);
      expect(report.body).toMatchObject({ failed: 0, created: 0, updated: 1 });

      const productos = await prisma.withTenantContext(tenantId, (tx) =>
        tx.product.findMany({ include: { presentations: { where: { isDefaultSale: true } } } }),
      );
      expect(productos).toHaveLength(1);
      const [producto] = productos;
      expect({
        sku: producto?.sku,
        stockMin: producto?.stockMin.toString(),
        location: producto?.location,
        attributes: producto?.attributes,
        cost: producto?.presentations[0]?.cost?.toString(),
        price: producto?.presentations[0]?.price?.toString(),
        barcode: producto?.presentations[0]?.barcode,
      }).toEqual({
        sku: "001000000018",
        stockMin: "3",
        location: "0042",
        attributes: { sustancia_activa: "Paracetamol", piezas_por_caja: 12 },
        cost: "8.5",
        price: "15.5",
        barcode: codigo,
      });
    } finally {
      await prisma.globalBarcodeCatalog.deleteMany({ where: { gtin14: codigo } });
    }
  });

  it("un xlsx recortado se rechaza con 400, no revienta el proceso", async () => {
    const { token } = await registerAndLogin();

    await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({ content: Buffer.from("no soy un xlsx").toString("base64"), format: "xlsx" })
      .expect(400);
  });

  it("un precio con tres decimales falla la fila en vez de redondearse solo", async () => {
    const { token } = await registerAndLogin();

    const report = await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({ content: "sku,nombre,precio\nDEC-1,Con centavos de más,15.555", dryRun: true })
      .expect(200);

    expect(report.body).toMatchObject({ valid: 0, failed: 1 });
    expect((report.body as { errors: ImportRowError[] }).errors[0]).toMatchObject({
      row: 2,
      field: "precio",
      code: "products.too_many_decimals",
    });
  });

  it("un precio o un costo negativo falla la fila (F10-SEC2-22)", async () => {
    // Un costo negativo inflaba la utilidad de los reportes: la venta rechaza
    // un precio negativo, pero la importación lo dejaba pasar.
    const { token } = await registerAndLogin();

    const report = await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({
        content: "sku,nombre,precio,costo\nNEG-1,Precio negativo,-10,\nNEG-2,Costo negativo,10,-5",
        dryRun: true,
      })
      .expect(200);

    expect(report.body).toMatchObject({ valid: 0, failed: 2 });
    expect((report.body as { errors: ImportRowError[] }).errors).toEqual([
      expect.objectContaining({ row: 2, field: "precio", code: "products.amount_negative" }),
      expect.objectContaining({ row: 3, field: "costo", code: "products.amount_negative" }),
    ]);
  });

  it("un nombre de más de 120 falla la fila, salvo el que el producto ya tenía", async () => {
    const { token, tenantId } = await registerAndLogin();
    const viejo = `Jarabe ${"x".repeat(230)}`;
    const importar = (content: string, dryRun = false) =>
      request(app.getHttpServer())
        .post("/products/import")
        .set("Authorization", bearer(token))
        .send({ content, dryRun })
        .expect(200);

    await importar(`sku,nombre\nLARGO-1,Jarabe\nJUSTO-1,${"a".repeat(120)}`);
    await prisma.withTenantContext(tenantId, (tx) =>
      tx.product.updateMany({ where: { sku: "LARGO-1" }, data: { name: viejo } }),
    );

    // La plantilla trae los productos con su nombre de hoy: subirla de vuelta
    // para cambiar otra cosa no puede pedir que se acorten.
    const igual = await importar(`sku,nombre,stock_minimo\nLARGO-1,${viejo},4`);
    expect(igual.body).toMatchObject({ valid: 1, failed: 0, imported: 1 });

    const report = await importar(
      `sku,nombre\nLARGO-1,${viejo}y\nNUEVO-1,${"a".repeat(121)}\nNUEVO-2,Corto`,
      true,
    );
    expect(report.body).toMatchObject({ valid: 1, failed: 2 });
    expect((report.body as { errors: ImportRowError[] }).errors).toEqual([
      expect.objectContaining({
        row: 2,
        field: "nombre",
        message: "Máximo 120 caracteres.",
        itemCode: "LARGO-1",
      }),
      expect.objectContaining({
        row: 3,
        field: "nombre",
        message: "Máximo 120 caracteres.",
        itemCode: "NUEVO-1",
      }),
    ]);
  });

  it("los errores del reporte llegan TRADUCIDOS, no como clave i18n", async () => {
    // El dry-run responde 200: su reporte no pasa por el filtro de excepciones,
    // así que si el service no tradujera, el usuario vería
    // `products.import_missing_required` en pantalla.
    const { token } = await registerAndLogin();
    const content = "sku,nombre\n,Sin código";

    const es = await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .set("Accept-Language", "es")
      .send({ content, dryRun: true })
      .expect(200);

    const error = (es.body as { errors: ImportRowError[] }).errors[0];
    expect(error?.message).not.toMatch(/^products\./);
    expect(error?.message).toContain("código");
    // La clave cruda sigue disponible para discriminar sin parsear texto.
    expect(error?.code).toBe("products.import_missing_required");
  });

  it("dos decimales entran sin problema, incluido el caso que rompe al punto flotante", async () => {
    const { token } = await registerAndLogin();

    // 1.15 * 100 = 114.99999999999999: una validación ingenua lo rechazaría.
    await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({ content: "sku,nombre,precio,costo\nDEC-2,Válido,1.15,0.01" })
      .expect(200);

    const list = await request(app.getHttpServer())
      .get("/products")
      .set("Authorization", bearer(token))
      .expect(200);
    expect((list.body as { items: { price: string }[] }).items[0]?.price).toBe("1.15");
  });

  describe("campos lookup: en la planilla va el CÓDIGO, adentro el id", () => {
    /**
     * Arma un subcatálogo con un registro y un campo lookup en productos que le
     * apunta. Devuelve lo necesario para verificar la traducción en los dos
     * sentidos.
     */
    async function setupLookup(token: string) {
      const catalogs = await request(app.getHttpServer())
        .get("/catalogs")
        .set("Authorization", bearer(token))
        .expect(200);
      const productsCatalog = (catalogs.body as { id: string; systemKey: string | null }[]).find(
        (catalog) => catalog.systemKey === "products",
      );

      const subcatalog = await request(app.getHttpServer())
        .post("/catalogs")
        .set("Authorization", bearer(token))
        .send({ name: `Proveedores ${randomUUID()}` })
        .expect(201);
      const subcatalogId = (subcatalog.body as { id: string }).id;

      const record = await request(app.getHttpServer())
        .post(`/catalogs/${subcatalogId}/records`)
        .set("Authorization", bearer(token))
        .send({ code: "ACME", attributes: {} })
        .expect(201);

      const field = await request(app.getHttpServer())
        .post(`/catalogs/${productsCatalog?.id}/fields`)
        .set("Authorization", bearer(token))
        .send({ label: "Proveedor", fieldType: "lookup", lookupCatalogId: subcatalogId })
        .expect(201);

      return {
        recordId: (record.body as { id: string }).id,
        catalogId: productsCatalog?.id as string,
        fieldId: (field.body as { id: string }).id,
      };
    }

    /**
     * Carlos (2026-09-12, producción): renombró el campo y la plantilla siguió
     * escribiendo `proveedor`, el nombre viejo — y los errores también. La
     * `key` es inmutable por diseño (es dónde vive el dato); lo que la persona
     * lee lleva la ETIQUETA de hoy. Los archivos ya descargados siguen
     * entrando: la key histórica se acepta igual.
     */
    describe("un campo renombrado", () => {
      const renombrar = async (token: string, catalogId: string, fieldId: string) =>
        request(app.getHttpServer())
          .patch(`/catalogs/${catalogId}/fields/${fieldId}`)
          .set("Authorization", bearer(token))
          .send({ label: "Vendedores" })
          .expect(200);

      it("la plantilla escribe el nombre NUEVO, no la key vieja", async () => {
        const { token } = await registerAndLogin();
        const { catalogId, fieldId } = await setupLookup(token);
        await renombrar(token, catalogId, fieldId);

        const template = await request(app.getHttpServer())
          .get("/products/import/template")
          .set("Authorization", bearer(token))
          .expect(200);

        expect(template.text).toContain("Vendedores");
        expect(template.text).not.toContain("proveedor");
      });

      it("el archivo YA descargado, con la key vieja, sigue importando", async () => {
        const { token } = await registerAndLogin();
        const { recordId, catalogId, fieldId } = await setupLookup(token);
        await renombrar(token, catalogId, fieldId);

        await request(app.getHttpServer())
          .post("/products/import")
          .set("Authorization", bearer(token))
          .send({ content: "sku,nombre,proveedor\nRN-1,Con el nombre viejo,ACME" })
          .expect(200);

        const list = await request(app.getHttpServer())
          .get("/products?search=RN-1")
          .set("Authorization", bearer(token))
          .expect(200);
        const detail = await request(app.getHttpServer())
          .get(`/products/${(list.body as { items: { id: string }[] }).items[0]?.id}`)
          .set("Authorization", bearer(token))
          .expect(200);
        // El dato sigue viviendo bajo la key: renombrar no movió nada.
        expect((detail.body as { attributes: Record<string, string> }).attributes.proveedor).toBe(
          recordId,
        );
      });

      it("el archivo NUEVO, con la etiqueta de hoy, importa igual", async () => {
        const { token } = await registerAndLogin();
        const { recordId, catalogId, fieldId } = await setupLookup(token);
        await renombrar(token, catalogId, fieldId);

        await request(app.getHttpServer())
          .post("/products/import")
          .set("Authorization", bearer(token))
          .send({ content: "sku,nombre,Vendedores\nRN-2,Con el nombre nuevo,ACME" })
          .expect(200);

        const list = await request(app.getHttpServer())
          .get("/products?search=RN-2")
          .set("Authorization", bearer(token))
          .expect(200);
        const detail = await request(app.getHttpServer())
          .get(`/products/${(list.body as { items: { id: string }[] }).items[0]?.id}`)
          .set("Authorization", bearer(token))
          .expect(200);
        expect((detail.body as { attributes: Record<string, string> }).attributes.proveedor).toBe(
          recordId,
        );
      });

      it("el error de fila nombra la columna como la persona la ve, no la key", async () => {
        const { token } = await registerAndLogin();
        const { catalogId, fieldId } = await setupLookup(token);
        await request(app.getHttpServer())
          .patch(`/catalogs/${catalogId}/fields/${fieldId}`)
          .set("Authorization", bearer(token))
          .send({ label: "Vendedores", required: true })
          .expect(200);

        const report = await request(app.getHttpServer())
          .post("/products/import")
          .set("Authorization", bearer(token))
          .send({ content: "sku,nombre\nRN-3,Sin la columna", dryRun: true })
          .expect(200);

        expect((report.body as { errors: { field?: string }[] }).errors[0]).toMatchObject({
          row: 2,
          field: "Vendedores",
        });
      });

      it("mayúsculas distintas en el encabezado no tiran la columna entera", async () => {
        const { token } = await registerAndLogin();
        const { recordId } = await setupLookup(token);

        await request(app.getHttpServer())
          .post("/products/import")
          .set("Authorization", bearer(token))
          .send({ content: "sku,nombre,Proveedor\nRN-4,Con mayúscula,ACME" })
          .expect(200);

        const list = await request(app.getHttpServer())
          .get("/products?search=RN-4")
          .set("Authorization", bearer(token))
          .expect(200);
        const detail = await request(app.getHttpServer())
          .get(`/products/${(list.body as { items: { id: string }[] }).items[0]?.id}`)
          .set("Authorization", bearer(token))
          .expect(200);
        expect((detail.body as { attributes: Record<string, string> }).attributes.proveedor).toBe(
          recordId,
        );
      });
    });

    it("la plantilla muestra el código, NUNCA el uuid del registro", async () => {
      const { token } = await registerAndLogin();
      const { recordId } = await setupLookup(token);

      await request(app.getHttpServer())
        .post("/products")
        .set("Authorization", bearer(token))
        .send({ sku: "LK-1", name: "Con proveedor", attributes: { proveedor: recordId } })
        .expect(201);

      const template = await request(app.getHttpServer())
        .get("/products/import/template")
        .set("Authorization", bearer(token))
        .expect(200);

      expect(template.text).toContain("ACME");
      // Lo que Carlos vio en su planilla y no debe volver a ver.
      expect(template.text).not.toContain(recordId);
    });

    it("subir el código lo resuelve al id internamente", async () => {
      const { token } = await registerAndLogin();
      const { recordId } = await setupLookup(token);

      await request(app.getHttpServer())
        .post("/products/import")
        .set("Authorization", bearer(token))
        .send({ content: "sku,nombre,proveedor\nLK-2,Importado,ACME" })
        .expect(200);

      const list = await request(app.getHttpServer())
        .get("/products?search=LK-2")
        .set("Authorization", bearer(token))
        .expect(200);
      const detail = await request(app.getHttpServer())
        .get(`/products/${(list.body as { items: { id: string }[] }).items[0]?.id}`)
        .set("Authorization", bearer(token))
        .expect(200);

      // Adentro sigue siendo el id: renombrar el código no rompe el producto.
      expect((detail.body as { attributes: Record<string, string> }).attributes.proveedor).toBe(
        recordId,
      );
    });

    it("un código en otra caja (ACME vs acme) se resuelve igual: es un typo, no otro registro", async () => {
      const { token } = await registerAndLogin();
      const { recordId } = await setupLookup(token);

      await request(app.getHttpServer())
        .post("/products/import")
        .set("Authorization", bearer(token))
        .send({ content: "sku,nombre,proveedor\nLK-3,Importado,acme" })
        .expect(200);

      const list = await request(app.getHttpServer())
        .get("/products?search=LK-3")
        .set("Authorization", bearer(token))
        .expect(200);
      const detail = await request(app.getHttpServer())
        .get(`/products/${(list.body as { items: { id: string }[] }).items[0]?.id}`)
        .set("Authorization", bearer(token))
        .expect(200);

      expect((detail.body as { attributes: Record<string, string> }).attributes.proveedor).toBe(
        recordId,
      );
    });

    it("un código que no existe falla la FILA, con el campo señalado", async () => {
      const { token } = await registerAndLogin();
      await setupLookup(token);

      const report = await request(app.getHttpServer())
        .post("/products/import")
        .set("Authorization", bearer(token))
        .send({ content: "sku,nombre,proveedor\nLK-4,Importado,NO-EXISTE", dryRun: true })
        .expect(200);

      expect(report.body).toMatchObject({ valid: 0, failed: 1 });
      expect((report.body as { errors: ImportRowError[] }).errors[0]).toMatchObject({
        row: 2,
        field: "proveedor",
        code: "catalogs.lookup_value_not_found",
      });
    });
  });

  /**
   * Carlos (2026-09-01): «Fila 2: esa unidad no existe» obliga a abrir el
   * Excel y contar filas. Con el código interno al lado, la fila se encuentra
   * con un Ctrl+F. Viaja como dato aparte (`itemCode`) y no pegado al
   * mensaje: el front decide cómo pintarlo.
   */
  it("cada error de fila dice el código interno del producto", async () => {
    const { token } = await registerAndLogin();

    const report = await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({
        content: "sku,nombre,unidad_base\nCODINT001,Sin unidad,quintal\n,Sin código,unit",
        dryRun: true,
      })
      .expect(200);

    const errors = (report.body as { errors: ImportRowError[] }).errors;
    expect(errors[0]).toMatchObject({
      row: 2,
      itemCode: "CODINT001",
      code: "products.unknown_unit",
    });
    // Sin código no hay qué decir: el campo simplemente no viene, no viene vacío.
    expect(errors[1]).toMatchObject({ row: 3, code: "products.import_missing_required" });
    expect(errors[1]).not.toHaveProperty("itemCode");
  });

  it("los productos importados nacen con su presentación base y su precio", async () => {
    const { token } = await registerAndLogin();

    await request(app.getHttpServer())
      .post("/products/import")
      .set("Authorization", bearer(token))
      .send({ content: "sku,nombre,precio,unidad_base\nGR-1,Café molido,120,gr" })
      .expect(200);

    const list = await request(app.getHttpServer())
      .get("/products")
      .set("Authorization", bearer(token))
      .expect(200);
    const item = (list.body as { items: { id: string; price: string }[] }).items[0];
    expect(item?.price).toBe("120");

    const detail = await request(app.getHttpServer())
      .get(`/products/${item?.id}`)
      .set("Authorization", bearer(token))
      .expect(200);
    // `gr` es categoría weight: admite decimales.
    expect(
      (detail.body as { presentations: { allowFractionalInput: boolean }[] }).presentations[0]
        ?.allowFractionalInput,
    ).toBe(true);
  });

  /**
   * F3-LOTS-01 — la columna `controla_lotes` de la planilla.
   *
   * Importante: la importación escribe con `tx.product.update` DIRECTO, así
   * que no pasa por la guarda de `ProductsService.update`. Sin una validación
   * propia acá, una planilla podría apagar el control de lote de un producto
   * CON saldo y romper en silencio la invariante que sostiene el ledger —
   * justo lo que el 409 del formulario evita.
   */
  describe("F3-LOTS-01 — columna controla_lotes", () => {
    it("la plantilla ofrece la columna", async () => {
      const { token } = await registerAndLogin();

      const template = await request(app.getHttpServer())
        .get("/products/import/template")
        .set("Authorization", bearer(token))
        .expect(200);

      expect(template.text).toContain("controla_lotes");
    });

    it("enciende el control de lote desde la planilla", async () => {
      const { token } = await registerAndLogin();

      await request(app.getHttpServer())
        .post("/products/import")
        .set("Authorization", bearer(token))
        .send({ content: "sku,nombre,controla_lotes\nLOT-IMP,Suero,si" })
        .expect(200);

      const list = await request(app.getHttpServer())
        .get("/products?query=LOT-IMP")
        .set("Authorization", bearer(token))
        .expect(200);
      const id = (list.body as { items: { id: string }[] }).items[0]?.id;

      const detail = await request(app.getHttpServer())
        .get(`/products/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);

      expect((detail.body as { tracksLots: boolean }).tracksLots).toBe(true);
    });

    /** Sin la columna, un producto que ya lo tenía encendido NO se apaga. */
    it("omitir la columna no cambia lo que ya estaba", async () => {
      const { token } = await registerAndLogin();
      await request(app.getHttpServer())
        .post("/products/import")
        .set("Authorization", bearer(token))
        .send({ content: "sku,nombre,controla_lotes\nKEEP-1,Se mantiene,si" })
        .expect(200);

      await request(app.getHttpServer())
        .post("/products/import")
        .set("Authorization", bearer(token))
        .send({ content: "sku,nombre,precio\nKEEP-1,Se mantiene,12" })
        .expect(200);

      const list = await request(app.getHttpServer())
        .get("/products?query=KEEP-1")
        .set("Authorization", bearer(token))
        .expect(200);
      const id = (list.body as { items: { id: string }[] }).items[0]?.id;
      const detail = await request(app.getHttpServer())
        .get(`/products/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);

      expect((detail.body as { tracksLots: boolean }).tracksLots).toBe(true);
    });

    it("apagarlo por planilla CON saldo por lote falla en su fila, no en silencio", async () => {
      const { token, tenantId } = await registerAndLogin();
      await request(app.getHttpServer())
        .post("/products/import")
        .set("Authorization", bearer(token))
        .send({ content: "sku,nombre,controla_lotes\nBLOCK-1,Con saldo,si" })
        .expect(200);

      const list = await request(app.getHttpServer())
        .get("/products?query=BLOCK-1")
        .set("Authorization", bearer(token))
        .expect(200);
      const id = (list.body as { items: { id: string }[] }).items[0]?.id as string;
      await prisma.withTenantContext(tenantId, async (tx) => {
        const warehouse = await tx.warehouse.create({
          data: {
            tenantId,
            code: `WH-${Math.random().toString(36).slice(2, 10)}`,
            name: `Imp ${randomUUID().slice(0, 8)}`,
          },
        });
        const lot = await tx.productLot.create({
          data: { tenantId, productId: id, lotCode: "st10" },
        });
        await tx.stockLot.create({
          data: { tenantId, lotId: lot.id, warehouseId: warehouse.id, quantity: 4 },
        });
      });

      const result = await request(app.getHttpServer())
        .post("/products/import")
        .set("Authorization", bearer(token))
        .send({ content: "sku,nombre,controla_lotes\nBLOCK-1,Con saldo,no" })
        // 400 y no 200: la importación es TODO O NADA sin `skipErrors`, y este
        // error entra por la misma puerta que los demás en vez de inventar un
        // camino propio.
        .expect(400);

      const body = result.body as {
        report: { failed: number; errors: { row: number; field?: string; code?: string }[] };
      };
      expect(body.report.failed).toBe(1);
      expect(body.report.errors[0]).toEqual(
        expect.objectContaining({
          row: 2,
          field: "controla_lotes",
          code: "products.lots_in_stock",
        }),
      );
    });
  });
});
