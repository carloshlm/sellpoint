import { Controller, Get } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { CurrentUserScope } from "../../infrastructure/warehouse-scope/current-user-scope.decorator";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator";
import type { AuthUser } from "../auth/types/auth-user";
import { RequiresModule } from "../billing/decorators/requires-module.decorator";
import { WarehousesService } from "../warehouses/warehouses.service";

/**
 * Las sucursales del restaurante: las ACTIVAS dentro del alcance del usuario,
 * lo mismo que `GET /warehouses?scoped=true` y que la lista de la caja.
 *
 * Con `restaurant:read`, como el salón y «Cuentas», que no piden nada hasta
 * saber la sucursal. Antes la pedían a `GET /pos/warehouses` (`pos:sell`) y el
 * Mesero, que atiende sin cobrar, veía «No hay sucursales disponibles» con la
 * suya bien asignada. Es la regla de F10-MANFIX-08: cada pantalla trae su lista
 * con SU permiso, sin abrirle a nadie la caja ni la administración de sucursales.
 *
 * Responde solo `id` y `name`, lo que se elige en pantalla: la ficha completa
 * trae correo, teléfono y campos propios, que el Mesero no tiene por qué recibir.
 */
@ApiTags("restaurant")
@RequiresModule("restaurant")
@Controller("restaurant/warehouses")
export class RestaurantWarehousesController {
  constructor(private readonly warehouses: WarehousesService) {}

  @Get()
  @RequirePermissions("restaurant:read")
  async list(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ): Promise<{ id: string; name: string }[]> {
    const warehouses = await this.warehouses.listScoped(user, scope);
    return warehouses.map(({ id, name }) => ({ id, name }));
  }
}
