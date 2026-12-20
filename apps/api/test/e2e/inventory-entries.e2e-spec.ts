import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { lotExpiryToday } from "@sellpoint/shared";
import ExcelJS from "exceljs";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import type { Prisma } from "../../src/generated/prisma/client";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { extractTokenFromLink } from "./support/extract-token-from-link";
import { startTestApp } from "./support/start-test-app";

/**
 * La zona del negocio de prueba (la de omisión de `tenants.timezone`): de
 * ella sale el «hoy» con que el API decide la caducidad.
 */
const ZONA_DEL_NEGOCIO = "America/Mexico_City";

/**
 * F3-ENTRY-01 — el CONFIRM de una entrada.
 *
 * Es donde toda la maquinaria de la fase se junta por primera vez: resolver
 * líneas, expandir compuestos, aplicar el ledger, auditar y sellar el
 * documento — todo en UNA transacción. Y es donde la validación se pone dura:
 * el borrador admitía una línea a medio llenar, un asiento no.
 */
describe("Confirmar una entrada (F3-ENTRY-01)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let tenantId: string;
  let token: string;
  let warehouseId: string;
  let productId: string;
  let presentationId: string;
  let compuestoId: string;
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
        tenantName: `Tenant entradas ${randomUUID()}`,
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
    prisma = app.get(PrismaService);
    tenantId = (
      (
        await request(app.getHttpServer())
          .get("/me")
          .set("Authorization", `Bearer ${token}`)
          .expect(200)
      ).body as { tenant: { id: string } }
    ).tenant.id;

    const warehouse = await request(app.getHttpServer())
      .post("/warehouses")
      .set("Authorization", `Bearer ${token}`)
      .send({ name: `Central ${randomUUID()}` })
      .expect(201);
    warehouseId = (warehouse.body as { id: string }).id;

    const crearProducto = async (body: Record<string, unknown>) => {
      const res = await request(app.getHttpServer())
        .post("/products")
        .set("Authorization", `Bearer ${token}`)
        .send({ sku: `ENT-${randomUUID()}`, price: 10, ...body })
        .expect(201);
      return (res.body as { id: string }).id;
    };

    productId = await crearProducto({ name: "Paracetamol" });
    compuestoId = await crearProducto({ name: "Combo", isComposite: true });

    // Una presentación ×12 para probar la conversión a unidad base.
    const pres = await request(app.getHttpServer())
      .post(`/products/${productId}/presentations`)
      .set("Authorization", `Bearer ${token}`)
      .send({ name: "Caja ×12", factor: 12, allowFractionalInput: false })
      .expect(201);
    presentationId = (pres.body as { id: string }).id;
  });

  afterAll(async () => {
    await app.close();
  });

  const auth = () => ({ Authorization: `Bearer ${token}` });

  async function borrador(header: Record<string, unknown> = {}): Promise<string> {
    const res = await request(app.getHttpServer())
      .post("/inventory/documents")
      .set(auth())
      .send({ type: "entry", warehouseId })
      .expect(201);
    const id = (res.body as { id: string }).id;

    if (Object.keys(header).length > 0) {
      await request(app.getHttpServer())
        .patch(`/inventory/documents/${id}`)
        .set(auth())
        .send(header)
        .expect(200);
    }
    return id;
  }

  const agregar = (id: string, body: Record<string, unknown>) =>
    request(app.getHttpServer()).post(`/inventory/documents/${id}/lines`).set(auth()).send(body);

  const confirmar = (id: string) =>
    request(app.getHttpServer()).post(`/inventory/documents/${id}/confirm`).set(auth()).send({});

  /**
   * El saldo se lee del RESULTADO del confirm, que es lo que el ledger acaba
   * de escribir. `GET /products/:id` no expone stock todavía (llega con
   * F3-KARDEX-03).
   */
  const saldoDe = (res: { body: unknown }, product: string): number => {
    const stock = (res.body as { stock: { productId: string; quantity: string }[] }).stock;
    return Number(stock.find((s) => s.productId === product)?.quantity ?? 0);
  };

  /**
   * F9-COSTMODE-06 — el kardex recibe el costo NETO; el catálogo, lo tecleado.
   * En `excluded` (el default de todos) son el mismo número: byte a byte como
   * siempre. En `included` la línea se desimpuesta con el grupo del producto.
   */
  describe("la base del costo (F9-COSTMODE-06)", () => {
    // Producto propio: los otros bloques afirman saldos ABSOLUTOS del de arriba.
    let productoNeto: string;
    let cajaNeta: string;
    beforeAll(async () => {
      const res = await request(app.getHttpServer())
        .post("/products")
        .set(auth())
        .send({ sku: `NETO-${randomUUID()}`, name: "Ibuprofeno", price: 10 })
        .expect(201);
      productoNeto = (res.body as { id: string }).id;
      const pres = await request(app.getHttpServer())
        .post(`/products/${productoNeto}/presentations`)
        .set(auth())
        .send({ name: "Caja ×10", factor: 10, allowFractionalInput: false })
        .expect(201);
      cajaNeta = (pres.body as { id: string }).id;
    });

    const impuestos = (costMode: "included" | "excluded") =>
      request(app.getHttpServer())
        .put("/tenants/me/taxes")
        .set(auth())
        .send({
          costMode,
          groups: [
            {
              code: "VAT16",
              name: "IVA 16%",
              isDefault: true,
              isActive: true,
              rates: [{ code: "IVA", name: "IVA 16%", rate: "16" }],
            },
          ],
        })
        .expect(200);

    const loQueEntro = async (documentId: string) => {
      const [linea] = await prisma.withTenantContext(tenantId, (tx) =>
        tx.inventoryDocumentLine.findMany({
          where: { documentId },
          select: { unitCost: true, unitCostNet: true },
        }),
      );
      const [movimiento] = await prisma.withTenantContext(tenantId, (tx) =>
        tx.stockMovement.findMany({
          where: { documentId },
          select: { unitCost: true },
        }),
      );
      const presentacion = await prisma.withTenantContext(tenantId, (tx) =>
        tx.productPresentation.findFirstOrThrow({
          where: { id: cajaNeta },
          select: { cost: true },
        }),
      );
      return {
        unitCost: linea?.unitCost?.toString(),
        unitCostNet: linea?.unitCostNet?.toString(),
        movimiento: movimiento?.unitCost?.toString(),
        catalogo: presentacion.cost?.toString(),
      };
    };

    it("capturando SIN impuesto (el default), línea, kardex y catálogo dicen lo mismo: 116", async () => {
      await impuestos("excluded");
      const id = await borrador({ reasonCode: "invoice", reference: "F-NETO-1" });
      await agregar(id, {
        productId: productoNeto,
        presentationId: cajaNeta,
        quantity: 3,
        unitCost: 116,
      }).expect(201);
      await confirmar(id).expect(201);
      expect(await loQueEntro(id)).toEqual({
        unitCost: "116",
        unitCostNet: "116",
        movimiento: "116",
        catalogo: "116",
      });
    });

    it("capturando CON impuesto, 116 al 16 % entra al kardex como 100 y el catálogo conserva 116", async () => {
      await impuestos("included");
      try {
        const id = await borrador({ reasonCode: "invoice", reference: "F-NETO-2" });
        await agregar(id, {
          productId: productoNeto,
          presentationId: cajaNeta,
          quantity: 3,
          unitCost: 116,
        }).expect(201);
        const detalle = await request(app.getHttpServer())
          .get(`/inventory/documents/${id}`)
          .set(auth())
          .expect(200);
        // Un borrador manual todavía no tiene neto: se materializa al confirmar.
        expect((detalle.body as { rows: { unitCostNet: string | null }[] }).rows[0]).toMatchObject({
          unitCostNet: null,
        });
        await confirmar(id).expect(201);
        expect(await loQueEntro(id)).toEqual({
          unitCost: "116",
          unitCostNet: "100",
          movimiento: "100",
          catalogo: "116",
        });
        const confirmado = await request(app.getHttpServer())
          .get(`/inventory/documents/${id}`)
          .set(auth())
          .expect(200);
        expect(
          (confirmado.body as { rows: { unitCost: string; unitCostNet: string }[] }).rows[0],
        ).toMatchObject({ unitCost: "116", unitCostNet: "100" });
      } finally {
        await impuestos("excluded");
      }
    });
  });

  describe("el camino feliz", () => {
    it("3 cajas ×12 dejan 36 unidades y el documento confirmado", async () => {
      const id = await borrador({ reasonCode: "invoice", reference: "F-88213" });
      await agregar(id, { productId, presentationId, quantity: 3, unitCost: 15.5 }).expect(201);

      const res = await confirmar(id).expect(201);

      expect(res.body).toMatchObject({ document: { status: "confirmed" } });
      expect(saldoDe(res, productId)).toBe(36);
    });

    it("el folio es el que ya tenía el borrador: confirmar NO pide uno nuevo", async () => {
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Sobrante" });
      const antes = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      await agregar(id, { productId, quantity: 1 }).expect(201);

      const res = await confirmar(id).expect(201);

      expect((res.body as { document: { folio: string } }).document.folio).toBe(
        (antes.body as { folio: string }).folio,
      );
    });
  });

  describe("acá la validación se pone dura", () => {
    it("un borrador vacío no se confirma, y sigue editable", async () => {
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Nada" });

      await confirmar(id).expect(422);

      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      expect((detalle.body as { status: string }).status).toBe("draft");
    });

    /**
     * Una línea sin cantidad es un estado LEGÍTIMO del borrador —quien carga
     * 80 productos agrega la fila y después escribe—, pero no de un asiento.
     * El documento tiene que quedar editable para poder corregirla.
     */
    it("una línea sin cantidad frena el confirm y deja el borrador intacto", async () => {
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Falta cantidad" });
      await agregar(id, { productId }).expect(201);

      await confirmar(id).expect(422);

      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      expect((detalle.body as { status: string }).status).toBe("draft");
    });

    it("`invoice` sin costo unitario se rechaza", async () => {
      const id = await borrador({ reasonCode: "invoice", reference: "F-1" });
      await agregar(id, { productId, quantity: 2 }).expect(201);

      await confirmar(id).expect(422);
    });

    /**
     * Carlos, 2026-09-08: «si no escribo nada no me dice la línea del error».
     * El rechazo al confirmar existía, pero la falta se veía como un aviso
     * suelto arriba y ninguna fila se marcaba — en un documento de cuarenta
     * líneas eso obliga a buscar a ojo cuál es. El costo faltante pasa a ser
     * un error DE LÍNEA, como el conteo vacío o el stock insuficiente, y
     * viaja en la previa del borrador.
     */
    it("en un borrador `invoice`, la línea sin costo trae su propio error y el resumen la cuenta", async () => {
      const id = await borrador({ reasonCode: "invoice", reference: "F-2" });
      await agregar(id, { productId, quantity: 3 }).expect(201);

      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);

      const cuerpo = detalle.body as {
        rows: { errors: { field: string; code: string }[] }[];
        summary: { errors: number };
      };
      expect(cuerpo.rows[0]?.errors).toEqual([
        expect.objectContaining({ field: "unitCost", code: "inventory.unit_cost_required" }),
      ]);
      expect(cuerpo.summary.errors).toBe(1);
    });

    it("con el costo puesto, esa misma línea deja de estar marcada", async () => {
      const id = await borrador({ reasonCode: "invoice", reference: "F-3" });
      await agregar(id, { productId, quantity: 3, unitCost: 10 }).expect(201);

      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);

      const cuerpo = detalle.body as { rows: { errors: unknown[] }[]; summary: { errors: number } };
      expect(cuerpo.rows[0]?.errors).toEqual([]);
      expect(cuerpo.summary.errors).toBe(0);
    });

    it("un motivo que NO pide costo no marca nada por no tenerlo", async () => {
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Sobrante" });
      await agregar(id, { productId, quantity: 2 }).expect(201);

      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);

      expect((detalle.body as { summary: { errors: number } }).summary.errors).toBe(0);
    });

    it("una presentación solo-enteros con 1.5 se rechaza nombrando la presentación", async () => {
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Decimales" });
      await agregar(id, { productId, presentationId, quantity: 1.5 }).expect(201);

      const res = await confirmar(id).expect(422);

      expect((res.body as { message: string }).message).toContain("Caja ×12");
    });

    it("un compuesto no entra al almacén: se arma al venderlo", async () => {
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Compuesto" });
      await agregar(id, { productId: compuestoId, quantity: 1 }).expect(201);

      await confirmar(id).expect(409);
    });

    it("un motivo que solo emite el sistema se rechaza", async () => {
      const id = await borrador();
      await request(app.getHttpServer())
        .patch(`/inventory/documents/${id}`)
        .set(auth())
        .send({ reasonCode: "physical_count" })
        .expect(400);
    });
  });

  /**
   * El caso EXACTO de la ENT-000002 de producción (2026-08-19): el borrador
   * pasó por motivo Traspaso (que le puso `linkedWarehouseId`), después el
   * motivo cambió a Ajuste — y el destino quedó pegado, invisible porque su
   * selector desaparece de la pantalla. El CHECK de `stock_movements`
   * (`(reason='transfer') = (linked IS NOT NULL)`) lo rechazaba en el confirm
   * como un 500 indescifrable.
   */
  describe("cambiar el motivo limpia lo que ya no aplica", () => {
    it("salir de Traspaso suelta el almacén vinculado y el confirm pasa", async () => {
      const destino = await request(app.getHttpServer())
        .post("/warehouses")
        .set(auth())
        .send({ name: `Destino ${randomUUID()}` })
        .expect(201);

      const id = await borrador({
        reasonCode: "transfer",
        linkedWarehouseId: (destino.body as { id: string }).id,
      });
      await request(app.getHttpServer())
        .patch(`/inventory/documents/${id}`)
        .set(auth())
        .send({ reasonCode: "adjustment", reasonNote: "Cambio de idea" })
        .expect(200);

      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      expect((detalle.body as { linkedWarehouseId: string | null }).linkedWarehouseId).toBeNull();

      await agregar(id, { productId, quantity: 3 }).expect(201);
      await confirmar(id).expect(201);
    });

    /** Volver a elegir Traspaso en el MISMO patch sí conserva el destino. */
    it("mandar motivo y destino juntos no se pisa", async () => {
      const destino = await request(app.getHttpServer())
        .post("/warehouses")
        .set(auth())
        .send({ name: `Destino ${randomUUID()}` })
        .expect(201);
      const destinoId = (destino.body as { id: string }).id;

      const id = await borrador({ reasonCode: "adjustment", reasonNote: "x" });
      await request(app.getHttpServer())
        .patch(`/inventory/documents/${id}`)
        .set(auth())
        .send({ reasonCode: "transfer", linkedWarehouseId: destinoId })
        .expect(200);

      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      expect((detalle.body as { linkedWarehouseId: string | null }).linkedWarehouseId).toBe(
        destinoId,
      );
    });
  });

  describe("confirmar es idempotente por la vía dura", () => {
    /**
     * Dos personas dando clic en Confirmar desde dos pantallas: si las dos
     * pasaran, el saldo se sumaría dos veces. El lock lógico del `markConfirmed`
     * lo resuelve — y el saldo lo prueba.
     */
    it("confirmar dos veces da 409 la segunda y el saldo NO se duplica", async () => {
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Doble clic" });
      await agregar(id, { productId, quantity: 10 }).expect(201);

      const primera = await confirmar(id).expect(201);
      await confirmar(id).expect(409);

      // El saldo que dejó la PRIMERA confirmación es el final: la segunda no
      // sumó nada. Si el lock lógico fallara, acá habría 10 de más.
      const despues = saldoDe(primera, productId);
      const segundoDoc = await borrador({ reasonCode: "adjustment", reasonNote: "Control" });
      // Entero a propósito: la línea nace con la presentación de factor 1 y un
      // producto `count` ya no acepta fracciones — el 0.0001 de antes pasaba
      // por el bypass de la unidad base que se cerró en la revisión manual.
      await agregar(segundoDoc, { productId, quantity: 1 }).expect(201);
      const control = await confirmar(segundoDoc).expect(201);
      expect(saldoDe(control, productId)).toBeCloseTo(despues + 1, 4);
    });
  });

  /**
   * F10-SEC2-27 (r3-3) — el confirm bloquea la fila del documento desde el
   * principio. Se sostiene el saldo del producto para que el confirm quede a
   * medias (ya leyó sus renglones), y un renglón nuevo llega mientras: tiene
   * que esperar y rebotar, no quedar en el papel sin asentarse.
   */
  describe("confirmar bloquea el documento (F10-SEC2-27)", () => {
    it("un renglón que llega durante el confirm espera y responde 409: renglones y movimientos coinciden", async () => {
      const otro = await request(app.getHttpServer())
        .post("/products")
        .set(auth())
        .send({ sku: `ENT-${randomUUID()}`, price: 10, name: "Galletas" })
        .expect(201);
      const otroId = (otro.body as { id: string }).id;
      // El saldo del producto en el almacén ya existe: es la fila que se sostiene.
      const inicial = await borrador({ reasonCode: "adjustment", reasonNote: "Saldo inicial" });
      await agregar(inicial, { productId, quantity: 1 }).expect(201);
      const antes = saldoDe(await confirmar(inicial).expect(201), productId);
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Captura en curso" });
      await agregar(id, { productId, quantity: 10 }).expect(201);

      const candado = await sostenerCandado(
        prisma,
        tenantId,
        (tx) =>
          tx.$queryRaw`SELECT product_id FROM stock_by_warehouse WHERE tenant_id = ${tenantId}::uuid AND warehouse_id = ${warehouseId}::uuid AND product_id = ${productId}::uuid FOR UPDATE`,
      );
      const confirmacion = enCurso(confirmar(id));
      await esperarEnFila(prisma, candado.pid, 1);
      const renglon = enCurso(agregar(id, { productId: otroId, quantity: 35 }));
      // Sin el candado del documento, el renglón no espera a nadie y termina
      // antes de soltar: la prueba no se queda colgada esperándolo.
      await esperarEnFila(prisma, candado.pid, 2, renglon);
      await candado.soltar();
      const [confirmado, agregado] = await Promise.all([confirmacion, renglon]);

      expect(confirmado.status).toBe(201);
      expect(saldoDe(confirmado, productId)).toBe(antes + 10);
      expect(agregado.status).toBe(409);
      expect(agregado.body).toMatchObject({ code: "inventory.document_not_draft" });
      const enLaBase = await prisma.withTenantContext(tenantId, async (tx) => ({
        renglones: await tx.inventoryDocumentLine.count({ where: { documentId: id } }),
        movimientos: await tx.stockMovement.count({ where: { documentId: id } }),
        delOtro: await tx.stockMovement.count({ where: { documentId: id, productId: otroId } }),
      }));
      expect(enLaBase).toEqual({ renglones: 1, movimientos: 1, delOtro: 0 });
    });
  });

  /**
   * Los lotes por HTTP quedan pendientes de **F3-LOTS-01**: `tracks_lots`
   * existe en la base desde F3-DB-06 pero **ningún endpoint lo setea**
   * todavía, así que un producto creado por API nunca controla lotes y estos
   * casos no se pueden ejercitar de punta a punta sin fingir el dato.
   *
   * La lógica SÍ está cubierta: `line-resolver.integration.spec.ts` prueba
   * lote obligatorio en entrada, reuso del existente, caducidad discrepante y
   * lote en producto que no los controla.
   */

  describe("permisos y aislamiento", () => {
    it("sin token no se confirma nada", async () => {
      await request(app.getHttpServer())
        .post(`/inventory/documents/${randomUUID()}/confirm`)
        .send({})
        .expect(401);
    });

    it("un documento de otro tenant no existe", async () => {
      await confirmar(randomUUID()).expect(404);
    });
  });
  /**
   * F3-DOC-07 — el PDF. Se verifica el BINARIO de verdad (que arranque con
   * `%PDF-`, que pagine, que traduzca), no un mock del renderer: lo que
   * importa es que el archivo que baja el usuario se pueda abrir.
   */
  describe("el PDF (F3-DOC-07)", () => {
    it("baja como application/pdf, con el folio de nombre, y es un PDF válido", async () => {
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Para imprimir" });
      await agregar(id, { productId, quantity: 4 }).expect(201);
      await confirmar(id).expect(201);
      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      const folio = (detalle.body as { folio: string }).folio;

      const res = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}/pdf`)
        .set(auth())
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on("data", (c: Buffer) => chunks.push(c));
          r.on("end", () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);

      expect(res.headers["content-type"]).toContain("application/pdf");
      expect(res.headers["content-disposition"]).toContain(`${folio}.pdf`);
      expect((res.body as Buffer).subarray(0, 5).toString()).toBe("%PDF-");
    });

    /**
     * Un conteo real son cientos de líneas. Que `pdfmake` pagine solo y repita
     * el encabezado es LA razón por la que se eligió sobre `pdfkit`, así que
     * se verifica contando las páginas del binario.
     */
    it("un documento largo sale paginado", async () => {
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Largo" });
      const lines = Array.from({ length: 120 }, () => ({ productId, quantity: 1 }));
      await request(app.getHttpServer())
        .put(`/inventory/documents/${id}/lines`)
        .set(auth())
        .send({ lines })
        .expect(200);
      await confirmar(id).expect(201);

      const res = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}/pdf`)
        .set(auth())
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on("data", (c: Buffer) => chunks.push(c));
          r.on("end", () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);

      const paginas = (res.body as Buffer).toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? [];
      expect(paginas.length).toBeGreaterThan(1);
    });

    /**
     * Carlos (2026-09-02): un borrador no tiene PDF. Lo que se imprime es lo
     * que pasó, y un borrador todavía no pasó — la marca de agua «BORRADOR»
     * no alcanzaba: el papel igual circulaba.
     */
    it("un BORRADOR no tiene PDF: 409 y se explica", async () => {
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Todavía no" });
      await agregar(id, { productId, quantity: 4 }).expect(201);

      const res = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}/pdf`)
        .set(auth())
        .expect(409);

      expect((res.body as { message: string }).message).toMatch(/borrador/i);
    });

    it("un documento de otro tenant no tiene PDF", async () => {
      await request(app.getHttpServer())
        .get(`/inventory/documents/${randomUUID()}/pdf`)
        .set(auth())
        .expect(404);
    });
  });

  /**
   * Carlos (2026-10-30): además del PDF, el movimiento baja en Excel, con el
   * folio por nombre y las cantidades como NÚMERO, para poder sumarlas.
   */
  describe("el Excel (2026-10-30)", () => {
    const binario = (ruta: string) =>
      request(app.getHttpServer())
        .get(ruta)
        .set(auth())
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on("data", (c: Buffer) => chunks.push(c));
          r.on("end", () => cb(null, Buffer.concat(chunks)));
        });

    it("baja como xlsx, con el folio de nombre, y la cantidad es un número", async () => {
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Para Excel" });
      await agregar(id, { productId, quantity: 4 }).expect(201);
      await confirmar(id).expect(201);
      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      const folio = (detalle.body as { folio: string }).folio;

      const res = await binario(`/inventory/documents/${id}/xlsx`).expect(200);

      expect(res.headers["content-type"]).toContain("spreadsheetml");
      expect(res.headers["content-disposition"]).toContain(`${folio}.xlsx`);
      const workbook = new ExcelJS.Workbook();
      type XlsxInput = Parameters<typeof workbook.xlsx.load>[0];
      await workbook.xlsx.load(res.body as unknown as XlsxInput);
      const hoja = workbook.worksheets[0];
      if (hoja === undefined) {
        throw new Error("el xlsx no trae hoja");
      }
      expect(hoja.name).toBe(folio);
      const encabezado = (hoja.getRow(1).values as unknown[]).slice(1);
      expect(encabezado).toEqual(expect.arrayContaining(["Código", "Producto", "Cantidad"]));
      const columnaCantidad = encabezado.indexOf("Cantidad") + 1;
      expect(hoja.getRow(2).getCell(columnaCantidad).value).toBe(4);
    });

    it("un BORRADOR no tiene Excel: 409 y se explica", async () => {
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Todavía no" });
      await agregar(id, { productId, quantity: 4 }).expect(201);

      const res = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}/xlsx`)
        .set(auth())
        .expect(409);

      expect((res.body as { message: string }).message).toMatch(/borrador/i);
    });
  });
  /**
   * ── LA ENTRADA TAMBIÉN DEJA LA UBICACIÓN EN EL PRODUCTO ──────────────
   *
   * Carlos (2026-08-31): «la ubicación se debe llenar con la de la última
   * entrada de ese producto (Entrada, Inventario)».
   *
   * Tiene toda la lógica: recibir mercancía es el otro momento en que alguien
   * decide físicamente dónde va a quedar. Guardarla solo al contar dejaría el
   * catálogo desactualizado hasta el siguiente inventario.
   *
   * «Última» de verdad: la entrada de hoy pisa lo que dijera la de ayer.
   */
  describe("la ubicación de referencia del producto", () => {
    const ubicacionDe = async (id: string) => {
      const res = await request(app.getHttpServer()).get(`/products/${id}`).set(auth()).expect(200);
      return (res.body as { location: string | null }).location;
    };

    it("al confirmar, la ubicación capturada queda en el producto", async () => {
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Ubicación" });
      const linea = await agregar(id, { productId, quantity: 5 }).expect(201);
      await request(app.getHttpServer())
        .patch(`/inventory/documents/${id}/lines/${(linea.body as { id: string }).id}`)
        .set(auth())
        .send({ location: "D-04-02" })
        .expect(200);

      await confirmar(id).expect(201);

      expect(await ubicacionDe(productId)).toBe("D-04-02");
      // Y también en el MOVIMIENTO (Carlos, 2026-09-02): el kardex muestra la
      // ubicación del momento, no solo la del lote.
      const kardex = await request(app.getHttpServer())
        .get(`/products/${productId}/kardex`)
        .set(auth())
        .expect(200);
      const movimiento = (
        kardex.body as { rows: { document: { id: string }; location: string | null }[] }
      ).rows.find((r) => r.document.id === id);
      expect(movimiento?.location).toBe("D-04-02");
    });

    it("una entrada posterior pisa la anterior: manda la ÚLTIMA", async () => {
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Ubicación" });
      const linea = await agregar(id, { productId, quantity: 3 }).expect(201);
      await request(app.getHttpServer())
        .patch(`/inventory/documents/${id}/lines/${(linea.body as { id: string }).id}`)
        .set(auth())
        .send({ location: "E-11-01" })
        .expect(200);

      await confirmar(id).expect(201);

      expect(await ubicacionDe(productId)).toBe("E-11-01");
    });

    it("un producto CON lote también actualiza su referencia (Carlos, 2026-09-01)", async () => {
      // La ubicación del catálogo es «dónde suele estar» — REFERENCIA, no
      // saldo. El saldo por (lote, ubicación) sigue viviendo en stock_lots;
      // que el producto lleve lote no es razón para dejar su ficha muda.
      const creado = await request(app.getHttpServer())
        .post("/products")
        .set(auth())
        .send({ sku: `LOT-${randomUUID().slice(0, 8)}`, name: "Con lote", tracksLots: true })
        .expect(201);
      const conLote = (creado.body as { id: string }).id;
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Ubicación" });
      const linea = await agregar(id, { productId: conLote, quantity: 4 }).expect(201);
      await request(app.getHttpServer())
        .patch(`/inventory/documents/${id}/lines/${(linea.body as { id: string }).id}`)
        .set(auth())
        .send({ location: "R-07", lotCode: "L1", expiresAt: "2037-01-01" })
        .expect(200);

      await confirmar(id).expect(201);

      expect(await ubicacionDe(conLote)).toBe("R-07");
    });

    it("una línea SIN ubicación no borra la que el producto ya tenía", async () => {
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Ubicación" });
      await agregar(id, { productId, quantity: 2 }).expect(201);

      await confirmar(id).expect(201);

      expect(await ubicacionDe(productId)).toBe("E-11-01");
    });
  });

  /**
   * La caducidad de lo que ENTRA (Carlos, 2026-11-02). En producción un lote
   * de «Materna c/30 tabletas» se guardó con 0027-10-01: en el campo de fecha
   * basta teclear «27» en el año. Dos reglas: el año va de 2000 a 2099, y una
   * entrada de mercancía no trae algo ya caducado (caducar HOY, sí).
   */
  describe("la caducidad de lo que entra (2026-11-02)", () => {
    let conLote: string;

    beforeAll(async () => {
      const creado = await request(app.getHttpServer())
        .post("/products")
        .set(auth())
        .send({ sku: `CAD-${randomUUID().slice(0, 8)}`, name: "Materna c/30", tracksLots: true })
        .expect(201);
      conLote = (creado.body as { id: string }).id;
    });

    /** Un día a N de hoy, con el corte UTC de la caducidad, como lo manda la pantalla. */
    // Un día a N de hoy, en el día del negocio: el «hoy» de la caducidad.
    const dia = (dias: number): string => {
      const d = lotExpiryToday(ZONA_DEL_NEGOCIO);
      d.setUTCDate(d.getUTCDate() + dias);
      return d.toISOString().slice(0, 10);
    };
    // El mensaje escribe la caducidad como la pantalla: «01/10/2027».
    const comoSeLee = (iso: string) => iso.split("-").reverse().join("/");
    const comoDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

    const lineasDe = (documentId: string) =>
      prisma.withTenantContext(tenantId, (tx) =>
        tx.inventoryDocumentLine.findMany({ where: { documentId }, select: { expiresAt: true } }),
      );
    const estadoDe = async (documentId: string) =>
      (
        await prisma.withTenantContext(tenantId, (tx) =>
          tx.inventoryDocument.findUniqueOrThrow({
            where: { id: documentId },
            select: { status: true },
          }),
        )
      ).status;
    const movimientosDe = (documentId: string) =>
      prisma.withTenantContext(tenantId, (tx) => tx.stockMovement.count({ where: { documentId } }));
    const lotesDe = (lotCode: string) =>
      prisma.withTenantContext(tenantId, (tx) =>
        tx.productLot.findMany({
          where: { productId: conLote, lotCode },
          select: { expiresAt: true },
        }),
      );
    const crearLote = (lotCode: string, expiresAt: string) =>
      prisma.withTenantContext(tenantId, (tx) =>
        tx.productLot.create({
          data: { tenantId, productId: conLote, lotCode, expiresAt: comoDate(expiresAt) },
        }),
      );

    it("una línea con el año 0027 se rechaza con 400 nombrando la fecha, y no se guarda", async () => {
      const id = await borrador({ reasonCode: "invoice", reference: "F-0027" });

      const res = await agregar(id, {
        productId: conLote,
        quantity: 3,
        unitCost: 10,
        lotCode: "M-27",
        expiresAt: "0027-10-01",
      }).expect(400);

      expect(res.body).toMatchObject({ code: "inventory.expiry_year_out_of_range" });
      expect((res.body as { message: string }).message).toContain("01/10/0027");
      expect((res.body as { message: string }).message).toContain("revisa el año");
      expect(await lineasDe(id)).toHaveLength(0);
    });

    it("corregir la caducidad de una línea a ayer da 422 y la línea conserva la que tenía", async () => {
      const id = await borrador({ reasonCode: "invoice", reference: "F-AYER" });
      const linea = await agregar(id, {
        productId: conLote,
        quantity: 3,
        unitCost: 10,
        lotCode: "M-AYER",
        expiresAt: dia(30),
      }).expect(201);

      const res = await request(app.getHttpServer())
        .patch(`/inventory/documents/${id}/lines/${(linea.body as { id: string }).id}`)
        .set(auth())
        .send({ expiresAt: dia(-1) })
        .expect(422);

      expect(res.body).toMatchObject({ code: "inventory.expiry_in_past" });
      expect((res.body as { message: string }).message).toContain(comoSeLee(dia(-1)));
      expect((await lineasDe(id)).map((l) => l.expiresAt?.toISOString().slice(0, 10))).toEqual([
        dia(30),
      ]);
    });

    it("caducar HOY se permite: el día que caduca, el lote todavía sirve", async () => {
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Caduca hoy" });
      await agregar(id, {
        productId: conLote,
        quantity: 1,
        lotCode: "M-HOY",
        expiresAt: dia(0),
      }).expect(201);

      await confirmar(id).expect(201);

      expect(await estadoDe(id)).toBe("confirmed");
    });

    it("una caducidad futura sigue confirmando, y el lote nace con ella", async () => {
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Futura" });
      await agregar(id, {
        productId: conLote,
        quantity: 2,
        lotCode: "M-FUTURA",
        expiresAt: dia(400),
      }).expect(201);

      await confirmar(id).expect(201);

      const [lote] = await lotesDe("M-FUTURA");
      expect(lote?.expiresAt?.toISOString().slice(0, 10)).toBe(dia(400));
    });

    it("un borrador cuya caducidad pasó mientras esperaba ya no se confirma", async () => {
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Se quedó abierto" });
      await agregar(id, {
        productId: conLote,
        quantity: 2,
        lotCode: "M-ESPERA",
        expiresAt: dia(1),
      }).expect(201);
      // El borrador se quedó abierto hasta que la fecha pasó: se simula
      // moviendo la caducidad de la línea a ayer.
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.inventoryDocumentLine.updateMany({
          where: { documentId: id },
          data: { expiresAt: comoDate(dia(-1)) },
        }),
      );

      // La previa ya lo marca sobre la fila…
      const detalle = await request(app.getHttpServer())
        .get(`/inventory/documents/${id}`)
        .set(auth())
        .expect(200);
      expect((detalle.body as { rows: { errors: { code: string }[] }[] }).rows[0]?.errors).toEqual([
        expect.objectContaining({ code: "inventory.expiry_in_past" }),
      ]);
      // …y el confirm lo rechaza sin mover nada.
      const res = await confirmar(id).expect(422);
      expect(res.body).toMatchObject({ code: "inventory.expiry_in_past" });
      expect(await estadoDe(id)).toBe("draft");
      expect(await movimientosDe(id)).toBe(0);
      expect(await lotesDe("M-ESPERA")).toHaveLength(0);
    });

    it("la caducidad HEREDADA de un lote ya caducado también cuenta", async () => {
      await crearLote("M-VIEJO", dia(-1));
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Heredada" });
      // La línea trae solo el código: la fecha es la del lote que ya existe.
      await agregar(id, { productId: conLote, quantity: 2, lotCode: "M-VIEJO" }).expect(201);

      const res = await confirmar(id).expect(422);

      expect(res.body).toMatchObject({ code: "inventory.expiry_in_past" });
      expect((res.body as { message: string }).message).toContain(comoSeLee(dia(-1)));
      expect(await estadoDe(id)).toBe("draft");
      expect(await movimientosDe(id)).toBe(0);
    });

    it("un lote guardado con el año 0027 no recibe más mercancía hasta corregirlo", async () => {
      // El caso de producción: el lote YA quedó con el año mal escrito.
      await crearLote("M-0027", "0027-10-01");
      const id = await borrador({ reasonCode: "adjustment", reasonNote: "Lote mal fechado" });
      await agregar(id, { productId: conLote, quantity: 2, lotCode: "M-0027" }).expect(201);

      const res = await confirmar(id).expect(400);

      expect(res.body).toMatchObject({ code: "inventory.expiry_year_out_of_range" });
      expect((res.body as { message: string }).message).toContain("01/10/0027");
      expect(await estadoDe(id)).toBe("draft");
      expect(await movimientosDe(id)).toBe(0);
    });

    it("una salida no cambia: su línea guarda una caducidad pasada", async () => {
      const res = await request(app.getHttpServer())
        .post("/inventory/documents")
        .set(auth())
        .send({ type: "exit", warehouseId })
        .expect(201);
      const id = (res.body as { id: string }).id;

      await agregar(id, {
        productId: conLote,
        quantity: 1,
        lotCode: "M-VIEJO",
        expiresAt: dia(-1),
      }).expect(201);

      expect((await lineasDe(id)).map((l) => l.expiresAt?.toISOString().slice(0, 10))).toEqual([
        dia(-1),
      ]);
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
