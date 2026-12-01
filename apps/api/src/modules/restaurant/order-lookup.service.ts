import { Injectable, NotFoundException } from "@nestjs/common";
import type { RestaurantOrderStatus } from "@sellpoint/shared";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import type { AuthUser } from "../auth/types/auth-user";
import type { LookupQuery } from "../pos/dto/lookup.dto";
import { LookupService } from "../pos/lookup.service";
import { assertAbierta } from "./order-detail";
import { enElAlcance } from "./scope";

/**
 * F10-TIPS-REG (S13) — el buscador de la cuenta: lo que el mesero teclea para
 * pedir.
 *
 * Es el buscador de la caja (`LookupService.searchForPos`: mismos parámetros,
 * misma respuesta, mismas reglas de existencias) contra la SUCURSAL DE LA
 * CUENTA. Existe aparte porque `GET /pos/lookup` pide `pos:sell` y el Mesero
 * no cobra; aquí basta `restaurant:attend`, que es lo que ya pide pedir.
 *
 *  - Una cuenta de otro negocio, o fuera del alcance del usuario, o que no
 *    existe: 404 `restaurant.order_not_found`, como al leerla.
 *  - Una cuenta cerrada o cancelada: 409 `restaurant.order_not_open`, el mismo
 *    de pedir en ella. Buscar para una cuenta que ya no admite renglones no
 *    tiene sujeto, y el 409 evita ofrecer existencias para nada.
 *  - El `warehouseId` de la consulta no cuenta: manda la sucursal de la
 *    cuenta. Si quien busca tiene además un turno abierto en la caja, el
 *    buscador de la caja resuelve contra el almacén de ese turno (es su
 *    regla: el turno manda); en la práctica coincide con el de la mesa.
 */
@Injectable()
export class OrderLookupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lookup: LookupService,
  ) {}

  async search(user: AuthUser, scope: UserScope, orderId: string, query: LookupQuery) {
    const cuenta = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      tx.restaurantOrder.findFirst({
        where: { id: orderId, tenantId: user.tenantId, ...enElAlcance(scope) },
        select: { status: true, warehouseId: true },
      }),
    );
    if (cuenta === null) {
      throw new NotFoundException({ message: "restaurant.order_not_found" });
    }
    // La columna es texto en Prisma; su CHECK admite solo los tres estados.
    assertAbierta({ status: cuenta.status as RestaurantOrderStatus });
    const resultado = await this.lookup.searchForPos(user, scope, {
      ...query,
      warehouseId: cuenta.warehouseId,
    });
    // Solo productos y servicios: lo que se pide a la mesa. El buscador de la
    // caja también resuelve folios de cotización, y su cabecera (estado,
    // total) no es asunto de quien atiende sin `pos:sell` (el verificador lo
    // cazó). Sin productos ni servicios, tampoco hay acierto exacto.
    const items = resultado.items.filter(
      (item) => item.type === "product" || item.type === "service",
    );
    return { ...resultado, items, exact: resultado.exact && items.length > 0 };
  }
}
