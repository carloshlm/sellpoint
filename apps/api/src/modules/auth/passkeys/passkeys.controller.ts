import { Body, Controller, Get, HttpCode, Patch, Post, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Request } from "express";
import { UuidParam } from "../../../common/http/uuid-param.decorator";
import { ZodValidationPipe } from "../../../common/pipes/zod-validation.pipe";
import { AllowedInFreeTier } from "../../billing/decorators/allowed-in-free-tier.decorator";
import { REFRESH_COOKIE_NAME } from "../cookie/refresh-cookie";
import { CurrentUser } from "../decorators/current-user.decorator";
import { AuthEmailThrottlerGuard } from "../guards/auth-email-throttler.guard";
import { deviceCookieReader } from "../trusted-devices/device-credential";
import type { SessionMeta } from "../trusted-devices/device-gate.service";
import type { AuthUser } from "../types/auth-user";
import {
  type AddPasskeyDto,
  addPasskeySchema,
  type ConfirmPasswordDto,
  confirmPasswordSchema,
  type RenamePasskeyDto,
  renamePasskeySchema,
} from "./passkey.schemas";
import { PasskeysService } from "./passkeys.service";

function metaFrom(request: Request): SessionMeta {
  return {
    ip: request.ip,
    userAgent: request.headers["user-agent"],
    deviceCookie: deviceCookieReader(request),
  };
}

function refreshTokenOf(request: Request): string | undefined {
  return request.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
}

/**
 * F10-PASSKEY — las passkeys de la persona que entró, en «Mi perfil». Todas las
 * rutas exigen sesión. Las que revisan la contraseña llevan el límite de
 * intentos de `/auth/*`: son otra puerta para adivinarla.
 *
 * `@AllowedInFreeTier()`: proteger la cuenta no puede depender de tener plan.
 */
@ApiTags("auth")
@Controller("auth/passkeys")
@AllowedInFreeTier()
export class PasskeysController {
  constructor(private readonly passkeys: PasskeysService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.passkeys.list(user);
  }

  @Post("options")
  @HttpCode(200)
  @UseGuards(AuthEmailThrottlerGuard)
  startRegistration(
    @Body(new ZodValidationPipe(confirmPasswordSchema, "auth.invalid_body"))
    dto: ConfirmPasswordDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.passkeys.startRegistration(user, dto.currentPassword, metaFrom(request));
  }

  @Post()
  finishRegistration(
    @Body(new ZodValidationPipe(addPasskeySchema, "auth.invalid_body")) dto: AddPasskeyDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.passkeys.finishRegistration(user, dto, refreshTokenOf(request), metaFrom(request));
  }

  @Post("recovery-codes")
  @HttpCode(200)
  @UseGuards(AuthEmailThrottlerGuard)
  renewRecoveryCodes(
    @Body(new ZodValidationPipe(confirmPasswordSchema, "auth.invalid_body"))
    dto: ConfirmPasswordDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.passkeys.renewRecoveryCodes(user, dto.currentPassword, metaFrom(request));
  }

  @Patch(":id")
  rename(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(renamePasskeySchema, "auth.invalid_body")) dto: RenamePasskeyDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.passkeys.rename(user, id, dto.name);
  }

  // POST y no DELETE: lleva la contraseña en el cuerpo.
  @Post(":id/remove")
  @HttpCode(200)
  @UseGuards(AuthEmailThrottlerGuard)
  remove(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(confirmPasswordSchema, "auth.invalid_body"))
    dto: ConfirmPasswordDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.passkeys.remove(
      user,
      id,
      dto.currentPassword,
      refreshTokenOf(request),
      metaFrom(request),
    );
  }
}
