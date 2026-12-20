import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { lotExpiryToday } from "@sellpoint/shared";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import type { Prisma } from "../../src/generated/prisma/client";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import {
  bearer,
  registerTenant,
  setTenantMarket,
  type TenantFixture,
} from "./support/billing-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * La zona del negocio de prueba (la de omisión de `tenants.timezone`): de
 * ella sale el «hoy» con que el API decide la caducidad.
 */
const ZONA_DEL_NEGOCIO = "America/Mexico_City";

/**
 * F9-PO-08 — las recepciones parciales y la carrera del andén.
 *
 * Lo que fija:
 *  - 60 de 100 → parcialmente recibida con 40 pendientes; los otros 40 →
 *    recibida; anular la de 40 vuelve atrás;
 *  - más de lo pendiente rebota NOMBRANDO la línea, al guardar y al confirmar;
 *  - **la carrera**: dos borradores de 60 sobre 100 pendientes — el primero
 *    confirma y el segundo rebota AUNQUE se haya capturado antes, porque la
 *    validación que manda es la del `confirm`, con las líneas de la orden
 *    tomadas con `FOR UPDATE`;
 *  - las reglas de lote son las de la compra (mismo archivo);
 *  - una recepción NO mueve existencias: `stock_movements` y `stock_lots`
 *    quedan iguales antes y después.
 */
