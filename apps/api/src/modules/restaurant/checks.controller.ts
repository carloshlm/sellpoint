import { Controller, Get, Query, Req, Res } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { UuidParam } from "../../common/http/uuid-param.decorator";
import { getLocale, type RequestWithLocale } from "../../i18n/request-locale";
import { CurrentUserScope } from "../../infrastructure/warehouse-scope/current-user-scope.decorator";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator";
import type { AuthUser } from "../auth/types/auth-user";
import { RequiresModule } from "../billing/decorators/requires-module.decorator";
import type { TicketWidth } from "../pos/ticket.renderer";
import { CheckTicketService } from "./check-ticket.service";

/**
 * F9-RESTO-17 — la cuenta a pagar fuera de su cuenta abierta: su papel.
 *
 * `@RequiresModule("restaurant")` a nivel de clase (402 sin el módulo, ley 5).
 * Imprimir la cuenta es de quien atiende, `restaurant:attend`.
 */
@ApiTags("restaurant")
@RequiresModule("restaurant")
@Controller("restaurant/checks")
export class ChecksController {
  constructor(private readonly checkTicket: CheckTicketService) {}

  /**
   * El papel de la cuenta antes de pagar (`?width=58mm|80mm`; también `58` u
   * `80`). Lo que no se reconoce cae a 58 mm, como el ticket de la caja.
   */
  @Get(":id/ticket")
  @RequirePermissions("restaurant:attend")
  async ticket(
    @UuidParam("id") id: string,
    @Query("width") width: string | undefined,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ): Promise<void> {
    const file = await this.checkTicket.ticket(user, scope, id, ancho(width), getLocale(request));
    response
      .header("Content-Type", "application/pdf")
      .header("Content-Disposition", `attachment; filename="${file.filename}"`)
      .send(file.body);
  }
}

function ancho(value: string | undefined): TicketWidth {
  return value === "80mm" || value === "80" ? "80mm" : "58mm";
}
