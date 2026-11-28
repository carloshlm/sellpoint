import { Body, Controller, Get, Post, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { RestaurantOrderDetail, RestaurantOrderList } from "@sellpoint/shared";
import { UuidParam } from "../../common/http/uuid-param.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { CurrentUserScope } from "../../infrastructure/warehouse-scope/current-user-scope.decorator";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator";
import type { AuthUser } from "../auth/types/auth-user";
import { RequiresModule } from "../billing/decorators/requires-module.decorator";
import {
  type ListOrdersQuery,
  listOrdersQuerySchema,
  type OpenOrderDto,
  type OrderRoundDto,
  openOrderSchema,
  orderRoundSchema,
} from "./dto/orders.dto";
import { OrderLinesService } from "./order-lines.service";
import { OrdersService } from "./orders.service";

/**
 * F9-RESTO-09 a 13 — la cuenta abierta de una mesa.
 *
 * `@RequiresModule("restaurant")` a nivel de clase: sin el módulo responde
 * 402 también al leer (ley 5, invariante 8). Leer la cuenta es
 * `restaurant:read`; abrirla, pedir, corregir, cambiar de mesa y cancelar es
 * `restaurant:attend`, que el Cajero tiene (quien cobra es quien atiende,
 * decisión 2 de Carlos). El interruptor apagado lo cuida el servicio al
 * ABRIR (409 `restaurant.not_enabled`).
 */
@ApiTags("restaurant")
@RequiresModule("restaurant")
@Controller("restaurant/orders")
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly lines: OrderLinesService,
  ) {}

  @Get()
  @RequirePermissions("restaurant:read")
  list(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(listOrdersQuerySchema, "restaurant.invalid_query"))
    query: ListOrdersQuery,
  ): Promise<RestaurantOrderList> {
    return this.orders.list(user, scope, query);
  }

  @Post()
  @RequirePermissions("restaurant:attend")
  open(
    @Body(new ZodValidationPipe(openOrderSchema, "restaurant.invalid_body")) dto: OpenOrderDto,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ): Promise<RestaurantOrderDetail> {
    return this.orders.open(user, scope, dto);
  }

  @Get(":id")
  @RequirePermissions("restaurant:read")
  get(
    @UuidParam("id") id: string,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ): Promise<RestaurantOrderDetail> {
    return this.orders.get(user, scope, id);
  }

  /** Una ronda: todos sus renglones se guardan, o ninguno. */
  @Post(":id/lines")
  @RequirePermissions("restaurant:attend")
  addRound(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(orderRoundSchema, "restaurant.invalid_body")) dto: OrderRoundDto,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ): Promise<RestaurantOrderDetail> {
    return this.lines.addRound(user, scope, id, dto);
  }
}
