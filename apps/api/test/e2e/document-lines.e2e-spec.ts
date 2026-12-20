import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { localCalendarDate } from "@sellpoint/shared";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { bearer, crearProducto, registerTenant } from "./support/billing-scenario";
import { extractTokenFromLink } from "./support/extract-token-from-link";
import { startTestApp } from "./support/start-test-app";

/**
 * F3-DOC-04 — las líneas del borrador.
 *
 * El borrador es lo que permite cargar 80 productos, cerrar el sistema y
 * retomar por folio: cada cambio se guarda de inmediato. Por eso guarda **sin
 * validar de fondo** — una línea a medio llenar es un estado legítimo mientras
 * el documento sea borrador. La validación dura es del `confirm`.
 */
describe("Líneas del borrador (F3-DOC-04)", () => {
  let app: INestApplication<App>;
  let token: string;
  let warehouseId: string;
  let productId: string;
  let otherProductId: string;
  let presentationId: string;
  const OWNER_PASSWORD = "twelve-characters";

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);

    const email = `owner-${randomUUID()}@example.com`;
    await request(app.getHttpServer())
      .post("/auth/register-tenant")
      .send({
        tenantName: `Tenant lineas ${randomUUID()}`,
        email,
        password: OWNER_PASSWORD,
        firstName: "Ana",
        lastName: "Pérez",
        locale: "es",
      })
      .expect(201);
    const mailer = app.get<NoopMailer>(MAILER);
    const verify = extractTokenFromLink(mailer.sent.find((m) => m.to === email)?.vars.link);
    await request(app.getHttpServer())
      .post("/auth/verify-email")
      .send({ token: verify })
      .expect(200);
    const login = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ email, password: OWNER_PASSWORD })
      .expect(200);
    token = (login.body as { accessToken: string }).accessToken;

    const warehouse = await request(app.getHttpServer())
      .post("/warehouses")
      .set("Authorization", `Bearer ${token}`)
      .send({ name: `Central ${randomUUID()}` })
      .expect(201);
    warehouseId = (warehouse.body as { id: string }).id;

    const producto = await request(app.getHttpServer())
      .post("/products")
      .set("Authorization", `Bearer ${token}`)
      .send({ sku: `LIN-${randomUUID()}`, name: "Paracetamol", price: 10 })
      .expect(201);
    productId = (producto.body as { id: string }).id;

    // La presentación base la crea el alta; el detalle es quien la devuelve.
    const detalle = await request(app.getHttpServer())
      .get(`/products/${productId}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    presentationId =
      (detalle.body as { presentations: { id: string }[] }).presentations[0]?.id ?? "";

    const otro = await request(app.getHttpServer())
      .post("/products")
      .set("Authorization", `Bearer ${token}`)
      .send({ sku: `LIN2-${randomUUID()}`, name: "Ibuprofeno", price: 5 })
      .expect(201);
    otherProductId = (otro.body as { id: string }).id;
  });

  afterAll(async () => {
    await app.close();
  });

  const auth = () => ({ Authorization: `Bearer ${token}` });

  async function nuevoBorrador(type: "entry" | "exit" = "entry"): Promise<string> {
    const res = await request(app.getHttpServer())
      .post("/inventory/documents")
      .set(auth())
      .send({ type, warehouseId })
      .expect(201);
    return (res.body as { id: string }).id;
  }

  const agregar = (documentId: string, body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post(`/inventory/documents/${documentId}/lines`)
      .set(auth())
      .send(body);

  describe("crear el borrador", () => {
    it("nace con folio, en borrador y vacío", async () => {
      const res = await request(app.getHttpServer())
        .post("/inventory/documents")
        .set(auth())
        .send({ type: "entry", warehouseId })
        .expect(201);

      expect(res.body).toMatchObject({ status: "draft", type: "entry" });
      expect((res.body as { folio: string }).folio).toMatch(/^ENT-\d{6}$/);
    });

    it("la serie avanza por tipo: la primera salida es SAL-000001", async () => {
      const res = await request(app.getHttpServer())
        .post("/inventory/documents")
        .set(auth())
        .send({ type: "exit", warehouseId })
        .expect(201);

      expect((res.body as { folio: string }).folio).toBe("SAL-000001");
    });

    it("un almacén que no existe se rechaza", async () => {
      await request(app.getHttpServer())
        .post("/inventory/documents")
        .set(auth())
        .send({ type: "entry", warehouseId: randomUUID() })
        .expect(404);
    });
  });

  describe("agregar, editar y quitar líneas", () => {
    it("las líneas se devuelven en el orden en que se capturaron", async () => {
      const id = await nuevoBorrador();
      await agregar(id, { productId, quantity: 3 }).expect(201);
      await agregar(id, { productId: otherProductId, quantity: 5 }).expect(201);

      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);

      const lines = (detalle.body as { lines: { lineNo: number; productId: string }[] }).lines;
      expect(lines.map((l) => l.lineNo)).toEqual([1, 2]);
      expect(lines[0]?.productId).toBe(productId);
    });

    /**
     * El mismo producto CON LA MISMA presentación es la misma línea: sumar es
     * lo que espera quien escanea el mismo código dos veces. Con otra
     * presentación son líneas distintas, porque "2 cajas" y "3 unidades" no se
     * pueden sumar sin convertir.
     */
    /**
     * Revisión manual de Carlos (2026-08-19): una línea recién agregada nacía
     * con `presentationId: null` y el selector ofrecía "Unidad base" ADEMÁS
     * de la "Unidad" que el alta creó — dos nombres para lo mismo, y el
     * camino null esquivaba `allowFractionalInput`. La línea nace ahora con
     * la presentación de factor 1: matemáticamente neutra (cantidad × 1),
     * pero bien nombrada y con la regla de enteros puesta.
     */
    it("sin presentación explícita, la línea nace con la de factor 1", async () => {
      const id = await nuevoBorrador();

      const res = await agregar(id, { productId, quantity: 2 }).expect(201);

      expect((res.body as { presentationId: string | null }).presentationId).toBe(presentationId);
    });

    /** Y por eso escanear dos veces SIN presentación suma con la que nació. */
    it("dos agregados sin presentación caen en la misma línea", async () => {
      const id = await nuevoBorrador();
      await agregar(id, { productId, quantity: 2 }).expect(201);
      await agregar(id, { productId, presentationId, quantity: 3 }).expect(201);

      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      const rows = (detalle.body as { rows: { quantityInput: string }[] }).rows;
      expect(rows).toHaveLength(1);
      expect(rows[0]?.quantityInput).toBe("5");
    });

    /** `null` EXPLÍCITO sigue siendo la unidad base: el default es solo para lo no dicho. */
    it("con null explícito la línea queda en unidad base", async () => {
      const id = await nuevoBorrador();

      const res = await agregar(id, { productId, presentationId: null, quantity: 2 }).expect(201);

      expect((res.body as { presentationId: string | null }).presentationId).toBeNull();
    });

    it("el mismo producto y presentación suma en vez de duplicar", async () => {
      const id = await nuevoBorrador();
      await agregar(id, { productId, presentationId, quantity: 2 }).expect(201);
      await agregar(id, { productId, presentationId, quantity: 3 }).expect(201);

      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);

      const lines = (detalle.body as { lines: { quantity: string }[] }).lines;
      expect(lines).toHaveLength(1);
      expect(Number(lines[0]?.quantity)).toBe(5);
    });

    it("una línea a medio llenar se guarda: es un borrador, no un asiento", async () => {
      const id = await nuevoBorrador();

      await agregar(id, { productId }).expect(201);
    });

    it("editar y quitar una línea", async () => {
      const id = await nuevoBorrador();
      const linea = await agregar(id, { productId, quantity: 1 }).expect(201);
      const lineId = (linea.body as { id: string }).id;

      await request(app.getHttpServer())
        .patch(`/inventory/documents/${id}/lines/${lineId}`)
        .set(auth())
        .send({ quantity: 9 })
        .expect(200);
      await request(app.getHttpServer())
        .delete(`/inventory/documents/${id}/lines/${lineId}`)
        .set(auth())
        .expect(204);

      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      expect((detalle.body as { lines: unknown[] }).lines).toHaveLength(0);
    });

    it("el reemplazo masivo pisa todo lo que había (pegado desde la tabla)", async () => {
      const id = await nuevoBorrador();
      await agregar(id, { productId, quantity: 1 }).expect(201);

      await request(app.getHttpServer())
        .put(`/inventory/documents/${id}/lines`)
        .set(auth())
        .send({ lines: [{ productId: otherProductId, quantity: 7 }] })
        .expect(200);

      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      const lines = (detalle.body as { lines: { productId: string }[] }).lines;
      expect(lines).toHaveLength(1);
      expect(lines[0]?.productId).toBe(otherProductId);
    });
  });

  describe("lo confirmado y lo anulado no se tocan", () => {
    it("agregar una línea a un documento anulado da 409", async () => {
      const id = await nuevoBorrador();
      await request(app.getHttpServer())
        .post(`/inventory/documents/${id}/cancel`)
        .set(auth())
        .send({ reason: "Me equivoqué" })
        .expect(200);

      await agregar(id, { productId, quantity: 1 }).expect(409);
    });

    it("anular deja el folio: la serie no pierde números", async () => {
      const id = await nuevoBorrador();
      const antes = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);

      const anulado = await request(app.getHttpServer())
        .post(`/inventory/documents/${id}/cancel`)
        .set(auth())
        .send({ reason: "Duplicado" })
        .expect(200);

      expect((anulado.body as { folio: string }).folio).toBe(
        (antes.body as { folio: string }).folio,
      );
      expect((anulado.body as { status: string }).status).toBe("canceled");
    });
  });

  describe("aislamiento", () => {
    it("un documento de otro tenant no existe para este", async () => {
      await request(app.getHttpServer())
        .get(`/inventory/documents/${randomUUID()}`)
        .set(auth())
        .expect(404);
    });

    it("sin token no se llega a ningún lado", async () => {
      await request(app.getHttpServer()).post("/inventory/documents").send({}).expect(401);
    });
  });
  /**
   * F3-DOC-05 — cargar el borrador desde una planilla.
   *
   * La decisión que define este endpoint: **las filas con error igual entran**
   * marcadas. El import de productos de F2 hace lo contrario, y acá no sirve:
   * el destino es un BORRADOR, que existe para corregirse en pantalla. Devolver
   * un archivo de 200 filas porque tres tienen el sku mal obliga a editar en
   * Excel y volver a subir.
   */
  describe("importar desde una planilla (F3-DOC-05)", () => {
    let sku: string;

    beforeAll(async () => {
      const detalle = await request(app.getHttpServer())
        .get(`/products/${productId}`)
        .set(auth())
        .expect(200);
      sku = (detalle.body as { sku: string }).sku;
    });

    const csv = (filas: string[][]) =>
      [
        "sku,presentacion,cantidad,costo_unitario,lote,caducidad,ubicacion",
        ...filas.map((f) => f.join(",")),
      ].join("\n");

    const importar = (documentId: string, file: string, mode: "replace" | "append" = "append") =>
      request(app.getHttpServer())
        .post(`/inventory/documents/${documentId}/lines/import`)
        .set(auth())
        .send({ file, format: "csv", mode });

    /**
     * Una caducidad por venir, relativa a hoy: una entrada ya no recibe
     * mercancía caducada (2026-11-02), y una fecha fija acaba en el pasado.
     * El día se corre hasta pasar del 12 para que `DD/MM` no se pueda leer
     * como `MM/DD`: así la prueba sigue fijando que manda el día primero.
     */
    /**
     * Hoy en el día del NEGOCIO (CDMX), a medianoche UTC: el corte de la
     * caducidad (2026-12-18). De 18:00 a 24:00 de CDMX el día de UTC ya es
     * mañana, y un «ayer» de UTC todavía sería hoy para el negocio.
     */
    const hoyDelNegocio = () =>
      new Date(`${localCalendarDate("America/Mexico_City", new Date())}T00:00:00.000Z`);
    const porVenir = (() => {
      const d = hoyDelNegocio();
      d.setUTCDate(d.getUTCDate() + 45);
      while (d.getUTCDate() <= 12) {
        d.setUTCDate(d.getUTCDate() + 1);
      }
      const iso = d.toISOString().slice(0, 10);
      const [anio, mes, diaDelMes] = iso.split("-");
      return { iso, dmy: `${diaDelMes}/${mes}/${anio}` };
    })();
    const ayer = (() => {
      const d = hoyDelNegocio();
      d.setUTCDate(d.getUTCDate() - 1);
      return d.toISOString().slice(0, 10);
    })();

    it("la plantilla trae las columnas del tipo", async () => {
      const res = await request(app.getHttpServer())
        .get("/inventory/documents/template?type=entry&format=csv")
        .set(auth())
        .expect(200);

      expect(res.text).toContain(
        "sku,presentacion,cantidad,costo_unitario,lote,caducidad,ubicacion",
      );
    });

    /**
     * Carlos (2026-10-31): en el xlsx, la cantidad, el costo unitario y el
     * contado son NÚMEROS; el sku, la presentación, el lote, la caducidad y la
     * ubicación van con formato Texto. Y la plantilla llenada en Excel se
     * vuelve a subir sin perder nada.
     */
    it("el xlsx lleva números y texto donde van, y se vuelve a subir igual", async () => {
      const ExcelJS = (await import("exceljs")).default;
      const descargar = async (type: string) => {
        const res = await request(app.getHttpServer())
          .get(`/inventory/documents/template?type=${type}&format=xlsx`)
          .set(auth())
          .buffer(true)
          .parse((r, cb) => {
            const chunks: Buffer[] = [];
            r.on("data", (c: Buffer) => chunks.push(c));
            r.on("end", () => cb(null, Buffer.concat(chunks)));
          })
          .expect(200);
        const workbook = new ExcelJS.Workbook();
        type XlsxInput = Parameters<typeof workbook.xlsx.load>[0];
        await workbook.xlsx.load(res.body as unknown as XlsxInput);
        const sheet = workbook.worksheets[0];
        if (sheet === undefined) {
          throw new Error("sin hoja");
        }
        const celda = (nombre: string) =>
          sheet.getRow(2).getCell((sheet.getRow(1).values as unknown[]).indexOf(nombre));
        return { workbook, celda };
      };
      const esTexto = (celda: { numFmt: string }, nombre: string) =>
        expect({ nombre, numFmt: celda.numFmt }).toEqual({ nombre, numFmt: "@" });

      const entrada = await descargar("entry");
      expect(entrada.celda("cantidad").value).toBe(3);
      expect(entrada.celda("costo_unitario").value).toBe(15.5);
      // La caducidad también va como Texto (Carlos, 2026-11-01): una fecha
      // pegada no cambia de formato; la importación la lee como texto.
      for (const nombre of ["sku", "presentacion", "lote", "caducidad", "ubicacion"]) {
        esTexto(entrada.celda(nombre), nombre);
      }
      // La caducidad de ejemplo es del año que viene (Carlos, 2026-11-02): una
      // fija ya había pasado, y una entrada no recibe mercancía caducada.
      const ejemplo = String(entrada.celda("caducidad").value);
      expect(ejemplo).toBe(`${new Date().getUTCFullYear() + 1}-12-31`);

      const salida = await descargar("exit");
      expect(salida.celda("cantidad").value).toBe(1);
      esTexto(salida.celda("lote"), "lote");

      const conteo = await descargar("physical_count");
      expect(conteo.celda("contado").value).toBe(9);
      esTexto(conteo.celda("sku"), "sku");

      // Se llena la de entrada con un producto real: el sku como texto, las
      // cantidades como las teclea Excel, en número.
      entrada.celda("sku").value = sku;
      entrada.celda("presentacion").value = "";
      entrada.celda("lote").value = "0042";
      entrada.celda("costo_unitario").value = 8.5;
      // La caducidad se queda la del ejemplo: la plantilla se sube tal cual.
      const llenada = Buffer.from(await entrada.workbook.xlsx.writeBuffer()).toString("base64");

      const id = await nuevoBorrador();
      const res = await request(app.getHttpServer())
        .post(`/inventory/documents/${id}/lines/import`)
        .set(auth())
        .send({ file: llenada, format: "xlsx", mode: "replace" })
        .expect(200);
      expect(res.body).toMatchObject({ imported: 1, withErrors: 0 });

      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      // El producto no maneja lote, así que el borrador marca la línea para
      // corregirla en pantalla; lo que importa acá es que llegó lo tecleado.
      expect((detalle.body as { rows: Record<string, unknown>[] }).rows[0]).toEqual(
        expect.objectContaining({
          productId,
          quantityInput: "3",
          unitCost: "8.5",
          lotCode: "0042",
          location: "A-3",
          // Llegó sin rebotar por caducada: la del ejemplo está por venir.
          expiresAt: `${ejemplo}T00:00:00.000Z`,
        }),
      );
    });

    /**
     * Carlos (2026-11-01): la caducidad va con formato Texto, así que lo
     * tecleado llega como texto. `DD/MM/AAAA` se lee con el día primero; lo
     * que no es una fecha clara se marca en su fila y la línea se guarda sin
     * caducidad, para corregirla en pantalla (nunca un error del servidor).
     */
    it("la caducidad escrita como texto se entiende, y la que no es fecha se marca en su fila", async () => {
      const id = await nuevoBorrador();
      const res = await importar(
        id,
        csv([
          [sku, "", "3", "10", "L-AGO", porVenir.dmy, ""],
          [sku, "", "1", "10", "L-FEB", "31/02/2026", ""],
        ]),
        "replace",
      ).expect(200);

      expect(res.body).toMatchObject({ imported: 2, withErrors: 1 });
      expect((res.body as { rows: { error: string | null }[] }).rows.map((r) => r.error)).toEqual([
        null,
        "inventory.expiry_invalid",
      ]);
      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      const filas = (detalle.body as { rows: { lotCode: string; expiresAt: string | null }[] })
        .rows;
      expect(filas.find((f) => f.lotCode === "L-AGO")?.expiresAt).toMatch(
        new RegExp(`^${porVenir.iso}`),
      );
      expect(filas.find((f) => f.lotCode === "L-FEB")?.expiresAt).toBeNull();
    });

    /**
     * Carlos (2026-11-02): un lote se guardó con 0027-10-01. La planilla ya
     * no deja pasar el año de dos cifras como 0027 (lo lee como 20AA), pero sí
     * un 1999 o un 2150: se marca en su fila y la línea se guarda SIN esa
     * caducidad, igual que una fecha que no se entiende.
     */
    it("una caducidad con el año fuera de 2000–2099 se marca en su fila y no se guarda", async () => {
      const id = await nuevoBorrador();
      const res = await importar(
        id,
        csv([[sku, "", "3", "10", "L-1999", "1999-12-31", ""]]),
        "replace",
      ).expect(200);

      expect(res.body).toMatchObject({ imported: 1, withErrors: 1 });
      expect((res.body as { rows: { error: string | null }[] }).rows[0]?.error).toBe(
        "inventory.expiry_year_out_of_range",
      );
      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      expect(
        (detalle.body as { rows: { expiresAt: string | null }[] }).rows[0]?.expiresAt,
      ).toBeNull();
    });

    it("en una entrada, una caducidad que ya pasó se marca en su fila y no se guarda", async () => {
      const id = await nuevoBorrador();
      const res = await importar(
        id,
        csv([[sku, "", "3", "10", "L-AYER", ayer, ""]]),
        "replace",
      ).expect(200);

      expect(res.body).toMatchObject({ imported: 1, withErrors: 1 });
      expect((res.body as { rows: { error: string | null }[] }).rows[0]?.error).toBe(
        "inventory.expiry_in_past",
      );
      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      expect(
        (detalle.body as { rows: { expiresAt: string | null }[] }).rows[0]?.expiresAt,
      ).toBeNull();
    });

    it("en una entrada, un costo negativo se marca en su fila y la línea se guarda sin costo (F10-SEC2-22)", async () => {
      const id = await nuevoBorrador();
      const res = await importar(id, csv([[sku, "", "3", "-10", "", "", ""]]), "replace").expect(
        200,
      );

      expect(res.body).toMatchObject({ imported: 1, withErrors: 1 });
      expect((res.body as { rows: { error: string | null }[] }).rows[0]?.error).toBe(
        "inventory.unit_cost_negative",
      );
      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      expect(
        (detalle.body as { rows: { unitCost: string | null }[] }).rows[0]?.unitCost,
      ).toBeNull();
    });

    it("una salida no pide costo unitario: no tiene precio de compra", async () => {
      const res = await request(app.getHttpServer())
        .get("/inventory/documents/template?type=exit&format=csv")
        .set(auth())
        .expect(200);

      expect(res.text).not.toContain("costo_unitario");
    });

    it("carga las filas del archivo como líneas del borrador", async () => {
      const id = await nuevoBorrador();

      const res = await importar(id, csv([[sku, "", "5", "", "", "", ""]])).expect(200);

      expect(res.body).toMatchObject({ imported: 1, withErrors: 0 });
      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      expect((detalle.body as { lines: unknown[] }).lines).toHaveLength(1);
    });

    it("`replace` pisa lo que había; `append` suma", async () => {
      const id = await nuevoBorrador();
      await importar(id, csv([[sku, "", "1", "", "", "", ""]])).expect(200);
      await importar(id, csv([[sku, "", "2", "", "", "", ""]]), "append").expect(200);

      let detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      expect((detalle.body as { lines: unknown[] }).lines).toHaveLength(2);

      await importar(id, csv([[sku, "", "9", "", "", "", ""]]), "replace").expect(200);
      detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      expect((detalle.body as { lines: unknown[] }).lines).toHaveLength(1);
    });

    /**
     * Carlos (2026-09-01): la planilla era la puerta por donde entraban lotes
     * en minúsculas. Todos los demás caminos al API normalizan en el DTO
     * (`lotCodeField`), pero el import leía la celda tal cual — y como
     * `product_lots` tiene `@@unique([productId, lotCode])`, «st9» y «ST9»
     * terminaban siendo DOS lotes del mismo producto: existencias partidas y
     * FEFO tratándolos por separado.
     */
    it("el lote de la planilla entra NORMALIZADO: «st9» y «ST9» no pueden ser dos lotes", async () => {
      const id = await nuevoBorrador();

      await importar(id, csv([[sku, "", "2", "", "st9-a", "", ""]])).expect(200);

      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      const linea = (detalle.body as { lines: { lotCode: string | null }[] }).lines[0];
      // El guion sobrevive (los lotes de proveedor lo traen); lo que se
      // unifica son las mayúsculas.
      expect(linea?.lotCode).toBe("ST9-A");
    });

    it("una fila con sku inexistente entra MARCADA y no aborta las demás", async () => {
      const id = await nuevoBorrador();

      const res = await importar(
        id,
        csv([
          [sku, "", "3", "", "", "", ""],
          ["NO-EXISTE", "", "4", "", "", "", ""],
        ]),
      ).expect(200);

      expect(res.body).toMatchObject({ imported: 1, withErrors: 1 });
      const rows = (res.body as { rows: { row: number; error: string | null }[] }).rows;
      // La fila que se reporta es la que el usuario ve en Excel: la 3, no la 1.
      expect(rows[1]).toMatchObject({ row: 3, error: "inventory.product_not_found" });
    });

    it("sobre un documento anulado se rechaza", async () => {
      const id = await nuevoBorrador();
      await request(app.getHttpServer())
        .post(`/inventory/documents/${id}/cancel`)
        .set(auth())
        .send({ reason: "No va" })
        .expect(200);

      await importar(id, csv([[sku, "", "1", "", "", "", ""]])).expect(409);
    });
  });
  /**
   * F3-DOC-06 — el listado por serie y **el detalle como VISTA PREVIA**.
   *
   * No hay endpoint de previa aparte: el detalle del borrador resuelve sus
   * líneas contra el saldo del momento y devuelve qué pasaría. Que sea la
   * MISMA `resolveLines` que usa el confirm es lo que garantiza que lo que se
   * ve sea lo que se asienta.
   */
  describe("listado y vista previa (F3-DOC-06)", () => {
    const listar = (query: string) =>
      request(app.getHttpServer()).get(`/inventory/documents?${query}`).set(auth());

    it("lista por tipo, más nuevos primero", async () => {
      await nuevoBorrador("entry");
      const res = await listar("type=entry").expect(200);

      const rows = (res.body as { rows: { type: string }[] }).rows;
      expect(rows.length).toBeGreaterThanOrEqual(1);
      expect(rows.every((r) => r.type === "entry")).toBe(true);
    });

    it("la búsqueda por folio es parcial y no distingue mayúsculas", async () => {
      const id = await nuevoBorrador("entry");
      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      const folio = (detalle.body as { folio: string }).folio;
      const numero = folio.split("-")[1] ?? "";

      const porNumero = await listar(`type=entry&folio=${numero}`).expect(200);
      const porPrefijoMinuscula = await listar("type=entry&folio=ent").expect(200);

      expect((porNumero.body as { rows: { folio: string }[] }).rows.map((r) => r.folio)).toContain(
        folio,
      );
      expect((porPrefijoMinuscula.body as { rows: unknown[] }).rows.length).toBeGreaterThan(0);
    });

    it("el buscador también encuentra la entrada por su referencia, como la factura del proveedor (Carlos, 2026-12-20)", async () => {
      const conFactura = await nuevoBorrador("entry");
      await request(app.getHttpServer())
        .patch(`/inventory/documents/${conFactura}`)
        .set(auth())
        .send({ reference: "A9012954694" })
        .expect(200);
      // Una referencia más larga que cualquier folio: antes el filtro rebotaba con 400.
      const larga = await nuevoBorrador("entry");
      await request(app.getHttpServer())
        .patch(`/inventory/documents/${larga}`)
        .set(auth())
        .send({ reference: "CFDI-2026-000123-ABCDEFGHIJKLMN" })
        .expect(200);
      const ids = (body: unknown) => (body as { rows: { id: string }[] }).rows.map((r) => r.id);

      const exacta = await listar("type=entry&folio=A9012954694").expect(200);
      expect(ids(exacta.body)).toEqual([conFactura]);
      // Un pedazo, en minúsculas, también la encuentra.
      const pedazo = await listar("type=entry&folio=a901295").expect(200);
      expect(ids(pedazo.body)).toEqual([conFactura]);
      const porLarga = await listar(
        `type=entry&folio=${encodeURIComponent("CFDI-2026-000123-ABCDEFGHIJKLMN")}`,
      ).expect(200);
      expect(ids(porLarga.body)).toEqual([larga]);
      // Junto con el rango de fechas (que también es un OR por estado), las dos
      // condiciones se cumplen a la vez.
      const hoy = new Date().toISOString().slice(0, 10);
      const conRango = await listar(
        `type=entry&folio=A9012954694&from=2020-01-01&to=${hoy}`,
      ).expect(200);
      expect(ids(conRango.body)).toEqual([conFactura]);
      const fueraDeRango = await listar(
        "type=entry&folio=A9012954694&from=2020-01-01&to=2020-01-02",
      ).expect(200);
      expect(ids(fueraDeRango.body)).toEqual([]);
    });

    it("por defecto NO trae los anulados; con el filtro sí", async () => {
      const id = await nuevoBorrador("entry");
      await request(app.getHttpServer())
        .post(`/inventory/documents/${id}/cancel`)
        .set(auth())
        .send({ reason: "Prueba" })
        .expect(200);

      const porDefecto = await listar("type=entry").expect(200);
      const conAnulados = await listar("type=entry&status=canceled").expect(200);

      const ids = (rows: unknown) => (rows as { id: string }[]).map((r) => r.id);
      expect(ids((porDefecto.body as { rows: unknown }).rows)).not.toContain(id);
      expect(ids((conAnulados.body as { rows: unknown }).rows)).toContain(id);
    });

    it("cada fila trae cuántas líneas tiene, sin pedir el detalle", async () => {
      const id = await nuevoBorrador("entry");
      await agregar(id, { productId, quantity: 1 }).expect(201);
      await agregar(id, { productId: otherProductId, quantity: 1 }).expect(201);

      const res = await listar("type=entry&pageSize=100").expect(200);
      const fila = (res.body as { rows: { id: string; lineCount: number }[] }).rows.find(
        (r) => r.id === id,
      );

      expect(fila?.lineCount).toBe(2);
    });

    describe("el detalle ES la vista previa", () => {
      it("muestra el stock actual y el resultante SIN tocar el saldo real", async () => {
        const id = await nuevoBorrador("entry");
        await agregar(id, { productId, quantity: 36 }).expect(201);

        const detalle = await request(app.getHttpServer())
          .get(`/inventory/documents/${id}`)
          .set(auth())
          .expect(200);

        const fila = (detalle.body as { rows: { stockBefore: string; stockAfter: string }[] })
          .rows[0];
        expect(Number(fila?.stockBefore)).toBe(0);
        expect(Number(fila?.stockAfter)).toBe(36);

        // Y el saldo REAL sigue intacto: mirar es gratis.
        const otra = await request(app.getHttpServer())
          .get(`/inventory/documents/${id}`)
          .set(auth())
          .expect(200);
        expect(
          Number((otra.body as { rows: { stockBefore: string }[] }).rows[0]?.stockBefore),
        ).toBe(0);
      });

      it("una presentación ×N convierte a unidad base en la previa", async () => {
        const id = await nuevoBorrador("entry");
        await agregar(id, { productId, presentationId, quantity: 3 }).expect(201);

        const detalle = await request(app.getHttpServer())
          .get(`/inventory/documents/${id}`)
          .set(auth())
          .expect(200);

        const fila = (detalle.body as { rows: { quantityBase: string }[] }).rows[0];
        expect(Number(fila?.quantityBase)).toBe(3);
      });

      /**
       * La previa junta TODOS los errores en vez de tirar el primero: quien
       * cargó 80 líneas necesita ver las cinco que están mal de una vez, no
       * descubrirlas de a una.
       */
      it("una línea sin cantidad aparece con su error, y el resumen lo cuenta", async () => {
        const id = await nuevoBorrador("entry");
        await agregar(id, { productId }).expect(201);
        await agregar(id, { productId: otherProductId, quantity: 5 }).expect(201);

        const detalle = await request(app.getHttpServer())
          .get(`/inventory/documents/${id}`)
          .set(auth())
          .expect(200);

        const body = detalle.body as {
          rows: { errors: { code: string }[] }[];
          summary: { errors: number; lines: number };
        };
        expect(body.summary.lines).toBe(2);
        expect(body.summary.errors).toBe(1);
        expect(body.rows[0]?.errors).toHaveLength(1);
        expect(body.rows[1]?.errors).toHaveLength(0);
      });

      it("una salida sin saldo se marca con el disponible, no revienta la previa", async () => {
        const id = await nuevoBorrador("exit");
        await agregar(id, { productId, quantity: 999 }).expect(201);

        const detalle = await request(app.getHttpServer())
          .get(`/inventory/documents/${id}`)
          .set(auth())
          .expect(200);

        const body = detalle.body as { rows: { errors: { code: string }[]; available: string }[] };
        expect(body.rows[0]?.errors[0]?.code).toBe("inventory.insufficient_stock");
        expect(Number(body.rows[0]?.available)).toBe(0);
      });
    });
  });
  describe("productos de otro negocio (F10-SEC2-23)", () => {
    let ajeno: { productId: string; presentationId: string };

    beforeAll(async () => {
      const otro = await registerTenant(app, "lineas-ajeno");
      const producto = await crearProducto(app, otro.token);
      const detalle = await request(app.getHttpServer())
        .get(`/products/${producto.id}`)
        .set("Authorization", bearer(otro.token))
        .expect(200);
      ajeno = {
        productId: producto.id,
        presentationId:
          (detalle.body as { presentations: { id: string }[] }).presentations[0]?.id ?? "",
      };
    });

    const lineasDe = async (id: string) => {
      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      return (detalle.body as { lines: { productId: string; presentationId: string | null }[] })
        .lines;
    };

    it("agregar un producto de otro negocio da 404 y no guarda la línea", async () => {
      const id = await nuevoBorrador();

      const res = await agregar(id, { productId: ajeno.productId, quantity: 1 }).expect(404);

      expect(res.body).toMatchObject({ code: "inventory.product_not_found" });
      expect(await lineasDe(id)).toHaveLength(0);
    });

    it("una presentación de otro producto se rechaza con 422", async () => {
      const id = await nuevoBorrador();

      const res = await agregar(id, {
        productId,
        presentationId: ajeno.presentationId,
        quantity: 1,
      }).expect(422);

      expect(res.body).toMatchObject({ code: "inventory.presentation_invalid" });
      expect(await lineasDe(id)).toHaveLength(0);
    });

    it("el reemplazo masivo con un producto ajeno da 404 y deja el borrador como estaba", async () => {
      const id = await nuevoBorrador();
      await agregar(id, { productId, quantity: 2 }).expect(201);

      const res = await request(app.getHttpServer())
        .put(`/inventory/documents/${id}/lines`)
        .set(auth())
        .send({
          lines: [
            { productId: otherProductId, quantity: 1 },
            { productId: ajeno.productId, quantity: 1 },
          ],
        })
        .expect(404);

      expect(res.body).toMatchObject({ code: "inventory.product_not_found" });
      const lineas = await lineasDe(id);
      expect(lineas).toHaveLength(1);
      expect(lineas[0]?.productId).toBe(productId);
    });

    it("editar una línea con la presentación de otro negocio da 422 y no la cambia", async () => {
      const id = await nuevoBorrador();
      const linea = await agregar(id, { productId, presentationId, quantity: 1 }).expect(201);
      const lineId = (linea.body as { id: string }).id;

      const res = await request(app.getHttpServer())
        .patch(`/inventory/documents/${id}/lines/${lineId}`)
        .set(auth())
        .send({ presentationId: ajeno.presentationId })
        .expect(422);

      expect(res.body).toMatchObject({ code: "inventory.presentation_invalid" });
      expect((await lineasDe(id))[0]?.presentationId).toBe(presentationId);
    });

    it("con productos y presentaciones propios todo sigue igual", async () => {
      const id = await nuevoBorrador();
      await agregar(id, { productId, presentationId, quantity: 1 }).expect(201);
      await request(app.getHttpServer())
        .put(`/inventory/documents/${id}/lines`)
        .set(auth())
        .send({
          lines: [{ productId, presentationId, quantity: 3 }, { productId: otherProductId }],
        })
        .expect(200);

      expect(await lineasDe(id)).toHaveLength(2);
    });
  });
});
