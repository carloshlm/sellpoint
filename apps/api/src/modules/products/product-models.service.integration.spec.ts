import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import { createProductModelSchema, type ProductModelDetail } from "@sellpoint/shared";
import type { Env } from "../../config/env.schema";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import type { AuthUser } from "../auth/types/auth-user";
import type { BarcodeContributionService } from "./barcode-contribution.service";
import { ProductModelsService } from "./product-models.service";
import { ProductsService } from "./products.service";

/**
 * Integration (Postgres real) — F10-VARIANT-03, 04 y 06: el modelo con sus
 * variantes, contra la base de verdad.
 *
 * Cada variante es un producto COMPLETO dado de alta por la MISMA función que
 * cualquier producto (invariante 5), así que lo que se revisa aquí son filas
 * de verdad: los productos, su presentación base con precio, su rastro en la
 * auditoría y su liga al modelo, que un índice único por combinación y un
 * CHECK de forma vigilan en la base.
 *
 * El 402 sin el módulo, el 403 sin permiso, la existencia por variante con
 * una entrada y una venta (F10-VARIANT-05) y los textos traducidos los prueba
 * el e2e `product-models.e2e-spec.ts`.
 */
describe("ProductModelsService (F10-VARIANT-03 a 06)", () => {
  let prisma: PrismaService;
  let products: ProductsService;
  let service: ProductModelsService;
  const aportes = jest.fn();
  const meta = { ip: "127.0.0.1", userAgent: "jest" };
  const PLAN_PLUS = { planCode: "plus", features: { lots: true } };

  /** Un negocio nuevo con su catálogo de productos, su dueña y dos sucursales. */
  async function negocioNuevo() {
    const tenantId = (
      await prisma.tenant.create({ data: { name: `Modelos ${randomUUID().slice(0, 8)}` } })
    ).id;
    return prisma.withTenantContext(tenantId, async (tx) => {
      await tx.catalog.create({
        data: { tenantId, name: "Productos", systemKey: "products", isSystem: true },
      });
      const usuario = await tx.user.create({
        data: {
          tenantId,
          email: `modelos-${randomUUID()}@example.com`,
          firstName: "Ana",
          lastName: "Dueña",
        },
      });
      const centro = await tx.warehouse.create({ data: { tenantId, code: "CEN", name: "Centro" } });
      const duena: AuthUser = {
        userId: usuario.id,
        tenantId,
        permissions: ["products:read", "products:manage"],
        locale: "es",
      };
      return { tenantId, duena, centro: centro.id };
    });
  }

  type Negocio = Awaited<ReturnType<typeof negocioNuevo>>;

  /** El cuerpo pasa por el MISMO esquema que en el API: normalizar es del contrato. */
  const alta = (negocio: Negocio, input: unknown) =>
    service.create(negocio.duena, createProductModelSchema.parse(input), meta);

  const tenis = (code = `T${randomUUID().slice(0, 6)}`) => ({
    code,
    name: "Tenis Runner",
    axes: [
      { name: "Talla", values: ["26", "27"] },
      { name: "Color", values: ["Negro", "Blanco"] },
    ],
    price: 899,
    cost: 450,
  });

  /** Las filas de productos del modelo, en el orden en que se crearon. */
  const filasDelModelo = (negocio: Negocio, modelId: string) =>
    prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.product.findMany({
        where: { modelId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: { presentations: true },
      }),
    );

  const auditoria = (negocio: Negocio, action: string) =>
    prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { tenantId: negocio.tenantId, action } }),
    );

  /** Existencia directa en la tabla de saldos: aquí no se prueba el libro, solo el candado. */
  const conExistencia = (negocio: Negocio, productId: string, quantity: number) =>
    prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.stockByWarehouse.create({
        data: { tenantId: negocio.tenantId, productId, warehouseId: negocio.centro, quantity },
      }),
    );

  const skuDe = (detalle: ProductModelDetail, values: string[]) =>
    detalle.variants.find((v) => v.values.join("|") === values.join("|"));

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();
    const audit = new AuditService();
    const entitlements = { resolve: jest.fn().mockResolvedValue(PLAN_PLUS) };
    products = new ProductsService(
      prisma,
      audit,
      // biome-ignore lint/suspicious/noExplicitAny: el plan se finge; el candado de lotes lo prueba su spec
      entitlements as any,
      { contribute: aportes } as unknown as BarcodeContributionService,
    );
    // biome-ignore lint/suspicious/noExplicitAny: el plan se finge; el candado de lotes lo prueba su spec
    service = new ProductModelsService(prisma, audit, products, entitlements as any);
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  beforeEach(() => aportes.mockClear());

  describe("crear un modelo con todas sus variantes (F10-VARIANT-03)", () => {
    it("3 tallas × 2 colores crean el modelo y 6 productos, cada uno con su SKU, su nombre, sus valores y su precio", async () => {
      const negocio = await negocioNuevo();

      const detalle = await alta(negocio, {
        ...tenis("tenrun"),
        axes: [
          { name: "Talla", values: ["26", "27", "28"] },
          { name: "Color", values: ["Negro", "Blanco"] },
        ],
      });

      expect(detalle.code).toBe("TENRUN");
      expect(detalle.axes).toEqual([
        { name: "Talla", values: ["26", "27", "28"] },
        { name: "Color", values: ["Negro", "Blanco"] },
      ]);
      expect(detalle.variants.map((v) => v.sku)).toEqual([
        "TENRUN-26-NEGRO",
        "TENRUN-26-BLANCO",
        "TENRUN-27-NEGRO",
        "TENRUN-27-BLANCO",
        "TENRUN-28-NEGRO",
        "TENRUN-28-BLANCO",
      ]);
      expect(detalle.variants[0]).toMatchObject({
        name: "Tenis Runner · 26 · Negro",
        values: ["26", "Negro"],
        price: "899",
        cost: "450",
        barcode: null,
        archived: false,
      });

      const filas = await filasDelModelo(negocio, detalle.id);
      expect(filas).toHaveLength(6);
      for (const fila of filas) {
        expect(fila.tenantId).toBe(negocio.tenantId);
        expect(fila.isActive).toBe(true);
        // La presentación base de CUALQUIER alta, vendible porque lleva precio.
        expect(fila.presentations).toHaveLength(1);
        expect(fila.presentations[0]).toMatchObject({ isDefaultSale: true, isSellable: true });
        expect(fila.presentations[0]?.price?.toString()).toBe("899");
      }
      // El orden de los valores sale de la fecha de alta de cada variante, un
      // milisegundo después de la anterior: no depende de cuánto tarde cada alta.
      const primera = filas[0]?.createdAt.getTime() ?? 0;
      expect(filas.map((f) => f.createdAt.getTime() - primera)).toEqual([0, 1, 2, 3, 4, 5]);
      expect(filas.map((f) => [f.variantValue1, f.variantValue2])).toEqual([
        ["26", "Negro"],
        ["26", "Blanco"],
        ["27", "Negro"],
        ["27", "Blanco"],
        ["28", "Negro"],
        ["28", "Blanco"],
      ]);

      // El rastro de siempre, uno por producto, y el del modelo.
      const altas = await auditoria(negocio, "products.create");
      expect(altas.map((a) => a.resourceId).sort()).toEqual(filas.map((f) => f.id).sort());
      expect(await auditoria(negocio, "product_models.create")).toHaveLength(1);
    });

    it("un solo eje funciona: cada talla es un producto sin segundo valor", async () => {
      const negocio = await negocioNuevo();

      const detalle = await alta(negocio, {
        code: "PLB",
        name: "Playera Básica",
        axes: [{ name: "Talla", values: ["S", "M", "L"] }],
      });

      expect(detalle.axes).toEqual([{ name: "Talla", values: ["S", "M", "L"] }]);
      expect(detalle.variants.map((v) => [v.sku, v.values, v.price])).toEqual([
        ["PLB-S", ["S"], null],
        ["PLB-M", ["M"], null],
        ["PLB-L", ["L"], null],
      ]);
      const filas = await filasDelModelo(negocio, detalle.id);
      expect(filas.map((f) => f.variantValue2)).toEqual([null, null, null]);
    });

    it("el tope de 200 variantes (10 tallas × 20 colores) cabe en una sola transacción", async () => {
      const negocio = await negocioNuevo();
      const valores = (prefijo: string, n: number) =>
        Array.from({ length: n }, (_, i) => `${prefijo}${i + 1}`);

      const detalle = await alta(negocio, {
        code: "TOPE",
        name: "Calcetín",
        axes: [
          { name: "Talla", values: valores("T", 10) },
          { name: "Color", values: valores("C", 20) },
        ],
        price: 49,
      });

      expect(detalle.variants).toHaveLength(200);
      expect(detalle.axes[1]?.values.slice(0, 3)).toEqual(["C1", "C2", "C3"]);
      expect(await filasDelModelo(negocio, detalle.id)).toHaveLength(200);
    }, 30_000);

    it("si una variante choca con un SKU que ya existe, responde 409 con ese SKU y no crea nada", async () => {
      const negocio = await negocioNuevo();
      await products.create(
        negocio.duena,
        {
          sku: "CHQ-27-BLANCO",
          name: "Suelto",
          baseUnit: "unit",
          stockMin: 0,
          isComposite: false,
          tracksLots: false,
          attributes: {},
        },
        meta,
      );

      await expect(alta(negocio, tenis("chq"))).rejects.toMatchObject({
        status: 409,
        response: {
          message: "products.model_variant_sku_taken",
          args: { skus: "CHQ-27-BLANCO" },
          skus: ["CHQ-27-BLANCO"],
        },
      });

      const [modelos, productosDelNegocio] = await prisma.withTenantContext(
        negocio.tenantId,
        (tx) => Promise.all([tx.productModel.count(), tx.product.count()]),
      );
      expect(modelos).toBe(0);
      expect(productosDelNegocio).toBe(1);
    });

    it("un código de modelo que ya existe en el negocio responde 409 y no crea nada", async () => {
      const negocio = await negocioNuevo();
      await alta(negocio, tenis("DUP"));

      await expect(
        alta(negocio, { ...tenis("dup"), axes: [{ name: "Talla", values: ["30"] }] }),
      ).rejects.toMatchObject({ status: 409, response: { message: "products.model_code_taken" } });

      const productosDelNegocio = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.product.count(),
      );
      expect(productosDelNegocio).toBe(4);
    });

    it("una variante solo se liga a un modelo de su mismo negocio", async () => {
      const negocio = await negocioNuevo();
      const otro = await negocioNuevo();
      const ajeno = await alta(negocio, tenis());

      await expect(
        prisma.withTenantContext(otro.tenantId, (tx) =>
          products.createInTransaction(
            tx,
            otro.duena,
            {
              sku: `INTRUSO-${randomUUID().slice(0, 6)}`,
              name: "Intruso",
              baseUnit: "unit",
              stockMin: 0,
              isComposite: false,
              tracksLots: false,
              attributes: {},
            },
            meta,
            { plan: null, variant: { modelId: ajeno.id, values: ["99"], createdAt: new Date() } },
          ),
        ),
      ).rejects.toMatchObject({ status: 404, response: { message: "products.model_not_found" } });

      const productosDelOtro = await prisma.withTenantContext(otro.tenantId, (tx) =>
        tx.product.count(),
      );
      expect(productosDelOtro).toBe(0);
    });

    it("crear un producto suelto sigue igual: sin modelo, con su presentación base, su rastro y su aporte", async () => {
      const negocio = await negocioNuevo();

      const creado = await products.create(
        negocio.duena,
        {
          sku: "AGUA-1L",
          name: "Agua 1 L",
          baseUnit: "unit",
          stockMin: 0,
          isComposite: false,
          tracksLots: false,
          attributes: {},
          price: 15,
          barcode: "7501055300013",
        },
        meta,
      );

      expect(creado).toMatchObject({
        sku: "AGUA-1L",
        name: "Agua 1 L",
        modelId: null,
        variantValue1: null,
        variantValue2: null,
        isActive: true,
      });
      const presentaciones = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.productPresentation.findMany({ where: { productId: creado.id } }),
      );
      expect(presentaciones).toHaveLength(1);
      expect(presentaciones[0]).toMatchObject({
        factor: expect.anything(),
        isDefaultSale: true,
        isSellable: true,
        barcode: "7501055300013",
      });
      expect(presentaciones[0]?.price?.toString()).toBe("15");
      expect(await auditoria(negocio, "products.create")).toHaveLength(1);
      // El aporte al catálogo compartido sale después del COMMIT, como siempre.
      expect(aportes).toHaveBeenCalledTimes(1);
    });
  });

  describe("agregar o quitar una talla o un color (F10-VARIANT-04)", () => {
    it("agregar la talla 28 a un modelo de tallas 26 y 27 en 2 colores crea 2 productos, con el precio del modelo", async () => {
      const negocio = await negocioNuevo();
      const modelo = await alta(negocio, tenis("ADD"));

      const detalle = await service.addValue(
        negocio.duena,
        modelo.id,
        { axis: 1, value: "28" },
        meta,
      );

      expect(detalle.axes[0]).toEqual({ name: "Talla", values: ["26", "27", "28"] });
      expect(detalle.variants).toHaveLength(6);
      const nuevas = detalle.variants.filter((v) => v.values[0] === "28");
      expect(nuevas.map((v) => [v.sku, v.name, v.price, v.cost])).toEqual([
        ["ADD-28-NEGRO", "Tenis Runner · 28 · Negro", "899", "450"],
        ["ADD-28-BLANCO", "Tenis Runner · 28 · Blanco", "899", "450"],
      ]);
      expect(await filasDelModelo(negocio, modelo.id)).toHaveLength(6);
      expect(await auditoria(negocio, "products.create")).toHaveLength(6);
    });

    it("quitar un color con existencia responde 409 con el SKU, y no archiva nada", async () => {
      const negocio = await negocioNuevo();
      const modelo = await alta(negocio, tenis("STK"));
      const negro27 = skuDe(modelo, ["27", "Negro"]);
      await conExistencia(negocio, negro27?.id ?? "", 3);

      await expect(
        service.removeValue(negocio.duena, modelo.id, { axis: 2, value: "Negro" }, meta),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          message: "products.model_value_in_stock",
          args: { skus: "STK-27-NEGRO" },
          variants: [{ sku: "STK-27-NEGRO", quantity: "3" }],
        },
      });

      const filas = await filasDelModelo(negocio, modelo.id);
      expect(filas.every((f) => f.isActive)).toBe(true);
    });

    it("quitar un color sin existencia archiva sus variantes y lo saca del eje", async () => {
      const negocio = await negocioNuevo();
      const modelo = await alta(negocio, tenis("ARC"));

      const detalle = await service.removeValue(
        negocio.duena,
        modelo.id,
        { axis: 2, value: "negro" },
        meta,
      );

      expect(detalle.axes[1]).toEqual({ name: "Color", values: ["Blanco"] });
      expect(detalle.variants.filter((v) => v.archived).map((v) => v.sku)).toEqual([
        "ARC-26-NEGRO",
        "ARC-27-NEGRO",
      ]);
      // El archivado de siempre: el producto desactivado, con su rastro.
      const filas = await filasDelModelo(negocio, modelo.id);
      expect(filas.filter((f) => !f.isActive).map((f) => f.sku)).toEqual([
        "ARC-26-NEGRO",
        "ARC-27-NEGRO",
      ]);
      expect(await auditoria(negocio, "products.update")).toHaveLength(2);
    });

    it("volver a agregar un color archivado lo reactiva en su lugar, sin duplicar", async () => {
      const negocio = await negocioNuevo();
      const modelo = await alta(negocio, tenis("BCK"));
      await service.removeValue(negocio.duena, modelo.id, { axis: 2, value: "Negro" }, meta);

      const detalle = await service.addValue(
        negocio.duena,
        modelo.id,
        { axis: 2, value: "NEGRO" },
        meta,
      );

      expect(detalle.axes[1]).toEqual({ name: "Color", values: ["Negro", "Blanco"] });
      expect(detalle.variants.every((v) => !v.archived)).toBe(true);
      expect(await filasDelModelo(negocio, modelo.id)).toHaveLength(4);
      expect(await auditoria(negocio, "products.create")).toHaveLength(4);
    });

    it("agregar un valor que ya está responde 409 y no crea nada", async () => {
      const negocio = await negocioNuevo();
      const modelo = await alta(negocio, tenis("REP"));

      await expect(
        service.addValue(negocio.duena, modelo.id, { axis: 2, value: "blanco" }, meta),
      ).rejects.toMatchObject({
        status: 409,
        response: { message: "products.model_value_exists", args: { value: "Blanco" } },
      });
      expect(await filasDelModelo(negocio, modelo.id)).toHaveLength(4);
    });

    it("un valor nuevo cuyo SKU ya usa otro producto responde 409 con ese SKU y no crea nada", async () => {
      const negocio = await negocioNuevo();
      const modelo = await alta(negocio, tenis("OCU"));
      await products.create(
        negocio.duena,
        {
          sku: "OCU-28-BLANCO",
          name: "Suelto",
          baseUnit: "unit",
          stockMin: 0,
          isComposite: false,
          tracksLots: false,
          attributes: {},
        },
        meta,
      );

      await expect(
        service.addValue(negocio.duena, modelo.id, { axis: 1, value: "28" }, meta),
      ).rejects.toMatchObject({
        status: 409,
        response: { message: "products.model_variant_sku_taken", skus: ["OCU-28-BLANCO"] },
      });
      expect(await filasDelModelo(negocio, modelo.id)).toHaveLength(4);
    });

    it("no se quita el único valor de un eje: el modelo se quedaría sin variantes", async () => {
      const negocio = await negocioNuevo();
      const modelo = await alta(negocio, {
        code: "UNO",
        name: "Gorra",
        axes: [{ name: "Talla", values: ["Única"] }],
      });

      await expect(
        service.removeValue(negocio.duena, modelo.id, { axis: 1, value: "Única" }, meta),
      ).rejects.toMatchObject({
        status: 409,
        response: { message: "products.model_last_value", args: { axis: "Talla" } },
      });
    });

    it("un eje que el modelo no tiene responde 400, y un valor que no está, 404", async () => {
      const negocio = await negocioNuevo();
      const modelo = await alta(negocio, {
        code: "EJE",
        name: "Playera",
        axes: [{ name: "Talla", values: ["S", "M"] }],
      });

      await expect(
        service.addValue(negocio.duena, modelo.id, { axis: 2, value: "Rojo" }, meta),
      ).rejects.toMatchObject({
        status: 400,
        response: { message: "products.model_axis_not_found" },
      });
      await expect(
        service.removeValue(negocio.duena, modelo.id, { axis: 1, value: "XL" }, meta),
      ).rejects.toMatchObject({
        status: 404,
        response: { message: "products.model_value_not_found" },
      });
    });

    it("el modelo de otro negocio no existe", async () => {
      const negocio = await negocioNuevo();
      const otro = await negocioNuevo();
      const modelo = await alta(negocio, tenis());

      await expect(
        service.addValue(otro.duena, modelo.id, { axis: 1, value: "30" }, meta),
      ).rejects.toMatchObject({ status: 404, response: { message: "products.model_not_found" } });
      await expect(service.findOne(otro.duena, modelo.id)).rejects.toMatchObject({ status: 404 });
    });
  });

  describe("precio y costo del modelo en bloque (F10-VARIANT-06)", () => {
    it("cambia el precio de todas las variantes por el camino del producto, con su rastro", async () => {
      const negocio = await negocioNuevo();
      const modelo = await alta(negocio, tenis("PRC"));

      const detalle = await service.updatePrices(negocio.duena, modelo.id, { price: 999 }, meta);

      expect(detalle.variants.map((v) => [v.price, v.cost])).toEqual([
        ["999", "450"],
        ["999", "450"],
        ["999", "450"],
        ["999", "450"],
      ]);
      const ediciones = await auditoria(negocio, "products.update");
      expect(ediciones.map((e) => e.resourceId).sort()).toEqual(
        modelo.variants.map((v) => v.id).sort(),
      );
    });

    it("cambia solo las variantes elegidas: las tallas grandes, más caras", async () => {
      const negocio = await negocioNuevo();
      const modelo = await alta(negocio, tenis("SEL"));
      const grandes = modelo.variants.filter((v) => v.values[0] === "27").map((v) => v.id);

      const detalle = await service.updatePrices(
        negocio.duena,
        modelo.id,
        { price: 1099, cost: 520.5, variantIds: grandes },
        meta,
      );

      expect(detalle.variants.map((v) => [v.sku, v.price, v.cost])).toEqual([
        ["SEL-26-NEGRO", "899", "450"],
        ["SEL-26-BLANCO", "899", "450"],
        ["SEL-27-NEGRO", "1099", "520.5"],
        ["SEL-27-BLANCO", "1099", "520.5"],
      ]);
      expect(await auditoria(negocio, "products.update")).toHaveLength(2);
    });

    it("una variante que no es del modelo responde 404 y no cambia ningún precio", async () => {
      const negocio = await negocioNuevo();
      const modelo = await alta(negocio, tenis("AJN"));
      const otroModelo = await alta(negocio, tenis("OTR"));

      await expect(
        service.updatePrices(
          negocio.duena,
          modelo.id,
          {
            price: 1,
            variantIds: [modelo.variants[0]?.id ?? "", otroModelo.variants[0]?.id ?? ""],
          },
          meta,
        ),
      ).rejects.toMatchObject({
        status: 404,
        response: { message: "products.model_variant_not_found" },
      });

      const detalle = await service.findOne(negocio.duena, modelo.id);
      expect(detalle.variants.every((v) => v.price === "899")).toBe(true);
    });
  });
});