describe("Recepciones de una orden de compra (F9-PO-07/08)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let negocio: TenantFixture;
  let proveedorId: string;
  let productoId: string;
  let cajaId: string;
  let sinLoteId: string;

  const api = (token: string) => ({
    get: (url: string) => request(app.getHttpServer()).get(url).set("Authorization", bearer(token)),
    post: (url: string, body: object = {}) =>
      request(app.getHttpServer()).post(url).set("Authorization", bearer(token)).send(body),
    put: (url: string, body: object) =>
      request(app.getHttpServer()).put(url).set("Authorization", bearer(token)).send(body),
    patch: (url: string, body: object) =>
      request(app.getHttpServer()).patch(url).set("Authorization", bearer(token)).send(body),
  });

  type Orden = { id: string; folio: string; lines: { id: string; lineNo: number }[] };
  type Recepcion = {
    id: string;
    folio: string;
    lines: {
      purchaseOrderLineId: string;
      quantity: string;
      pending: string;
      expiresAt: string | null;
    }[];
  };

  /** Una orden EMITIDA de `cantidad` cajas del producto con lotes (o del que no los lleva). */
  const ordenEmitida = async (
    cantidad = 100,
    producto = productoId,
    presentacion: string | null = cajaId,
  ) => {
    const creada = (
      await api(negocio.token)
        .post("/purchase-orders", { supplierId: proveedorId, orderDate: "2026-09-10" })
        .expect(201)
    ).body as { id: string };
    await api(negocio.token)
      .put(`/purchase-orders/${creada.id}/lines`, {
        lines: [
          { productId: producto, presentationId: presentacion, quantity: cantidad, unitCost: 120 },
        ],
      })
      .expect(200);
    return (await api(negocio.token).post(`/purchase-orders/${creada.id}/issue`).expect(200))
      .body as Orden;
  };
  const nuevaRecepcion = async (ordenId: string) =>
    (await api(negocio.token).post(`/purchase-orders/${ordenId}/receipts`).expect(201))
      .body as Recepcion;
  const recibir = async (orden: Orden, quantity: number, extra: object = {}) => {
    const recepcion = await nuevaRecepcion(orden.id);
    await api(negocio.token)
      .put(`/purchase-orders/${orden.id}/receipts/${recepcion.id}/lines`, {
        lines: [{ purchaseOrderLineId: orden.lines[0]?.id, quantity, ...extra }],
      })
      .expect(200);
    return recepcion;
  };
  const confirmar = (orden: Orden, recepcion: Pick<Recepcion, "id">) =>
    api(negocio.token).post(`/purchase-orders/${orden.id}/receipts/${recepcion.id}/confirm`);
  const estadoDe = async (orden: Orden) =>
    (await api(negocio.token).get(`/purchase-orders/${orden.id}`).expect(200)).body as {
      status: string;
      lines: { quantityReceived: string; pending: string }[];
    };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);

    negocio = await registerTenant(app, "rcp");
    await setTenantMarket(prisma, negocio.tenantId, "MX");
    await api(negocio.token).patch("/tenants/me", { usesPurchaseOrders: true }).expect(200);
    const semilla = await prisma.withTenantContext(negocio.tenantId, async (tx) => {
      const proveedor = await tx.supplier.create({
        data: {
          tenantId: negocio.tenantId,
          code: "DISTRIBUIDORA-NORTE-11",
          name: "Distribuidora Norte",
        },
      });
      const producto = await tx.product.create({
        data: {
          tenantId: negocio.tenantId,
          sku: `RCP-${randomUUID().slice(0, 8)}`,
          name: "Paracetamol 500 mg",
          tracksLots: true,
        },
      });
      const caja = await tx.productPresentation.create({
        data: {
          tenantId: negocio.tenantId,
          productId: producto.id,
          name: "Caja ×12",
          factor: "12",
          allowFractionalInput: false,
        },
      });
      const sinLote = await tx.product.create({
        data: {
          tenantId: negocio.tenantId,
          sku: `NL-${randomUUID().slice(0, 8)}`,
          name: "Bolsa de papel",
        },
      });
      // Un lote del HISTÓRICO, sin existencias: la caducidad es suya.
      await tx.productLot.create({
        data: {
          tenantId: negocio.tenantId,
          productId: producto.id,
          lotCode: "HIST-01",
          expiresAt: new Date("2038-05-31"),
        },
      });
      return {
        proveedorId: proveedor.id,
        productoId: producto.id,
        cajaId: caja.id,
        sinLoteId: sinLote.id,
      };
    });
    proveedorId = semilla.proveedorId;
    productoId = semilla.productoId;
    cajaId = semilla.cajaId;
    sinLoteId = semilla.sinLoteId;
  });

  afterAll(async () => {
    await app.close();
  });

  it("nace prellenada con lo pendiente y con folio RCP-; sobre un borrador de orden no hay recepción", async () => {
    const orden = await ordenEmitida(100);
    const recepcion = await nuevaRecepcion(orden.id);
    expect(recepcion.folio).toMatch(/^RCP-\d{6}$/);
    expect(recepcion.lines).toHaveLength(1);
    expect(recepcion.lines[0]).toMatchObject({ quantity: "100", pending: "100" });

    const borrador = (
      await api(negocio.token)
        .post("/purchase-orders", { supplierId: proveedorId, orderDate: "2026-09-10" })
        .expect(201)
    ).body as { id: string };
    await api(negocio.token).post(`/purchase-orders/${borrador.id}/receipts`).expect(409);
  });

  it("con una recepción en borrador no se abre otro folio: 409 nombrando la abierta", async () => {
    // Carlos, 2026-09-12: cada clic en «Registrar recepción» dejaba un RCP- huérfano.
    const orden = await ordenEmitida(100);
    const abierta = await nuevaRecepcion(orden.id);
    const rebote = await api(negocio.token)
      .post(`/purchase-orders/${orden.id}/receipts`)
      .expect(409);
    expect((rebote.body as { message: string }).message).toContain(abierta.folio);
    // Anulada la abierta, vuelve a poder abrirse una.
    await api(negocio.token)
      .post(`/purchase-orders/${orden.id}/receipts/${abierta.id}/cancel`, {
        reason: "papel equivocado",
      })
      .expect(200);
    await api(negocio.token).post(`/purchase-orders/${orden.id}/receipts`).expect(201);
  });

  it("60 de 100 → parcialmente recibida; los otros 40 → recibida; anular la de 40 vuelve atrás", async () => {
    const orden = await ordenEmitida(100);
    const primera = await recibir(orden, 60, { lotCode: "l-a", expiresAt: "2037-01-31" });
    const confirmada = (await confirmar(orden, primera).expect(200)).body as Recepcion & {
      status: string;
    };
    expect(confirmada.status).toBe("confirmed");
    expect(confirmada.lines[0]).toMatchObject({ quantity: "60", pending: "40" });
    expect(await estadoDe(orden)).toMatchObject({ status: "partially_received" });
    expect((await estadoDe(orden)).lines[0]).toMatchObject({
      quantityReceived: "60",
      pending: "40",
    });

    const segunda = await recibir(orden, 40, { lotCode: "L-B", expiresAt: "2037-02-28" });
    await confirmar(orden, segunda).expect(200);
    expect(await estadoDe(orden)).toMatchObject({ status: "received" });

    await api(negocio.token)
      .post(`/purchase-orders/${orden.id}/receipts/${segunda.id}/cancel`, {
        reason: "venía dañada",
      })
      .expect(200);
    expect(await estadoDe(orden)).toMatchObject({ status: "partially_received" });
    expect((await estadoDe(orden)).lines[0]).toMatchObject({ pending: "40" });
    await api(negocio.token)
      .post(`/purchase-orders/${orden.id}/receipts/${segunda.id}/cancel`, { reason: "otra vez" })
      .expect(409);
  });

  it("más de lo pendiente rebota nombrando la línea, al guardar y al confirmar", async () => {
    const orden = await ordenEmitida(100);
    await confirmar(
      orden,
      await recibir(orden, 60, { lotCode: "L-C", expiresAt: "2039-01-01" }),
    ).expect(200);
    const recepcion = await nuevaRecepcion(orden.id);
    const rebote = await api(negocio.token)
      .put(`/purchase-orders/${orden.id}/receipts/${recepcion.id}/lines`, {
        lines: [{ purchaseOrderLineId: orden.lines[0]?.id, quantity: 70 }],
      })
      .expect(422);
    expect((rebote.body as { message: string }).message).toContain("Línea 1");
    // Exactamente el resto sí cabe.
    await api(negocio.token)
      .put(`/purchase-orders/${orden.id}/receipts/${recepcion.id}/lines`, {
        lines: [{ purchaseOrderLineId: orden.lines[0]?.id, quantity: 40 }],
      })
      .expect(200);
  });

  it("la carrera del andén: dos borradores de 60 sobre 100 — el segundo rebota aunque se capturó antes", async () => {
    const orden = await ordenEmitida(100);
    const a = await recibir(orden, 60, { lotCode: "L-D", expiresAt: "2039-01-01" });
    // Desde 2026-09-12 el API no abre un segundo borrador (409); el que llegue a
    // existir (dos POST en el mismo instante, o un dato viejo) lo frena el `confirm`,
    // que es la validación que MANDA. Se inserta directo para fijar esa segunda barrera.
    const b = await prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.purchaseReceipt.create({
        data: {
          tenantId: negocio.tenantId,
          folio: "RCP-CARRERA",
          purchaseOrderId: orden.id,
          receivedDate: new Date("2026-09-10"),
          createdBy: negocio.userId,
          lines: {
            create: [
              {
                tenantId: negocio.tenantId,
                lineNo: 1,
                purchaseOrderLineId: orden.lines[0]?.id ?? "",
                quantity: 60,
                lotCode: "L-E",
                expiresAt: new Date("2039-01-01"),
              },
            ],
          },
        },
        select: { id: true },
      }),
    );
    await confirmar(orden, a).expect(200);
    const rebote = await confirmar(orden, b).expect(422);
    expect((rebote.body as { message: string }).message).toContain("Línea 1");
    expect((await estadoDe(orden)).lines[0]).toMatchObject({ quantityReceived: "60" });
  });

  it("las reglas de lote son las de la compra: MAYÚSCULAS, sin lote donde no se controla, y la caducidad del conocido manda", async () => {
    const orden = await ordenEmitida(10);
    const recepcion = await recibir(orden, 5, { lotCode: "hist-01" });
    const detalle = (
      await api(negocio.token)
        .get(`/purchase-orders/${orden.id}/receipts/${recepcion.id}`)
        .expect(200)
    ).body as Recepcion;
    expect(detalle.lines[0]).toMatchObject({ expiresAt: "2038-05-31" });
    await api(negocio.token)
      .put(`/purchase-orders/${orden.id}/receipts/${recepcion.id}/lines`, {
        lines: [
          {
            purchaseOrderLineId: orden.lines[0]?.id,
            quantity: 5,
            lotCode: "HIST-01",
            expiresAt: "2039-01-01",
          },
        ],
      })
      .expect(422);

    const sinLotes = await ordenEmitida(10, sinLoteId, null);
    const suRecepcion = await nuevaRecepcion(sinLotes.id);
    const rebote = await api(negocio.token)
      .put(`/purchase-orders/${sinLotes.id}/receipts/${suRecepcion.id}/lines`, {
        lines: [{ purchaseOrderLineId: sinLotes.lines[0]?.id, quantity: 5, lotCode: "ST1" }],
      })
      .expect(422);
    expect((rebote.body as { message: string }).message).toContain("Línea 1");
  });

  /**
   * Carlos (2026-09-15): un producto controlado por lote no se confirma sin su
   * lote y su caducidad. Guardar la línea a medias sigue permitido (se captura
   * por partes); confirmar es la puerta.
   */
  it("con control por lote, confirmar exige lote y caducidad, y nombra la línea", async () => {
    const orden = await ordenEmitida(10);
    const sinLote = await recibir(orden, 5);
    const rebote = await confirmar(orden, sinLote).expect(422);
    expect(rebote.body).toMatchObject({ code: "purchase_orders.lot_required" });
    expect((rebote.body as { message: string }).message).toContain("1");

    await api(negocio.token)
      .put(`/purchase-orders/${orden.id}/receipts/${sinLote.id}/lines`, {
        lines: [{ purchaseOrderLineId: orden.lines[0]?.id, quantity: 5, lotCode: "NUEVO-01" }],
      })
      .expect(200);
    const sinCaducidad = await confirmar(orden, sinLote).expect(422);
    expect(sinCaducidad.body).toMatchObject({ code: "purchase_orders.expiry_required" });

    await api(negocio.token)
      .put(`/purchase-orders/${orden.id}/receipts/${sinLote.id}/lines`, {
        lines: [
          {
            purchaseOrderLineId: orden.lines[0]?.id,
            quantity: 5,
            lotCode: "NUEVO-01",
            expiresAt: "2039-01-01",
          },
        ],
      })
      .expect(200);
    await confirmar(orden, sinLote).expect(200);
  });

  it("la fecha de recepción es de hoy para atrás; una línea de otra orden rebota", async () => {
    const orden = await ordenEmitida(10);
    const otra = await ordenEmitida(10);
    const recepcion = await nuevaRecepcion(orden.id);
    await api(negocio.token)
      .patch(`/purchase-orders/${orden.id}/receipts/${recepcion.id}`, {
        receivedDate: "2041-01-01",
      })
      .expect(422);
    await api(negocio.token)
      .patch(`/purchase-orders/${orden.id}/receipts/${recepcion.id}`, {
        receivedDate: "2026-09-10",
        packingSlip: "REM-889",
      })
      .expect(200);
    await api(negocio.token)
      .put(`/purchase-orders/${orden.id}/receipts/${recepcion.id}/lines`, {
        lines: [{ purchaseOrderLineId: otra.lines[0]?.id, quantity: 1 }],
      })
      .expect(422);
  });

  /**
   * Carlos (2026-09-13): la cadena va en orden. No llega lo que todavía no se
   * pidió, y lo que llegó obedece la presentación que se pidió.
   */
  it("la recepción no puede ser anterior al pedido, y media caja no llega", async () => {
    const orden = await ordenEmitida(10);
    const recepcion = await nuevaRecepcion(orden.id);
    // El pedido es del 2026-09-10 (ver `ordenEmitida`).
    await api(negocio.token)
      .patch(`/purchase-orders/${orden.id}/receipts/${recepcion.id}`, {
        receivedDate: "2026-09-09",
      })
      .expect(422);
    // El MISMO día vale: se pide y llega en el acto.
    await api(negocio.token)
      .patch(`/purchase-orders/${orden.id}/receipts/${recepcion.id}`, {
        receivedDate: "2026-09-10",
      })
      .expect(200);
    await api(negocio.token)
      .put(`/purchase-orders/${orden.id}/receipts/${recepcion.id}/lines`, {
        lines: [{ purchaseOrderLineId: orden.lines[0]?.id, quantity: 2.5 }],
      })
      .expect(422);
    await api(negocio.token)
      .put(`/purchase-orders/${orden.id}/receipts/${recepcion.id}/lines`, {
        lines: [{ purchaseOrderLineId: orden.lines[0]?.id, quantity: 2 }],
      })
      .expect(200);
  });

  it("una recepción NO mueve existencias; y una facturada no se anula", async () => {
    const antes = await prisma.withTenantContext(negocio.tenantId, async (tx) => [
      await tx.stockMovement.count(),
      await tx.stockLot.count(),
    ]);
    const orden = await ordenEmitida(10);
    const recepcion = await recibir(orden, 10, { lotCode: "L-F", expiresAt: "2037-06-30" });
    await confirmar(orden, recepcion).expect(200);
    const despues = await prisma.withTenantContext(negocio.tenantId, async (tx) => [
      await tx.stockMovement.count(),
      await tx.stockLot.count(),
    ]);
    expect(despues).toEqual(antes);

    // Facturada (la compra llega en F9-PO-09; acá se ata a mano).
    await prisma.withTenantContext(negocio.tenantId, async (tx) => {
      const user = await tx.user.findFirstOrThrow({ select: { id: true } });
      const almacen = await tx.warehouse.findFirstOrThrow({ select: { id: true } });
      const compra = await tx.purchase.create({
        data: {
          tenantId: negocio.tenantId,
          folio: "COM-999001",
          supplierId: proveedorId,
          warehouseId: almacen.id,
          purchaseDate: new Date("2026-09-10"),
          createdBy: user.id,
          purchaseOrderId: orden.id,
        },
      });
      await tx.purchaseReceipt.update({
        where: { id: recepcion.id },
        data: { purchaseId: compra.id },
      });
    });
    await api(negocio.token)
      .post(`/purchase-orders/${orden.id}/receipts/${recepcion.id}/cancel`, {
        reason: "no debería",
      })
      .expect(409);
  });

  /**
   * La caducidad de lo que llega (Carlos, 2026-11-02): el año va de 2000 a
   * 2099 y una recepción no trae mercancía ya caducada. Mismas reglas y mismos
   * mensajes que la compra: la recepción es de la misma familia.
   */
  describe("la caducidad de lo que llega (2026-11-02)", () => {
    /** Un día a N de hoy, en el día del negocio: el «hoy» de la caducidad. */
    const dia = (dias: number): string => {
      const d = lotExpiryToday(ZONA_DEL_NEGOCIO);
      d.setUTCDate(d.getUTCDate() + dias);
      return d.toISOString().slice(0, 10);
    };
    // El mensaje escribe la caducidad como la pantalla: «01/10/2027».
    const comoSeLee = (iso: string) => iso.split("-").reverse().join("/");
    const guardarLineas = (orden: Orden, recepcion: Pick<Recepcion, "id">, extra: object) =>
      api(negocio.token).put(`/purchase-orders/${orden.id}/receipts/${recepcion.id}/lines`, {
        lines: [{ purchaseOrderLineId: orden.lines[0]?.id, quantity: 5, ...extra }],
      });
    const lineasDe = (receiptId: string) =>
      prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.purchaseReceiptLine.findMany({
          where: { receiptId },
          select: { lotCode: true, expiresAt: true },
        }),
      );

    it("el año 0027 rebota con 400 nombrando la línea y la fecha, y la línea no cambia", async () => {
      const orden = await ordenEmitida(10);
      const recepcion = await nuevaRecepcion(orden.id);
      const antes = await lineasDe(recepcion.id);

      const res = await guardarLineas(orden, recepcion, {
        lotCode: "MAT-27",
        expiresAt: "0027-10-01",
      }).expect(400);

      expect(res.body).toMatchObject({ code: "purchases.expiry_year_out_of_range" });
      expect((res.body as { message: string }).message).toContain("Línea 1");
      expect((res.body as { message: string }).message).toContain("01/10/0027");
      expect(await lineasDe(recepcion.id)).toEqual(antes);
    });

    it("una caducidad que ya pasó rebota con 422, y la línea no cambia", async () => {
      const orden = await ordenEmitida(10);
      const recepcion = await nuevaRecepcion(orden.id);
      const antes = await lineasDe(recepcion.id);

      const res = await guardarLineas(orden, recepcion, {
        lotCode: "MAT-AYER",
        expiresAt: dia(-1),
      }).expect(422);

      expect(res.body).toMatchObject({ code: "purchases.expiry_in_past" });
      expect((res.body as { message: string }).message).toContain(comoSeLee(dia(-1)));
      expect(await lineasDe(recepcion.id)).toEqual(antes);
    });

    it("una recepción cuya caducidad pasó mientras era borrador no se confirma", async () => {
      const orden = await ordenEmitida(10);
      const recepcion = await recibir(orden, 5, { lotCode: "MAT-ESPERA", expiresAt: dia(1) });
      await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.purchaseReceiptLine.updateMany({
          where: { receiptId: recepcion.id },
          data: { expiresAt: new Date(`${dia(-1)}T00:00:00.000Z`) },
        }),
      );

      const res = await confirmar(orden, recepcion).expect(422);

      expect(res.body).toMatchObject({ code: "purchases.expiry_in_past" });
      expect((res.body as { message: string }).message).toContain("Línea 1");
      expect(await estadoDe(orden)).toMatchObject({
        status: "open",
        lines: [expect.objectContaining({ quantityReceived: "0" })],
      });
    });

    it("con una caducidad por venir, la recepción se confirma como siempre", async () => {
      const orden = await ordenEmitida(10);
      const recepcion = await recibir(orden, 5, { lotCode: "MAT-BIEN", expiresAt: dia(400) });

      await confirmar(orden, recepcion).expect(200);

      expect(await estadoDe(orden)).toMatchObject({ status: "partially_received" });
    });
  });

  /**
   * F10-SEC2-27 (r3-1 y r3-2) — la MISMA recepción en dos peticiones a la vez.
   *
   * Cada prueba sostiene, en una transacción aparte, un candado que las dos
   * peticiones tienen que pasar (las líneas de la orden o el folio de la
   * compra), espera a que estén formadas detrás y lo suelta: así la carrera
   * ocurre siempre y no de vez en cuando.
   */
  describe("la misma recepción dos veces a la vez (F10-SEC2-27)", () => {
    const lineasDeLaOrden = (orden: Orden) => (tx: Prisma.TransactionClient) =>
      tx.$queryRaw`SELECT id FROM purchase_order_lines WHERE purchase_order_id = ${orden.id}::uuid FOR UPDATE`;
    /** El candado de la serie de folios de compras; la crea si el negocio aún no tiene compras. */
    const serieDeCompras = async () => {
      await api(negocio.token)
        .post("/purchases", { supplierId: proveedorId, purchaseDate: "2026-09-10" })
        .expect(201);
      return (tx: Prisma.TransactionClient) =>
        tx.$queryRaw`SELECT key FROM tenant_sequences WHERE tenant_id = ${negocio.tenantId}::uuid AND key = 'purchase' FOR UPDATE`;
    };
    const anular = (orden: Orden, recepcion: Pick<Recepcion, "id">) =>
      api(negocio.token).post(`/purchase-orders/${orden.id}/receipts/${recepcion.id}/cancel`, {
        reason: "doble clic",
      });
    const facturar = (orden: Orden, recepcion: Pick<Recepcion, "id">) =>
      api(negocio.token).post(`/purchase-orders/${orden.id}/purchases`, {
        receiptIds: [recepcion.id],
      });
    const recepcionEnLaBase = (receiptId: string) =>
      prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.purchaseReceipt.findUniqueOrThrow({
          where: { id: receiptId },
          select: { status: true, purchaseId: true },
        }),
      );

    it("confirmar dos veces la recepción de 40 sobre 100 suma 40, no 80: la segunda responde 409", async () => {
      const orden = await ordenEmitida(100);
      const recepcion = await recibir(orden, 40, { lotCode: "CARR-01", expiresAt: "2039-01-01" });

      const candado = await sostenerCandado(prisma, negocio.tenantId, lineasDeLaOrden(orden));
      const intentos = [confirmar(orden, recepcion), confirmar(orden, recepcion)].map(enCurso);
      await esperarEnFila(prisma, candado.pid, 2);
      await candado.soltar();
      const respuestas = await Promise.all(intentos);

      expect(respuestas.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(respuestas.find((r) => r.status === 409)?.body).toMatchObject({
        code: "purchase_orders.receipt_not_draft",
      });
      expect(await estadoDe(orden)).toMatchObject({
        status: "partially_received",
        lines: [expect.objectContaining({ quantityReceived: "40", pending: "60" })],
      });
      expect(await recepcionEnLaBase(recepcion.id)).toMatchObject({ status: "confirmed" });
    });

    it("anular dos veces la recepción de 40 resta 40, no 80: la segunda responde 409", async () => {
      const orden = await ordenEmitida(100);
      await confirmar(
        orden,
        await recibir(orden, 60, { lotCode: "CARR-02", expiresAt: "2039-01-01" }),
      ).expect(200);
      const recepcion = await recibir(orden, 40, { lotCode: "CARR-03", expiresAt: "2039-01-01" });
      await confirmar(orden, recepcion).expect(200);
      expect(await estadoDe(orden)).toMatchObject({ status: "received" });

      const candado = await sostenerCandado(prisma, negocio.tenantId, lineasDeLaOrden(orden));
      const intentos = [anular(orden, recepcion), anular(orden, recepcion)].map(enCurso);
      await esperarEnFila(prisma, candado.pid, 2);
      await candado.soltar();
      const respuestas = await Promise.all(intentos);

      expect(respuestas.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(respuestas.find((r) => r.status === 409)?.body).toMatchObject({
        code: "purchase_orders.receipt_already_canceled",
      });
      expect(await estadoDe(orden)).toMatchObject({
        status: "partially_received",
        lines: [expect.objectContaining({ quantityReceived: "60", pending: "40" })],
      });
      expect(await recepcionEnLaBase(recepcion.id)).toMatchObject({ status: "canceled" });
    });

    it("registrar compra de lo recibido dos veces a la vez crea UNA compra: la segunda responde 409", async () => {
      const orden = await ordenEmitida(100);
      const recepcion = await recibir(orden, 100, { lotCode: "CARR-04", expiresAt: "2039-01-01" });
      await confirmar(orden, recepcion).expect(200);

      const candado = await sostenerCandado(prisma, negocio.tenantId, await serieDeCompras());
      const intentos = [facturar(orden, recepcion), facturar(orden, recepcion)].map(enCurso);
      await esperarEnFila(prisma, candado.pid, 2);
      await candado.soltar();
      const respuestas = await Promise.all(intentos);

      expect(respuestas.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(respuestas.find((r) => r.status === 409)?.body).toMatchObject({
        code: "purchases.receipt_invoiced",
      });
      const ganadora = respuestas.find((r) => r.status === 201)?.body as { id: string };
      const compras = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.purchase.findMany({ where: { purchaseOrderId: orden.id }, select: { id: true } }),
      );
      expect(compras).toEqual([{ id: ganadora.id }]);
      expect(await recepcionEnLaBase(recepcion.id)).toEqual({
        status: "confirmed",
        purchaseId: ganadora.id,
      });
    });

    it("anular una recepción mientras se registra su compra: la compra gana y la anulación responde 409", async () => {
      const orden = await ordenEmitida(100);
      const recepcion = await recibir(orden, 100, { lotCode: "CARR-05", expiresAt: "2039-01-01" });
      await confirmar(orden, recepcion).expect(200);

      const candado = await sostenerCandado(prisma, negocio.tenantId, await serieDeCompras());
      const compra = enCurso(facturar(orden, recepcion));
      await esperarEnFila(prisma, candado.pid, 1);
      const anulacion = enCurso(anular(orden, recepcion));
      // Sin el candado de la recepción, la anulación no espera a nadie y
      // termina antes de soltar: la prueba no se queda colgada esperándola.
      await esperarEnFila(prisma, candado.pid, 2, anulacion);
      await candado.soltar();
      const [creada, anulada] = await Promise.all([compra, anulacion]);

      expect(creada.status).toBe(201);
      expect(anulada.status).toBe(409);
      expect(anulada.body).toMatchObject({ code: "purchase_orders.receipt_invoiced" });
      expect(await recepcionEnLaBase(recepcion.id)).toEqual({
        status: "confirmed",
        purchaseId: (creada.body as { id: string }).id,
      });
      // Lo recibido sigue contando y ya está facturado: la anulación no restó nada.
      expect(await estadoDe(orden)).toMatchObject({
        status: "invoiced",
        lines: [expect.objectContaining({ quantityReceived: "100" })],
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
