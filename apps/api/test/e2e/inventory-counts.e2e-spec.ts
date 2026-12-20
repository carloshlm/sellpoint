import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { parseSpreadsheet } from "../../src/common/spreadsheet/spreadsheet";
import type { Prisma } from "../../src/generated/prisma/client";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { TokenService } from "../../src/modules/auth/services/token.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { extractTokenFromLink } from "./support/extract-token-from-link";
import { startTestApp } from "./support/start-test-app";

/**
 * F3-COUNT — el inventario físico.
 *
 * **El conteo es un documento con folio (`INV`) y borrador**, como la entrada
 * y la salida: se baja la plantilla, se sube lo contado a sus líneas, se mira
 * la reconciliación —que es la previa del borrador— y solo `inventory:manage`
 * aprueba. Que sea un borrador es lo que permite cerrar el sistema a mitad de
 * un conteo de 500 líneas y retomarlo por folio, que es exactamente cuando
 * más importa.
 */
describe("Inventario físico (F3-COUNT)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const OWNER_PASSWORD = "twelve-characters";

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  const bearer = (t: string) => `Bearer ${t}`;

  async function registerAndLogin(): Promise<{ token: string; tenantId: string }> {
    const email = `owner-${randomUUID()}@example.com`;
    const registered = await request(app.getHttpServer())
      .post("/auth/register-tenant")
      .send({
        tenantName: `Tenant count ${randomUUID()}`,
        email,
        password: OWNER_PASSWORD,
        firstName: "Ana",
        lastName: "Pérez",
        locale: "es",
      })
      .expect(201);

    const mailer = app.get<NoopMailer>(MAILER);
    const link = extractTokenFromLink(mailer.sent.find((m) => m.to === email)?.vars.link);
    await request(app.getHttpServer()).post("/auth/verify-email").send({ token: link }).expect(200);

    const login = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ email, password: OWNER_PASSWORD })
      .expect(200);

    return {
      token: (login.body as { accessToken: string }).accessToken,
      tenantId: (registered.body as { tenantId: string }).tenantId,
    };
  }

  /**
   * El escenario del Excel de Carlos: un producto simple con saldo, uno con
   * TRES lotes en distintas ubicaciones, un compuesto (que no se cuenta) y uno
   * con lotes pero sin saldo todavía.
   */
  async function escenario() {
    const { token, tenantId } = await registerAndLogin();
    const datos = await prisma.withTenantContext(tenantId, async (tx) => {
      // F9-SUPPCAT-01: los sku viven en MAYÚSCULAS; el hex del uuid es minúsculo.
      const stamp = randomUUID().slice(0, 6).toUpperCase();
      const warehouse = await tx.warehouse.create({
        data: {
          tenantId,
          code: `WH-${Math.random().toString(36).slice(2, 10)}`,
          name: `Central ${stamp}`,
        },
      });

      const [simple, conLotes, compuesto, sinSaldo] = await Promise.all([
        tx.product.create({ data: { tenantId, sku: `SIM-${stamp}`, name: "Jabón" } }),
        tx.product.create({
          data: { tenantId, sku: `LOT-${stamp}`, name: "Suero", tracksLots: true },
        }),
        tx.product.create({
          data: { tenantId, sku: `CMP-${stamp}`, name: "Kit", isComposite: true },
        }),
        tx.product.create({
          data: { tenantId, sku: `NEW-${stamp}`, name: "Recién marcado", tracksLots: true },
        }),
      ]);

      await tx.stockByWarehouse.create({
        data: { tenantId, productId: simple.id, warehouseId: warehouse.id, quantity: 40 },
      });

      // Los códigos están elegidos para que el orden ALFABÉTICO sea el
      // INVERSO del cronológico: si alguien ordenara por código, este
      // escenario lo delata. (Con códigos "naturales" como st10/st30/st60 los
      // dos órdenes coinciden y el test no probaría nada.)
      const [st30, st10, st60] = await Promise.all([
        tx.productLot.create({
          data: {
            tenantId,
            productId: conLotes.id,
            lotCode: "BBB-SEP",
            expiresAt: new Date("2026-09-30"),
          },
        }),
        tx.productLot.create({
          data: {
            tenantId,
            productId: conLotes.id,
            lotCode: "ZZZ-JUL",
            expiresAt: new Date("2026-07-01"),
          },
        }),
        tx.productLot.create({
          data: {
            tenantId,
            productId: conLotes.id,
            lotCode: "AAA-DIC",
            expiresAt: new Date("2026-12-31"),
          },
        }),
      ]);
      await tx.stockLot.createMany({
        data: [
          { tenantId, lotId: st30.id, warehouseId: warehouse.id, location: "A-1", quantity: 20 },
          { tenantId, lotId: st10.id, warehouseId: warehouse.id, location: "B-2", quantity: 9 },
          { tenantId, lotId: st60.id, warehouseId: warehouse.id, location: "C-3", quantity: 1 },
        ],
      });
      await tx.stockByWarehouse.create({
        data: { tenantId, productId: conLotes.id, warehouseId: warehouse.id, quantity: 30 },
      });

      return {
        warehouseId: warehouse.id,
        simpleSku: simple.sku,
        lotesSku: conLotes.sku,
        compuestoSku: compuesto.sku,
        sinSaldoSku: sinSaldo.sku,
        simpleId: simple.id,
        lotesId: conLotes.id,
      };
    });
    return { token, tenantId, ...datos };
  }

  /**
   * Un token con `inventory:movement` pero SIN `inventory:manage`: el operario
   * que captura conteos todos los días. Sin ese permiso intermedio, el test
   * del 403 pasaría por el motivo equivocado.
   */
  async function tokenSinManage(tenantId: string): Promise<string> {
    const tokenService = app.get(TokenService);
    const userId = await prisma.withTenantContext(tenantId, async (tx) => {
      const owner = await tx.user.findFirstOrThrow({ select: { id: true } });
      return owner.id;
    });
    return tokenService.signAccessToken({
      sub: userId,
      tenantId,
      permissions: ["inventory:read", "inventory:movement"],
      locale: "es",
    });
  }

  async function plantilla(token: string, warehouseId: string, format: "csv" | "xlsx" = "csv") {
    // `.buffer(true)` + `.parse` porque supertest no sabe qué hacer con
    // `text/csv` ni con el binario de xlsx: sin esto `res.text` viene vacío.
    const res = await request(app.getHttpServer())
      .get(
        `/inventory/documents/template?type=physical_count&warehouseId=${warehouseId}&format=${format}`,
      )
      .set("Authorization", bearer(token))
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on("data", (c: Buffer) => chunks.push(c));
        r.on("end", () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    const buffer = res.body as Buffer;
    return parseSpreadsheet(
      format === "csv" ? buffer.toString("utf8") : buffer.toString("base64"),
      format,
    );
  }

  describe("F3-COUNT-01 — la plantilla sale con el teórico", () => {
    it("un producto simple ocupa UNA fila, con su saldo real y el contado vacío", async () => {
      const { token, warehouseId, simpleSku } = await escenario();

      const filas = await plantilla(token, warehouseId);
      const header = (filas[0] ?? []).map((c) => c.trim().toLowerCase());
      const col = (nombre: string) => header.indexOf(nombre);
      const suyas = filas.slice(1).filter((f) => f[col("sku")] === simpleSku);

      expect(suyas).toHaveLength(1);
      expect(suyas[0]?.[col("teorico")]).toBe("40");
      // `contado` viene VACÍO: es la columna que la persona llena.
      expect(suyas[0]?.[col("contado")]).toBe("");
      // Sin lotes, esas columnas van vacías — la misma plantilla sirve para los
      // dos casos, que es exactamente el Excel del cliente.
      expect(suyas[0]?.[col("lote")]).toBe("");
    });

    /** El Excel de Carlos: tres lotes en tres ubicaciones, tres filas. */
    it("un producto con 3 lotes sale en 3 filas, ordenadas por caducidad", async () => {
      const { token, warehouseId, lotesSku } = await escenario();

      const filas = await plantilla(token, warehouseId);
      const header = (filas[0] ?? []).map((c) => c.trim().toLowerCase());
      const col = (nombre: string) => header.indexOf(nombre);
      const suyas = filas.slice(1).filter((f) => f[col("sku")] === lotesSku);

      expect(suyas.map((f) => f[col("lote")])).toEqual(["ZZZ-JUL", "BBB-SEP", "AAA-DIC"]);
      expect(suyas.map((f) => f[col("teorico")])).toEqual(["9", "20", "1"]);
      expect(suyas.map((f) => f[col("ubicacion")])).toEqual(["B-2", "A-1", "C-3"]);
      expect(suyas[0]?.[col("caducidad")]).toBe("2026-07-01");
    });

    /**
     * Carlos (2026-10-31): «no sé a cuales debo ponerles lote y caducidad y a
     * cuales no». La columna «controla_lotes» va justo antes de «lote» y dice
     * SI o NO por producto, igual que en la plantilla de productos.
     */
    it("«controla_lotes» va antes de «lote»: SI en los que llevan lote, NO en los demás", async () => {
      const { token, warehouseId, lotesSku, simpleSku } = await escenario();

      const filas = await plantilla(token, warehouseId);
      const header = (filas[0] ?? []).map((c) => c.trim().toLowerCase());
      const col = (nombre: string) => header.indexOf(nombre);

      expect(col("controla_lotes")).toBeGreaterThan(-1);
      expect(col("controla_lotes")).toBe(col("lote") - 1);
      const de = (sku: string) =>
        filas
          .slice(1)
          .filter((f) => f[col("sku")] === sku)
          .map((f) => f[col("controla_lotes")]);
      expect(de(lotesSku)).toEqual(["SI", "SI", "SI"]);
      expect(de(simpleSku)).toEqual(["NO"]);
    });

    /**
     * Un producto marcado con lotes pero todavía sin ninguno sale igual, con la
     * fila vacía: es la única forma de cargar el PRIMER lote desde la planilla.
     */
    it("un producto con lotes pero sin saldo trae una fila vacía", async () => {
      const { token, warehouseId, sinSaldoSku } = await escenario();

      const filas = await plantilla(token, warehouseId);
      const header = (filas[0] ?? []).map((c) => c.trim().toLowerCase());
      const col = (nombre: string) => header.indexOf(nombre);
      const suyas = filas.slice(1).filter((f) => f[col("sku")] === sinSaldoSku);

      expect(suyas).toHaveLength(1);
      expect(suyas[0]?.[col("lote")]).toBe("");
      expect(suyas[0]?.[col("teorico")]).toBe("0");
    });

    /**
     * Carlos (2026-10-31): la farmacia encendió el control por lote cuando ya
     * tenía existencias. Ese saldo queda SIN LOTE (el total menos lo que está
     * en lotes) y la plantilla lo daba como 0 — parecía que no había nada.
     */
    it("un producto con lotes cuyo saldo no tiene lote trae ese saldo en la fila sin lote", async () => {
      const { token, tenantId, warehouseId } = await escenario();
      const sku = `SNL-${randomUUID().slice(0, 6).toUpperCase()}`;
      await prisma.withTenantContext(tenantId, async (tx) => {
        const aceite = await tx.product.create({
          data: { tenantId, sku, name: "Aceite de almendras", tracksLots: true },
        });
        await tx.stockByWarehouse.create({
          data: { tenantId, productId: aceite.id, warehouseId, quantity: 9 },
        });
      });

      const filas = await plantilla(token, warehouseId);
      const header = (filas[0] ?? []).map((c) => c.trim().toLowerCase());
      const col = (nombre: string) => header.indexOf(nombre);
      const suyas = filas.slice(1).filter((f) => f[col("sku")] === sku);

      expect(suyas).toHaveLength(1);
      expect(suyas[0]?.[col("lote")]).toBe("");
      expect(suyas[0]?.[col("teorico")]).toBe("9");
    });

    it("con lotes Y saldo sin lote, sale cada lote y una fila más con lo que no tiene lote", async () => {
      const { token, tenantId, warehouseId } = await escenario();
      const sku = `MIX-${randomUUID().slice(0, 6).toUpperCase()}`;
      await prisma.withTenantContext(tenantId, async (tx) => {
        const solural = await tx.product.create({
          data: { tenantId, sku, name: "Solural coco", tracksLots: true },
        });
        const lote = await tx.productLot.create({
          data: {
            tenantId,
            productId: solural.id,
            lotCode: "2020",
            expiresAt: new Date("2027-10-01"),
          },
        });
        await tx.stockLot.create({
          data: { tenantId, lotId: lote.id, warehouseId, location: "A-1", quantity: 4 },
        });
        await tx.stockByWarehouse.create({
          data: { tenantId, productId: solural.id, warehouseId, quantity: 13 },
        });
      });

      const filas = await plantilla(token, warehouseId);
      const header = (filas[0] ?? []).map((c) => c.trim().toLowerCase());
      const col = (nombre: string) => header.indexOf(nombre);
      const suyas = filas.slice(1).filter((f) => f[col("sku")] === sku);

      expect(suyas.map((f) => [f[col("lote")], f[col("teorico")]])).toEqual([
        ["2020", "4"],
        ["", "9"],
      ]);
    });

    /** Un compuesto no tiene existencias propias: contarlo no significa nada. */
    it("los compuestos no aparecen", async () => {
      const { token, warehouseId, compuestoSku } = await escenario();

      const filas = await plantilla(token, warehouseId);
      const header = (filas[0] ?? []).map((c) => c.trim().toLowerCase());
      const col = (nombre: string) => header.indexOf(nombre);

      expect(filas.slice(1).map((f) => f[col("sku")])).not.toContain(compuestoSku);
    });

    it("el xlsx trae lo mismo que el csv", async () => {
      const { token, warehouseId, simpleSku } = await escenario();

      const csv = await plantilla(token, warehouseId, "csv");
      const xlsx = await plantilla(token, warehouseId, "xlsx");

      expect(xlsx[0]).toEqual(csv[0]);
      const skus = (filas: string[][]) => filas.slice(1).map((f) => f[0]);
      expect(skus(xlsx)).toEqual(skus(csv));
      expect(skus(csv)).toContain(simpleSku);
    });

    /**
     * La plantilla trae el nombre y la unidad para que quien cuenta sepa qué
     * está mirando; la importación las IGNORA (lee por nombre de columna), así
     * que el round-trip cierra sin editar nada.
     */
    it("lleva nombre y unidad, y aun así se puede volver a subir", async () => {
      const { token, warehouseId } = await escenario();

      const filas = await plantilla(token, warehouseId);
      const header = (filas[0] ?? []).map((c) => c.trim().toLowerCase());

      expect(header).toEqual(
        expect.arrayContaining([
          "sku",
          "nombre",
          "unidad",
          "controla_lotes",
          "lote",
          "caducidad",
          "ubicacion",
          "teorico",
          "contado",
        ]),
      );
    });

    /**
     * Carlos (2026-10-31): en el xlsx, el teórico es un NÚMERO y la columna
     * del contado también, así lo que se teclee ahí entra como número; el
     * sku, el lote, la caducidad y la ubicación van con formato Texto (la
     * caducidad desde el 2026-11-01: una fecha pegada no cambia de formato).
     * Y la planilla llenada en Excel se vuelve a subir sin perder nada.
     */
    it("el xlsx lleva el teórico como número y lo demás como texto, y se vuelve a subir igual", async () => {
      const { token, tenantId, warehouseId, lotesSku } = await escenario();
      await prisma.withTenantContext(tenantId, async (tx) => {
        const producto = await tx.product.create({
          data: { tenantId, sku: "001000000018", name: "Azúcar", baseUnit: "kg" },
        });
        await tx.stockByWarehouse.create({
          data: { tenantId, productId: producto.id, warehouseId, quantity: 8.5 },
        });
      });

      const res = await request(app.getHttpServer())
        .get(
          `/inventory/documents/template?type=physical_count&warehouseId=${warehouseId}&format=xlsx`,
        )
        .set("Authorization", bearer(token))
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on("data", (c: Buffer) => chunks.push(c));
          r.on("end", () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);

      const ExcelJS = (await import("exceljs")).default;
      const workbook = new ExcelJS.Workbook();
      type XlsxInput = Parameters<typeof workbook.xlsx.load>[0];
      await workbook.xlsx.load(res.body as unknown as XlsxInput);
      const sheet = workbook.worksheets[0];
      if (sheet === undefined) {
        throw new Error("sin hoja");
      }
      const encabezado = sheet.getRow(1).values as unknown[];
      const columna = (nombre: string) => encabezado.indexOf(nombre);
      const filaDe = (sku: string, lote = "") => {
        let encontrada: ReturnType<typeof sheet.getRow> | undefined;
        sheet.eachRow((row) => {
          if (
            row.getCell(columna("sku")).value === sku &&
            (row.getCell(columna("lote")).value ?? "") === lote
          ) {
            encontrada = row;
          }
        });
        if (encontrada === undefined) {
          throw new Error(`no hay fila para ${sku} ${lote}`);
        }
        return encontrada;
      };

      const azucar = filaDe("001000000018");
      expect(azucar.getCell(columna("teorico")).type).toBe(ExcelJS.ValueType.Number);
      expect(azucar.getCell(columna("teorico")).value).toBe(8.5);
      expect(azucar.getCell(columna("sku")).numFmt).toBe("@");
      expect(azucar.getCell(columna("nombre")).numFmt).toBe("@");
      expect(azucar.getCell(columna("unidad")).numFmt).toBe("@");
      // El contado llega vacío y su columna NO es texto: lo tecleado entra como número.
      expect(azucar.getCell(columna("contado")).numFmt).not.toBe("@");
      expect(sheet.getColumn(columna("contado")).numFmt).not.toBe("@");

      const lote = filaDe(lotesSku, "ZZZ-JUL");
      expect(lote.getCell(columna("teorico")).value).toBe(9);
      for (const [nombre, valor] of [
        ["lote", "ZZZ-JUL"],
        ["caducidad", "2026-07-01"],
        ["ubicacion", "B-2"],
      ] as const) {
        const celda = lote.getCell(columna(nombre));
        expect({ nombre, value: celda.value, numFmt: celda.numFmt }).toEqual({
          nombre,
          value: valor,
          numFmt: "@",
        });
      }

      // Quien cuenta teclea NÚMEROS en Excel: 8.5 de azúcar y 7 del lote de julio.
      azucar.getCell(columna("contado")).value = 8.5;
      lote.getCell(columna("contado")).value = 7;
      const llenada = Buffer.from(await workbook.xlsx.writeBuffer()).toString("base64");

      const creado = await request(app.getHttpServer())
        .post("/inventory/documents")
        .set("Authorization", bearer(token))
        .send({ type: "physical_count", warehouseId })
        .expect(201);
      const id = (creado.body as { id: string }).id;
      await request(app.getHttpServer())
        .post(`/inventory/documents/${id}/lines/import`)
        .set("Authorization", bearer(token))
        .send({ file: llenada, format: "xlsx", mode: "replace" })
        .expect(200);
      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);
      const filas = (detalle.body as { rows: Record<string, unknown>[] }).rows;

      expect(filas.find((f) => f.sku === "001000000018")).toEqual(
        expect.objectContaining({ theoretical: "8.5", counted: "8.5", difference: "0" }),
      );
      expect(filas.find((f) => f.sku === lotesSku && f.lotCode === "ZZZ-JUL")).toEqual(
        expect.objectContaining({
          location: "B-2",
          theoretical: "9",
          counted: "7",
          difference: "-2",
        }),
      );
    });
  });

  /**
   * F3-COUNT-02 — la reconciliación NO es un endpoint propio.
   *
   * Subir el archivo es el import del borrador (F3-DOC-05) y el resultado
   * reconciliado es el DETALLE de ese borrador, que para `physical_count`
   * agrega `theoretical` y `difference` por línea. Una pantalla menos y, sobre
   * todo, un lugar menos donde el teórico podría calcularse distinto.
   *
   * **Nada se escribe hasta aprobar**: mirar la reconciliación no puede dejar
   * lotes fantasma ni mover un saldo.
   */
  describe("F3-COUNT-02 — la reconciliación es la previa del borrador", () => {
    async function borradorCon(token: string, warehouseId: string, csv: string) {
      const creado = await request(app.getHttpServer())
        .post("/inventory/documents")
        .set("Authorization", bearer(token))
        .send({ type: "physical_count", warehouseId })
        .expect(201);
      const id = (creado.body as { id: string }).id;

      const reporte = await request(app.getHttpServer())
        .post(`/inventory/documents/${id}/lines/import`)
        .set("Authorization", bearer(token))
        .send({ file: csv, format: "csv", mode: "replace" });
      if (reporte.status !== 200) {
        throw new Error(`import ${reporte.status}: ${JSON.stringify(reporte.body)}`);
      }

      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);

      return { id, reporte: reporte.body, detalle: detalle.body as Record<string, unknown> };
    }

    it("una línea contada igual al teórico sale sin diferencia", async () => {
      const { token, warehouseId, simpleSku } = await escenario();

      const { detalle } = await borradorCon(
        token,
        warehouseId,
        `sku,lote,caducidad,ubicacion,contado\n${simpleSku},,,,40`,
      );
      const fila = (detalle.rows as Record<string, unknown>[])[0];

      expect(fila).toEqual(
        expect.objectContaining({ theoretical: "40", counted: "40", difference: "0" }),
      );
    });

    it("contar de menos da diferencia negativa; de más, positiva", async () => {
      const { token, warehouseId, simpleSku } = await escenario();

      const menos = await borradorCon(
        token,
        warehouseId,
        `sku,lote,caducidad,ubicacion,contado\n${simpleSku},,,,35`,
      );
      // Solo cabe UN conteo abierto por almacén: para probar el otro caso hay
      // que cerrar el primero, igual que haría quien opera.
      await request(app.getHttpServer())
        .post(`/inventory/documents/${menos.id}/cancel`)
        .set("Authorization", bearer(token))
        .send({ reason: "se prueba el otro sentido" })
        .expect(200);
      const mas = await borradorCon(
        token,
        warehouseId,
        `sku,lote,caducidad,ubicacion,contado\n${simpleSku},,,,44`,
      );

      expect((menos.detalle.rows as { difference: string }[])[0]?.difference).toBe("-5");
      expect((mas.detalle.rows as { difference: string }[])[0]?.difference).toBe("4");
    });

    /**
     * El teórico de un producto CON lotes se lee por (lote, ubicación), no del
     * total del producto: contar el estante B-2 no dice nada del A-1.
     */
    it("con lotes, el teórico es el de ESE lote y ubicación", async () => {
      const { token, warehouseId, lotesSku } = await escenario();

      const { detalle } = await borradorCon(
        token,
        warehouseId,
        // El lote va en MINÚSCULAS a propósito (Carlos, 2026-09-01): quien
        // cuenta teclea como puede, y el import normaliza — así la fila da
        // con el lote que YA existe en vez de inventar uno nuevo y partir el
        // saldo. Antes del fix, «zzz-jul» y «ZZZ-JUL» eran dos lotes.
        `sku,lote,caducidad,ubicacion,contado\n${lotesSku},zzz-jul,2026-07-01,B-2,7`,
      );
      const fila = (detalle.rows as Record<string, unknown>[])[0];

      // El lote de julio tiene 9 en B-2, no los 30 del producto entero.
      expect(fila).toEqual(
        expect.objectContaining({ theoretical: "9", counted: "7", difference: "-2" }),
      );
    });

    it("el resumen cuenta coincidencias, discrepancias y omitidos", async () => {
      const { token, warehouseId, simpleSku, lotesSku } = await escenario();

      const { detalle } = await borradorCon(
        token,
        warehouseId,
        [
          "sku,lote,caducidad,ubicacion,contado",
          `${simpleSku},,,,40`,
          `${lotesSku},ZZZ-JUL,2026-07-01,B-2,7`,
          // Sin `contado`: quien contaba no llegó a esa fila.
          `${lotesSku},BBB-SEP,2026-09-30,A-1,`,
        ].join("\n"),
      );

      expect(detalle.countSummary).toEqual(
        expect.objectContaining({ counted: 2, matches: 1, discrepancies: 1, skipped: 1 }),
      );
    });

    /** Mirar la reconciliación no puede dejar rastro en la base. */
    it("nada se escribe: ni movimientos ni lotes nuevos", async () => {
      const { token, tenantId, warehouseId, lotesSku, lotesId } = await escenario();

      await borradorCon(
        token,
        warehouseId,
        `sku,lote,caducidad,ubicacion,contado\n${lotesSku},lote-que-no-existe,2027-01-01,D-4,5`,
      );

      const rastro = await prisma.withTenantContext(tenantId, async (tx) => ({
        movimientos: await tx.stockMovement.count(),
        lotes: await tx.productLot.count({ where: { productId: lotesId } }),
      }));

      expect(rastro.movimientos).toBe(0);
      // Los tres del escenario, ninguno nuevo.
      expect(rastro.lotes).toBe(3);
    });

    it("un lote que no existe se marca como nuevo, sin crearlo", async () => {
      const { token, warehouseId, lotesSku } = await escenario();

      const { detalle } = await borradorCon(
        token,
        warehouseId,
        `sku,lote,caducidad,ubicacion,contado\n${lotesSku},lote-nuevo,2027-01-01,D-4,5`,
      );
      const fila = (detalle.rows as Record<string, unknown>[])[0];

      expect(fila?.newLot).toBe(true);
      expect(fila?.theoretical).toBe("0");
      expect((detalle.countSummary as { newLots: number }).newLots).toBe(1);
    });
  });

  /**
   * F3-COUNT-03 — aprobar el conteo.
   *
   * **Solo `inventory:manage`**: es el único tipo de documento que no basta
   * con `inventory:movement`. Un conteo puede reescribir el saldo de todo un
   * almacén de una vez — quien mueve mercancía todos los días no debería poder
   * hacerlo solo.
   *
   * Una diferencia se asienta como DOS movimientos —salida del teórico entero
   * y entrada de lo contado— y no como un ajuste por la diferencia. Así el
   * kardex cuenta la historia real: "había 120, se contó 115", y no un "-5"
   * que no dice de dónde salió.
   */
  /**
   * ── UN SOLO CONTEO ABIERTO POR ALMACÉN (Carlos, 2026-08-30) ───────────
   *
   * «No debería poder tener más de 1 inventario físico abierto por almacén;
   * deberías poder cancelar uno si quieres abrir uno nuevo.»
   *
   * Un conteo es una FOTO del almacén en un momento. Dos borradores abiertos
   * sobre el mismo almacén son dos fotos que se contradicen, y peor: cada uno
   * guarda el teórico que vio al capturarse, así que aprobar el segundo
   * pisaría el ajuste del primero con datos viejos. En producción se vieron
   * tres borradores del mismo almacén.
   *
   * Solo aplica al CONTEO: entradas y salidas simultáneas son normales — dos
   * personas descargando camiones distintos no se estorban.
   */
  /**
   * ── LA HOJA SE ORDENA POR RECORRIDO, NO POR SKU (Carlos, 2026-08-30) ──
   *
   * La ubicación del producto es un dato de REFERENCIA —dónde suele estar—,
   * no parte el saldo. Su valor entero está acá: una hoja de 300 líneas
   * ordenada por SKU obliga a cruzar el almacén en zigzag; ordenada por
   * ubicación, el conteo es un paseo de ida.
   *
   * Los productos sin ubicación van al final: son los que hay que buscar, y
   * mandarlos al principio castigaría al que sí ordenó su catálogo.
   */
  describe("la plantilla se ordena por ubicación", () => {
    it("agrupa por recorrido del almacén y deja al final lo que no tiene ubicación", async () => {
      const { token, tenantId, warehouseId } = await escenario();
      // F9-SUPPCAT-01: los sku viven en MAYÚSCULAS; el hex del uuid es minúsculo.
      const stamp = randomUUID().slice(0, 6).toUpperCase();
      // El orden por recorrido es del negocio que USA ubicaciones: para el
      // resto, ordenar por una columna vacía sería barajar la hoja sin motivo.
      await prisma.tenant.update({ where: { id: tenantId }, data: { usesLocations: true } });
      await prisma.withTenantContext(tenantId, async (tx) => {
        await tx.product.create({
          data: { tenantId, sku: `ZZZ-${stamp}`, name: "Último por SKU", location: "A-1" },
        });
        await tx.product.create({
          data: { tenantId, sku: `AAA-${stamp}`, name: "Primero por SKU", location: "C-9" },
        });
      });

      // `plantilla` devuelve la matriz cruda: la fila 0 es el encabezado.
      const filas = await plantilla(token, warehouseId);
      const col = (nombre: string) =>
        (filas[0] ?? []).map((c) => c.trim().toLowerCase()).indexOf(nombre);
      const skus = filas.slice(1).map((f) => String(f[col("sku")] ?? ""));
      const posA1 = skus.indexOf(`ZZZ-${stamp}`);
      const posC9 = skus.indexOf(`AAA-${stamp}`);
      const sinUbicacion = skus.findIndex((sku) => sku.startsWith("SIM-"));

      // A-1 antes que C-9, aunque su SKU sea el último del alfabeto.
      expect(posA1).toBeLessThan(posC9);
      // Y los que no tienen ubicación, después de los que sí.
      expect(posC9).toBeLessThan(sinUbicacion);
    });

    it("con el interruptor APAGADO manda el NOMBRE, no el código", async () => {
      const { token, tenantId, warehouseId } = await escenario();
      // F9-SUPPCAT-01: los sku viven en MAYÚSCULAS; el hex del uuid es minúsculo.
      const stamp = randomUUID().slice(0, 6).toUpperCase();
      // Los nombres van al REVÉS que los códigos a propósito: si alguien
      // ordenara por SKU, este escenario lo delata. Con nombres "naturales"
      // los dos órdenes coinciden y el test no probaría nada.
      await prisma.withTenantContext(tenantId, async (tx) => {
        await tx.product.create({
          data: { tenantId, sku: `ZZZ-${stamp}`, name: `Aceite ${stamp}`, location: "A-1" },
        });
        await tx.product.create({
          data: { tenantId, sku: `AAA-${stamp}`, name: `Zanahoria ${stamp}`, location: "C-9" },
        });
      });

      const filas = await plantilla(token, warehouseId);
      const col = (nombre: string) =>
        (filas[0] ?? []).map((c) => c.trim().toLowerCase()).indexOf(nombre);
      const skus = filas.slice(1).map((f) => String(f[col("sku")] ?? ""));

      // Aceite antes que Zanahoria, aunque su código sea el último del alfabeto.
      expect(skus.indexOf(`ZZZ-${stamp}`)).toBeLessThan(skus.indexOf(`AAA-${stamp}`));
    });

    it("dentro de una misma ubicación también manda el nombre", async () => {
      const { token, tenantId, warehouseId } = await escenario();
      // F9-SUPPCAT-01: los sku viven en MAYÚSCULAS; el hex del uuid es minúsculo.
      const stamp = randomUUID().slice(0, 6).toUpperCase();
      await prisma.tenant.update({ where: { id: tenantId }, data: { usesLocations: true } });
      await prisma.withTenantContext(tenantId, async (tx) => {
        await tx.product.create({
          data: { tenantId, sku: `ZZZ-${stamp}`, name: `Aceite ${stamp}`, location: "B-2" },
        });
        await tx.product.create({
          data: { tenantId, sku: `AAA-${stamp}`, name: `Zanahoria ${stamp}`, location: "B-2" },
        });
      });

      const filas = await plantilla(token, warehouseId);
      const col = (nombre: string) =>
        (filas[0] ?? []).map((c) => c.trim().toLowerCase()).indexOf(nombre);
      const skus = filas.slice(1).map((f) => String(f[col("sku")] ?? ""));

      expect(skus.indexOf(`ZZZ-${stamp}`)).toBeLessThan(skus.indexOf(`AAA-${stamp}`));
    });
  });

  /**
   * ── LA UBICACIÓN NO DEPENDE DE LOS LOTES (Carlos, 2026-08-31) ────────
   *
   * «Hay productos que no tienen lote ni caducidad y sí deberían poder tener
   * ubicación si el negocio tiene activo ese parámetro.»
   *
   * Tiene razón, pero con un matiz que decide el diseño: el saldo POR
   * ubicación vive en `stock_lots`, cuya clave es (lote, almacén, ubicación).
   * Un producto sin lote guarda su saldo en `stock_by_warehouse`, que no la
   * tiene — así que capturar una ubicación ahí no puede partir existencias.
   *
   * Lo que sí puede, y es lo útil: **actualizar la ubicación de REFERENCIA
   * del producto**. El inventario físico es justamente el momento en que
   * alguien descubre dónde está de verdad cada cosa, así que contar pasa a
   * ser la forma natural de mantener el catálogo al día.
   */
  describe("la ubicación de un producto SIN lote", () => {
    /** Un borrador con su CSV cargado; el helper de F3-COUNT-03 vive en otro bloque. */
    async function conteoCon(token: string, warehouseId: string, csv: string) {
      const creado = await request(app.getHttpServer())
        .post("/inventory/documents")
        .set("Authorization", bearer(token))
        .send({ type: "physical_count", warehouseId })
        .expect(201);
      const id = (creado.body as { id: string }).id;
      await request(app.getHttpServer())
        .post(`/inventory/documents/${id}/lines/import`)
        .set("Authorization", bearer(token))
        .send({ file: csv, format: "csv", mode: "replace" })
        .expect(200);
      return id;
    }

    it("al aprobar el conteo, actualiza la ubicación de referencia del producto", async () => {
      const { token, tenantId, warehouseId, simpleSku, simpleId } = await escenario();
      const id = await conteoCon(
        token,
        warehouseId,
        `sku,lote,caducidad,ubicacion,contado\n${simpleSku},,,B-01-01,40`,
      );

      await request(app.getHttpServer())
        .post(`/inventory/documents/${id}/confirm`)
        .set("Authorization", bearer(token))
        .send({})
        .expect(201);

      const producto = await prisma.withTenantContext(tenantId, (tx) =>
        tx.product.findUniqueOrThrow({ where: { id: simpleId }, select: { location: true } }),
      );
      expect(producto.location).toBe("B-01-01");
    });

    /** Sin ubicación capturada no se pisa la que ya tenía: omitir no es borrar. */
    it("una línea sin ubicación deja intacta la del producto", async () => {
      const { token, tenantId, warehouseId, simpleSku, simpleId } = await escenario();
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.product.update({ where: { id: simpleId }, data: { location: "C-9" } }),
      );
      const id = await conteoCon(
        token,
        warehouseId,
        `sku,lote,caducidad,ubicacion,contado\n${simpleSku},,,,40`,
      );

      await request(app.getHttpServer())
        .post(`/inventory/documents/${id}/confirm`)
        .set("Authorization", bearer(token))
        .send({})
        .expect(201);

      const producto = await prisma.withTenantContext(tenantId, (tx) =>
        tx.product.findUniqueOrThrow({ where: { id: simpleId }, select: { location: true } }),
      );
      expect(producto.location).toBe("C-9");
    });
  });

  describe("un solo conteo abierto por almacén", () => {
    const crear = (token: string, warehouseId: string, type = "physical_count") =>
      request(app.getHttpServer())
        .post("/inventory/documents")
        .set("Authorization", bearer(token))
        .send({ type, warehouseId });

    it("el segundo conteo en el mismo almacén se rechaza, nombrando el folio abierto", async () => {
      const { token, warehouseId } = await escenario();
      const primero = await crear(token, warehouseId).expect(201);

      const rechazo = await crear(token, warehouseId).expect(409);

      expect(rechazo.body).toMatchObject({ code: "inventory.count_already_open" });
      // El FOLIO, no solo el "no": sin él, el usuario no sabe cuál cancelar.
      expect((rechazo.body as { message: string }).message).toContain(
        (primero.body as { folio: string }).folio,
      );
    });

    it("en OTRO almacén sí se puede: la foto es por almacén", async () => {
      const { token, tenantId, warehouseId } = await escenario();
      await crear(token, warehouseId).expect(201);
      const otro = await prisma.withTenantContext(tenantId, (tx) =>
        tx.warehouse.create({
          data: {
            tenantId,
            code: `WH-${Math.random().toString(36).slice(2, 10)}`,
            name: `Otro ${randomUUID().slice(0, 6)}`,
          },
        }),
      );

      await crear(token, otro.id).expect(201);
    });

    it("cancelado el primero, el siguiente entra", async () => {
      const { token, warehouseId } = await escenario();
      const primero = await crear(token, warehouseId).expect(201);

      await request(app.getHttpServer())
        .post(`/inventory/documents/${(primero.body as { id: string }).id}/cancel`)
        .set("Authorization", bearer(token))
        .send({ reason: "se abrió por error" })
        .expect(200);

      await crear(token, warehouseId).expect(201);
    });

    /** Entradas y salidas no se estorban: dos camiones a la vez es normal. */
    it("las entradas simultáneas siguen permitidas", async () => {
      const { token, warehouseId } = await escenario();
      await crear(token, warehouseId, "entry").expect(201);

      await crear(token, warehouseId, "entry").expect(201);
    });

    /**
     * F10-SEC2-27 (r3-5) — dos «Nuevo conteo» en el mismo instante. Se
     * sostiene el folio de los conteos para que las dos altas lleguen juntas
     * hasta él después de revisar si ya hay uno abierto.
     */
    it("dos altas simultáneas en el mismo almacén abren UN conteo: la otra responde 409", async () => {
      const { token, tenantId, warehouseId } = await escenario();
      // La serie de folios de conteos tiene que existir para poder sostenerla.
      const previo = await crear(token, warehouseId).expect(201);
      await request(app.getHttpServer())
        .post(`/inventory/documents/${(previo.body as { id: string }).id}/cancel`)
        .set("Authorization", bearer(token))
        .send({ reason: "para tener la serie" })
        .expect(200);

      const candado = await sostenerCandado(
        prisma,
        tenantId,
        (tx) =>
          tx.$queryRaw`SELECT key FROM tenant_sequences WHERE tenant_id = ${tenantId}::uuid AND key = 'physical_count' FOR UPDATE`,
      );
      const intentos = [crear(token, warehouseId), crear(token, warehouseId)].map(enCurso);
      await esperarEnFila(prisma, candado.pid, 2);
      await candado.soltar();
      const respuestas = await Promise.all(intentos);

      expect(respuestas.map((r) => r.status).sort()).toEqual([201, 409]);
      const abierto = respuestas.find((r) => r.status === 201)?.body as {
        id: string;
        folio: string;
      };
      const rechazo = respuestas.find((r) => r.status === 409)?.body as {
        code: string;
        message: string;
      };
      expect(rechazo).toMatchObject({ code: "inventory.count_already_open" });
      expect(rechazo.message).toContain(abierto.folio);
      const borradores = await prisma.withTenantContext(tenantId, (tx) =>
        tx.inventoryDocument.findMany({
          where: { warehouseId, type: "physical_count", status: "draft" },
          select: { id: true },
        }),
      );
      expect(borradores).toEqual([{ id: abierto.id }]);
    });
  });

  describe("F3-COUNT-03 — aprobar mueve el stock", () => {
    async function conteo(token: string, warehouseId: string, csv: string) {
      const creado = await request(app.getHttpServer())
        .post("/inventory/documents")
        .set("Authorization", bearer(token))
        .send({ type: "physical_count", warehouseId })
        .expect(201);
      const id = (creado.body as { id: string }).id;
      await request(app.getHttpServer())
        .post(`/inventory/documents/${id}/lines/import`)
        .set("Authorization", bearer(token))
        .send({ file: csv, format: "csv", mode: "replace" })
        .expect(200);
      return id;
    }

    const aprobar = (token: string, id: string) =>
      request(app.getHttpServer())
        .post(`/inventory/documents/${id}/confirm`)
        .set("Authorization", bearer(token))
        .send({});

    it("teórico 40 contado 35: dos movimientos y el saldo queda en 35", async () => {
      const { token, warehouseId, simpleSku, simpleId } = await escenario();
      const id = await conteo(
        token,
        warehouseId,
        `sku,lote,caducidad,ubicacion,contado\n${simpleSku},,,,35`,
      );

      const res = await aprobar(token, id).expect(201);
      const body = res.body as {
        movements: { productId: string; direction: string; quantityBase: string }[];
        stock: { productId: string; quantity: string }[];
      };

      const suyos = body.movements.filter((m) => m.productId === simpleId);
      // Salida del teórico ENTERO y entrada de lo contado: el kardex cuenta
      // "había 40, se contó 35", no un "-5" sin origen.
      expect(suyos).toHaveLength(2);
      expect(Number(suyos.find((m) => m.direction === "exit")?.quantityBase)).toBe(40);
      expect(Number(suyos.find((m) => m.direction === "entry")?.quantityBase)).toBe(35);
      expect(Number(body.stock.find((s) => s.productId === simpleId)?.quantity)).toBe(35);
    });

    /**
     * ── LA PREVIA DEL CONTEO NO SUMA: FIJA (Carlos, 2026-08-30) ─────────
     *
     * Carlos capturó un conteo y vio, en una línea cuya diferencia era CERO,
     * que el stock pasaba de 266.5 a 279.5. La previsualización calculaba
     * `después = antes + cantidad` —la fórmula de una ENTRADA— cuando un
     * conteo REEMPLAZA el saldo por lo contado.
     *
     * Es la pantalla donde se decide si confirmar un ajuste de inventario:
     * una columna que dice "va a subir" cuando en realidad "se va a quedar
     * igual" es peor que no mostrar nada.
     *
     * El efecto real por producto es `saldo − teórico + contado`, acumulado
     * línea a línea: así un producto con tres lotes contados muestra el
     * total al que va a llegar.
     */
    it("la previa NO suma lo contado: contar lo mismo deja el saldo igual", async () => {
      const { token, warehouseId, simpleSku, simpleId } = await escenario();
      const id = await conteo(
        token,
        warehouseId,
        `sku,lote,caducidad,ubicacion,contado\n${simpleSku},,,,40`,
      );

      const previa = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);
      const fila = (
        previa.body as {
          rows: {
            productId: string;
            stockBefore: string;
            stockAfter: string;
            difference: string | null;
          }[];
        }
      ).rows.find((l) => l.productId === simpleId);

      // El teórico es 40 y se contaron 40: el saldo NO se mueve.
      expect(fila?.difference).toBe("0");
      expect(Number(fila?.stockBefore)).toBe(40);
      expect(Number(fila?.stockAfter)).toBe(40);
    });

    it("contar de MENOS baja el saldo a lo contado, no lo suma", async () => {
      const { token, warehouseId, simpleSku, simpleId } = await escenario();
      const id = await conteo(
        token,
        warehouseId,
        `sku,lote,caducidad,ubicacion,contado\n${simpleSku},,,,35`,
      );

      const previa = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);
      const fila = (previa.body as { rows: { productId: string; stockAfter: string }[] }).rows.find(
        (l) => l.productId === simpleId,
      );

      // Sumaría 75; lo correcto es que quede en 35.
      expect(Number(fila?.stockAfter)).toBe(35);
    });

    /**
     * ── EL TEÓRICO NEGATIVO (2026-08-28) ────────────────────────────────
     *
     * Era imposible hasta F7: el CHECK `quantity >= 0` de la base lo impedía,
     * y F7-DB-07 lo quitó para que el plan Basic —que no lleva control de
     * inventario— pueda vender con saldo en cero. El negativo que queda ES la
     * lista de lo que hay que inventariar el día que ese negocio suba a Pro,
     * así que el conteo TIENE que poder corregirlo.
     *
     * Un conteo es ABSOLUTO: lo contado es el saldo nuevo, no un delta que se
     * suma a lo que había. Con teórico positivo eso se logra con la salida
     * del teórico entero; con teórico NEGATIVO, el movimiento que lo pone en
     * cero es una ENTRADA por su valor absoluto. Sin esa rama, un teórico de
     * −3 contado en 12 terminaba en 9.
     */
    it("un teórico NEGATIVO se corrige: contado 12 sobre −3 deja 12, no 9", async () => {
      const { token, tenantId, warehouseId, simpleSku, simpleId } = await escenario();
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.stockByWarehouse.updateMany({
          where: { productId: simpleId, warehouseId },
          data: { quantity: -3 },
        }),
      );

      const id = await conteo(
        token,
        warehouseId,
        `sku,lote,caducidad,ubicacion,contado\n${simpleSku},,,,12`,
      );
      const res = await aprobar(token, id).expect(201);
      const body = res.body as {
        movements: { productId: string; direction: string; quantityBase: string }[];
        stock: { productId: string; quantity: string }[];
      };

      expect(Number(body.stock.find((s) => s.productId === simpleId)?.quantity)).toBe(12);
      // Dos entradas: la que devuelve el negativo a cero y la de lo contado.
      const suyos = body.movements.filter((m) => m.productId === simpleId);
      expect(suyos.map((m) => [m.direction, Number(m.quantityBase)])).toEqual([
        ["entry", 3],
        ["entry", 12],
      ]);
    });

    /**
     * ── EL RESIDUO SIN LOTE (Carlos, 2026-09-01) ─────────────────────────
     *
     * Gentamicina: una venta sin existencias dejó el PRODUCTO en −5 sin tocar
     * ningún lote (no había). Luego el conteo dijo «lote ST1: 50». El conteo
     * cuadraba cada lote contra SU saldo y nunca miraba el del producto, así
     * que el lote quedó en 50 y el producto en 45: la pestaña «Stock por
     * almacén» decía 50 y 45 a la vez. Lo contado es la fuente de verdad:
     * el residuo que no pertenece a ningún lote se cancela con un movimiento
     * SIN lote, y el producto termina igual a la suma de sus lotes.
     */
    it("un producto con lotes en −5 sin lote, contado en 50, queda en 50 (no en 45)", async () => {
      const { token, tenantId, warehouseId, sinSaldoSku, ...rest } = await escenario();
      const sinSaldoId = await prisma.withTenantContext(tenantId, async (tx) => {
        const p = await tx.product.findFirstOrThrow({ where: { sku: sinSaldoSku } });
        // La venta sin existencias: el producto en −5 y NINGÚN lote.
        await tx.stockByWarehouse.create({
          data: { tenantId, productId: p.id, warehouseId, quantity: -5 },
        });
        return p.id;
      });
      void rest;

      const id = await conteo(
        token,
        warehouseId,
        `sku,lote,caducidad,ubicacion,contado\n${sinSaldoSku},ST1,2028-11-18,A-03-46,50`,
      );
      const res = await aprobar(token, id).expect(201);
      const body = res.body as {
        movements: {
          productId: string;
          direction: string;
          quantityBase: string;
          lotId: string | null;
        }[];
        stock: { productId: string; quantity: string }[];
      };

      expect(Number(body.stock.find((s) => s.productId === sinSaldoId)?.quantity)).toBe(50);
      const suyos = body.movements.filter((m) => m.productId === sinSaldoId);
      // Primero el residuo sin lote (+5 → cero), después lo contado en su lote.
      expect(suyos.map((m) => [m.direction, Number(m.quantityBase), m.lotId === null])).toEqual([
        ["entry", 5, true],
        ["entry", 50, false],
      ]);
    });

    it("un residuo POSITIVO sin lote se descuenta aunque todos los lotes coincidan", async () => {
      const { token, tenantId, warehouseId, lotesSku, lotesId } = await escenario();
      // Los lotes suman 30; al producto le sobran 4 que no son de ningún lote.
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.stockByWarehouse.updateMany({
          where: { productId: lotesId, warehouseId },
          data: { quantity: 34 },
        }),
      );
      const id = await conteo(
        token,
        warehouseId,
        [
          "sku,lote,caducidad,ubicacion,contado",
          `${lotesSku},BBB-SEP,2026-09-30,A-1,20`,
          `${lotesSku},ZZZ-JUL,2026-07-01,B-2,9`,
          `${lotesSku},AAA-DIC,2026-12-31,C-3,1`,
        ].join("\n"),
      );

      const res = await aprobar(token, id).expect(201);
      const body = res.body as {
        movements: {
          productId: string;
          direction: string;
          quantityBase: string;
          lotId: string | null;
        }[];
        stock: { productId: string; quantity: string }[];
      };

      expect(Number(body.stock.find((s) => s.productId === lotesId)?.quantity)).toBe(30);
      const suyos = body.movements.filter((m) => m.productId === lotesId);
      expect(suyos.map((m) => [m.direction, Number(m.quantityBase), m.lotId])).toEqual([
        ["exit", 4, null],
      ]);
    });

    /**
     * ── EL CONTEO ES ABSOLUTO POR PRODUCTO (Carlos, 2026-09-01) ─────────
     *
     * INV-000009: los lotes vivían SIN ubicación (2, 3, 3) y la planilla los
     * puso en A-03-02 con 60, 61, 62, 63. Cada fila abrió una cubeta nueva
     * (lote, A-03-02) y las viejas (lote, «») quedaron intactas: 246 contadas
     * y el stock decía 254. La regla de Carlos: todo lo que hay se vacía —
     * salidas si es positivo, entradas si es negativo— y después entra lo
     * que dice el Excel. Y cada fila trae su contado: una vacía o negativa no
     * deja asentar (regla revisada esa misma noche, ver abajo).
     */
    it("un lote que cambió de ubicación en la planilla se mueve, no se duplica", async () => {
      const { token, tenantId, warehouseId, lotesSku, lotesId } = await escenario();
      const id = await conteo(
        token,
        warehouseId,
        [
          "sku,lote,caducidad,ubicacion,contado",
          // BBB-SEP estaba en A-1 con 20; se contó en X-9.
          `${lotesSku},BBB-SEP,2026-09-30,X-9,20`,
          `${lotesSku},ZZZ-JUL,2026-07-01,B-2,9`,
          `${lotesSku},AAA-DIC,2026-12-31,C-3,1`,
        ].join("\n"),
      );

      const res = await aprobar(token, id).expect(201);
      const body = res.body as {
        movements: {
          productId: string;
          direction: string;
          quantityBase: string;
          lotId: string | null;
        }[];
        stock: { productId: string; quantity: string }[];
      };

      expect(Number(body.stock.find((s) => s.productId === lotesId)?.quantity)).toBe(30);
      const suyos = body.movements.filter((m) => m.productId === lotesId);
      expect(suyos.map((m) => [m.direction, Number(m.quantityBase)])).toEqual([
        ["exit", 20],
        ["entry", 20],
      ]);
      const cubetas = await prisma.withTenantContext(tenantId, (tx) =>
        tx.stockLot.findMany({
          where: { warehouseId, lot: { productId: lotesId, lotCode: "BBB-SEP" } },
          select: { location: true, quantity: true },
          orderBy: { location: "asc" },
        }),
      );
      expect(cubetas.map((c) => [c.location, Number(c.quantity)])).toEqual([
        ["A-1", 0],
        ["X-9", 20],
      ]);
    });

    it("las cubetas que la planilla no menciona se vacían: el total queda en lo contado", async () => {
      const { token, warehouseId, lotesSku, lotesId } = await escenario();
      // Solo dos de los tres lotes vienen en la planilla; AAA-DIC (1 pieza)
      // no aparece por ningún lado. Lo contado suma 29 y el stock debe decir 29.
      const id = await conteo(
        token,
        warehouseId,
        [
          "sku,lote,caducidad,ubicacion,contado",
          `${lotesSku},BBB-SEP,2026-09-30,A-1,20`,
          `${lotesSku},ZZZ-JUL,2026-07-01,B-2,9`,
        ].join("\n"),
      );

      const res = await aprobar(token, id).expect(201);
      const body = res.body as {
        movements: { productId: string; direction: string; quantityBase: string }[];
        stock: { productId: string; quantity: string }[];
      };

      expect(Number(body.stock.find((s) => s.productId === lotesId)?.quantity)).toBe(29);
      expect(
        body.movements
          .filter((m) => m.productId === lotesId)
          .map((m) => [m.direction, Number(m.quantityBase)]),
      ).toEqual([["exit", 1]]);
    });

    /**
     * ── CADA FILA TRAE SU CONTADO (Carlos, 2026-09-01, noche) ────────────
     *
     * Se revisa la regla de la mañana («omitir no es contar cero»): un
     * inventario con filas vacías, negativas o con texto NO se asienta. La
     * previa marca cada fila con su motivo y el confirm rechaza con la fila
     * que estorba. El cero sí vale: es el estante vacío, el hallazgo más
     * importante de un inventario.
     */
    it("una fila VACÍA no deja asentar: la previa la marca y el confirm la nombra", async () => {
      const { token, warehouseId, lotesSku } = await escenario();
      const id = await conteo(
        token,
        warehouseId,
        [
          "sku,lote,caducidad,ubicacion,contado",
          `${lotesSku},BBB-SEP,2026-09-30,A-1,20`,
          `${lotesSku},ZZZ-JUL,2026-07-01,B-2,`,
          `${lotesSku},AAA-DIC,2026-12-31,C-3,1`,
        ].join("\n"),
      );

      const previa = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);
      const filas = (previa.body as { rows: { errors: { code: string }[] }[] }).rows;
      expect(filas.map((f) => f.errors.map((e) => e.code))).toEqual([
        [],
        ["inventory.count_required"],
        [],
      ]);

      const res = await aprobar(token, id).expect(422);
      expect((res.body as { message: string }).message).toMatch(/fila 2/);
    });

    it("un contado NEGATIVO no deja asentar", async () => {
      const { token, warehouseId, simpleSku } = await escenario();
      const id = await conteo(
        token,
        warehouseId,
        `sku,lote,caducidad,ubicacion,contado\n${simpleSku},,,,-10`,
      );

      const previa = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);
      const filas = (previa.body as { rows: { errors: { code: string }[] }[] }).rows;
      expect(filas[0]?.errors.map((e) => e.code)).toEqual(["inventory.count_negative"]);

      const res = await aprobar(token, id).expect(422);
      expect((res.body as { message: string }).message).toMatch(/negativo/);
    });

    it("un contado que no es número se reporta al subir y deja la fila vacía", async () => {
      const { token, warehouseId, simpleSku } = await escenario();
      const creado = await request(app.getHttpServer())
        .post("/inventory/documents")
        .set("Authorization", bearer(token))
        .send({ type: "physical_count", warehouseId })
        .expect(201);
      const id = (creado.body as { id: string }).id;

      const subida = await request(app.getHttpServer())
        .post(`/inventory/documents/${id}/lines/import`)
        .set("Authorization", bearer(token))
        .send({
          file: `sku,lote,caducidad,ubicacion,contado\n${simpleSku},,,,diez`,
          format: "csv",
          mode: "replace",
        })
        .expect(200);
      const body = subida.body as { withErrors: number; rows: { error: string | null }[] };
      expect(body.withErrors).toBe(1);
      expect(body.rows[0]?.error).toBe("inventory.count_invalid");

      await aprobar(token, id).expect(422);
    });

    it("el cero SÍ vale: se edita a 0 por PATCH y se asienta", async () => {
      const { token, warehouseId, simpleSku, simpleId } = await escenario();
      const id = await conteo(
        token,
        warehouseId,
        `sku,lote,caducidad,ubicacion,contado\n${simpleSku},,,,5`,
      );
      const previa = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);
      const lineId = (previa.body as { rows: { id: string }[] }).rows[0]?.id as string;

      await request(app.getHttpServer())
        .patch(`/inventory/documents/${id}/lines/${lineId}`)
        .set("Authorization", bearer(token))
        .send({ counted: -1 })
        .expect(400);
      await request(app.getHttpServer())
        .patch(`/inventory/documents/${id}/lines/${lineId}`)
        .set("Authorization", bearer(token))
        .send({ counted: 0 })
        .expect(200);

      const res = await aprobar(token, id).expect(201);
      const stock = (res.body as { stock: { productId: string; quantity: string }[] }).stock;
      expect(Number(stock.find((s) => s.productId === simpleId)?.quantity)).toBe(0);
    });

    /**
     * Carlos (2026-11-01), el Queso Oaxaca: lote ST1 y 33 kg sin lote. La fila
     * sin lote de la plantilla se subió con lote vacío y su lote se puso en
     * pantalla. El Excel del conteo confirmado le dio a esa fila el teórico
     * del producto ENTERO (448.8) y una diferencia de −415.8 que no pasó.
     * El ajuste estaba bien; el papel mentía.
     */
    it("la fila sin lote vale lo que no tiene lote, y el Excel confirmado dice el teórico que se aplicó", async () => {
      const { token, tenantId, warehouseId, lotesSku, lotesId } = await escenario();
      // Lotes que suman 30 (9 + 20 + 1) y 33 sin lote: 63 en total.
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.stockByWarehouse.updateMany({
          where: { productId: lotesId, warehouseId },
          data: { quantity: 63 },
        }),
      );
      const id = await conteo(
        token,
        warehouseId,
        [
          "sku,lote,caducidad,ubicacion,contado",
          `${lotesSku},ZZZ-JUL,,B-2,9`,
          `${lotesSku},BBB-SEP,,A-1,20`,
          `${lotesSku},AAA-DIC,,C-3,1`,
          `${lotesSku},,,,33`,
        ].join("\n"),
      );

      const previa = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);
      const filas = (
        previa.body as { rows: { id: string; lotCode: string | null; theoretical: string }[] }
      ).rows;
      const sinLote = filas.find((f) => f.lotCode === null);
      expect(sinLote?.theoretical).toBe("33");

      await request(app.getHttpServer())
        .patch(`/inventory/documents/${id}/lines/${sinLote?.id}`)
        .set("Authorization", bearer(token))
        .send({ lotCode: "NUEVO", expiresAt: "2050-01-01" })
        .expect(200);
      await aprobar(token, id).expect(201);

      const xlsx = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}/xlsx`)
        .set("Authorization", bearer(token))
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on("data", (c: Buffer) => chunks.push(c));
          r.on("end", () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);
      const hoja = await parseSpreadsheet((xlsx.body as Buffer).toString("base64"), "xlsx");
      const encabezado = hoja[0] ?? [];
      const col = (nombre: string) => encabezado.indexOf(nombre);
      const fila = (lote: string) => hoja.find((f) => f[col("Lote")] === lote) ?? [];
      const cifras = (lote: string) =>
        ["Teórico", "Contado", "Diferencia"].map((c) => Number(fila(lote)[col(c)]));

      expect(cifras("NUEVO")).toEqual([0, 33, 33]);
      expect(cifras("ZZZ-JUL")).toEqual([9, 9, 0]);
    });

    it("al subir, la fila sin lote guarda lo que no tiene lote: lo dice el papel de un anulado", async () => {
      const { token, tenantId, warehouseId, lotesSku, lotesId } = await escenario();
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.stockByWarehouse.updateMany({
          where: { productId: lotesId, warehouseId },
          data: { quantity: 63 },
        }),
      );
      const id = await conteo(
        token,
        warehouseId,
        `sku,lote,caducidad,ubicacion,contado\n${lotesSku},,,,33`,
      );
      await request(app.getHttpServer())
        .post(`/inventory/documents/${id}/cancel`)
        .set("Authorization", bearer(token))
        .send({ reason: "se prueba el papel del anulado" })
        .expect(200);

      const xlsx = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}/xlsx`)
        .set("Authorization", bearer(token))
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on("data", (c: Buffer) => chunks.push(c));
          r.on("end", () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);
      const hoja = await parseSpreadsheet((xlsx.body as Buffer).toString("base64"), "xlsx");
      const col = (nombre: string) => (hoja[0] ?? []).indexOf(nombre);

      expect(Number(hoja[1]?.[col("Teórico")])).toBe(33);
    });

    it("la previa de un conteo nunca dice «no hay suficiente existencia»", async () => {
      const { token, tenantId, warehouseId, lotesSku, lotesId } = await escenario();
      // El producto en 10 con lotes que suman 30: la previa vieja encadenaba
      // 10 − 20 − 9 − 1 y acusaba falta de existencia por contar cero.
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.stockByWarehouse.updateMany({
          where: { productId: lotesId, warehouseId },
          data: { quantity: 10 },
        }),
      );
      const id = await conteo(
        token,
        warehouseId,
        [
          "sku,lote,caducidad,ubicacion,contado",
          `${lotesSku},BBB-SEP,2026-09-30,A-1,0`,
          `${lotesSku},ZZZ-JUL,2026-07-01,B-2,0`,
          `${lotesSku},AAA-DIC,2026-12-31,C-3,0`,
        ].join("\n"),
      );

      const previa = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);
      const filas = (
        previa.body as { rows: { errors: { code: string }[]; stockAfter: string | null }[] }
      ).rows;
      expect(filas.flatMap((f) => f.errors.map((e) => e.code))).toEqual([]);
      // El encadenado arranca de lo que de verdad hay en cubetas (30) y
      // termina en lo contado: cero.
      expect(Number(filas.at(-1)?.stockAfter)).toBe(0);

      const res = await aprobar(token, id).expect(201);
      const body = res.body as { stock: { productId: string; quantity: string }[] };
      expect(Number(body.stock.find((s) => s.productId === lotesId)?.quantity)).toBe(0);
    });

    it("dos filas con el mismo lote y ubicación se marcan: la segunda repite a la primera", async () => {
      const { token, warehouseId, lotesSku } = await escenario();
      const id = await conteo(
        token,
        warehouseId,
        [
          "sku,lote,caducidad,ubicacion,contado",
          `${lotesSku},BBB-SEP,2026-09-30,A-1,20`,
          `${lotesSku},BBB-SEP,2026-09-30,A-1,21`,
        ].join("\n"),
      );

      const previa = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set("Authorization", bearer(token))
        .expect(200);
      const filas = (
        previa.body as { rows: { errors: { code: string; args?: { lineNo?: number } }[] }[] }
      ).rows;
      expect(filas[0]?.errors).toEqual([]);
      expect(filas[1]?.errors).toEqual([
        expect.objectContaining({ code: "inventory.count_duplicate_row", args: { lineNo: 1 } }),
      ]);

      const res = await aprobar(token, id).expect(422);
      expect((res.body as { message: string }).message).toMatch(/repite/);
    });

    /** Contar lo mismo que había no es un movimiento: no pasó nada. */
    it("una línea que coincide no genera movimientos", async () => {
      const { token, warehouseId, simpleSku, simpleId } = await escenario();
      const id = await conteo(
        token,
        warehouseId,
        `sku,lote,caducidad,ubicacion,contado\n${simpleSku},,,,40`,
      );

      const res = await aprobar(token, id).expect(201);
      const body = res.body as { movements: { productId: string }[] };

      expect(body.movements.filter((m) => m.productId === simpleId)).toHaveLength(0);
    });

    it("de tres lotes, solo el que difiere se mueve, y el total baja", async () => {
      const { token, tenantId, warehouseId, lotesSku, lotesId } = await escenario();
      const id = await conteo(
        token,
        warehouseId,
        [
          "sku,lote,caducidad,ubicacion,contado",
          `${lotesSku},BBB-SEP,2026-09-30,A-1,20`,
          `${lotesSku},ZZZ-JUL,2026-07-01,B-2,9`,
          `${lotesSku},AAA-DIC,2026-12-31,C-3,1`,
        ].join("\n"),
      );

      const res = await aprobar(token, id).expect(201);
      const body = res.body as { movements: { productId: string }[] };

      // Los tres coinciden: NADA se mueve. Y por eso la respuesta tampoco
      // trae saldos —no hubo pasada del ledger—, así que el total se verifica
      // contra la base.
      expect(body.movements.filter((m) => m.productId === lotesId)).toHaveLength(0);
      const saldo = await prisma.withTenantContext(tenantId, (tx) =>
        tx.stockByWarehouse.findFirst({
          where: { productId: lotesId, warehouseId },
          select: { quantity: true },
        }),
      );
      expect(Number(saldo?.quantity)).toBe(30);
    });

    it("un lote que difiere mueve solo ese lote y baja el total del producto", async () => {
      const { token, warehouseId, lotesSku, lotesId } = await escenario();
      const id = await conteo(
        token,
        warehouseId,
        [
          "sku,lote,caducidad,ubicacion,contado",
          `${lotesSku},BBB-SEP,2026-09-30,A-1,20`,
          // Del lote de julio había 9 y se contaron 5.
          `${lotesSku},ZZZ-JUL,2026-07-01,B-2,5`,
          `${lotesSku},AAA-DIC,2026-12-31,C-3,1`,
        ].join("\n"),
      );

      const res = await aprobar(token, id).expect(201);
      const body = res.body as { stock: { productId: string; quantity: string }[] };

      // 30 − 4 = 26: la invariante `Σ stock_lots == stock_by_warehouse` se
      // sostiene porque el ledger mueve las dos juntas.
      expect(Number(body.stock.find((s) => s.productId === lotesId)?.quantity)).toBe(26);
    });

    it("un lote nuevo en la planilla se crea y queda con su saldo", async () => {
      const { token, tenantId, warehouseId, lotesSku, lotesId } = await escenario();
      const id = await conteo(
        token,
        warehouseId,
        [
          "sku,lote,caducidad,ubicacion,contado",
          `${lotesSku},BBB-SEP,2026-09-30,A-1,20`,
          `${lotesSku},ZZZ-JUL,2026-07-01,B-2,9`,
          `${lotesSku},AAA-DIC,2026-12-31,C-3,1`,
          `${lotesSku},lote-encontrado,2027-03-01,D-4,6`,
        ].join("\n"),
      );

      await aprobar(token, id).expect(201);

      // Nace NORMALIZADO aunque la planilla lo traiga en minúsculas: el
      // código de lote es una clave (`@@unique([productId, lotCode])`), y
      // dejar entrar «lote-encontrado» y «LOTE-ENCONTRADO» como dos lotes
      // partiría el saldo del mismo producto (Carlos, 2026-09-01).
      const creado = await prisma.withTenantContext(tenantId, (tx) =>
        tx.productLot.findFirst({
          where: { productId: lotesId, lotCode: "LOTE-ENCONTRADO" },
          select: { id: true, expiresAt: true },
        }),
      );
      expect(creado).not.toBeNull();

      const lotes = await request(app.getHttpServer())
        .get(`/products/${lotesId}/lots?withStock=true`)
        .set("Authorization", bearer(token))
        .expect(200);
      const nuevo = (lotes.body as { lotCode: string; totalQuantity: string }[]).find(
        (l) => l.lotCode === "LOTE-ENCONTRADO",
      );
      expect(Number(nuevo?.totalQuantity)).toBe(6);
    });

    /**
     * Un conteo puede tardar horas. Si el saldo se movió entre mirar la
     * reconciliación y aprobar, gana **lo contado** —es lo que alguien vio con
     * los ojos— pero queda registrado que hubo deriva.
     */
    it("si el saldo cambió mientras tanto, gana lo contado y se anota la deriva", async () => {
      const { token, tenantId, warehouseId, simpleSku, simpleId } = await escenario();
      const id = await conteo(
        token,
        warehouseId,
        `sku,lote,caducidad,ubicacion,contado\n${simpleSku},,,,35`,
      );

      // Entran 10 más DESPUÉS de contar: el teórico pasa de 40 a 50.
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.stockByWarehouse.update({
          where: { productId_warehouseId: { productId: simpleId, warehouseId } },
          data: { quantity: 50 },
        }),
      );

      const res = await aprobar(token, id).expect(201);
      const body = res.body as {
        stock: { productId: string; quantity: string }[];
        drifted: number;
      };

      // El saldo final es lo CONTADO, y la salida fue del teórico FRESCO (50).
      expect(Number(body.stock.find((s) => s.productId === simpleId)?.quantity)).toBe(35);
      expect(body.drifted).toBe(1);
    });

    it("sin `inventory:manage` no se aprueba", async () => {
      const { token, tenantId, warehouseId, simpleSku } = await escenario();
      const id = await conteo(
        token,
        warehouseId,
        `sku,lote,caducidad,ubicacion,contado\n${simpleSku},,,,35`,
      );
      // El operario tiene `movement` —captura conteos todos los días— y aun
      // así no puede aprobarlos.
      const operario = await tokenSinManage(tenantId);

      await aprobar(operario, id).expect(403);
    });
  });

  describe("F10-SEC2-28 — un conteo acepta hasta 25,000 renglones; lo demás sigue en 10,000", () => {
    async function borrador(token: string, warehouseId: string, type: "physical_count" | "entry") {
      const creado = await request(app.getHttpServer())
        .post("/inventory/documents")
        .set("Authorization", bearer(token))
        .send({ type, warehouseId })
        .expect(201);
      return (creado.body as { id: string }).id;
    }

    /** Un CSV con `renglones` renglones de datos (un sku que no existe: nada se guarda). */
    const csvDe = (renglones: number, columna: "contado" | "cantidad") =>
      `sku,${columna}\n${Array.from({ length: renglones }, (_, i) => `NO-EXISTE-${i},1`).join("\n")}\n`;

    const importar = (token: string, id: string, file: string) =>
      request(app.getHttpServer())
        .post(`/inventory/documents/${id}/lines/import`)
        .set("Authorization", bearer(token))
        .send({ file, format: "csv", mode: "replace" });

    it("un conteo de 10,001 renglones se acepta y se lee completo", async () => {
      const { token, warehouseId } = await escenario();
      const id = await borrador(token, warehouseId, "physical_count");

      const res = await importar(token, id, csvDe(10_001, "contado")).expect(200);

      const cuerpo = res.body as { imported: number; withErrors: number; rows: unknown[] };
      expect(cuerpo.rows).toHaveLength(10_001);
      expect(cuerpo.withErrors).toBe(10_001);
      expect(cuerpo.imported).toBe(0);
    });

    it("un conteo de 25,001 renglones se rechaza con el tope de los conteos en el mensaje", async () => {
      const { token, warehouseId } = await escenario();
      const id = await borrador(token, warehouseId, "physical_count");

      const res = await importar(token, id, csvDe(25_001, "contado")).expect(400);

      expect(res.body).toMatchObject({
        code: "common.import_too_many_rows",
        message: "El archivo tiene más de 25,000 renglones. Divídelo en partes más chicas.",
      });
    });

    it("una entrada sigue en 10,000: 10,001 renglones se rechazan con el mensaje de siempre", async () => {
      const { token, warehouseId } = await escenario();
      const id = await borrador(token, warehouseId, "entry");

      const res = await importar(token, id, csvDe(10_001, "cantidad")).expect(400);

      expect(res.body).toMatchObject({
        code: "common.import_too_many_rows",
        message: "El archivo tiene más de 10,000 renglones. Divídelo en partes más chicas.",
      });
    });
  });
});

