import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { bearer, cargarStock, crearProducto, type TenantFixture } from "./support/billing-scenario";
import { adminDePlataforma, consultorio, usuarioConRol } from "./support/medical-clinic-scenario";
import { textoDelPdf } from "./support/pdf-text";
import { startTestApp } from "./support/start-test-app";

/**
 * F9-CLINIC-20 — de la orden médica a la caja.
 *
 * Receta con un medicamento del stock + orden de laboratorio con dos estudios
 * → dos órdenes, dos cotizaciones, MISMO folio; la caja las encuentra por
 * folio, `for-sale` trae el producto con precio de HOY y los conceptos con el
 * precio de la orden; se cobran; los conceptos llevan su origen y el stock
 * solo se mueve por el medicamento; cancelar una cobrada es 409. Y lo que el
 * negocio no vende toma folio ORM y la caja no lo encuentra.
 */
describe("Consultorio Médico — órdenes y caja (F9-CLINIC-20)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: TenantFixture;
  let negocio: TenantFixture & { warehouseId: string };
  let productoId: string;
  let recordId: string;
  let viewerToken: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);
    admin = await adminDePlataforma(app, prisma, "orders-admin");
    negocio = await consultorio(app, prisma, "orders", admin);

    viewerToken = await usuarioConRol(app, negocio, "seller", "orders-seller");

    const producto = await crearProducto(app, negocio.token, 45);
    productoId = producto.id;
    await cargarStock(app, negocio.token, negocio.warehouseId, productoId, 10);

    const paciente = await post(negocio.token, "/medical-clinic/patients", {
      firstName: "Rosa",
      lastName: "Luna",
    }).expect(201);
    const expediente = await post(negocio.token, "/medical-clinic/records", {
      customerId: (paciente.body as { id: string }).id,
    }).expect(201);
    recordId = (expediente.body as { id: string }).id;
  });

  afterAll(async () => {
    await app.close();
  });

  function post(token: string, url: string, body: object = {}) {
    return request(app.getHttpServer()).post(url).set("Authorization", bearer(token)).send(body);
  }
  const get = (token: string, url: string) =>
    request(app.getHttpServer()).get(url).set("Authorization", bearer(token));
  const put = (token: string, url: string, body: object) =>
    request(app.getHttpServer()).put(url).set("Authorization", bearer(token)).send(body);

  interface Orden {
    id: string;
    folio: string;
    quoteId: string | null;
    quoteFolio: string | null;
    chargeStatus: string;
    lines: { id: string; description: string; unitPrice: string }[];
  }

  it("la receta crea su cotización con el mismo folio, la caja la cobra y el stock baja", async () => {
    const receta = await post(negocio.token, `/medical-clinic/records/${recordId}/orders`, {
      kind: "prescription",
      lines: [{ productId: productoId, quantity: 2, dosage: "1 cada 8 h" }],
      indications: "Con alimentos",
      diagnosis: "Faringitis",
    }).expect(201);
    const orden = receta.body as Orden;
    expect(orden.folio).toMatch(/^COT-/);
    expect(orden.folio).toBe(orden.quoteFolio);
    expect(orden.chargeStatus).toBe("pending");

    // El médico busca medicamentos en SU stock sin pos:sell ni caja.
    const stock = await get(negocio.token, "/medical-clinic/stock-search?q=parac").expect(200);
    expect((stock.body as { items: { type: string; id: string }[] }).items).toEqual([
      expect.objectContaining({ type: "product", id: productoId }),
    ]);
    // F4-POSVIS: «Mostrar existencias en el punto de venta» es del POS; el
    // buscador del MÉDICO sigue diciendo cuánto hay aunque esté apagado.
    await request(app.getHttpServer())
      .patch("/tenants/me")
      .set("Authorization", bearer(negocio.token))
      .send({ posShowsStock: false })
      .expect(200);
    const stockMedico = await get(negocio.token, "/medical-clinic/stock-search?q=parac").expect(
      200,
    );
    expect(
      (stockMedico.body as { items: { available: string | null }[] }).items[0]?.available,
    ).toEqual(expect.any(String));
    // Y la del CONSULTORIO es otra: «Mostrar existencias al recetar» apagado →
    // el buscador del médico tampoco recibe el dato.
    await put(negocio.token, "/medical-clinic/settings", { showsStock: false }).expect(200);
    const sinDato = await get(negocio.token, "/medical-clinic/stock-search?q=parac").expect(200);
    expect(
      (sinDato.body as { items: { available: string | null; sku: string }[] }).items[0],
    ).toMatchObject({ available: null, expired: null, sku: expect.any(String) });
    await put(negocio.token, "/medical-clinic/settings", { showsStock: true }).expect(200);

    // La caja: abre turno, encuentra el folio, carga y cobra.
    await post(negocio.token, "/pos/session").expect(201);
    const lookup = await get(negocio.token, `/pos/lookup?q=${orden.folio}`).expect(200);
    expect((lookup.body as { items: { type: string }[] }).items[0]?.type).toBe("quote");
    const paraVender = await get(negocio.token, `/pos/quotes/folio/${orden.folio}/for-sale`).expect(
      200,
    );
    const lineas = (
      paraVender.body as {
        lines: { unitPrice: string; item: { type: string; quoteLineId?: string } }[];
      }
    ).lines;
    expect(lineas[0]?.item.type).toBe("product");
    expect(lineas[0]?.unitPrice).toBe("45");
    // El renglón de la cotización viaja con el ítem: es lo que el carrito
    // manda para que la venta recuerde de qué receta salió (F4-CONCEPT-10).
    expect(lineas[0]?.item.quoteLineId).toEqual(expect.any(String));

    const venta = await post(negocio.token, "/pos/sales", {
      paymentMethod: "cash",
      quoteId: orden.quoteId,
      lines: [{ productId: productoId, quoteLineId: lineas[0]?.item.quoteLineId, quantity: 2 }],
    }).expect(201);
    const saleId = (venta.body as { id: string }).id;
    const movimientos = await prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.stockMovement.findMany({ where: { saleId }, select: { productId: true } }),
    );
    expect(movimientos.map((m) => m.productId)).toEqual([productoId]);

    // Cobrada: el listado lo dice, y cancelar es 409.
    const lista = await get(negocio.token, `/medical-clinic/records/${recordId}/orders`).expect(
      200,
    );
    const cobrada = (lista.body as Orden[]).find((o) => o.id === orden.id);
    expect(cobrada?.chargeStatus).toBe("charged");
    await post(negocio.token, `/medical-clinic/orders/${orden.id}/cancel`).expect(409);
  });

  it("con venta de laboratorio, los estudios se cobran como conceptos con origen; el documento sale en carta", async () => {
    await put(negocio.token, "/medical-clinic/settings", { sellsLabStudies: true }).expect(200);
    const bh = await post(negocio.token, "/medical-clinic/lab-studies", {
      code: "BH",
      name: "Biometría hemática",
      price: 180,
    }).expect(201);
    const glu = await post(negocio.token, "/medical-clinic/lab-studies", {
      code: "GLU",
      name: "Glucosa",
      price: 95,
    }).expect(201);
    const labIds = [bh.body, glu.body].map((b) => (b as { id: string }).id);

    const creada = await post(negocio.token, `/medical-clinic/records/${recordId}/orders`, {
      kind: "lab_order",
      lines: labIds.map((labStudyId) => ({ labStudyId })),
      indications: "En ayunas",
    }).expect(201);
    const orden = creada.body as Orden;
    expect(orden.folio).toBe(orden.quoteFolio);
    expect(orden.lines.map((l) => l.description)).toEqual(["Biometría hemática", "Glucosa"]);

    const paraVender = await get(negocio.token, `/pos/quotes/folio/${orden.folio}/for-sale`).expect(
      200,
    );
    const lineas = (
      paraVender.body as { lines: { unitPrice: string; item: { type: string; id: string } }[] }
    ).lines;
    expect(lineas.map((l) => l.item.type)).toEqual(["concept", "concept"]);
    expect(lineas.map((l) => l.unitPrice)).toEqual(["180", "95"]);

    const venta = await post(negocio.token, "/pos/sales", {
      paymentMethod: "card",
      quoteId: orden.quoteId,
      lines: lineas.map((l) => ({ quoteLineId: l.item.id, quantity: 1 })),
    }).expect(201);
    const items = (
      venta.body as {
        items: {
          kind: string;
          conceptDescription: string;
          sourceModule: string;
          sourceRef: string;
        }[];
      }
    ).items;
    expect(items.map((i) => i.kind)).toEqual(["concept", "concept"]);
    expect(items[0]).toMatchObject({
      conceptDescription: "Biometría hemática",
      sourceModule: "medical_clinic",
      sourceRef: orden.lines[0]?.id,
    });
    // Sin un solo movimiento de stock: los estudios no salen de ningún anaquel.
    const movimientos = await prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.stockMovement.count({ where: { saleId: (venta.body as { id: string }).id } }),
    );
    expect(movimientos).toBe(0);

    const documento = await get(negocio.token, `/medical-clinic/orders/${orden.id}/document`)
      .buffer(true)
      .parse((res, callback) => {
        const trozos: Buffer[] = [];
        res.on("data", (trozo: Buffer) => trozos.push(trozo));
        res.on("end", () => callback(null, Buffer.concat(trozos)));
      })
      .expect(200);
    expect(documento.headers["content-type"]).toContain("application/pdf");
    expect(documento.headers["content-disposition"]).toContain(`${orden.folio}.pdf`);

    // El CONTENIDO del papel, no solo sus cabeceras: un 200 con el PDF entero
    // en claves de i18n crudas pasaría el test de arriba y llegaría impreso a
    // las manos del paciente (2026-09-04).
    const impreso = textoDelPdf(documento.body as Buffer);
    expect(impreso).toContain("ORDEN DE LABORATORIO");
    expect(impreso).toContain("Paciente");
    expect(impreso).not.toContain("medical_clinic.pdf");
    // Carlos, 2026-09-04: NINGUNA orden le habla de la caja al paciente,
    // tampoco una de estudios con cotización como esta.
    expect(impreso).not.toContain("Cobrar en caja");

    // F4-TICKETCFG-07: la carta respeta la configuración del ticket. Con la
    // dirección apagada, el mismo documento deja de decirla.
    await request(app.getHttpServer())
      .patch("/tenants/me")
      .set("Authorization", bearer(negocio.token))
      .send({ address: "Calle Falsa 123" })
      .expect(200);
    const conDireccion = await get(negocio.token, `/medical-clinic/orders/${orden.id}/document`)
      .buffer(true)
      .parse((res, callback) => {
        const trozos: Buffer[] = [];
        res.on("data", (trozo: Buffer) => trozos.push(trozo));
        res.on("end", () => callback(null, Buffer.concat(trozos)));
      })
      .expect(200);
    expect(textoDelPdf(conDireccion.body as Buffer)).toContain("Calle Falsa 123");
    // F1-ADDR-07: con la dirección completa, la carta la imprime en el orden
    // de su país — en México el código postal va ANTES de la ciudad y el
    // estado sale por nombre. Con el formato genérico el CP iría al final.
    await request(app.getHttpServer())
      .patch("/tenants/me")
      .set("Authorization", bearer(negocio.token))
      .send({
        country: "MX",
        addressLine2: "Col. Centro",
        city: "Ciudad de México",
        region: "CMX",
        postalCode: "06000",
      })
      .expect(200);
    const completa = await get(negocio.token, `/medical-clinic/orders/${orden.id}/document`)
      .buffer(true)
      .parse((res, callback) => {
        const trozos: Buffer[] = [];
        res.on("data", (trozo: Buffer) => trozos.push(trozo));
        res.on("end", () => callback(null, Buffer.concat(trozos)));
      })
      .expect(200);
    expect(textoDelPdf(completa.body as Buffer)).toContain("Col. Centro, 06000 Ciudad de México");
    await request(app.getHttpServer())
      .put("/tenants/me/ticket-settings")
      .set("Authorization", bearer(negocio.token))
      .send({ showAddress: false })
      .expect(200);
    const sinDireccion = await get(negocio.token, `/medical-clinic/orders/${orden.id}/document`)
      .buffer(true)
      .parse((res, callback) => {
        const trozos: Buffer[] = [];
        res.on("data", (trozo: Buffer) => trozos.push(trozo));
        res.on("end", () => callback(null, Buffer.concat(trozos)));
      })
      .expect(200);
    expect(textoDelPdf(sinDireccion.body as Buffer)).not.toContain("Calle Falsa 123");
  });

  it("lo que el negocio no vende toma folio ORM, no crea cotización y la caja no lo encuentra", async () => {
    const rx = await post(negocio.token, "/medical-clinic/diagnostic-studies", {
      code: "RX",
      name: "Rayos X de tórax",
      price: 350,
    }).expect(201);
    const creada = await post(negocio.token, `/medical-clinic/records/${recordId}/orders`, {
      kind: "diagnostic_order",
      lines: [{ diagnosticStudyId: (rx.body as { id: string }).id }],
    }).expect(201);
    const orden = creada.body as Orden;
    expect(orden.folio).toMatch(/^ORM-/);
    expect(orden.quoteId).toBeNull();
    expect(orden.chargeStatus).toBe("not_for_sale");

    const lookup = await get(negocio.token, `/pos/lookup?q=${orden.folio}`).expect(200);
    expect((lookup.body as { items: unknown[] }).items).toHaveLength(0);

    // Cancelar solo cancela la orden; dos veces, 409.
    const cancelada = await post(negocio.token, `/medical-clinic/orders/${orden.id}/cancel`).expect(
      200,
    );
    expect((cancelada.body as { status: string }).status).toBe("canceled");
    await post(negocio.token, `/medical-clinic/orders/${orden.id}/cancel`).expect(409);
  });

  /**
   * F10-NOPRICE-03: un producto sin precio nace solo para compras. El consultorio
   * que receta SIN vender medicamentos los sigue encontrando; el que los vende no,
   * porque la caja no podría cobrarlos.
   */
  it("un medicamento sin precio se receta solo si el consultorio no vende medicamentos", async () => {
    const creado = await post(negocio.token, "/products", {
      sku: "AMOX-SIN-PRECIO",
      name: "Amoxicilina sin precio",
      baseUnit: "unit",
    }).expect(201);
    const id = (creado.body as { id: string }).id;
    await cargarStock(app, negocio.token, negocio.warehouseId, id, 5);
    const buscar = async () => {
      const res = await get(negocio.token, "/medical-clinic/stock-search?q=amoxicilina");
      expect(res.status).toBe(200);
      return (res.body as { items: { id: string }[] }).items.map((i) => i.id);
    };

    expect(await buscar()).toEqual([]);

    await put(negocio.token, "/medical-clinic/settings", { sellsMedications: false }).expect(200);
    expect(await buscar()).toEqual([id]);
    const receta = await post(negocio.token, `/medical-clinic/records/${recordId}/orders`, {
      kind: "prescription",
      lines: [{ productId: id, quantity: 1, dosage: "1 cada 8 h" }],
    }).expect(201);
    expect((receta.body as Orden).folio).toMatch(/^ORM-/);
    await put(negocio.token, "/medical-clinic/settings", { sellsMedications: true }).expect(200);
  });

  /**
   * F9-CLINIC-31 — del cobro en caja al top del consultorio.
   *
   * Es la prueba de que la VISTA no inventa nada: lo que el cajero cobró es
   * lo que el top cuenta, un estudio renombrado sigue siendo el mismo, y
   * anular la venta lo saca sin que nadie sincronice una segunda tabla.
   */
  it("lo cobrado aparece en el top; renombrar no lo parte y anular lo saca", async () => {
    const top = async (period = "today") => {
      const res = await get(negocio.token, `/medical-clinic/dashboard/top?period=${period}`).expect(
        200,
      );
      return res.body as {
        medications: { id: string; code: string; name: string; units: string }[];
        labStudies: { id: string; code: string; name: string; units: string }[];
        diagnosticStudies: unknown[];
      };
    };

    // El medicamento de la receta y los estudios de laboratorio ya se
    // cobraron en los casos anteriores.
    const inicial = await top();
    expect(inicial.medications).toHaveLength(1);
    expect(inicial.medications[0]).toMatchObject({ id: productoId, units: "2.0000" });
    expect(inicial.labStudies.map((e) => e.code).sort()).toEqual(["BH", "GLU"]);
    expect(inicial.diagnosticStudies).toEqual([]);

    // Renombrar el estudio NO parte su historia: la fila es la misma y el
    // nombre que se muestra es el vigente.
    const bh = inicial.labStudies.find((e) => e.code === "BH");
    await request(app.getHttpServer())
      .patch(`/medical-clinic/lab-studies/${bh?.id}`)
      .set("Authorization", bearer(negocio.token))
      .send({ name: "Biometría hemática completa" })
      .expect(200);
    const renombrado = await top();
    expect(renombrado.labStudies.filter((e) => e.code === "BH")).toHaveLength(1);
    expect(renombrado.labStudies.find((e) => e.code === "BH")?.name).toBe(
      "Biometría hemática completa",
    );

    // Anular la venta de laboratorio la saca del top; el medicamento sigue.
    const ventaLab = await prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.saleItem.findFirst({
        where: { tenantId: negocio.tenantId, sourceModule: "medical_clinic", kind: "concept" },
        select: { saleId: true },
      }),
    );
    await post(negocio.token, `/pos/sales/${ventaLab?.saleId}/cancel`, {
      reason: "prueba del top",
    }).expect(200);
    const trasAnular = await top();
    expect(trasAnular.labStudies).toEqual([]);
    expect(trasAnular.medications).toHaveLength(1);
  });

  it("sin permiso de consultorio no se ve el top", async () => {
    await get(viewerToken, "/medical-clinic/dashboard/top").expect(403);
  });

  /**
   * F9-RESTO-38 — la receta NO se cobra tal cual: en una farmacia con
   * consultorio se suman medicinas a la consulta en el mismo ticket. La marca
   * es solo de quien la pone (el restaurante), y la caja cobra la receta con
   * un renglón de más como siempre. Corre con el turno que abrió el primer caso.
   */
  it("la receta no lleva la marca «se cobra tal cual»: la caja le suma un renglón y cobra", async () => {
    const receta = await post(negocio.token, `/medical-clinic/records/${recordId}/orders`, {
      kind: "prescription",
      lines: [{ productId: productoId, quantity: 1 }],
    }).expect(201);
    const orden = receta.body as Orden;

    const paraVender = await get(negocio.token, `/pos/quotes/folio/${orden.folio}/for-sale`).expect(
      200,
    );
    const carga = paraVender.body as {
      chargeAsIs: boolean;
      lines: { item: { quoteLineId?: string } }[];
    };
    expect(carga.chargeAsIs).toBe(false);

    await post(negocio.token, "/pos/sales", {
      paymentMethod: "cash",
      quoteId: orden.quoteId,
      lines: [
        { productId: productoId, quoteLineId: carga.lines[0]?.item.quoteLineId, quantity: 1 },
        { productId: productoId, quantity: 1 },
      ],
    }).expect(201);
  });

  /**
   * Con un medicamento, que es lo único de la orden que admite fracciones
   * (F10-SEC2 lote 6): los estudios ya se piden en enteros.
   */
  it("la cantidad de una orden revisa los cuatro decimales, igual que la venta (F10-SEC2-28)", async () => {
    await put(negocio.token, "/medical-clinic/settings", { sellsMedications: true }).expect(200);
    const orden = (quantity: number) =>
      post(negocio.token, `/medical-clinic/records/${recordId}/orders`, {
        kind: "prescription",
        lines: [{ productId: productoId, quantity }],
      });
    const ordenesDelExpediente = async () =>
      prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.medicalClinicOrder.count({ where: { recordId } }),
      );
    const antes = await ordenesDelExpediente();

    // Cinco decimales: antes se guardaba redondeada (o rebotaba por importe en cero).
    await orden(0.00001).expect(400);
    await orden(1.00001).expect(400);
    expect(await ordenesDelExpediente()).toBe(antes);

    // El medicamento conserva sus decimales.
    const valida = await orden(1.2345).expect(201);
    expect(Number((valida.body as { lines: { quantity: string }[] }).lines[0]?.quantity)).toBe(
      1.2345,
    );
  });

  /**
   * F10-SEC2 lote 6 (r1-2) — un estudio se pide en unidades enteras, como un
   * servicio en la caja. La caja cobra la fracción que viene cotizada, así
   * que 0.0001 de un estudio de $1,000 se cobraba en centavos sin código ni
   * tope. La regla vive en la orden, que es donde nace esa cotización.
   */
  it("laboratorio y gabinete se piden en unidades enteras: una fracción es 400 y no nace orden", async () => {
    await put(negocio.token, "/medical-clinic/settings", {
      sellsLabStudies: true,
      sellsDiagnosticStudies: true,
    }).expect(200);
    const lab = await post(negocio.token, "/medical-clinic/lab-studies", {
      code: "ENT-LAB",
      name: "Perfil tiroideo",
      price: 1000,
    }).expect(201);
    const gabinete = await post(negocio.token, "/medical-clinic/diagnostic-studies", {
      code: "ENT-GAB",
      name: "Tomografía de cráneo",
      price: 5000,
    }).expect(201);
    const labStudyId = (lab.body as { id: string }).id;
    const diagnosticStudyId = (gabinete.body as { id: string }).id;
    const ordenesDelExpediente = async () =>
      prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.medicalClinicOrder.count({ where: { recordId } }),
      );
    const antes = await ordenesDelExpediente();

    const fraccionDeLab = await post(negocio.token, `/medical-clinic/records/${recordId}/orders`, {
      kind: "lab_order",
      lines: [{ labStudyId, quantity: 0.0001 }],
    }).expect(400);
    expect(fraccionDeLab.body).toMatchObject({
      code: "medical_clinic.study_whole_units",
      message: "Los estudios se piden en unidades enteras.",
    });
    await post(negocio.token, `/medical-clinic/records/${recordId}/orders`, {
      kind: "lab_order",
      lines: [{ labStudyId, quantity: 1.5 }],
    }).expect(400);
    const fraccionDeGabinete = await post(
      negocio.token,
      `/medical-clinic/records/${recordId}/orders`,
      { kind: "diagnostic_order", lines: [{ diagnosticStudyId, quantity: 0.01 }] },
    ).expect(400);
    expect(fraccionDeGabinete.body).toMatchObject({ code: "medical_clinic.study_whole_units" });
    expect(await ordenesDelExpediente()).toBe(antes);

    // Los enteros siguen pasando, y sin cantidad el estudio va por 1.
    const dos = await post(negocio.token, `/medical-clinic/records/${recordId}/orders`, {
      kind: "lab_order",
      lines: [{ labStudyId, quantity: 2 }],
    }).expect(201);
    expect(Number((dos.body as { lines: { quantity: string }[] }).lines[0]?.quantity)).toBe(2);
    const uno = await post(negocio.token, `/medical-clinic/records/${recordId}/orders`, {
      kind: "diagnostic_order",
      lines: [{ diagnosticStudyId }],
    }).expect(201);
    expect(Number((uno.body as { lines: { quantity: string }[] }).lines[0]?.quantity)).toBe(1);
  });

  it("un expediente cerrado no emite órdenes; una orden sin líneas ni se intenta", async () => {
    await post(negocio.token, `/medical-clinic/records/${recordId}/orders`, {
      kind: "lab_order",
      lines: [],
    }).expect(400);
    await post(negocio.token, `/medical-clinic/records/${recordId}/close`).expect(200);
    await post(negocio.token, `/medical-clinic/records/${recordId}/orders`, {
      kind: "prescription",
      lines: [{ productId: productoId, quantity: 1 }],
    }).expect(409);
  });
});
