import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  type AddProductModelValue,
  type CreateProductModel,
  type ListProductModelsQuery,
  type ProductModelDetail,
  type ProductModelPage,
  type ProductModelStock,
  productModelSchema,
  type RemoveProductModelValue,
  type UpdateProductModelPrices,
  variantIdentity,
  variantMatrix,
  variantValueKey,
} from "@sellpoint/shared";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { restriccionViolada } from "../../common/prisma/unique-violation";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";
import { EntitlementsService } from "../billing/entitlements.service";
import { assertWarehouseInScope } from "../inventory/warehouse-scope.helpers";
import { codeOwnersIn, firstCodeClash, lockCatalogCodes, takenInSameColumn } from "./catalog-codes";
import type { CreateProductDto } from "./dto/upsert-product.dto";
import { type LotsPlan, ProductsService } from "./products.service";

type Tx = Prisma.TransactionClient;

/** Una variante como la lee el modelo: el producto y su presentación predeterminada. */
const VARIANT_SELECT = {
  id: true,
  sku: true,
  name: true,
  isActive: true,
  createdAt: true,
  variantValue1: true,
  variantValue2: true,
  presentations: {
    where: { isDefaultSale: true },
    select: { price: true, cost: true, barcode: true },
    take: 1,
  },
} satisfies Prisma.ProductSelect;

type VariantRow = Prisma.ProductGetPayload<{ select: typeof VARIANT_SELECT }>;

/** Lo que comparten las variantes de un modelo al darse de alta. */
type SharedFields = Omit<CreateProductDto, "sku" | "name" | "barcode">;

/** Un modelo leído con sus variantes y sus ejes. */
interface LoadedModel {
  model: {
    id: string;
    code: string;
    name: string;
    axis1Name: string;
    axis2Name: string | null;
    archivedAt: Date | null;
  };
  /** Todas sus variantes, también las archivadas, en el orden en que nacieron. */
  rows: VariantRow[];
  axisNames: string[];
  /** Los valores de cada eje en el orden en que aparecieron, también los archivados. */
  allValues: string[][];
  /** Los valores de cada eje que tiene alguna variante sin archivar. */
  activeValues: string[][];
}

/** El mensaje que trae una excepción HTTP, si es una clave. */
function messageOf(error: HttpException): unknown {
  const response = error.getResponse();
  return typeof response === "object" && response !== null
    ? (response as { message?: unknown }).message
    : response;
}

/** ¿Es un 409 de código ocupado (`products.sku_taken`, `products.code_taken_*`)? */
function isCodeTaken(error: unknown): boolean {
  if (!(error instanceof ConflictException)) return false;
  const message = messageOf(error);
  return (
    typeof message === "string" &&
    (message === "products.sku_taken" || message.startsWith("products.code_taken"))
  );
}

/** El 409 que dice QUÉ SKU de las variantes ya usa otro producto. */
function skusTaken(skus: string[]): ConflictException {
  return new ConflictException({
    message: "products.model_variant_sku_taken",
    args: { skus: skus.join(", ") },
    skus,
  });
}

/**
 * F10-VARIANT-03 a 06 — el modelo con sus variantes («Tenis Runner» en tallas
 * y colores).
 *
 * ── Cada variante es un producto completo ───────────────────────────────
 *
 * El modelo solo las agrupa (F10-VARIANT-00). Por eso aquí no hay un segundo
 * camino para dar de alta, archivar o cambiar el precio de un producto: todo
 * pasa por `ProductsService.createInTransaction` y `updateInTransaction`, las
 * MISMAS funciones del producto suelto, con sus validaciones y su rastro
 * (invariante 5). El libro de movimientos, la caja y los reportes siguen
 * trabajando por producto sin enterarse del modelo (invariante 1).
 *
 * ── Todo o nada ─────────────────────────────────────────────────────────
 *
 * Un modelo de 3 tallas × 2 colores son 6 productos, y nacen o no nacen
 * juntos: una sola transacción. Lo previsible —un SKU que ya usa otro
 * producto— se revisa ANTES de escribir, todo junto, para que el 409 diga
 * CUÁLES chocan y no solo el primero.
 *
 * ── El orden de los valores ─────────────────────────────────────────────
 *
 * Los valores de un eje no se guardan aparte: son los de sus variantes. Su
 * orden («S, M, L», nunca alfabético) es el de la fecha de alta de la primera
 * variante que lo lleva, y por eso cada variante nace con su propia fecha,
 * un milisegundo después de la anterior (`ProductVariantLink.createdAt`). La
 * que pone Prisma es al milisegundo: dos altas en el mismo milisegundo
 * empatarían y el orden dependería de cuánto tardó cada una.
 *
 * ── Archivar es desactivar ──────────────────────────────────────────────
 *
 * Quitar una talla archiva sus variantes con el mecanismo que ya tienen los
 * productos: desactivarlas, que exige no tener existencia. Volver a agregarla
 * las reactiva en su lugar, sin duplicar.
 */
