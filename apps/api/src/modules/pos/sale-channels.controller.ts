import { Body, Controller, Delete, Get, HttpCode, Patch, Post, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { SaleChannel } from "@sellpoint/shared";
import { UuidParam } from "../../common/http/uuid-param.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator";
import type { AuthUser } from "../auth/types/auth-user";
import {
  type CreateSaleChannelDto,
  createSaleChannelSchema,
  type ListSaleChannelsQuery,
  listSaleChannelsQuerySchema,
  type UpdateSaleChannelDto,
  updateSaleChannelSchema,
} from "./dto/sale-channel.dto";
import { SaleChannelsService } from "./sale-channels.service";

/**
 * F10-CHANNEL-03 — el catálogo de canales de venta.
 *
 * Leer lo puede quien vende, quien ve el historial o quien administra el
 * negocio (la regla «cualquiera de los tres» la aplica el servicio, porque el
 * guard solo sabe exigir todos). Cambiarlos, solo `tenants:manage`: es
 * configuración del negocio, como el ticket o el código de autorización.
 */
@ApiTags("pos")
@Controller("pos/sale-channels")
export class SaleChannelsController {
  constructor(private readonly channels: SaleChannelsService) {}

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(listSaleChannelsQuerySchema, "pos.invalid_query"))
    query: ListSaleChannelsQuery,
  ): Promise<SaleChannel[]> {
    return this.channels.list(user, query);
  }

  @Post()
  @RequirePermissions("tenants:manage")
  create(
    @Body(new ZodValidationPipe(createSaleChannelSchema, "pos.invalid_body"))
    dto: CreateSaleChannelDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SaleChannel> {
    return this.channels.create(user, dto);
  }

  @Patch(":id")
  @RequirePermissions("tenants:manage")
  update(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(updateSaleChannelSchema, "pos.invalid_body"))
    dto: UpdateSaleChannelDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SaleChannel> {
    return this.channels.update(user, id, dto);
  }

  @Delete(":id")
  @HttpCode(204)
  @RequirePermissions("tenants:manage")
  async remove(@UuidParam("id") id: string, @CurrentUser() user: AuthUser): Promise<void> {
    await this.channels.remove(user, id);
  }
}
