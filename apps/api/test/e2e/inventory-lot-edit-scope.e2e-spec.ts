import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { TokenService } from "../../src/modules/auth/services/token.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { bearer, registerTenant } from "./support/billing-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-SEC2 lote 6 (r3-6, hallazgo del verificador): un lote con TODA su
 * existencia en Centro y una cubeta agotada (0) en Norte. El ledger deja esa
 * fila en cero cuando el lote se agota en una sucursal. Quien solo tiene Norte
 * no debe poder editarlo: SEGURIDAD.md dice «404 si todas sus existencias están
 * en sucursales fuera del alcance».
 */
describe("Editar un lote con una cubeta agotada en el alcance", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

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

  it("lote con 10 en Centro y 0 en Norte, editado por alguien de Norte", async () => {
    const negocio = await registerTenant(app, "zzv-lot");
    const { productId, lotId, norteId } = await prisma.withTenantContext(
      negocio.tenantId,
      async (tx) => {
        const tenantId = negocio.tenantId;
        const producto = await tx.product.create({
          data: { tenantId, sku: `ZZV-${Date.now()}`, name: "Suero", tracksLots: true },
        });
        const centro = await tx.warehouse.create({
          data: { tenantId, code: `C${Date.now()}`.slice(0, 12), name: `Centro ${Date.now()}` },
        });
        const norte = await tx.warehouse.create({
          data: { tenantId, code: `N${Date.now()}`.slice(0, 12), name: `Norte ${Date.now()}` },
        });
        const lote = await tx.productLot.create({
          data: {
            tenantId,
            productId: producto.id,
            lotCode: "TR-1",
            expiresAt: new Date("2038-01-01"),
          },
        });
        await tx.stockLot.createMany({
          data: [
            { tenantId, lotId: lote.id, warehouseId: centro.id, location: "", quantity: 10 },
            // Pasó por Norte (un traspaso) y ahí se agotó: la fila queda en cero.
            { tenantId, lotId: lote.id, warehouseId: norte.id, location: "", quantity: 0 },
          ],
        });
        return { productId: producto.id, lotId: lote.id, norteId: norte.id };
      },
    );
    const userId = await prisma.withTenantContext(negocio.tenantId, async (tx) => {
      const owner = await tx.user.findFirstOrThrow({ select: { id: true } });
      await tx.userWarehouseScope.create({
        data: { userId: owner.id, warehouseId: norteId, tenantId: negocio.tenantId },
      });
      return owner.id;
    });
    const scopedToken = app.get(TokenService).signAccessToken({
      sub: userId,
      tenantId: negocio.tenantId,
      permissions: ["inventory:read", "inventory:movement"],
      locale: "es",
    });

    const res = await request(app.getHttpServer())
      .patch(`/products/${productId}/lots/${lotId}`)
      .set("Authorization", bearer(scopedToken))
      .send({ expiresAt: "2020-01-01" });
    console.log(
      "PATCH lote solo con existencia en Centro, desde Norte:",
      res.status,
      JSON.stringify(res.body).slice(0, 200),
    );
    const despues = await prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.productLot.findUniqueOrThrow({ where: { id: lotId }, select: { expiresAt: true } }),
    );
    console.log("caducidad después:", despues.expiresAt?.toISOString().slice(0, 10));
    // Lo que promete SEGURIDAD.md: 404 y sin cambio.
    expect(res.status).toBe(404);
  });
});
