import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Query,
  UseInterceptors,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type {
  RestaurantTable,
  RestaurantTableRemoval,
  RestaurantTablesBulkResult,
} from "@sellpoint/shared";
import { UuidParam } from "../../common/http/uuid-param.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { CurrentUserScope } from "../../infrastructure/warehouse-scope/current-user-scope.decorator";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator";
import type { AuthUser } from "../auth/types/auth-user";
import { RequiresModule } from "../billing/decorators/requires-module.decorator";
import {
  type BulkTablesDto,
  bulkTablesSchema,
  type CreateTableDto,
  createTableSchema,
  type ListTablesQuery,
  listTablesQuerySchema,
  type UpdateTableDto,
  updateTableSchema,
} from "./dto/tables.dto";
import { FloorMemo, floorMemoKey } from "./floor-memo";
import { InvalidateFloorMemoInterceptor } from "./invalidate-floor-memo.interceptor";
import { RestaurantPollThrottle } from "./restaurant-poll-throttle";
import { TablesService } from "./tables.service";

/**
 * F9-RESTO-06 — las mesas del salón.
 *
 * `@RequiresModule("restaurant")` a nivel de clase: sin el módulo (un Pro sin
 * pacto) responde 402 `billing.module_not_enabled` también en el `GET` (ley
 * 5, invariante 8). Ver el salón lo puede quien atiende o consulta
 * (`restaurant:read`); dar de alta, editar y borrar mesas es
 * `restaurant:manage`, que el Cajero no tiene.
 *
 * El interruptor «Usar mesas y cuentas» apagado NO cierra estas rutas (ver
 * `TablesService`): con el molde de las órdenes de compra, el ajuste se exige
 * para OPERAR (abrir una cuenta, F9-RESTO-09), y el menú del web es quien
 * esconde la pantalla (F9-RESTO-32). Un 402 ahí abriría la vitrina de planes
 * a un negocio que ya tiene el módulo en su plan.
 *
 * F10-SEC2-17 — el salón es lo que el celular de cada mesero vuelve a pedir
 * solo: su lectura va en su propio balde del límite por IP
 * (`RestaurantPollThrottle`) y sale de una memoria de dos segundos por negocio,
 * alcance y filtros (`FloorMemo`). Lo que se escribe aquí la tira al terminar
 * (`InvalidateFloorMemoInterceptor`).
 */
@ApiTags("restaurant")
@RequiresModule("restaurant")
@UseInterceptors(InvalidateFloorMemoInterceptor)
@Controller("restaurant/tables")
export class TablesController {
  constructor(
    private readonly tables: TablesService,
    private readonly floorMemo: FloorMemo,
  ) {}

  @Get()
  @RequirePermissions("restaurant:read")
  @RestaurantPollThrottle()
  list(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(listTablesQuerySchema, "restaurant.invalid_query"))
    query: ListTablesQuery,
  ): Promise<RestaurantTable[]> {
    return this.floorMemo.remember(user.tenantId, floorMemoKey(scope, query), () =>
      this.tables.list(user, scope, query),
    );
  }

  @Post()
  @RequirePermissions("restaurant:manage")
  create(
    @Body(new ZodValidationPipe(createTableSchema, "restaurant.invalid_body")) dto: CreateTableDto,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ): Promise<RestaurantTable> {
    return this.tables.create(user, scope, dto);
  }

  /** «Mesa 1» a «Mesa 12» de un golpe, saltando los nombres que ya existen. */
  @Post("bulk")
  @RequirePermissions("restaurant:manage")
  bulkCreate(
    @Body(new ZodValidationPipe(bulkTablesSchema, "restaurant.invalid_body")) dto: BulkTablesDto,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ): Promise<RestaurantTablesBulkResult> {
    return this.tables.bulkCreate(user, scope, dto);
  }

  @Patch(":id")
  @RequirePermissions("restaurant:manage")
  update(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(updateTableSchema, "restaurant.invalid_body")) dto: UpdateTableDto,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ): Promise<RestaurantTable> {
    return this.tables.update(user, scope, id, dto);
  }

  /** 200 con lo que pasó: borrada, o desactivada si ya tuvo cuentas. */
  @Delete(":id")
  @HttpCode(200)
  @RequirePermissions("restaurant:manage")
  remove(
    @UuidParam("id") id: string,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ): Promise<RestaurantTableRemoval> {
    return this.tables.remove(user, scope, id);
  }
}
