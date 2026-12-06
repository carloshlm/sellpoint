import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import { createProductModelSchema } from "@sellpoint/shared";
import type { Env } from "../../../config/env.schema";
import { PrismaService } from "../../../infrastructure/prisma/prisma.service";
import { AuditService } from "../../audit/audit.service";
import type { AuthUser } from "../../auth/types/auth-user";
import type { BarcodeContributionService } from "../barcode-contribution.service";
import { ProductModelsService } from "../product-models.service";
import { ProductsService } from "../products.service";

/**
 * Integration (Postgres real) — F10-VARIANT-07: lo que la planilla le pide al
 * servicio de modelos DENTRO de su transacción (`addVariantsInTransaction`).
 *
 * La importación revisa cada renglón antes de escribir, en otra transacción.
 * Si algo cambia en medio (alguien da de alta el modelo con otros ejes, o una
 * combinación que el archivo trae), la escritura no puede colarlo: rebota con
 * un 409 y no deja nada a medias. Los renglones, sus errores y el camino
 * completo por HTTP los prueba `test/e2e/product-import-models.e2e-spec.ts`.
 */
describe("ProductModelsService.addVariantsInTransaction (F10-VARIANT-07)", () => {
  let prisma: PrismaService;
  let service: ProductModelsService;
  const meta = { ip: "127.0.0.1", userAgent: "jest" };

  async function negocioNuevo() {
    const tenantId = (
      await prisma.tenant.create({ data: { name: `Planilla ${randomUUID().slice(0, 8)}` } })
    ).id;
    return prisma.withTenantContext(tenantId, async (tx) => {
      await tx.catalog.create({
        data: { tenantId, name: "Productos", systemKey: "products", isSystem: true },
      });
      const usuario = await tx.user.create({
        data: {
          tenantId,
          email: `planilla-${randomUUID()}@example.com`,
          firstName: "Ana",
          lastName: "Dueña",
        },
      });
      const duena: AuthUser = {
        userId: usuario.id,
        tenantId,
        permissions: ["products:read", "products:manage"],
        locale: "es",
      };
      return { tenantId, duena };
    });
  }

  type Negocio = Awaited<ReturnType<typeof negocioNuevo>>;

  /** El Tenis Runner en tallas 26 y 27, color Negro, dado de alta por el API de modelos. */
  const tenis = (negocio: Negocio) =>
    service.create(
      negocio.duena,
      createProductModelSchema.parse({
        code: "TENRUN",
        name: "Tenis Runner",
        axes: [
          { name: "Talla", values: ["26", "27"] },
          { name: "Color", values: ["Negro"] },
        ],
        price: 899,
      }),
      meta,
    );

  const producto = (sku: string, name: string) => ({
    sku,
    name,
    baseUnit: "unit",
    stockMin: 0,
    isComposite: false,
    tracksLots: false,
    attributes: {},
    price: 950,
  });

  const agregar = (negocio: Negocio, axisNames: string[], values: string[]) =>
    prisma.withTenantContext(negocio.tenantId, (tx) =>
      service.addVariantsInTransaction(tx, negocio.duena, meta, null, {
        model: { code: "TENRUN", name: "Tenis Runner", axisNames },
        variants: [{ values, product: producto("TENRUN-28-NEGRO", "Tenis Runner · 28 · Negro") }],
      }),
    );

  const skusDelModelo = (negocio: Negocio, modelId: string) =>
    prisma.withTenantContext(negocio.tenantId, async (tx) =>
      (
        await tx.product.findMany({
          where: { modelId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { sku: true },
        })
      ).map((p) => p.sku),
    );

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();
    const audit = new AuditService();
    const entitlements = { resolve: jest.fn() };
    const products = new ProductsService(
      prisma,
      audit,
      // biome-ignore lint/suspicious/noExplicitAny: sin lote no se consulta el plan
      entitlements as any,
      { contribute: jest.fn() } as unknown as BarcodeContributionService,
    );
    // biome-ignore lint/suspicious/noExplicitAny: sin lote no se consulta el plan
    service = new ProductModelsService(prisma, audit, products, entitlements as any);
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it("si el modelo ya tiene otros ejes, rebota con 409 y no crea nada", async () => {
    const negocio = await negocioNuevo();
    const modelo = await tenis(negocio);

    await expect(agregar(negocio, ["Talla"], ["28"])).rejects.toMatchObject({
      status: 409,
      response: {
        message: "products.import_model_axis_mismatch",
        args: { model: "TENRUN", axes: "Talla, Color" },
      },
    });
    expect(await skusDelModelo(negocio, modelo.id)).toEqual(["TENRUN-26-NEGRO", "TENRUN-27-NEGRO"]);
  });

  it("si el modelo ya tiene la combinación, aunque se escriba distinto, rebota con 409", async () => {
    const negocio = await negocioNuevo();
    const modelo = await tenis(negocio);

    await expect(agregar(negocio, ["talla", "COLOR"], ["27", "negro"])).rejects.toMatchObject({
      status: 409,
      response: {
        message: "products.import_model_combination_repeated",
        args: { model: "TENRUN" },
      },
    });
    expect(await skusDelModelo(negocio, modelo.id)).toEqual(["TENRUN-26-NEGRO", "TENRUN-27-NEGRO"]);
  });

  it("con los mismos ejes agrega la variante después de las que ya tenía, con su código de barras", async () => {
    const negocio = await negocioNuevo();
    const modelo = await tenis(negocio);

    const hecho = await prisma.withTenantContext(negocio.tenantId, (tx) =>
      service.addVariantsInTransaction(tx, negocio.duena, meta, null, {
        model: { code: "TENRUN", name: "Tenis Runner", axisNames: ["Talla", "Color"] },
        variants: [
          {
            values: ["28", "Negro"],
            product: {
              ...producto("TENRUN-28-NEGRO", "Tenis Runner · 28 · Negro"),
              barcode: "7501234567893",
            },
          },
        ],
      }),
    );

    expect(hecho).toEqual({ modelId: modelo.id, created: false });
    expect(await skusDelModelo(negocio, modelo.id)).toEqual([
      "TENRUN-26-NEGRO",
      "TENRUN-27-NEGRO",
      "TENRUN-28-NEGRO",
    ]);
    const detalle = await service.findOne(negocio.duena, modelo.id);
    expect(detalle.variants.find((v) => v.sku === "TENRUN-28-NEGRO")).toMatchObject({
      values: ["28", "Negro"],
      price: "950",
      barcode: "7501234567893",
    });
  });
});
