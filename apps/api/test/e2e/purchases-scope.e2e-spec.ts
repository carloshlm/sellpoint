import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import {
  bearer,
  registerTenant,
  setTenantMarket,
  type TenantFixture,
} from "./support/billing-scenario";
import { usuarioConRol } from "./support/medical-clinic-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-SEC2-09 — el alcance por sucursal en compras, órdenes de compra y
 * recepciones, también al abrir algo POR SU ID.
 *
 * Un Encargado limitado a Norte que abre (o intenta operar) una compra, una
 * orden o una recepción de Centro recibe lo MISMO que si el id no existiera:
 * 404 con la clave del recurso, nunca un 403 que confirme que existe. Y la
 * operación rechazada no escribe nada: el registro y su bitácora quedan
 * iguales. Lo de Norte lo sigue abriendo como siempre.
 */
describe("Compras, órdenes y recepciones fuera del alcance (F10-SEC2-09)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let negocio: TenantFixture;
  let encargado: string;
  let centroId: string;
  let norteId: string;
  let proveedorId: string;
  let productoId: string;
  let piezaId: string;

  const api = (token: string) => ({
    get: (url: string) => request(app.getHttpServer()).get(url).set("Authorization", bearer(token)),
    post: (url: string, body: object = {}) =>
      request(app.getHttpServer()).post(url).set("Authorization", bearer(token)).send(body),
    put: (url: string, body: object) =>
      request(app.getHttpServer()).put(url).set("Authorization", bearer(token)).send(body),
    patch: (url: string, body: object) =>
      request(app.getHttpServer()).patch(url).set("Authorization", bearer(token)).send(body),
  });

  /** El usuario del token: el `sub` del JWT. */
  const idDe = (token: string) =>
    (
      JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()) as {
        sub: string;
      }
    ).sub;

  const linea = { productId: "", presentationId: "", quantity: 4, unitCost: 25 };
  const lineas = () => ({ lines: [{ ...linea, productId: productoId, presentationId: piezaId }] });

  /** Una compra en borrador de la sucursal, capturada por la dueña. */
  const compraBorrador = async (warehouseId: string) =>
    (
      await api(negocio.token)
        .post("/purchases", { supplierId: proveedorId, purchaseDate: "2026-09-11", warehouseId })
        .expect(201)
    ).body as { id: string };

  /** Una compra CONFIRMADA de la sucursal. */
  const compraConfirmada = async (warehouseId: string) => {
    const compra = await compraBorrador(warehouseId);
    await api(negocio.token).put(`/purchases/${compra.id}/lines`, lineas()).expect(200);
    await api(negocio.token).post(`/purchases/${compra.id}/confirm`).expect(200);
    return compra;
  };

  /** Una orden en borrador de la sucursal, con una línea. */
  const ordenBorrador = async (warehouseId: string) => {
    const orden = (
      await api(negocio.token)
        .post("/purchase-orders", { supplierId: proveedorId, orderDate: "2026-09-10", warehouseId })
        .expect(201)
    ).body as { id: string };
    await api(negocio.token).put(`/purchase-orders/${orden.id}/lines`, lineas()).expect(200);
    return orden;
  };

  /** Una orden EMITIDA de la sucursal, con una recepción en borrador. */
  const ordenConRecepcion = async (warehouseId: string) => {
    const orden = await ordenBorrador(warehouseId);
    await api(negocio.token).post(`/purchase-orders/${orden.id}/issue`).expect(200);
    const recepcion = (
      await api(negocio.token).post(`/purchase-orders/${orden.id}/receipts`).expect(201)
    ).body as { id: string; lines: { purchaseOrderLineId: string }[] };
    return { orden, recepcion };
  };

  /** Lo que una escritura cambiaría: la fila con sus hijas y su bitácora. */
  const fotoDe = (modelo: "purchase" | "purchaseOrder" | "purchaseReceipt", id: string) =>
    prisma.withTenantContext(negocio.tenantId, async (tx) => {
      const fila =
        modelo === "purchase"
          ? await tx.purchase.findUniqueOrThrow({
              where: { id },
              include: { lines: true, charges: true, receipts: true },
            })
          : modelo === "purchaseOrder"
            ? await tx.purchaseOrder.findUniqueOrThrow({
                where: { id },
                include: { lines: true, receipts: true },
              })
            : await tx.purchaseReceipt.findUniqueOrThrow({
                where: { id },
                include: { lines: true },
              });
      const bitacora = await tx.auditLog.count({ where: { resourceId: id } });
      return { fila, bitacora };
    });

  const codigo = (res: request.Response) => (res.body as { code?: string }).code;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);

    // El trial Plus incluye Compras; las órdenes se encienden por negocio.
    negocio = await registerTenant(app, "pscope");
    await setTenantMarket(prisma, negocio.tenantId, "MX");
    await api(negocio.token).patch("/tenants/me", { usesPurchaseOrders: true }).expect(200);

    const semilla = await prisma.withTenantContext(negocio.tenantId, async (tx) => {
      const centro = await tx.warehouse.findFirstOrThrow({ select: { id: true } });
      const norte = await tx.warehouse.create({
        data: { tenantId: negocio.tenantId, code: `WH-${randomUUID().slice(0, 8)}`, name: "Norte" },
        select: { id: true },
      });
      const proveedor = await tx.supplier.create({
        data: { tenantId: negocio.tenantId, code: "PROVEEDOR-ALCANCE", name: "Proveedor Alcance" },
      });
      const producto = await tx.product.create({
        data: {
          tenantId: negocio.tenantId,
          sku: `PSC-${randomUUID().slice(0, 8)}`,
          name: "Bolsa de papel",
        },
      });
      const pieza = await tx.productPresentation.create({
        data: {
          tenantId: negocio.tenantId,
          productId: producto.id,
          name: "Pieza",
          factor: "1",
          allowFractionalInput: false,
        },
      });
      return {
        centroId: centro.id,
        norteId: norte.id,
        proveedorId: proveedor.id,
        productoId: producto.id,
        piezaId: pieza.id,
      };
    });
    ({ centroId, norteId, proveedorId, productoId, piezaId } = semilla);

    encargado = await usuarioConRol(app, negocio, "manager", "pscope-manager");
    await api(negocio.token)
      .put(`/users/${idDe(encargado)}/warehouse-scope`, { warehouseIds: [norteId] })
      .expect(200);
  });

  afterAll(async () => {
    await app.close();
  });

  describe("compras", () => {
    it("el Encargado de Norte recibe 404 purchases.not_found al abrir una compra de Centro, igual que una inexistente", async () => {
      const compra = await compraConfirmada(centroId);

      const inexistente = await api(encargado).get(`/purchases/${randomUUID()}`).expect(404);
      const detalle = await api(encargado).get(`/purchases/${compra.id}`).expect(404);
      const papel = await api(encargado).get(`/purchases/${compra.id}/document`).expect(404);

      expect(codigo(inexistente)).toBe("purchases.not_found");
      expect(codigo(detalle)).toBe("purchases.not_found");
      expect(codigo(papel)).toBe("purchases.not_found");
    });

    it("ninguna operación por id sobre una compra de Centro pasa ni escribe: 404 purchases.not_found", async () => {
      const borrador = await compraBorrador(centroId);
      const confirmada = await compraConfirmada(centroId);
      const antesBorrador = await fotoDe("purchase", borrador.id);
      const antesConfirmada = await fotoDe("purchase", confirmada.id);

      const respuestas = [
        await api(encargado).patch(`/purchases/${borrador.id}`, { notes: "ajena" }),
        await api(encargado).put(`/purchases/${borrador.id}/lines`, lineas()),
        await api(encargado).put(`/purchases/${borrador.id}/charges`, { charges: [] }),
        await api(encargado).post(`/purchases/${borrador.id}/confirm`),
        await api(encargado).post(`/purchases/${borrador.id}/cancel`, { reason: "ajena" }),
        // Sobre la confirmada, lo único que se edita y lo que se pide después.
        await api(encargado).patch(`/purchases/${confirmada.id}/reception`, { notes: "ajena" }),
        await api(encargado).post(`/purchases/${confirmada.id}/cancel`, { reason: "ajena" }),
        await api(encargado).post(`/purchases/${confirmada.id}/entry-draft`),
      ];

      expect(respuestas.map((r) => [r.status, codigo(r)])).toEqual(
        respuestas.map(() => [404, "purchases.not_found"]),
      );
      expect(await fotoDe("purchase", borrador.id)).toEqual(antesBorrador);
      expect(await fotoDe("purchase", confirmada.id)).toEqual(antesConfirmada);
    });

    it("el listado filtrado por Centro no le devuelve las compras de Centro", async () => {
      await compraBorrador(centroId);

      const res = await api(encargado).get(`/purchases?warehouseId=${centroId}`).expect(200);

      expect((res.body as { total: number }).total).toBe(0);
    });

    it("lo de Norte lo abre y lo opera como siempre", async () => {
      const compra = await compraConfirmada(norteId);

      await api(encargado).get(`/purchases/${compra.id}`).expect(200);
      await api(encargado).get(`/purchases/${compra.id}/document`).expect(200);
      const editada = await api(encargado)
        .patch(`/purchases/${compra.id}/reception`, { notes: "de Norte" })
        .expect(200);
      expect(editada.body).toMatchObject({ notes: "de Norte" });
    });
  });

  describe("órdenes de compra", () => {
    it("el Encargado de Norte recibe 404 purchase_orders.not_found al abrir una orden de Centro, igual que una inexistente", async () => {
      const { orden } = await ordenConRecepcion(centroId);

      const inexistente = await api(encargado).get(`/purchase-orders/${randomUUID()}`).expect(404);
      const detalle = await api(encargado).get(`/purchase-orders/${orden.id}`).expect(404);
      const papel = await api(encargado).get(`/purchase-orders/${orden.id}/document`).expect(404);

      expect(codigo(inexistente)).toBe("purchase_orders.not_found");
      expect(codigo(detalle)).toBe("purchase_orders.not_found");
      expect(codigo(papel)).toBe("purchase_orders.not_found");
    });

    it("ninguna operación por id sobre una orden de Centro pasa ni escribe: 404 purchase_orders.not_found", async () => {
      const borrador = await ordenBorrador(centroId);
      const { orden: emitida } = await ordenConRecepcion(centroId);
      const antesBorrador = await fotoDe("purchaseOrder", borrador.id);
      const antesEmitida = await fotoDe("purchaseOrder", emitida.id);

      const respuestas = [
        await api(encargado).patch(`/purchase-orders/${borrador.id}`, { notes: "ajena" }),
        await api(encargado).put(`/purchase-orders/${borrador.id}/lines`, lineas()),
        await api(encargado).post(`/purchase-orders/${borrador.id}/issue`),
        await api(encargado).patch(`/purchase-orders/${emitida.id}`, { notes: "ajena" }),
        await api(encargado).post(`/purchase-orders/${emitida.id}/close`),
        await api(encargado).post(`/purchase-orders/${emitida.id}/lines/1/close-short`),
        await api(encargado).post(`/purchase-orders/${emitida.id}/cancel`, { reason: "ajena" }),
      ];

      expect(respuestas.map((r) => [r.status, codigo(r)])).toEqual(
        respuestas.map(() => [404, "purchase_orders.not_found"]),
      );
      expect(await fotoDe("purchaseOrder", borrador.id)).toEqual(antesBorrador);
      expect(await fotoDe("purchaseOrder", emitida.id)).toEqual(antesEmitida);
    });

    it("facturar recepciones de una orden de Centro responde 404 purchases.order_not_found sin crear la compra", async () => {
      const { orden, recepcion } = await ordenConRecepcion(centroId);
      const comprasAntes = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.purchase.count(),
      );

      const res = await api(encargado)
        .post(`/purchase-orders/${orden.id}/purchases`, { receiptIds: [recepcion.id] })
        .expect(404);

      expect(codigo(res)).toBe("purchases.order_not_found");
      expect(await prisma.withTenantContext(negocio.tenantId, (tx) => tx.purchase.count())).toBe(
        comprasAntes,
      );
    });

    it("el listado filtrado por Centro no le devuelve las órdenes de Centro", async () => {
      await ordenBorrador(centroId);

      const res = await api(encargado).get(`/purchase-orders?warehouseId=${centroId}`).expect(200);

      expect((res.body as { total: number }).total).toBe(0);
    });

    it("lo de Norte lo abre y lo opera como siempre", async () => {
      const { orden } = await ordenConRecepcion(norteId);

      await api(encargado).get(`/purchase-orders/${orden.id}`).expect(200);
      await api(encargado).get(`/purchase-orders/${orden.id}/document`).expect(200);
      const editada = await api(encargado)
        .patch(`/purchase-orders/${orden.id}`, { notes: "de Norte" })
        .expect(200);
      expect(editada.body).toMatchObject({ notes: "de Norte" });
    });
  });

  describe("recepciones", () => {
    it("las recepciones de una orden de Centro no se listan ni se abren: 404 como si no existieran", async () => {
      const { orden, recepcion } = await ordenConRecepcion(centroId);

      const lista = await api(encargado).get(`/purchase-orders/${orden.id}/receipts`).expect(404);
      const inexistente = await api(encargado)
        .get(`/purchase-orders/${orden.id}/receipts/${randomUUID()}`)
        .expect(404);
      const detalle = await api(encargado)
        .get(`/purchase-orders/${orden.id}/receipts/${recepcion.id}`)
        .expect(404);

      expect(codigo(lista)).toBe("purchase_orders.not_found");
      expect(codigo(detalle)).toBe(codigo(inexistente));
      expect(codigo(detalle)).toBe("purchase_orders.receipt_not_found");
    });

    it("ninguna operación por id sobre una recepción de Centro pasa ni escribe", async () => {
      const { orden, recepcion } = await ordenConRecepcion(centroId);
      const base = `/purchase-orders/${orden.id}/receipts`;
      const antesRecepcion = await fotoDe("purchaseReceipt", recepcion.id);
      const antesOrden = await fotoDe("purchaseOrder", orden.id);

      const nueva = await api(encargado).post(base);
      const respuestas = [
        await api(encargado).patch(`${base}/${recepcion.id}`, { notes: "ajena" }),
        await api(encargado).put(`${base}/${recepcion.id}/lines`, {
          lines: [{ purchaseOrderLineId: recepcion.lines[0]?.purchaseOrderLineId, quantity: 1 }],
        }),
        await api(encargado).post(`${base}/${recepcion.id}/confirm`),
        await api(encargado).post(`${base}/${recepcion.id}/cancel`, { reason: "ajena" }),
      ];

      expect([nueva.status, codigo(nueva)]).toEqual([404, "purchase_orders.not_found"]);
      expect(respuestas.map((r) => [r.status, codigo(r)])).toEqual(
        respuestas.map(() => [404, "purchase_orders.receipt_not_found"]),
      );
      expect(await fotoDe("purchaseReceipt", recepcion.id)).toEqual(antesRecepcion);
      expect(await fotoDe("purchaseOrder", orden.id)).toEqual(antesOrden);
    });

    it("las de Norte las lista, las abre y las edita como siempre", async () => {
      const { orden, recepcion } = await ordenConRecepcion(norteId);
      const base = `/purchase-orders/${orden.id}/receipts`;

      const lista = await api(encargado).get(base).expect(200);
      expect(lista.body).toHaveLength(1);
      await api(encargado).get(`${base}/${recepcion.id}`).expect(200);
      const editada = await api(encargado)
        .patch(`${base}/${recepcion.id}`, { notes: "de Norte" })
        .expect(200);
      expect(editada.body).toMatchObject({ notes: "de Norte" });
    });
  });
});
