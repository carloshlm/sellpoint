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
  almacenInicial,
  bearer,
  cargarStock,
  crearProducto,
  registerTenant,
  type TenantFixture,
} from "./support/billing-scenario";
import { usuarioConRol } from "./support/medical-clinic-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-SEC2-09 — el alcance por sucursal se revisa también al abrir algo por su
 * identificador. Un Encargado limitado a Norte que conoce el id de algo de
 * Centro recibe lo MISMO que si no existiera (404 con la clave del recurso), y
 * la operación no escribe nada. Lo de su sucursal le sigue funcionando.
 *
 * Ver una venta o una cotización sigue abierto a propósito (el ticket se
 * reimprime desde cualquier caja); anularlas, no.
 */
describe("El alcance por sucursal al abrir algo por su id (F10-SEC2-09)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  let negocio: TenantFixture;
  let encargado: string;
  /** Un Encargado limitado a Sur, destino del traspaso de Centro. */
  let encargadoSur: string;
  let centro: string;
  let norte: string;
  let productId: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);

    negocio = await registerTenant(app, "scope-id");
    centro = await almacenInicial(prisma, negocio.tenantId);
    const sur = await prisma.withTenantContext(negocio.tenantId, async (tx) => {
      const crear = (name: string) =>
        tx.warehouse.create({
          data: { tenantId: negocio.tenantId, code: `WH-${randomUUID().slice(0, 8)}`, name },
          select: { id: true },
        });
      norte = (await crear("Norte")).id;
      // La dueña cobra y cotiza en Centro.
      await tx.user.updateMany({
        where: { tenantId: negocio.tenantId },
        data: { defaultWarehouseId: centro },
      });
      // Cancelar un traspaso pide `inventory:manage`, que el Encargado de
      // fábrica no trae: se le da aquí para que la prueba mida el alcance y no
      // el permiso.
      const manager = await tx.role.findFirstOrThrow({
        where: { tenantId: negocio.tenantId, systemKey: "manager" },
        select: { id: true },
      });
      const permiso = await tx.permission.findUniqueOrThrow({
        where: { code: "inventory:manage" },
        select: { id: true },
      });
      await tx.rolePermission.create({ data: { roleId: manager.id, permissionId: permiso.id } });
      return (await crear("Sur")).id;
    });

    productId = (await crearProducto(app, negocio.token, 20)).id;
    await cargarStock(app, negocio.token, centro, productId, 10);

    encargado = await usuarioConRol(app, negocio, "manager", "scope-id-manager");
    await api(negocio.token)
      .put(`/users/${idDe(encargado)}/warehouse-scope`, { warehouseIds: [norte] })
      .expect(200);
    encargadoSur = await usuarioConRol(app, negocio, "manager", "scope-id-manager-sur");
    await api(negocio.token)
      .put(`/users/${idDe(encargadoSur)}/warehouse-scope`, { warehouseIds: [sur] })
      .expect(200);

    // Lo de Centro, hecho por la dueña.
    await api(negocio.token).post("/pos/session", {}).expect(201);
    ventaCentro = (
      await api(negocio.token)
        .post("/pos/sales", { paymentMethod: "cash", lines: [{ productId, quantity: 1 }] })
        .expect(201)
    ).body.id;
    cotizacionCentro = (
      await api(negocio.token)
        .post("/pos/quotes", { lines: [{ productId, quantity: 1 }] })
        .expect(201)
    ).body.id;
    borradorCentro = (
      await api(negocio.token)
        .post("/inventory/documents", { type: "entry", warehouseId: centro })
        .expect(201)
    ).body.id;
    confirmadoCentro = await prisma.withTenantContext(negocio.tenantId, async (tx) => {
      const doc = await tx.inventoryDocument.findFirstOrThrow({
        where: { warehouseId: centro, status: "confirmed" },
        select: { id: true },
      });
      return doc.id;
    });
    traspasoCentro = await despacharDeCentroA(sur);
    const categorias = await api(negocio.token)
      .get("/expenses/categories?query=internet")
      .expect(200);
    const categoryId = (categorias.body as { rows: { id: string }[] }).rows[0]?.id;
    gastoCentro = (
      await api(negocio.token)
        .post("/expenses", {
          expenseDate: "2026-12-10",
          categoryId,
          description: "Internet de Centro",
          amount: 116,
          warehouseId: centro,
        })
        .expect(201)
    ).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  let ventaCentro: string;
  let cotizacionCentro: string;
  let borradorCentro: string;
  let confirmadoCentro: string;
  let traspasoCentro: string;
  let gastoCentro: string;

  /** El usuario del token: el `sub` del JWT. */
  const idDe = (token: string) =>
    (
      JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()) as {
        sub: string;
      }
    ).sub;

  const api = (token: string) => {
    const server = app.getHttpServer();
    const auth = { Authorization: bearer(token) };
    return {
      get: (url: string) => request(server).get(url).set(auth),
      post: (url: string, body: object = {}) => request(server).post(url).set(auth).send(body),
      patch: (url: string, body: object = {}) => request(server).patch(url).set(auth).send(body),
      put: (url: string, body: object = {}) => request(server).put(url).set(auth).send(body),
      delete: (url: string) => request(server).delete(url).set(auth),
    };
  };

  async function despacharDeCentroA(destino: string): Promise<string> {
    const salida = (
      await api(negocio.token)
        .post("/inventory/documents", { type: "exit", warehouseId: centro })
        .expect(201)
    ).body.id;
    await api(negocio.token)
      .patch(`/inventory/documents/${salida}`, {
        reasonCode: "transfer",
        linkedWarehouseId: destino,
      })
      .expect(200);
    await api(negocio.token)
      .post(`/inventory/documents/${salida}/lines`, { productId, quantity: 1 })
      .expect(201);
    const res = await api(negocio.token).post(`/inventory/documents/${salida}/confirm`).expect(201);
    return (res.body as { transfer: { id: string } }).transfer.id;
  }

  const comoSiNoExistiera = (res: request.Response, code: string) => {
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code });
  };

  it("anular una venta de Centro: 404 como si no existiera, y la venta sigue cobrada", async () => {
    comoSiNoExistiera(
      await api(encargado).post(`/pos/sales/${ventaCentro}/cancel`, { reason: "prueba" }),
      "pos.sale_not_found",
    );
    const venta = await prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.sale.findUniqueOrThrow({ where: { id: ventaCentro }, select: { status: true } }),
    );
    expect(venta.status).toBe("completed");
  });

  it("anular una cotización de Centro: 404, y sigue abierta", async () => {
    comoSiNoExistiera(
      await api(encargado).post(`/pos/quotes/${cotizacionCentro}/cancel`, { reason: "prueba" }),
      "pos.quote_not_found",
    );
    const cotizacion = await prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.quote.findUniqueOrThrow({ where: { id: cotizacionCentro }, select: { status: true } }),
    );
    expect(cotizacion.status).toBe("open");
  });

  it("un documento de Centro no se abre, no se imprime y no se edita; el borrador queda igual", async () => {
    const codigo = "inventory.document_not_found";
    const doc = `/inventory/documents/${borradorCentro}`;
    comoSiNoExistiera(await api(encargado).get(doc), codigo);
    comoSiNoExistiera(await api(encargado).patch(doc, { reasonNote: "ajeno" }), codigo);
    comoSiNoExistiera(
      await api(encargado).post(`${doc}/lines`, { productId, quantity: 1 }),
      codigo,
    );
    comoSiNoExistiera(await api(encargado).put(`${doc}/lines`, { lines: [] }), codigo);
    comoSiNoExistiera(await api(encargado).post(`${doc}/confirm`), codigo);
    comoSiNoExistiera(await api(encargado).post(`${doc}/cancel`, {}), codigo);
    comoSiNoExistiera(
      await api(encargado).get(`/inventory/documents/${confirmadoCentro}/pdf`),
      codigo,
    );
    comoSiNoExistiera(
      await api(encargado).get(`/inventory/documents/${confirmadoCentro}/xlsx`),
      codigo,
    );

    const borrador = await prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.inventoryDocument.findUniqueOrThrow({
        where: { id: borradorCentro },
        select: { status: true, reasonNote: true, _count: { select: { lines: true } } },
      }),
    );
    expect(borrador).toMatchObject({ status: "draft", reasonNote: null, _count: { lines: 0 } });
  });

  it("un traspaso de Centro a Sur no se cancela ni se recibe desde Norte; sigue en viaje", async () => {
    const codigo = "inventory.transfer_not_found";
    comoSiNoExistiera(
      await api(encargado).post(`/transfers/${traspasoCentro}/cancel`, {
        reason: "prueba",
      }),
      codigo,
    );
    comoSiNoExistiera(
      await api(encargado).post(`/transfers/${traspasoCentro}/receipt-draft`),
      codigo,
    );
    const traspaso = await prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.transfer.findUniqueOrThrow({ where: { id: traspasoCentro }, select: { status: true } }),
    );
    expect(traspaso.status).toBe("in_transit");
  });

  it("la salida de un traspaso de Centro la abre e imprime el destino (Sur), no Norte", async () => {
    // La pestaña «Por recibir» le enlaza al destino la salida del origen.
    const detalle = await api(encargadoSur).get(`/transfers/${traspasoCentro}`).expect(200);
    const salida = (detalle.body as { documentId: string }).documentId;
    expect(salida).toEqual(expect.any(String));

    await api(encargadoSur).get(`/inventory/documents/${salida}`).expect(200);
    await api(encargadoSur).get(`/inventory/documents/${salida}/pdf`).expect(200);
    comoSiNoExistiera(
      await api(encargado).get(`/inventory/documents/${salida}`),
      "inventory.document_not_found",
    );
  });

  it("un gasto de Centro no se ve, no se edita ni se anula; queda igual", async () => {
    const codigo = "expenses.not_found";
    comoSiNoExistiera(await api(encargado).get(`/expenses/${gastoCentro}`), codigo);
    comoSiNoExistiera(
      await api(encargado).patch(`/expenses/${gastoCentro}`, { description: "ajeno" }),
      codigo,
    );
    comoSiNoExistiera(
      await api(encargado).post(`/expenses/${gastoCentro}/pay`, { paymentMethod: "transfer" }),
      codigo,
    );
    comoSiNoExistiera(
      await api(encargado).post(`/expenses/${gastoCentro}/cancel`, { reason: "prueba" }),
      codigo,
    );
    const gasto = await prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.expense.findUniqueOrThrow({
        where: { id: gastoCentro },
        select: { status: true, paymentStatus: true, description: true },
      }),
    );
    expect(gasto).toMatchObject({
      status: "active",
      paymentStatus: "pending",
      description: "Internet de Centro",
    });
  });

  it("filtrar el listado de gastos por Centro no se brinca el alcance: sale vacío", async () => {
    const res = await api(encargado).get(`/expenses?warehouseId=${centro}`).expect(200);
    const filas = (res.body as { rows: { id: string }[] }).rows.map((r) => r.id);
    expect(filas).not.toContain(gastoCentro);
    expect(filas).toEqual([]);
    // La dueña, con todas las sucursales, sí lo ve con el mismo filtro.
    const suyo = await api(negocio.token).get(`/expenses?warehouseId=${centro}`).expect(200);
    expect((suyo.body as { rows: { id: string }[] }).rows.map((r) => r.id)).toContain(gastoCentro);
  });

  it("lo de Norte le sigue funcionando al Encargado", async () => {
    const borrador = (
      await api(encargado)
        .post("/inventory/documents", { type: "entry", warehouseId: norte })
        .expect(201)
    ).body.id;
    await api(encargado).get(`/inventory/documents/${borrador}`).expect(200);
    await api(encargado)
      .post(`/inventory/documents/${borrador}/lines`, { productId, quantity: 1 })
      .expect(201);
    await api(encargado).post(`/inventory/documents/${borrador}/cancel`, {}).expect(200);
  });

  it("la dueña, sin límite de sucursales, sí abre lo de Centro", async () => {
    await api(negocio.token).get(`/inventory/documents/${borradorCentro}`).expect(200);
    await api(negocio.token).get(`/expenses/${gastoCentro}`).expect(200);
  });
});
