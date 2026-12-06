import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import type { Env } from "../../config/env.schema";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "./prisma.service";

type ModelData = Prisma.ProductModelUncheckedCreateInput;
type ProductData = Prisma.ProductUncheckedCreateInput;

/**
 * Integration (Postgres real, `sellpoint_app`) — F10-VARIANT-02: las tablas
 * de los modelos con variantes.
 *
 * Cada variante es un producto COMPLETO y el modelo solo las agrupa. Lo que
 * fija la BASE por su cuenta, aunque el servicio se equivoque:
 *  - `product_models` con la RLS canónica (ENABLE + FORCE): sin contexto no
 *    se ve nada y el negocio A no escribe a nombre del B;
 *  - el código del modelo es único por negocio, y el código, el nombre y los
 *    ejes no son un espacio en blanco;
 *  - una combinación no se repite dentro de un modelo, tampoco con un solo
 *    eje (`NULLS NOT DISTINCT`), y sí se repite en otro modelo;
 *  - la forma: sin modelo no hay valores, y con modelo el primero es
 *    obligatorio;
 *  - un modelo con variantes no se borra (FK RESTRICT): se archiva;
 *  - un producto sin modelo se guarda y se lee igual que hoy;
 *  - `tenants.uses_variants` nace apagado.
 *
 * Cada rechazo se compara con el nombre de su CHECK o con el código de Prisma
 * (P2002 = 23505 de Postgres; P2003 = la FK): un `toThrow()` a secas seguiría
 * en verde si la regla desapareciera y otra rebotara la fila.
 */
