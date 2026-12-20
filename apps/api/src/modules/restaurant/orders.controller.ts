import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Query,
  Req,
  UseInterceptors,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { RestaurantOrderDetail, RestaurantOrderList } from "@sellpoint/shared";
import type { Request } from "express";
import { UuidParam } from "../../common/http/uuid-param.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { CurrentUserScope } from "../../infrastructure/warehouse-scope/current-user-scope.decorator";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator";
import type { AuthUser } from "../auth/types/auth-user";
import { RequiresModule } from "../billing/decorators/requires-module.decorator";
import { type LookupQuery, lookupQuerySchema } from "../pos/dto/lookup.dto";
import { CheckCorrectionsService } from "./check-corrections.service";
import { ChecksService } from "./checks.service";
import {
  type GuestsOrderDto,
  guestsOrderSchema,
  type JoinTableDto,
  joinTableSchema,
  type ListOrdersQuery,
  listOrdersQuerySchema,
  type MoveOrderDto,
  moveOrderSchema,
  type OpenOrderDto,
  type OrderRoundDto,
  openOrderSchema,
  orderRoundSchema,
  type ReasonDto,
  reasonSchema,
  type SplitDto,
  splitSchema,
  type UpdateOrderLineDto,
  updateOrderLineSchema,
} from "./dto/orders.dto";
import { InvalidateFloorMemoInterceptor } from "./invalidate-floor-memo.interceptor";
import { JoinTablesService } from "./join-tables.service";
import { OrderLinesService } from "./order-lines.service";
import { OrderLookupService } from "./order-lookup.service";
import { OrdersService } from "./orders.service";
import { RestaurantPollThrottle } from "./restaurant-poll-throttle";

/**
 * F9-RESTO-09 a 15, 35 y 36 — la cuenta abierta de una mesa y sus cuentas a pagar.
 *
 * `@RequiresModule("restaurant")` a nivel de clase: sin el módulo responde
 * 402 también al leer (ley 5, invariante 8). Leer la cuenta es
 * `restaurant:read`; abrirla, pedir, corregir, cambiar las personas, cambiar
 * de mesa, unir y separar mesas, cancelar y pedir la cuenta es
 * `restaurant:attend`, que el Cajero tiene (quien cobra es quien atiende,
 * decisión 2 de Carlos). El interruptor apagado lo cuida el servicio al
 * ABRIR (409 `restaurant.not_enabled`). Anular el cobro de una cuenta
 * (F10-RESTO-CUENTAS) anula una venta: además pide `pos:cancel`, como el
 * historial de ventas. Buscar para pedir (F10-TIPS-REG) también es
 * `restaurant:attend`: el rol Mesero atiende sin cobrar.
 *
 * F10-SEC2-17 — todo lo que se escribe aquí cambia lo que pinta el salón:
 * al terminar tira su memoria (`InvalidateFloorMemoInterceptor`). Leer la
 * cuenta, que la pantalla de la cuenta vuelve a pedir sola, va en el balde de
 * sondeo del límite por IP (`RestaurantPollThrottle`), como el salón.
 */
