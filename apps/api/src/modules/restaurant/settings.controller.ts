import { Body, Controller, Get, Put, Req } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { RestaurantSettings, RestaurantSettingsView } from "@sellpoint/shared";
import type { Request } from "express";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator";
import type { AuthUser } from "../auth/types/auth-user";
import { RequiresModule } from "../billing/decorators/requires-module.decorator";
import { type RestaurantSettingsUpdateDto, restaurantSettingsUpdateDto } from "./dto/settings.dto";
import { RestaurantSettingsService } from "./settings.service";

/**
 * F9-RESTO-07 — la configuración del restaurante.
 *
 * Leerla lo puede quien atiende (`restaurant:read`, también el Cajero: el
 * salón necesita saber si pregunta el comensal). Cambiarla es configuración
 * del NEGOCIO (ley 29): la misma llave que «Datos del negocio»,
 * `tenants:manage`. Sin el módulo, 402 también al leer; con el módulo y el
 * interruptor apagado, se lee y se cambia igual (Mi perfil la necesita).
 * F9-RESTO-34: la lectura trae `offered`, si Mi perfil ofrece la tarjeta.
 */
@ApiTags("restaurant")
@RequiresModule("restaurant")
@Controller("restaurant/settings")
export class RestaurantSettingsController {
  constructor(private readonly settings: RestaurantSettingsService) {}

  @Get()
  @RequirePermissions("restaurant:read")
  get(@CurrentUser() user: AuthUser): Promise<RestaurantSettingsView> {
    return this.settings.get(user);
  }

  @Put()
  @RequirePermissions("tenants:manage")
  update(
    @Body(new ZodValidationPipe(restaurantSettingsUpdateDto, "restaurant.invalid_body"))
    dto: RestaurantSettingsUpdateDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ): Promise<RestaurantSettings> {
    return this.settings.update(user, dto, {
      ip: request.ip,
      userAgent: request.headers["user-agent"],
    });
  }
}
