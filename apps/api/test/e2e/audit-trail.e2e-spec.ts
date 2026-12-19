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
  makePlatformAdmin,
  registerTenant,
  type TenantFixture,
} from "./support/billing-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-SEC2-10 — lo que baja el total de una cuenta o de un turno deja rastro en
 * la bitácora: quién (el usuario), cuándo (la fecha de la fila), antes y
 * después. Aquí, por HTTP: anular una venta (con el turno abierto y después
 * del cierre) y cambiar un plan. La cantidad que baja en una mesa del
 * restaurante se prueba en `order-lines.service.integration.spec.ts`.
 */
describe("El rastro en la bitácora (F10-SEC2-10)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let negocio: TenantFixture;
  let productId: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);

    negocio = await registerTenant(app, "audit-trail");
    const centro = await almacenInicial(prisma, negocio.tenantId);
    await prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.user.updateMany({
        where: { tenantId: negocio.tenantId },
        data: { defaultWarehouseId: centro },
      }),
    );
    productId = (await crearProducto(app, negocio.token, 20)).id;
    await cargarStock(app, negocio.token, centro, productId, 10);
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());
  const auth = () => ({ Authorization: bearer(negocio.token) });

  const vender = async (paymentMethod: "cash" | "card") =>
    (
      await http()
        .post("/pos/sales")
        .set(auth())
        .send({ paymentMethod, lines: [{ productId, quantity: 1 }] })
        .expect(201)
    ).body as { id: string; folio: string; total: string; cashboxSessionId: string };

  const bitacoraDe = (action: string, resourceId: string) =>
    prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { action, resourceId },
        select: { userId: true, resourceType: true, before: true, after: true, createdAt: true },
      }),
    );

  it("anular una venta con el turno abierto deja quién, antes y después", async () => {
    await http().post("/pos/session").set(auth()).send({}).expect(201);
    const venta = await vender("cash");

    await http()
      .post(`/pos/sales/${venta.id}/cancel`)
      .set(auth())
      .send({ reason: "se equivocó de producto" })
      .expect(200);

    expect(await bitacoraDe("pos.sale_canceled", venta.id)).toEqual([
      {
        userId: negocio.userId,
        resourceType: "sale",
        before: {
          status: "completed",
          folio: venta.folio,
          total: "20.00",
          cashboxSessionId: venta.cashboxSessionId,
        },
        after: {
          status: "canceled",
          reason: "se equivocó de producto",
          afterShiftClose: false,
          cashRefund: "20.00",
          refundSessionId: null,
        },
        createdAt: expect.any(Date),
      },
    ]);
  });

  it("anular después del cierre lo marca, aunque se haya pagado con tarjeta", async () => {
    const venta = await vender("card");
    await http().post("/pos/session/close").set(auth()).send({ declaredCash: 0 }).expect(200);

    await http()
      .post(`/pos/sales/${venta.id}/cancel`)
      .set(auth())
      .send({ reason: "el cliente la devolvió" })
      .expect(200);

    const [fila] = await bitacoraDe("pos.sale_canceled", venta.id);
    expect(fila?.after).toEqual({
      status: "canceled",
      reason: "el cliente la devolvió",
      afterShiftClose: true,
      cashRefund: null,
      refundSessionId: null,
    });
  });

  it("una anulación rechazada (ya anulada) no escribe otra fila", async () => {
    await http().post("/pos/session").set(auth()).send({}).expect(201);
    const venta = await vender("card");
    await http()
      .post(`/pos/sales/${venta.id}/cancel`)
      .set(auth())
      .send({ reason: "primera" })
      .expect(200);
    await http()
      .post(`/pos/sales/${venta.id}/cancel`)
      .set(auth())
      .send({ reason: "segunda" })
      .expect(409);

    expect(await bitacoraDe("pos.sale_canceled", venta.id)).toHaveLength(1);
  });

  it("cambiar un plan deja quién, antes y después", async () => {
    await makePlatformAdmin(app, prisma, negocio);
    const plan = await prisma.plan.findFirstOrThrow({
      where: { isActive: true },
      orderBy: { code: "asc" },
      select: { id: true, code: true, description: true },
    });
    const nueva = `Descripción de prueba ${Date.now()}`;
    try {
      await http()
        .patch(`/admin/billing/plans/${plan.code}`)
        .set(auth())
        .send({ description: nueva })
        .expect(200);

      const filas = await bitacoraDe("billing.plan_updated", plan.id);
      expect(filas).toHaveLength(1);
      expect(filas[0]).toMatchObject({
        userId: negocio.userId,
        resourceType: "plan",
        before: { code: plan.code, description: plan.description },
        after: { code: plan.code, description: nueva },
        createdAt: expect.any(Date),
      });
    } finally {
      await prisma.plan.update({
        where: { id: plan.id },
        data: { description: plan.description },
      });
    }
  });
});
