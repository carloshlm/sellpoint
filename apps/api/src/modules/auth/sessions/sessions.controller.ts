import { Controller, Delete, Get, HttpCode, Post, Req } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Request } from "express";
import { UuidParam } from "../../../common/http/uuid-param.decorator";
import { AllowedInFreeTier } from "../../billing/decorators/allowed-in-free-tier.decorator";
import type { RequestMeta } from "../auth.service";
import { REFRESH_COOKIE_NAME } from "../cookie/refresh-cookie";
import { CurrentUser } from "../decorators/current-user.decorator";
import type { AuthUser } from "../types/auth-user";
import { SessionsService } from "./sessions.service";

function refreshTokenOf(request: Request): string | undefined {
  return request.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
}

function metaFrom(request: Request): RequestMeta {
  return { ip: request.ip, userAgent: request.headers["user-agent"] };
}

/**
 * F10-SESS — «Sesiones activas» de Mi perfil. Aparte de `AuthController` porque
 * sus límites de intentos son contra quien adivina contraseñas: aquí ya se entró,
 * y cerrar cinco sesiones no puede dejar a la tienda sin poder entrar.
 *
 * `@AllowedInFreeTier()`: proteger la cuenta no puede depender de tener plan.
 */
@ApiTags("auth")
@Controller("auth/sessions")
@AllowedInFreeTier()
export class SessionsController {
  constructor(private readonly sessions: SessionsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Req() request: Request) {
    return this.sessions.listOwn(user, refreshTokenOf(request));
  }

  @Post("close-others")
  @HttpCode(200)
  closeOthers(@CurrentUser() user: AuthUser, @Req() request: Request) {
    return this.sessions.closeOthers(user, refreshTokenOf(request), metaFrom(request));
  }

  @Delete(":familyId")
  close(
    @UuidParam("familyId") familyId: string,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.sessions.closeOwn(user, familyId, refreshTokenOf(request), metaFrom(request));
  }
}