@Injectable()
export class ProductModelsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly products: ProductsService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /** `GET /product-models`: por nombre o código, sin archivados salvo que se pidan. */
  async list(user: AuthUser, query: ListProductModelsQuery): Promise<ProductModelPage> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const needle = query.query?.trim();
      const where: Prisma.ProductModelWhereInput = {
        tenantId: user.tenantId,
        ...(query.includeArchived === true ? {} : { archivedAt: null }),
        ...(needle
          ? {
              OR: [
                { name: { contains: needle, mode: "insensitive" } },
                { code: { contains: needle, mode: "insensitive" } },
              ],
            }
          : {}),
      };

      const [total, models] = await Promise.all([
        tx.productModel.count({ where }),
        tx.productModel.findMany({
          where,
          orderBy: [{ name: "asc" }, { id: "asc" }],
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          include: { _count: { select: { variants: { where: { isActive: true } } } } },
        }),
      ]);

      return {
        total,
        page: query.page,
        pageSize: query.pageSize,
        items: models.map((model) => ({
          id: model.id,
          code: model.code,
          name: model.name,
          axisNames: axisNamesOf(model),
          variantCount: model._count.variants,
          archived: model.archivedAt !== null,
        })),
      };
    });
  }

  /** `GET /product-models/:id`: el modelo con todas sus variantes. */
  async findOne(user: AuthUser, id: string): Promise<ProductModelDetail> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) =>
      toDetail(await this.load(tx, user.tenantId, id)),
    );
  }

  /**
   * `POST /product-models` — F10-VARIANT-03. El modelo y un producto por
   * combinación, en una sola transacción.
   */
  async create(
    user: AuthUser,
    input: CreateProductModel,
    meta: RequestMeta,
  ): Promise<ProductModelDetail> {
    const plan = await this.products.planForCreate(user, input);
    const matrix = variantMatrix(input);
    const shared: SharedFields = {
      baseUnit: input.baseUnit,
      location: input.location,
      stockMin: input.stockMin,
      isComposite: false,
      tracksLots: input.tracksLots,
      attributes: input.attributes,
      price: input.price,
      cost: input.cost,
      taxGroupId: input.taxGroupId,
    };

    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      // El candado de los códigos del negocio: con él, revisar los SKU y
      // después escribirlos no deja ventana a otra alta.
      await lockCatalogCodes(tx, user.tenantId);
      const repetido = await tx.productModel.count({
        where: { tenantId: user.tenantId, code: input.code },
      });
      if (repetido > 0) {
        throw new ConflictException({ message: "products.model_code_taken" });
      }
      await assertSkusFree(
        tx,
        user.tenantId,
        matrix.map((variant) => variant.sku),
      );

      const model = await tx.productModel
        .create({
          data: {
            tenantId: user.tenantId,
            code: input.code,
            name: input.name,
            axis1Name: input.axes[0]?.name ?? "",
            axis2Name: input.axes[1]?.name ?? null,
          },
        })
        .catch((error: unknown) => {
          throw restriccionViolada(error) === null
            ? error
            : new ConflictException({ message: "products.model_code_taken" });
        });

      const start = Date.now();
      for (const [index, variant] of matrix.entries()) {
        await this.createVariant(tx, user, meta, plan, {
          shared,
          modelId: model.id,
          values: variant.values,
          identity: variant,
          createdAt: new Date(start + index),
        });
      }

      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "product_models.create",
        resourceType: "product_model",
        resourceId: model.id,
        after: { code: model.code, name: model.name, axes: input.axes, variants: matrix.length },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });

      return toDetail(await this.load(tx, user.tenantId, model.id));
    });
  }

  /**
   * `POST /product-models/:id/values` — F10-VARIANT-04. Agrega un valor a un
   * eje: crea las variantes que faltan con lo que comparten las demás, y
   * reactiva las que estaban archivadas con ese valor.
   */
  async addValue(
    user: AuthUser,
    id: string,
    input: AddProductModelValue,
    meta: RequestMeta,
  ): Promise<ProductModelDetail> {
    // Las variantes nuevas heredan el lote de las demás, y darlas de alta con
    // lote es de Plus: el plan se lee ANTES de abrir la transacción.
    const plan = await this.entitlements.resolve(user.tenantId);

    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      await lockCatalogCodes(tx, user.tenantId);
      await lockModel(tx, id);
      const loaded = await this.load(tx, user.tenantId, id);
      const axis = axisIndex(loaded, input.axis);
      const key = variantValueKey(input.value);

      const vigente = loaded.activeValues[axis]?.find((v) => variantValueKey(v) === key);
      if (vigente !== undefined) {
        throw new ConflictException({
          message: "products.model_value_exists",
          args: { value: vigente },
        });
      }
      // Un valor archivado vuelve con la escritura que ya tenía: sus variantes
      // se reactivan en lugar de duplicarse.
      const value = loaded.allValues[axis]?.find((v) => variantValueKey(v) === key) ?? input.value;

      // Las reglas del modelo, con el valor nuevo: el tope de variantes y que
      // cada SKU quepa y no se repita. Mismo 400 que el alta.
      const axes = loaded.axisNames.map((name, index) => ({
        name,
        values: [...(loaded.activeValues[index] ?? []), ...(index === axis ? [value] : [])],
      }));
      new ZodValidationPipe(productModelSchema, "products.invalid_body").transform({
        code: loaded.model.code,
        name: loaded.model.name,
        axes,
      });

      const combos = combosWith(loaded, axis, value);
      const reactivar = combos
        .map((values) => findVariant(loaded, values))
        .filter((row): row is VariantRow => row !== undefined && !row.isActive);
      const crear = combos.filter((values) => findVariant(loaded, values) === undefined);
      const identidades = crear.map((values) => variantIdentity(loaded.model, values));
      await assertSkusFree(
        tx,
        user.tenantId,
        identidades.map((identity) => identity.sku),
      );

      if (crear.length > 0) {
        const shared = await this.sharedFieldsOf(tx, loaded);
        const ultima = Math.max(0, ...loaded.rows.map((row) => row.createdAt.getTime()));
        const start = Math.max(Date.now(), ultima + 1);
        for (const [index, values] of crear.entries()) {
          await this.createVariant(tx, user, meta, plan, {
            shared,
            modelId: loaded.model.id,
            values,
            identity: identidades[index] ?? variantIdentity(loaded.model, values),
            createdAt: new Date(start + index),
          });
        }
      }
      for (const row of reactivar) {
        await this.products.updateInTransaction(tx, user, row.id, { isActive: true }, meta, null);
      }

      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "product_models.add_value",
        resourceType: "product_model",
        resourceId: loaded.model.id,
        after: {
          axis: loaded.axisNames[axis] ?? "",
          value,
          created: crear.length,
          reactivated: reactivar.length,
        },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });

      return toDetail(await this.load(tx, user.tenantId, id));
    });
  }

  /**
   * `DELETE /product-models/:id/values` — F10-VARIANT-04. Quita un valor de
   * un eje y archiva sus variantes. Si alguna tiene existencia, no archiva
   * ninguna: 409 con sus SKU, para saber qué sacar primero.
   */
  async removeValue(
    user: AuthUser,
    id: string,
    input: RemoveProductModelValue,
    meta: RequestMeta,
  ): Promise<ProductModelDetail> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      await lockModel(tx, id);
      const loaded = await this.load(tx, user.tenantId, id);
      const axis = axisIndex(loaded, input.axis);
      const key = variantValueKey(input.value);
      const vigentes = loaded.activeValues[axis] ?? [];

      const value = vigentes.find((v) => variantValueKey(v) === key);
      if (value === undefined) {
        throw new NotFoundException({
          message: "products.model_value_not_found",
          args: { value: input.value },
        });
      }
      // Sin ningún valor en un eje, el modelo se quedaría sin variantes que
      // vender y sin con qué combinar un valor nuevo.
      if (vigentes.length === 1) {
        throw new ConflictException({
          message: "products.model_last_value",
          args: { axis: loaded.axisNames[axis] ?? "" },
        });
      }

      const archivar = loaded.rows.filter(
        (row) => row.isActive && variantValueKey(valuesOf(loaded, row)[axis] ?? "") === key,
      );
      await assertWithoutStock(tx, user.tenantId, archivar);
      for (const row of archivar) {
        await this.products.updateInTransaction(tx, user, row.id, { isActive: false }, meta, null);
      }

      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "product_models.remove_value",
        resourceType: "product_model",
        resourceId: loaded.model.id,
        after: { axis: loaded.axisNames[axis] ?? "", value, archived: archivar.length },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });

      return toDetail(await this.load(tx, user.tenantId, id));
    });
  }

  /**
   * `GET /product-models/:id/stock` — F10-VARIANT-05. La existencia de cada
   * variante sin archivar, tomada de la que ya lleva cada producto. Solo lee.
   * Sin sucursal suma las del alcance del usuario; una sucursal fuera de su
   * alcance es 403, como en el reporte de existencias.
   */
  async stock(
    user: AuthUser,
    scope: UserScope,
    id: string,
    warehouseId: string | undefined,
  ): Promise<ProductModelStock> {
    if (warehouseId !== undefined) {
      assertWarehouseInScope(scope, warehouseId);
    }

    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const loaded = await this.load(tx, user.tenantId, id);
      const vigentes = inMatrixOrder(loaded).filter((row) => row.isActive);
      const sumas = await tx.stockByWarehouse.groupBy({
        by: ["productId"],
        where: {
          tenantId: user.tenantId,
          productId: { in: vigentes.map((row) => row.id) },
          ...(warehouseId !== undefined
            ? { warehouseId }
            : scope.warehouseIds === "all"
              ? {}
              : // Lista vacía → `in: []`, que no suma nada: un alcance vacío no ve ninguna.
                { warehouseId: { in: scope.warehouseIds } }),
        },
        _sum: { quantity: true },
      });
      const porProducto = new Map(sumas.map((s) => [s.productId, s._sum.quantity]));

      return {
        id: loaded.model.id,
        code: loaded.model.code,
        name: loaded.model.name,
        warehouseId: warehouseId ?? null,
        axes: axesOf(loaded),
        variants: vigentes.map((row) => ({
          id: row.id,
          sku: row.sku,
          values: valuesOf(loaded, row),
          quantity: porProducto.get(row.id)?.toString() ?? "0",
        })),
      };
    });
  }

  /**
   * `PATCH /product-models/:id/prices` — F10-VARIANT-06. El mismo precio o
   * costo para todas las variantes (también las archivadas, para que una
   * talla que vuelve no regrese con el precio viejo) o solo para las
   * elegidas. Cada una cambia por el camino de un producto suelto.
   */
  async updatePrices(
    user: AuthUser,
    id: string,
    input: UpdateProductModelPrices,
    meta: RequestMeta,
  ): Promise<ProductModelDetail> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      await lockModel(tx, id);
      const loaded = await this.load(tx, user.tenantId, id);
      const elegidas =
        input.variantIds === undefined
          ? loaded.rows
          : [...new Set(input.variantIds)].map((variantId) => {
              const row = loaded.rows.find((r) => r.id === variantId);
              if (row === undefined) {
                throw new NotFoundException({ message: "products.model_variant_not_found" });
              }
              return row;
            });

      const cambios = {
        ...(input.price !== undefined ? { price: input.price } : {}),
        ...(input.cost !== undefined ? { cost: input.cost } : {}),
      };
      for (const row of elegidas) {
        await this.products.updateInTransaction(tx, user, row.id, cambios, meta, null);
      }

      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "product_models.update_prices",
        resourceType: "product_model",
        resourceId: loaded.model.id,
        after: { ...cambios, variants: elegidas.length },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });

      return toDetail(await this.load(tx, user.tenantId, id));
    });
  }

  /**
   * F10-VARIANT-07 — la planilla de productos. Dentro de la transacción de la
   * importación, que ya tomó el candado de los códigos y revisó cada renglón
   * (sus ejes, su combinación y su SKU): busca el modelo por su código, lo
   * crea con esos ejes si todavía no existe y le agrega una variante por
   * renglón, cada una por la MISMA alta que `create` y `addValue`. Cada
   * renglón trae lo suyo (precio, costo, código de barras…), porque cada
   * variante es un producto completo.
   *
   * Las variantes nuevas nacen después de las que el modelo ya tenía, así que
   * sus valores nuevos quedan al final de cada eje. Lo que cambió entre la
   * revisión y esta escritura (otro modelo con ese código y otros ejes, o una
   * combinación que ya se dio de alta) rebota la importación entera con un
   * 409, como los choques de códigos.
   */
  async addVariantsInTransaction(
    tx: Tx,
    user: AuthUser,
    meta: RequestMeta,
    plan: LotsPlan | null,
    input: {
      model: { code: string; name: string; axisNames: string[] };
      variants: { values: string[]; product: CreateProductDto }[];
    },
  ): Promise<{ modelId: string; created: boolean }> {
    const { code } = input.model;
    const existente = await tx.productModel.findFirst({
      where: { tenantId: user.tenantId, code },
      select: { id: true },
    });

    let modelId: string;
    let start = Date.now();
    if (existente === null) {
      const model = await tx.productModel
        .create({
          data: {
            tenantId: user.tenantId,
            code,
            name: input.model.name,
            axis1Name: input.model.axisNames[0] ?? "",
            axis2Name: input.model.axisNames[1] ?? null,
          },
        })
        .catch((error: unknown) => {
          throw restriccionViolada(error) === null
            ? error
            : new ConflictException({ message: "products.model_code_taken" });
        });
      modelId = model.id;
    } else {
      modelId = existente.id;
      await lockModel(tx, modelId);
      const loaded = await this.load(tx, user.tenantId, modelId);
      const mismos =
        loaded.axisNames.length === input.model.axisNames.length &&
        loaded.axisNames.every(
          (name, axis) => axisNameKey(name) === axisNameKey(input.model.axisNames[axis]),
        );
      if (!mismos) {
        throw new ConflictException({
          message: "products.import_model_axis_mismatch",
          args: { model: code, axes: loaded.axisNames.join(", ") },
        });
      }
      if (input.variants.some((variant) => findVariant(loaded, variant.values) !== undefined)) {
        throw new ConflictException({
          message: "products.import_model_combination_repeated",
          args: { model: code },
        });
      }
      const ultima = Math.max(0, ...loaded.rows.map((row) => row.createdAt.getTime()));
      start = Math.max(start, ultima + 1);
    }

    for (const [index, variant] of input.variants.entries()) {
      const { sku, name, barcode, ...shared } = variant.product;
      await this.createVariant(tx, user, meta, plan, {
        shared,
        modelId,
        values: variant.values,
        identity: { sku, name },
        barcode,
        createdAt: new Date(start + index),
      });
    }

    await this.auditService.record(tx, {
      tenantId: user.tenantId,
      userId: user.userId,
      action: "product_models.import",
      resourceType: "product_model",
      resourceId: modelId,
      after: { code, created: existente === null, variants: input.variants.length },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });

    return { modelId, created: existente === null };
  }

  /** El modelo del negocio con sus variantes, o 404: el de otro negocio no existe. */
  private async load(tx: Tx, tenantId: string, id: string): Promise<LoadedModel> {
    const model = await tx.productModel.findFirst({ where: { id, tenantId } });
    if (model === null) {
      throw new NotFoundException({ message: "products.model_not_found" });
    }
    const rows = await tx.product.findMany({
      where: { tenantId, modelId: id },
      select: VARIANT_SELECT,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const axisNames = axisNamesOf(model);
    const parcial = { model, rows, axisNames };
    const allValues = axisNames.map((_, axis) => valuesInOrder(parcial, rows, axis));
    const activeValues = axisNames.map((_, axis) =>
      valuesInOrder(
        parcial,
        rows.filter((row) => row.isActive),
        axis,
      ),
    );
    return { ...parcial, allValues, activeValues };
  }

  /**
   * Lo que comparten las variantes, tomado de la primera vigente: la unidad,
   * el mínimo, el lote, el impuesto, los campos propios, el precio y el costo.
   */
  private async sharedFieldsOf(tx: Tx, loaded: LoadedModel): Promise<SharedFields> {
    const molde = loaded.rows.find((row) => row.isActive) ?? loaded.rows[0];
    const producto = await tx.product.findFirstOrThrow({
      where: { id: molde?.id ?? "" },
      include: { presentations: { where: { isDefaultSale: true }, take: 1 } },
    });
    const base = producto.presentations[0];
    return {
      baseUnit: producto.baseUnit,
      location: producto.location,
      stockMin: Number(producto.stockMin.toString()),
      isComposite: false,
      tracksLots: producto.tracksLots,
      attributes: producto.attributes as Record<string, unknown>,
      price: base?.price == null ? undefined : Number(base.price.toString()),
      cost: base?.cost == null ? undefined : Number(base.cost.toString()),
      taxGroupId: producto.taxGroupId,
    };
  }

  /**
   * Una variante por la MISMA función que da de alta cualquier producto. Un
   * choque de código que se escapó de la revisión previa cae en SU SKU.
   */
  private async createVariant(
    tx: Tx,
    user: AuthUser,
    meta: RequestMeta,
    plan: LotsPlan | null,
    variant: {
      shared: SharedFields;
      modelId: string;
      values: string[];
      identity: { name: string; sku: string };
      /** El código de barras de ESTA variante. Solo lo trae la planilla (F10-VARIANT-07). */
      barcode?: string;
      createdAt: Date;
    },
  ): Promise<void> {
    try {
      await this.products.createInTransaction(
        tx,
        user,
        {
          ...variant.shared,
          sku: variant.identity.sku,
          name: variant.identity.name,
          ...(variant.barcode !== undefined ? { barcode: variant.barcode } : {}),
        },
        meta,
        {
          plan,
          variant: {
            modelId: variant.modelId,
            values: variant.values,
            createdAt: variant.createdAt,
          },
        },
      );
    } catch (error) {
      throw isCodeTaken(error) ? skusTaken([variant.identity.sku]) : error;
    }
  }
}

/**
 * Los SKU que ya usa otro producto, o que ya son un código de barras o el
 * código de una presentación del negocio (`catalog-codes.ts`), todos juntos.
 */
async function assertSkusFree(tx: Tx, tenantId: string, skus: string[]): Promise<void> {
  if (skus.length === 0) return;
  const duenos = await codeOwnersIn(tx, tenantId, skus);
  const nuevo = { como: "sku" as const, productId: null, presentationId: null };
  const ocupados = skus.filter(
    (sku) => takenInSameColumn(duenos, sku, nuevo) || firstCodeClash(duenos, sku, nuevo) !== null,
  );
  if (ocupados.length > 0) {
    throw skusTaken(ocupados);
  }
}

/**
 * Archivar es desactivar, y un producto con existencia no se desactiva: el
 * saldo se volvería invisible. Se revisan TODAS las variantes antes de tocar
 * ninguna, para nombrarlas juntas.
 */
async function assertWithoutStock(tx: Tx, tenantId: string, rows: VariantRow[]): Promise<void> {
  const saldos = await tx.stockByWarehouse.findMany({
    where: { tenantId, productId: { in: rows.map((row) => row.id) }, NOT: { quantity: 0 } },
    select: { productId: true, quantity: true },
  });
  if (saldos.length === 0) return;

  const conExistencia = rows.flatMap((row) => {
    const propios = saldos.filter((saldo) => saldo.productId === row.id);
    if (propios.length === 0) return [];
    const total = propios.reduce((suma, saldo) => suma.add(saldo.quantity), new Prisma.Decimal(0));
    return [{ id: row.id, sku: row.sku, quantity: total.toString() }];
  });
  throw new ConflictException({
    message: "products.model_value_in_stock",
    args: { skus: conExistencia.map((v) => v.sku).join(", ") },
    variants: conExistencia,
  });
}

/**
 * Serializa las ediciones de UN modelo: dos personas que agregan o quitan
 * valores a la vez verían el mismo modelo y una pisaría a la otra. Con la
 * RLS, el modelo de otro negocio no se encuentra y no se bloquea nada.
 */
async function lockModel(tx: Tx, id: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM product_models WHERE id = ${id}::uuid FOR UPDATE`;
}

/**
 * La clave con que se comparan los nombres de dos ejes: «Talla» y « talla »
 * son el mismo, como en `productModelSchema`. La usa la planilla para saber
 * si un renglón trae los ejes de su modelo.
 */
export function axisNameKey(name: string | undefined): string {
  return (name ?? "").trim().toLocaleLowerCase();
}

function axisNamesOf(model: { axis1Name: string; axis2Name: string | null }): string[] {
  return model.axis2Name === null ? [model.axis1Name] : [model.axis1Name, model.axis2Name];
}

/** El índice del eje pedido (1 o 2), o 400 si el modelo no lo tiene. */
function axisIndex(loaded: LoadedModel, axis: number): number {
  if (axis < 1 || axis > loaded.axisNames.length) {
    throw new BadRequestException({ message: "products.model_axis_not_found" });
  }
  return axis - 1;
}

/** Los valores de una variante, uno por eje del modelo. */
function valuesOf(loaded: Pick<LoadedModel, "axisNames">, row: VariantRow): string[] {
  return [row.variantValue1, row.variantValue2]
    .slice(0, loaded.axisNames.length)
    .map((value) => value ?? "");
}

/** Los valores distintos de un eje, en el orden en que aparecen en `rows`. */
function valuesInOrder(
  loaded: Pick<LoadedModel, "axisNames">,
  rows: VariantRow[],
  axis: number,
): string[] {
  const vistos = new Map<string, string>();
  for (const row of rows) {
    const value = valuesOf(loaded, row)[axis] ?? "";
    const key = variantValueKey(value);
    if (!vistos.has(key)) vistos.set(key, value);
  }
  return [...vistos.values()];
}

/** La variante con esos valores, archivada o no. */
function findVariant(loaded: LoadedModel, values: string[]): VariantRow | undefined {
  const keys = values.map(variantValueKey);
  return loaded.rows.find((row) =>
    valuesOf(loaded, row).every((value, axis) => variantValueKey(value) === keys[axis]),
  );
}

/** Las combinaciones que lleva un valor nuevo de un eje con los valores vigentes del otro. */
function combosWith(loaded: LoadedModel, axis: number, value: string): string[][] {
  if (loaded.axisNames.length === 1) return [[value]];
  const otro = loaded.activeValues[axis === 0 ? 1 : 0] ?? [];
  return otro.map((other) => (axis === 0 ? [value, other] : [other, value]));
}

/** Las variantes en el orden de la tabla: el primer eje por fuera, el segundo por dentro. */
function inMatrixOrder(loaded: LoadedModel): VariantRow[] {
  const posicion = (row: VariantRow) =>
    valuesOf(loaded, row).map((value, axis) =>
      (loaded.allValues[axis] ?? []).findIndex(
        (v) => variantValueKey(v) === variantValueKey(value),
      ),
    );
  return [...loaded.rows].sort((a, b) => {
    const [pa, pb] = [posicion(a), posicion(b)];
    for (let i = 0; i < pa.length; i += 1) {
      const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
      if (diff !== 0) return diff;
    }
    return 0;
  });
}

function axesOf(loaded: LoadedModel) {
  return loaded.axisNames.map((name, axis) => ({
    name,
    values: loaded.activeValues[axis] ?? [],
  }));
}

function toDetail(loaded: LoadedModel): ProductModelDetail {
  return {
    id: loaded.model.id,
    code: loaded.model.code,
    name: loaded.model.name,
    archived: loaded.model.archivedAt !== null,
    axes: axesOf(loaded),
    variants: inMatrixOrder(loaded).map((row) => {
      const base = row.presentations[0];
      return {
        id: row.id,
        sku: row.sku,
        name: row.name,
        values: valuesOf(loaded, row),
        price: base?.price?.toString() ?? null,
        cost: base?.cost?.toString() ?? null,
        barcode: base?.barcode ?? null,
        archived: !row.isActive,
      };
    }),
  };
}