describe("modelos con variantes: product_models y las columnas de la variante (F10-VARIANT-02)", () => {
  let prisma: PrismaService;
  let tenantAId: string;
  let tenantBId: string;
  /** El modelo sembrado en cada negocio, por su id de negocio. */
  const seededModels: Record<string, string> = {};
  const stamp = Date.now();

  /** Un código que no choca con el de otra corrida: el negocio es nuevo, pero el código se repite a propósito en algunos casos. */
  const uniqueCode = (prefix: string) => `${prefix}-${randomUUID().slice(0, 8)}`.toUpperCase();

  const createModel = (tenantId: string, data: Partial<ModelData> = {}) =>
    prisma.withTenantContext(tenantId, (tx) =>
      tx.productModel.create({
        data: {
          tenantId,
          code: uniqueCode("TEN"),
          name: "Tenis Runner",
          axis1Name: "Talla",
          axis2Name: "Color",
          ...data,
        },
      }),
    );

  const createProduct = (tenantId: string, data: Partial<ProductData> = {}) =>
    prisma.withTenantContext(tenantId, (tx) =>
      tx.product.create({
        data: { tenantId, sku: uniqueCode("SKU"), name: "Producto", ...data },
      }),
    );

  const modelOf = (tenantId: string) => seededModels[tenantId] as string;

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();

    const [a, b] = await Promise.all([
      prisma.tenant.create({ data: { name: `Tenant Variant A ${stamp}` } }),
      prisma.tenant.create({ data: { name: `Tenant Variant B ${stamp}` } }),
    ]);
    tenantAId = a.id;
    tenantBId = b.id;
    seededModels[tenantAId] = (await createModel(tenantAId)).id;
    seededModels[tenantBId] = (await createModel(tenantBId)).id;
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  describe("la RLS de product_models", () => {
    it("la tabla tiene ENABLE, FORCE y una sola política tenant_isolation", async () => {
      const [row] = await prisma.$queryRaw<
        { relrowsecurity: boolean; relforcerowsecurity: boolean; policies: bigint }[]
      >`SELECT c.relrowsecurity, c.relforcerowsecurity,
               (SELECT count(*) FROM pg_policy p
                 WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation') AS policies
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = 'product_models'`;
      expect(row).toEqual({ relrowsecurity: true, relforcerowsecurity: true, policies: 1n });
    });

    it("el rol de la app puede leer, escribir, actualizar y borrar (los GRANT por omisión)", async () => {
      const [row] = await prisma.$queryRaw<
        { canSelect: boolean; canInsert: boolean; canUpdate: boolean; canDelete: boolean }[]
      >`SELECT has_table_privilege('sellpoint_app', 'public.product_models', 'SELECT') AS "canSelect",
               has_table_privilege('sellpoint_app', 'public.product_models', 'INSERT') AS "canInsert",
               has_table_privilege('sellpoint_app', 'public.product_models', 'UPDATE') AS "canUpdate",
               has_table_privilege('sellpoint_app', 'public.product_models', 'DELETE') AS "canDelete"`;
      expect(row).toEqual({ canSelect: true, canInsert: true, canUpdate: true, canDelete: true });
    });

    it("con su contexto, cada negocio ve SOLO su modelo", async () => {
      const seenByA = await prisma.withTenantContext(tenantAId, (tx) =>
        tx.productModel.findMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } }),
      );
      expect(seenByA.map((m) => m.id)).toEqual([modelOf(tenantAId)]);

      const seenByB = await prisma.withTenantContext(tenantBId, (tx) =>
        tx.productModel.findMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } }),
      );
      expect(seenByB.map((m) => m.id)).toEqual([modelOf(tenantBId)]);
    });

    it("sin contexto de negocio no devuelve filas", async () => {
      const [row] = await prisma.$queryRaw<
        { n: bigint }[]
      >`SELECT count(*)::bigint AS n FROM product_models`;
      expect(Number(row?.n)).toBe(0);
    });

    it("el modelo de otro negocio es invisible, no solo inaccesible", async () => {
      const found = await prisma.withTenantContext(tenantAId, (tx) =>
        tx.productModel.findUnique({ where: { id: modelOf(tenantBId) } }),
      );
      expect(found).toBeNull();
    });

    it("con el contexto de A no se crea un modelo a nombre de B (WITH CHECK)", async () => {
      await expect(
        prisma.withTenantContext(tenantAId, (tx) =>
          tx.productModel.create({
            data: {
              tenantId: tenantBId,
              code: uniqueCode("INT"),
              name: "Intruso",
              axis1Name: "Talla",
            },
          }),
        ),
      ).rejects.toThrow(/row-level security/);
    });

    it("con el contexto de A no se archiva ni se borra el modelo de B", async () => {
      const { archived, deleted } = await prisma.withTenantContext(tenantAId, async (tx) => {
        const archived = await tx.productModel.updateMany({
          where: { id: modelOf(tenantBId) },
          data: { archivedAt: new Date() },
        });
        const deleted = await tx.productModel.deleteMany({ where: { id: modelOf(tenantBId) } });
        return { archived: archived.count, deleted: deleted.count };
      });
      expect({ archived, deleted }).toEqual({ archived: 0, deleted: 0 });

      const intact = await prisma.withTenantContext(tenantBId, (tx) =>
        tx.productModel.findUnique({ where: { id: modelOf(tenantBId) } }),
      );
      expect(intact).toMatchObject({ archivedAt: null });
    });
  });

  describe("el modelo", () => {
    it("el código no se repite en el mismo negocio y sí en otro", async () => {
      const code = uniqueCode("PAN");
      await createModel(tenantAId, { code });
      await expect(createModel(tenantAId, { code })).rejects.toMatchObject({ code: "P2002" });
      await expect(createModel(tenantBId, { code })).resolves.toMatchObject({ code });
    });

    it("un modelo de un solo eje se guarda sin el segundo y sin archivar", async () => {
      const model = await createModel(tenantAId, { axis2Name: null });
      expect(model).toMatchObject({ axis1Name: "Talla", axis2Name: null, archivedAt: null });
    });

    it("un código, un nombre o un eje en blanco rebotan en su CHECK", async () => {
      await expect(createModel(tenantAId, { code: "   " })).rejects.toThrow(
        /product_models_code_check/,
      );
      await expect(createModel(tenantAId, { name: "   " })).rejects.toThrow(
        /product_models_name_check/,
      );
      await expect(createModel(tenantAId, { axis1Name: "  " })).rejects.toThrow(
        /product_models_axes_check/,
      );
      await expect(createModel(tenantAId, { axis2Name: "  " })).rejects.toThrow(
        /product_models_axes_check/,
      );
    });
  });

  describe("las variantes", () => {
    it("dos variantes con la misma combinación en un modelo dan error, y en otro modelo no", async () => {
      const model = await createModel(tenantAId);
      const variant = { modelId: model.id, variantValue1: "26", variantValue2: "Negro" };
      await createProduct(tenantAId, variant);
      await expect(createProduct(tenantAId, variant)).rejects.toMatchObject({ code: "P2002" });

      // Otra combinación del mismo modelo, y la misma en otro modelo, sí caben.
      await expect(
        createProduct(tenantAId, { ...variant, variantValue2: "Blanco" }),
      ).resolves.toMatchObject({ modelId: model.id, variantValue2: "Blanco" });
      const other = await createModel(tenantAId);
      await expect(
        createProduct(tenantAId, { ...variant, modelId: other.id }),
      ).resolves.toMatchObject({ modelId: other.id, variantValue1: "26" });
    });

    it("con un solo eje, el mismo valor no se repite aunque el segundo sea nulo", async () => {
      const model = await createModel(tenantAId, { axis2Name: null });
      await createProduct(tenantAId, { modelId: model.id, variantValue1: "M" });
      await expect(
        createProduct(tenantAId, { modelId: model.id, variantValue1: "M" }),
      ).rejects.toMatchObject({ code: "P2002" });
      await expect(
        createProduct(tenantAId, { modelId: model.id, variantValue1: "G" }),
      ).resolves.toMatchObject({ variantValue1: "G", variantValue2: null });
    });

    it("un producto con valores y sin modelo rebota en el CHECK de forma", async () => {
      await expect(createProduct(tenantAId, { variantValue1: "26" })).rejects.toThrow(
        /products_variant_shape_check/,
      );
      await expect(createProduct(tenantAId, { variantValue2: "Negro" })).rejects.toThrow(
        /products_variant_shape_check/,
      );
    });

    it("con modelo, el primer valor es obligatorio y ningún valor es un espacio", async () => {
      const model = await createModel(tenantAId);
      await expect(createProduct(tenantAId, { modelId: model.id })).rejects.toThrow(
        /products_variant_shape_check/,
      );
      await expect(
        createProduct(tenantAId, { modelId: model.id, variantValue2: "Negro" }),
      ).rejects.toThrow(/products_variant_shape_check/);
      await expect(
        createProduct(tenantAId, { modelId: model.id, variantValue1: "  " }),
      ).rejects.toThrow(/products_variant_shape_check/);
      await expect(
        createProduct(tenantAId, { modelId: model.id, variantValue1: "26", variantValue2: " " }),
      ).rejects.toThrow(/products_variant_shape_check/);
    });

    it("un modelo con variantes no se borra (RESTRICT); uno sin variantes, sí", async () => {
      const used = await createModel(tenantAId);
      await createProduct(tenantAId, { modelId: used.id, variantValue1: "26" });
      await expect(
        prisma.withTenantContext(tenantAId, (tx) =>
          tx.productModel.delete({ where: { id: used.id } }),
        ),
      ).rejects.toMatchObject({ code: "P2003" });

      const unused = await createModel(tenantAId);
      await expect(
        prisma.withTenantContext(tenantAId, (tx) =>
          tx.productModel.delete({ where: { id: unused.id } }),
        ),
      ).resolves.toMatchObject({ id: unused.id });
    });

    it("un producto sin modelo se guarda y se lee igual que hoy", async () => {
      // Dos sin modelo en el mismo negocio: el único de la combinación es
      // parcial y no los toma por la misma variante.
      const first = await createProduct(tenantAId, { name: "Martillo", stockMin: "2" });
      const second = await createProduct(tenantAId, { name: "Desarmador" });

      const read = await prisma.withTenantContext(tenantAId, (tx) =>
        tx.product.findUnique({ where: { id: first.id } }),
      );
      expect(read).toMatchObject({
        sku: first.sku,
        name: "Martillo",
        baseUnit: "unit",
        isActive: true,
        modelId: null,
        variantValue1: null,
        variantValue2: null,
      });
      expect(read?.stockMin.toString()).toBe("2");
      expect(second).toMatchObject({ modelId: null, variantValue1: null, variantValue2: null });
    });
  });

  describe("el interruptor del negocio", () => {
    it("uses_variants nace en false y no admite nulo", async () => {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantAId },
        select: { usesVariants: true },
      });
      expect(tenant).toEqual({ usesVariants: false });

      const [column] = await prisma.$queryRaw<
        { is_nullable: string; column_default: string | null }[]
      >`SELECT is_nullable, column_default FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'tenants' AND column_name = 'uses_variants'`;
      expect(column).toEqual({ is_nullable: "NO", column_default: "false" });
    });
  });
});
