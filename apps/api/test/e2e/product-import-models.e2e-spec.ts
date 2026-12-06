import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import type { ProductModelDetail, ProductModelPage } from "@sellpoint/shared";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { parseSpreadsheet } from "../../src/common/spreadsheet/spreadsheet";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import type { ImportReport } from "../../src/modules/products/import.service";
import {
  bearer,
  makePlatformAdmin,
  registerTenant,
  setTenantMarket,
  type TenantFixture,
} from "./support/billing-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-VARIANT-07 — la planilla de productos con modelos, tallas y colores.
 *
 * «Encendido» es lo mismo que en el web: el plan trae el módulo `variants`
 * (todo negocio nuevo nace en prueba Plus) y el dueño encendió «Usar modelos
 * con tallas y colores» (`tenants.uses_variants`). Solo así la plantilla trae
 * las columnas del modelo y la importación las lee. Sin el módulo, ni la
 * plantilla ni la importación cambian nada.
 *
 * Cada renglón con modelo es UNA variante: un producto completo que nace por
 * la MISMA alta que usa `POST /product-models` (invariante 5).
 */
describe("Planilla de productos con modelos (F10-VARIANT-07)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: TenantFixture;
  const http = () => request(app.getHttpServer());

  const COLUMNAS_ES = [
    "codigo_de_barras",
    "sku",
    "nombre",
    "unidad_base",
    "costo",
    "precio",
    "stock_minimo",
    "ubicacion",
    "controla_lotes",
    "es_compuesto",
    "impuesto",
  ];
  const COLUMNAS_EN = [
    "barcode",
    "sku",
    "name",
    "base_unit",
    "cost",
    "price",
    "min_stock",
    "location",
    "tracks_lots",
    "is_composite",
    "tax",
  ];
  const MODELO_ES = [
    "codigo_de_modelo",
    "nombre_de_modelo",
    "eje_1",
    "valor_1",
    "eje_2",
    "valor_2",
  ];
  const MODELO_EN = ["model_code", "model_name", "axis_1", "value_1", "axis_2", "value_2"];

  /** Enciende «Usar modelos con tallas y colores», como lo hace el dueño en Mi perfil. */
  const encender = async (negocio: TenantFixture) => {
    await http()
      .patch("/tenants/me")
      .set("Authorization", bearer(negocio.token))
      .send({ usesVariants: true })
      .expect(200);
  };

  /** Un negocio en prueba Plus con los modelos encendidos. */
  const negocioConModelos = async (prefix: string, locale: "es" | "en" = "es") => {
    const negocio = await registerTenant(app, prefix, { locale });
    await encender(negocio);
    return negocio;
  };

  const importar = (
    negocio: TenantFixture,
    content: string,
    opciones: { dryRun?: boolean; skipErrors?: boolean; format?: "csv" | "xlsx" } = {},
  ) =>
    http()
      .post("/products/import")
      .set("Authorization", bearer(negocio.token))
      .send({ content, ...opciones });

  /** La plantilla ya leída, como la lee la importación: renglón por renglón. */
  const plantilla = async (negocio: TenantFixture, format: "csv" | "xlsx" = "csv") => {
    const res = await http()
      .get(`/products/import/template${format === "xlsx" ? "?format=xlsx" : ""}`)
      .set("Authorization", bearer(negocio.token))
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on("data", (c: Buffer) => chunks.push(c));
        r.on("end", () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    const cuerpo = res.body as Buffer;
    const contenido = format === "csv" ? cuerpo.toString("utf8") : cuerpo.toString("base64");
    return { contenido, filas: await parseSpreadsheet(contenido, format) };
  };

  const modelos = async (negocio: TenantFixture) => {
    const res = await http()
      .get("/product-models")
      .set("Authorization", bearer(negocio.token))
      .expect(200);
    return (res.body as ProductModelPage).items;
  };

  const modelo = async (negocio: TenantFixture, id: string) => {
    const res = await http()
      .get(`/product-models/${id}`)
      .set("Authorization", bearer(negocio.token))
      .expect(200);
    return res.body as ProductModelDetail;
  };

  const modeloPorCodigo = async (negocio: TenantFixture, code: string) => {
    const encontrado = (await modelos(negocio)).find((m) => m.code === code);
    if (!encontrado) throw new Error(`no existe el modelo ${code}`);
    return modelo(negocio, encontrado.id);
  };

  const productosDe = (negocio: TenantFixture) =>
    prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.product.findMany({
        orderBy: { sku: "asc" },
        select: {
          sku: true,
          name: true,
          modelId: true,
          variantValue1: true,
          variantValue2: true,
          presentations: { where: { isDefaultSale: true }, select: { price: true } },
        },
      }),
    );

  /** Un modelo dado de alta por el API, como lo haría la pantalla. */
  const altaPorApi = async (negocio: TenantFixture, cuerpo: object) => {
    const res = await http()
      .post("/product-models")
      .set("Authorization", bearer(negocio.token))
      .send(cuerpo)
      .expect(201);
    return res.body as ProductModelDetail;
  };

  const tenisPorApi = (negocio: TenantFixture) =>
    altaPorApi(negocio, {
      code: "TENRUN",
      name: "Tenis Runner",
      axes: [
        { name: "Talla", values: ["26", "27"] },
        { name: "Color", values: ["Negro"] },
      ],
      price: 899,
    });

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await startTestApp(app);
    prisma = app.get(PrismaService);

    admin = await registerTenant(app, "import-models-admin");
    await makePlatformAdmin(app, prisma, admin);
  });

  afterAll(async () => {
    await app.close();
  });

  describe("la plantilla", () => {
    it("sin el módulo encendido no cambia: ni con el interruptor apagado ni con un plan sin modelos", async () => {
      // Prueba Plus: el plan trae el módulo, pero el interruptor nace apagado.
      const apagado = await registerTenant(app, "import-models-off");
      expect((await plantilla(apagado)).filas[0]).toEqual(COLUMNAS_ES);

      // Pro no trae el módulo: aunque la columna diga «encendido», no cuenta.
      const pro = await registerTenant(app, "import-models-pro");
      await setTenantMarket(prisma, pro.tenantId, "MX");
      await http()
        .patch(`/admin/billing/tenants/${pro.tenantId}/subscription`)
        .set("Authorization", bearer(admin.token))
        .send({ planCode: "pro", reason: "e2e planilla con modelos en Pro" })
        .expect(200);
      await prisma.tenant.update({ where: { id: pro.tenantId }, data: { usesVariants: true } });
      expect((await plantilla(pro)).filas[0]).toEqual(COLUMNAS_ES);
    });

    it("con el módulo encendido trae las columnas del modelo después de las de siempre, en español y en inglés", async () => {
      const es = await negocioConModelos("import-models-es");
      expect((await plantilla(es)).filas[0]).toEqual([...COLUMNAS_ES, ...MODELO_ES]);

      const en = await negocioConModelos("import-models-en", "en");
      expect((await plantilla(en)).filas[0]).toEqual([...COLUMNAS_EN, ...MODELO_EN]);
    });

    it("cada variante sale con su modelo, sus ejes y sus valores; un producto sin modelo, con esas celdas vacías", async () => {
      const negocio = await negocioConModelos("import-models-rows");
      await tenisPorApi(negocio);
      await http()
        .post("/products")
        .set("Authorization", bearer(negocio.token))
        .send({ sku: "SUELTO-1", name: "Calcetas", baseUnit: "unit", price: 49 })
        .expect(201);

      const { filas } = await plantilla(negocio);
      const [encabezado, ...cuerpo] = filas;
      const celdas = (sku: string) => {
        const fila = cuerpo.find((f) => f[1] === sku);
        if (!fila) throw new Error(`la plantilla no trae ${sku}`);
        return Object.fromEntries((encabezado ?? []).map((columna, i) => [columna, fila[i]]));
      };

      expect(celdas("TENRUN-26-NEGRO")).toMatchObject({
        nombre: "Tenis Runner · 26 · Negro",
        precio: "899",
        codigo_de_modelo: "TENRUN",
        nombre_de_modelo: "Tenis Runner",
        eje_1: "Talla",
        valor_1: "26",
        eje_2: "Color",
        valor_2: "Negro",
      });
      expect(celdas("SUELTO-1")).toMatchObject({
        nombre: "Calcetas",
        codigo_de_modelo: "",
        nombre_de_modelo: "",
        eje_1: "",
        valor_1: "",
        eje_2: "",
        valor_2: "",
      });
    });

    it("la plantilla de un negocio con modelos se vuelve a subir tal cual: todo se actualiza, nada se duplica", async () => {
      const negocio = await negocioConModelos("import-models-roundtrip");
      await tenisPorApi(negocio);

      const { contenido } = await plantilla(negocio, "xlsx");
      const res = await importar(negocio, contenido, { format: "xlsx" }).expect(200);

      expect(res.body).toMatchObject({ valid: 2, failed: 0, created: 0, updated: 2, imported: 2 });
      expect((await modeloPorCodigo(negocio, "TENRUN")).variants).toHaveLength(2);
      expect(await modelos(negocio)).toHaveLength(1);
    });

    it("sin productos, enseña también un renglón de un modelo, que se importa sin errores", async () => {
      const negocio = await negocioConModelos("import-models-example");
      const { contenido, filas } = await plantilla(negocio);
      const [encabezado, ...cuerpo] = filas;
      const conModelo = cuerpo.filter((f) => f[(encabezado ?? []).indexOf("codigo_de_modelo")]);
      expect(conModelo).toHaveLength(1);

      // El renglón de la variante es el 3: el 2 es el del producto suelto, que
      // ya existía y no es asunto de esta prueba.
      const res = await importar(negocio, contenido, { dryRun: true }).expect(200);
      const reporte = res.body as ImportReport;
      expect(reporte.errors.filter((error) => error.row === 3)).toEqual([]);
      expect(reporte.valid + reporte.failed).toBe(cuerpo.length);
      expect(conModelo[0]?.slice(1, 3)).toEqual(["PLAYERA-M-NEGRO", "Playera básica · M · Negro"]);
    });
  });

  describe("la importación", () => {
    it("una planilla con 2 modelos de 4 tallas crea 2 modelos y 8 productos", async () => {
      const negocio = await negocioConModelos("import-models-two");
      const content = [
        "sku,nombre,precio,codigo_de_modelo,nombre_de_modelo,eje_1,valor_1",
        ",,499,PANT,Pantalón de mezclilla,Talla,28",
        ",,499,PANT,Pantalón de mezclilla,Talla,30",
        ",,529,PANT,Pantalón de mezclilla,Talla,32",
        ",,529,PANT,Pantalón de mezclilla,Talla,34",
        ",,899,TENRUN,Tenis Runner,Talla,25",
        ",,899,TENRUN,Tenis Runner,Talla,26",
        ",,899,TENRUN,Tenis Runner,Talla,27",
        ",,949,TENRUN,Tenis Runner,Talla,28",
      ].join("\n");

      const previo = await importar(negocio, content, { dryRun: true }).expect(200);
      expect(previo.body).toMatchObject({ valid: 8, failed: 0, created: 8, updated: 0 });
      expect(await modelos(negocio)).toHaveLength(0);

      const res = await importar(negocio, content).expect(200);
      expect(res.body).toMatchObject({ valid: 8, failed: 0, created: 8, imported: 8 });

      expect((await modelos(negocio)).map((m) => [m.code, m.variantCount])).toEqual([
        ["PANT", 4],
        ["TENRUN", 4],
      ]);
      const pantalon = await modeloPorCodigo(negocio, "PANT");
      expect(pantalon).toMatchObject({
        name: "Pantalón de mezclilla",
        axes: [{ name: "Talla", values: ["28", "30", "32", "34"] }],
      });
      expect(pantalon.variants.map((v) => [v.sku, v.name, v.price])).toEqual([
        ["PANT-28", "Pantalón de mezclilla · 28", "499"],
        ["PANT-30", "Pantalón de mezclilla · 30", "499"],
        ["PANT-32", "Pantalón de mezclilla · 32", "529"],
        ["PANT-34", "Pantalón de mezclilla · 34", "529"],
      ]);

      const productos = await productosDe(negocio);
      expect(productos).toHaveLength(8);
      expect(productos.every((p) => p.modelId !== null)).toBe(true);
    });

    it("cada variante nace por la MISMA alta que un producto: su rastro products.create y su presentación base", async () => {
      const negocio = await negocioConModelos("import-models-same-door");
      const content = [
        "codigo_de_barras,sku,nombre,precio,codigo_de_modelo,nombre_de_modelo,eje_1,valor_1,eje_2,valor_2",
        "7501234567893,,,250,PLAY,Playera básica,Talla,M,Color,Negro",
        ",PLAY-G-BLANCA,Playera blanca grande,260,PLAY,Playera básica,Talla,G,Color,Blanco",
      ].join("\n");

      await importar(negocio, content).expect(200);

      const rastros = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.auditLog.findMany({
          where: {
            tenantId: negocio.tenantId,
            action: { in: ["products.create", "products.import"] },
          },
          select: { action: true },
        }),
      );
      expect(rastros.filter((r) => r.action === "products.create")).toHaveLength(2);
      expect(rastros.filter((r) => r.action === "products.import")).toHaveLength(1);

      const playera = await modeloPorCodigo(negocio, "PLAY");
      expect(playera.axes).toEqual([
        { name: "Talla", values: ["M", "G"] },
        { name: "Color", values: ["Negro", "Blanco"] },
      ]);
      // El sku y el nombre vacíos salen del modelo; los escritos se respetan.
      expect(playera.variants.map((v) => [v.sku, v.name, v.values, v.price, v.barcode])).toEqual([
        ["PLAY-M-NEGRO", "Playera básica · M · Negro", ["M", "Negro"], "250", "7501234567893"],
        ["PLAY-G-BLANCA", "Playera blanca grande", ["G", "Blanco"], "260", null],
      ]);
    });

    it("si el modelo ya existe, le agrega las combinaciones nuevas y actualiza las que ya tiene", async () => {
      const negocio = await negocioConModelos("import-models-extend");
      await tenisPorApi(negocio);
      const content = [
        "sku,nombre,precio,codigo_de_modelo,nombre_de_modelo,eje_1,valor_1,eje_2,valor_2",
        // Ya existe: actualiza su precio. La escritura del valor no importa.
        "TENRUN-26-NEGRO,Tenis Runner · 26 · Negro,950,TENRUN,,talla,26,color,negro",
        ",,999,TENRUN,,Talla,28,Color,negro",
        ",,899,TENRUN,,Talla,26,Color,Blanco",
      ].join("\n");

      const res = await importar(negocio, content).expect(200);
      expect(res.body).toMatchObject({ failed: 0, created: 2, updated: 1, imported: 3 });

      const tenis = await modeloPorCodigo(negocio, "TENRUN");
      // Los valores nuevos van al final y con la escritura que ya tenía el modelo.
      expect(tenis.axes).toEqual([
        { name: "Talla", values: ["26", "27", "28"] },
        { name: "Color", values: ["Negro", "Blanco"] },
      ]);
      expect(tenis.variants.map((v) => [v.sku, v.price])).toEqual([
        ["TENRUN-26-NEGRO", "950"],
        ["TENRUN-26-BLANCO", "899"],
        ["TENRUN-27-NEGRO", "899"],
        ["TENRUN-28-NEGRO", "999"],
      ]);
      expect(await modelos(negocio)).toHaveLength(1);
    });

    it("una combinación repetida queda con su error de renglón, como los demás errores", async () => {
      const negocio = await negocioConModelos("import-models-repeated");
      await tenisPorApi(negocio);
      const content = [
        "sku,nombre,codigo_de_modelo,nombre_de_modelo,eje_1,valor_1,eje_2,valor_2",
        ",,GORRA,Gorra,Color,Rojo,,",
        // Repetida dentro del archivo, escrita de otra forma.
        "GORRA-OTRA,,GORRA,Gorra,Color,ROJO,,",
        // Ya la tiene el modelo, con otro código interno.
        "OTRO-26,,TENRUN,,Talla,26,Color,Negro",
        ",,GORRA,Gorra,Color,Azul,,",
      ].join("\n");

      const res = await importar(negocio, content, { dryRun: true }).expect(200);
      const reporte = res.body as ImportReport;
      expect(reporte).toMatchObject({ valid: 2, failed: 2, created: 2 });
      expect(reporte.errors).toEqual([
        {
          row: 3,
          field: "valor_1",
          code: "products.import_model_combination_repeated",
          message: "Esa combinación ya está en el modelo «GORRA».",
          itemCode: "GORRA-OTRA",
        },
        {
          row: 4,
          field: "valor_1",
          code: "products.import_model_combination_repeated",
          message: "Esa combinación ya está en el modelo «TENRUN».",
          itemCode: "OTRO-26",
        },
      ]);

      // Sin skipErrors es todo o nada, como siempre.
      await importar(negocio, content).expect(400);
      expect(await modelos(negocio)).toHaveLength(1);
    });

    it("un eje que no corresponde al modelo, o que le falta, queda con su error de renglón", async () => {
      const negocio = await negocioConModelos("import-models-axes");
      await tenisPorApi(negocio);
      const content = [
        "sku,nombre,codigo_de_modelo,nombre_de_modelo,eje_1,valor_1,eje_2,valor_2",
        // El modelo tiene Talla y Color: Medida no es suyo.
        ",,TENRUN,,Medida,30,Color,Negro",
        // Le falta el segundo eje que el modelo sí tiene.
        ",,TENRUN,,Talla,29,,",
        // El modelo nuevo nace con los ejes de su primer renglón…
        ",,GORRA,Gorra,Color,Rojo,,",
        // …y los demás renglones tienen que traer los mismos.
        ",,GORRA,Gorra,Talla,Única,,",
        // Una talla sin su valor.
        ",,GORRA,Gorra,Color,,,",
        // Un modelo nuevo necesita su nombre.
        ",,CINTO,,Talla,90,,",
        // Las columnas del modelo sin su código.
        "SIN-CODIGO,Sin código,,,Talla,30,,",
      ].join("\n");

      const res = await importar(negocio, content, { dryRun: true }).expect(200);
      const reporte = res.body as ImportReport;
      expect(reporte.errors.map((e) => [e.row, e.field, e.code])).toEqual([
        [2, "eje_1", "products.import_model_axis_mismatch"],
        [3, "eje_2", "products.import_model_axis_mismatch"],
        [5, "eje_1", "products.import_model_axis_mismatch"],
        [6, "valor_1", "products.import_model_axis_missing"],
        [7, "nombre_de_modelo", "products.import_model_name_missing"],
        [8, "codigo_de_modelo", "products.import_model_code_missing"],
      ]);
      expect(reporte.errors[0]?.message).toBe(
        "El modelo «TENRUN» tiene estos ejes: Talla, Color. Escríbelos igual en este renglón.",
      );
      expect(reporte).toMatchObject({ valid: 1, failed: 6 });
    });

    it("un código interno que ya es de un producto sin modelo no se vuelve variante: error de renglón", async () => {
      const negocio = await negocioConModelos("import-models-loose-sku");
      await http()
        .post("/products")
        .set("Authorization", bearer(negocio.token))
        .send({ sku: "GORRA-ROJO", name: "Gorra roja", baseUnit: "unit" })
        .expect(201);

      const res = await importar(
        negocio,
        "sku,nombre,codigo_de_modelo,nombre_de_modelo,eje_1,valor_1\n,,GORRA,Gorra,Color,Rojo",
        { dryRun: true },
      ).expect(200);
      expect((res.body as ImportReport).errors).toEqual([
        expect.objectContaining({
          row: 2,
          field: "sku",
          code: "products.import_model_not_variant",
          itemCode: "GORRA-ROJO",
        }),
      ]);
    });

    it("un renglón sin modelo se importa igual que hoy, junto a los que sí lo traen", async () => {
      const negocio = await negocioConModelos("import-models-loose");
      const content = [
        "sku,nombre,precio,codigo_de_modelo,nombre_de_modelo,eje_1,valor_1",
        "CALC-1,Calcetas,49,,,,",
        ",,199,GORRA,Gorra,Color,Rojo",
      ].join("\n");

      const res = await importar(negocio, content).expect(200);
      expect(res.body).toMatchObject({ failed: 0, created: 2, imported: 2 });

      const productos = await productosDe(negocio);
      expect(productos.map((p) => [p.sku, p.name, p.modelId === null, p.variantValue1])).toEqual([
        ["CALC-1", "Calcetas", true, null],
        ["GORRA-ROJO", "Gorra · Rojo", false, "Rojo"],
      ]);
      expect(productos[0]?.presentations[0]?.price?.toString()).toBe("49");
    });

    it("sin el módulo encendido, las columnas del modelo se ignoran: los renglones se importan como siempre", async () => {
      const negocio = await registerTenant(app, "import-models-ignored");
      const content = [
        "sku,nombre,precio,codigo_de_modelo,nombre_de_modelo,eje_1,valor_1",
        "GORRA-1,Gorra roja,199,GORRA,Gorra,Color,Rojo",
        ",,199,GORRA,Gorra,Color,Azul",
      ].join("\n");

      const res = await importar(negocio, content, { skipErrors: true }).expect(200);
      expect(res.body).toMatchObject({ valid: 1, failed: 1, created: 1, imported: 1 });
      expect((res.body as ImportReport).errors).toEqual([
        expect.objectContaining({ row: 3, code: "products.import_missing_required" }),
      ]);

      const productos = await productosDe(negocio);
      expect(productos.map((p) => [p.sku, p.name, p.modelId])).toEqual([
        ["GORRA-1", "Gorra roja", null],
      ]);
      const modelosEnBase = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.productModel.count({ where: { tenantId: negocio.tenantId } }),
      );
      expect(modelosEnBase).toBe(0);
    });
  });
});
