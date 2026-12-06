import { Body, Controller, Delete, Get, HttpCode, Patch, Post, Query, Req } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import {
  type AddProductModelValue,
  addProductModelValueSchema,
  type CreateProductModel,
  createProductModelSchema,
  type ListProductModelsQuery,
  listProductModelsQuerySchema,
  type ProductModelDetail,
  type ProductModelPage,
  type ProductModelStock,
  type ProductModelStockQuery,
  productModelStockQuerySchema,
  type RemoveProductModelValue,
  removeProductModelValueQuerySchema,
  type UpdateProductModelPrices,
  updateProductModelPricesSchema,
} from "@sellpoint/shared";
import type { Request } from "express";
import { idField } from "../../common/http/id-field";
import { UuidParam } from "../../common/http/uuid-param.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { CurrentUserScope } from "../../infrastructure/warehouse-scope/current-user-scope.decorator";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator";
import type { AuthUser } from "../auth/types/auth-user";
import { RequiresModule } from "../billing/decorators/requires-module.decorator";
import { ProductModelsService } from "./product-models.service";

/**
 * La sucursal de `?warehouseId=` con la regla y la clave de los ids
 * (`common.invalid_id`, F10-MANFIX-20): el esquema de shared no conoce la
 * clave del API, así que aquí se le pone, como en `lookup.dto.ts`.
 */
const stockQuerySchema = productModelStockQuerySchema.extend({
  warehouseId: idField().optional(),
});

function metaFrom(request: Request) {
  return { ip: request.ip, userAgent: request.headers["user-agent"] };
}

/**
 * F10-VARIANT-03 a 06 — los modelos con variantes («Tenis Runner» en tallas y
 * colores). Viven con los productos (S6): el modelo es parte del catálogo, y
 * la caja, el listado y la planilla, que son núcleo, lo van a usar.
 *
 * `@RequiresModule("variants")` a nivel de clase: sin el módulo responde 402
 * `billing.module_not_enabled` también al LEER, como las mesas. Leer pide el
 * MISMO permiso que leer productos (`products:read`); escribir, el de darlos
 * de alta y editarlos (`products:manage`).
 *
 * El interruptor «Usar modelos con tallas y colores» (`uses_variants`) NO
 * cierra estas rutas: con el molde de las mesas, lo usa el menú del web para
 * esconder la pantalla. Un 402 ahí abriría la vitrina de planes a un negocio
 * que ya tiene el módulo en su plan. Apagarlo no borra nada: las variantes se
 * siguen vendiendo como productos (invariante 4).
 */
@ApiTags("products")
@RequiresModule("variants")
@Controller("product-models")
export class ProductModelsController {
  constructor(private readonly models: ProductModelsService) {}

  @Get()
  @RequirePermissions("products:read")
  list(
    @Query(new ZodValidationPipe(listProductModelsQuerySchema, "products.invalid_list_query"))
    query: ListProductModelsQuery,
    @CurrentUser() user: AuthUser,
  ): Promise<ProductModelPage> {
    return this.models.list(user, query);
  }

  /** F10-VARIANT-03: el modelo y un producto por combinación, todo o nada. */
  @Post()
  @RequirePermissions("products:manage")
  create(
    @Body(new ZodValidationPipe(createProductModelSchema, "products.invalid_body"))
    dto: CreateProductModel,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ): Promise<ProductModelDetail> {
    return this.models.create(user, dto, metaFrom(request));
  }

  @Get(":id")
  @RequirePermissions("products:read")
  findOne(@UuidParam("id") id: string, @CurrentUser() user: AuthUser): Promise<ProductModelDetail> {
    return this.models.findOne(user, id);
  }

  /** F10-VARIANT-05: la existencia por variante, dentro del alcance del usuario. */
  @Get(":id/stock")
  @RequirePermissions("products:read")
  stock(
    @UuidParam("id") id: string,
    @Query(new ZodValidationPipe(stockQuerySchema, "products.invalid_body"))
    query: ProductModelStockQuery,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ): Promise<ProductModelStock> {
    return this.models.stock(user, scope, id, query.warehouseId);
  }

  /** F10-VARIANT-04: agrega un valor y crea (o reactiva) sus variantes. */
  @Post(":id/values")
  @HttpCode(200)
  @RequirePermissions("products:manage")
  addValue(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(addProductModelValueSchema, "products.invalid_body"))
    dto: AddProductModelValue,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ): Promise<ProductModelDetail> {
    return this.models.addValue(user, id, dto, metaFrom(request));
  }

  /**
   * F10-VARIANT-04: quita un valor y archiva sus variantes. El valor viaja en
   * la consulta (`?axis=2&value=Negro`): un `DELETE` no lleva cuerpo.
   */
  @Delete(":id/values")
  @RequirePermissions("products:manage")
  removeValue(
    @UuidParam("id") id: string,
    @Query(new ZodValidationPipe(removeProductModelValueQuerySchema, "products.invalid_body"))
    query: RemoveProductModelValue,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ): Promise<ProductModelDetail> {
    return this.models.removeValue(user, id, query, metaFrom(request));
  }

  /** F10-VARIANT-06: el mismo precio o costo para todas las variantes o las elegidas. */
  @Patch(":id/prices")
  @RequirePermissions("products:manage")
  updatePrices(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(updateProductModelPricesSchema, "products.invalid_body"))
    dto: UpdateProductModelPrices,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ): Promise<ProductModelDetail> {
    return this.models.updatePrices(user, id, dto, metaFrom(request));
  }
}