/** La petición, ya en camino: supertest no la manda hasta que alguien la espera. */
function enCurso(peticion: request.Test): Promise<request.Response> {
  return peticion.then((respuesta) => respuesta);
}

/**
 * F10-SEC2-27 — toma un candado en una transacción aparte y lo sostiene hasta
 * `soltar()`. `tomar` corre la consulta que bloquea; el `pid` de esa conexión
 * es el que `esperarEnFila` usa para saber quién está formado detrás.
 */
async function sostenerCandado(
  prisma: PrismaService,
  tenantId: string,
  tomar: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<{ pid: number; soltar: () => Promise<void> }> {
  let soltar: () => void = () => undefined;
  const sostenido = new Promise<void>((resolve) => {
    soltar = resolve;
  });
  let avisar: (pid: number) => void = () => undefined;
  let fallar: (error: unknown) => void = () => undefined;
  const tomado = new Promise<number>((resolve, reject) => {
    avisar = resolve;
    fallar = reject;
  });
  const transaccion = prisma.withTenantContext(tenantId, async (tx) => {
    await tomar(tx);
    const [fila] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    avisar(Number(fila?.pid));
    await sostenido;
  });
  transaccion.catch(fallar);
  const pid = await tomado;
  return {
    pid,
    soltar: async () => {
      soltar();
      await transaccion;
    },
  };
}

/**
 * Espera a que `cuantos` procesos estén formados detrás del candado de `pid`,
 * directa o indirectamente (el segundo que pide la misma fila espera al
 * primero). Si `oTermine` termina antes, deja de esperar: es la petición que
 * no encontró a quién esperar.
 */
async function esperarEnFila(
  prisma: PrismaService,
  pid: number,
  cuantos: number,
  oTermine?: Promise<unknown>,
): Promise<void> {
  let terminada = false;
  oTermine?.then(
    () => {
      terminada = true;
    },
    () => {
      terminada = true;
    },
  );
  for (let intento = 0; intento < 100; intento++) {
    if (terminada) return;
    const [fila] = await prisma.$queryRaw<{ n: number }[]>`
      WITH RECURSIVE fila (pid) AS (
        SELECT a.pid FROM pg_stat_activity a
         WHERE a.datname = current_database() AND ${pid}::int = ANY (pg_blocking_pids(a.pid))
        UNION
        SELECT a.pid FROM pg_stat_activity a
          JOIN fila f ON f.pid = ANY (pg_blocking_pids(a.pid))
         WHERE a.datname = current_database()
      )
      SELECT count(*)::int AS n FROM fila`;
    if ((fila?.n ?? 0) >= cuantos) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`No se formaron ${cuantos} peticiones detrás del candado`);
}