@ApiTags("restaurant")
@RequiresModule("restaurant")
@UseInterceptors(InvalidateFloorMemoInterceptor)
@Controller("restaurant/orders")
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly lines: OrderLinesService,
    private readonly checks: ChecksService,
    private readonly joins: JoinTablesService,
    private readonly corrections: CheckCorrectionsService,
    private readonly orderLookup: OrderLookupService,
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
  @RestaurantPollThrottle()
  get(
    @UuidParam("id") id: string,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ): Promise<RestaurantOrderDetail> {
    return this.orders.get(user, scope, id);
  }

  /**
   * F10-TIPS-REG — el buscador de la cuenta: el de la caja, en la sucursal de
   * la cuenta y con `restaurant:attend` (el Mesero no cobra). Responde
   * 404 si la cuenta no es del negocio y 409 si ya no está abierta.
   */
  @Get(":id/lookup")
  @RequirePermissions("restaurant:attend")
  search(
    @UuidParam("id") id: string,
    @Query(new ZodValidationPipe(lookupQuerySchema, "restaurant.invalid_query"))
    query: LookupQuery,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ) {
    return this.orderLookup.search(user, scope, id, query);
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

  /** Corregir la cantidad, la nota o la persona de un renglón que aún no va en una cuenta a pagar. */
  @Patch(":id/lines/:lineId")
  @RequirePermissions("restaurant:attend")
  updateLine(
    @UuidParam("id") id: string,
    @UuidParam("lineId") lineId: string,
    @Body(new ZodValidationPipe(updateOrderLineSchema, "restaurant.invalid_body"))
    dto: UpdateOrderLineDto,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ): Promise<RestaurantOrderDetail> {
    return this.lines.update(user, scope, id, lineId, dto);
  }

  /** Anular un renglón con su motivo: no se borra, deja quién, cuándo y por qué. */
  @Post(":id/lines/:lineId/void")
  @HttpCode(200)
  @RequirePermissions("restaurant:attend")
  voidLine(
    @UuidParam("id") id: string,
    @UuidParam("lineId") lineId: string,
    @Body(new ZodValidationPipe(reasonSchema, "restaurant.invalid_body")) dto: ReasonDto,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ): Promise<RestaurantOrderDetail> {
    return this.lines.void(user, scope, id, lineId, dto);
  }

  /**
   * F9-RESTO-35 — cambiar las personas de la cuenta (de 1 a 30): no quita a
   * una persona que tiene algo pedido (422).
   */
  @Patch(":id/guests")
  @RequirePermissions("restaurant:attend")
  guests(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(guestsOrderSchema, "restaurant.invalid_body")) dto: GuestsOrderDto,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Req() request: Request,
  ): Promise<RestaurantOrderDetail> {
    return this.orders.guests(user, scope, id, dto, metaDe(request));
  }

  /** Cambiar la cuenta a otra mesa libre, activa y de la misma sucursal. */
  @Post(":id/move")
  @HttpCode(200)
  @RequirePermissions("restaurant:attend")
  move(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(moveOrderSchema, "restaurant.invalid_body")) dto: MoveOrderDto,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Req() request: Request,
  ): Promise<RestaurantOrderDetail> {
    return this.orders.move(user, scope, id, dto, metaDe(request));
  }

  /**
   * F9-RESTO-36 — unir otra mesa de la misma sucursal a esta cuenta. Si esa
   * mesa tiene su propia cuenta (sin cuentas a pagar), se suma a esta.
   */
  @Post(":id/join")
  @HttpCode(200)
  @RequirePermissions("restaurant:attend")
  join(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(joinTableSchema, "restaurant.invalid_body")) dto: JoinTableDto,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Req() request: Request,
  ): Promise<RestaurantOrderDetail> {
    return this.joins.join(user, scope, id, dto, metaDe(request));
  }

  /** F9-RESTO-36 — separar una mesa unida: queda libre; lo pedido se queda en la cuenta. */
  @Delete(":id/join/:tableId")
  @RequirePermissions("restaurant:attend")
  unjoin(
    @UuidParam("id") id: string,
    @UuidParam("tableId") tableId: string,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Req() request: Request,
  ): Promise<RestaurantOrderDetail> {
    return this.joins.unjoin(user, scope, id, tableId, metaDe(request));
  }

  /** Cancelar la cuenta con su motivo: solo si nada se cobró; cancela sus cotizaciones pendientes. */
  @Post(":id/cancel")
  @HttpCode(200)
  @RequirePermissions("restaurant:attend")
  cancel(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(reasonSchema, "restaurant.invalid_body")) dto: ReasonDto,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Req() request: Request,
  ): Promise<RestaurantOrderDetail> {
    return this.orders.cancel(user, scope, id, dto, metaDe(request));
  }

  /**
   * F9-RESTO-14 — pedir la cuenta: una cotización por cada cuenta a pagar,
   * que la caja cobra por su folio. Responde el detalle con sus cuentas.
   */
  @Post(":id/checks")
  @RequirePermissions("restaurant:attend")
  split(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(splitSchema, "restaurant.invalid_body")) dto: SplitDto,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Req() request: Request,
  ): Promise<RestaurantOrderDetail> {
    return this.checks.split(user, scope, id, dto, metaDe(request));
  }

  /**
   * F9-RESTO-15 — rehacer una cuenta a pagar pendiente: cancela su cotización
   * y sus renglones vuelven a estar pendientes. Cobrada → 409.
   */
  @Delete(":id/checks/:checkId")
  @RequirePermissions("restaurant:attend")
  undoCheck(
    @UuidParam("id") id: string,
    @UuidParam("checkId") checkId: string,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Req() request: Request,
  ): Promise<RestaurantOrderDetail> {
    return this.checks.undo(user, scope, id, checkId, metaDe(request));
  }

  /**
   * F10-RESTO-CUENTAS — cancelar una cuenta por cobrar con su motivo: sus
   * renglones quedan anulados; si ya no queda nada por cobrar, la mesa se
   * cierra (si algo se cobró) o se cancela. Cobrada → 409.
   */
  @Post(":id/checks/:checkId/cancel")
  @HttpCode(200)
  @RequirePermissions("restaurant:attend")
  cancelCheck(
    @UuidParam("id") id: string,
    @UuidParam("checkId") checkId: string,
    @Body(new ZodValidationPipe(reasonSchema, "restaurant.invalid_body")) dto: ReasonDto,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Req() request: Request,
  ): Promise<RestaurantOrderDetail> {
    return this.corrections.cancel(user, scope, id, checkId, dto, metaDe(request));
  }

  /**
   * F10-RESTO-CUENTAS — anular el cobro de una cuenta cobrada (o «Volver a
   * cobrar» si su venta ya se anuló en el historial): la venta se anula como
   * en el historial y la cuenta vuelve a «Por cobrar» con un folio nuevo.
   * Solo con la mesa abierta. `restaurant:attend` Y `pos:cancel`.
   */
  @Post(":id/checks/:checkId/void-charge")
  @HttpCode(200)
  @RequirePermissions("restaurant:attend", "pos:cancel")
  voidCharge(
    @UuidParam("id") id: string,
    @UuidParam("checkId") checkId: string,
    @Body(new ZodValidationPipe(reasonSchema, "restaurant.invalid_body")) dto: ReasonDto,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Req() request: Request,
  ): Promise<RestaurantOrderDetail> {
    return this.corrections.voidCharge(user, scope, id, checkId, dto, metaDe(request));
  }
}

function metaDe(request: Request) {
  return { ip: request.ip, userAgent: request.headers["user-agent"] };
}
