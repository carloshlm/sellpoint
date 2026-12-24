import { Body, Controller, Delete, Get, HttpCode, Patch, Post, Req, Res } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ApiTags } from "@nestjs/swagger";
import type { Request, Response } from "express";
import { UuidParam } from "../../../common/http/uuid-param.decorator";
import { ZodValidationPipe } from "../../../common/pipes/zod-validation.pipe";
import type { Env } from "../../../config/env.schema";
import { RequiresModule } from "../../billing/decorators/requires-module.decorator";
import { REFRESH_COOKIE_NAME, type RefreshCookieEnv } from "../cookie/refresh-cookie";
import { CurrentUser } from "../decorators/current-user.decorator";
import { RequirePermissions } from "../decorators/require-permissions.decorator";
import type { AuthUser } from "../types/auth-user";
import { deviceCookieReader, parseCredential, sendDeviceCookie } from "./device-credential";
import {
  type AuthorizeDeviceDto,
  authorizeDeviceSchema,
  type UpdateDeviceDto,
  updateDeviceSchema,
} from "./trusted-device.schemas";
import { type OwnBrowser, TrustedDevicesService } from "./trusted-devices.service";

const authorizeBody = () => new ZodValidationPipe(authorizeDeviceSchema, "auth.invalid_body");
const updateBody = () => new ZodValidationPipe(updateDeviceSchema, "auth.invalid_body");

function metaFrom(request: Request) {
  return { ip: request.ip, userAgent: request.headers["user-agent"] };
}

function ownBrowser(request: Request, { tenantId }: AuthUser): OwnBrowser {
  return {
    credential: parseCredential(deviceCookieReader(request)(tenantId)),
    refreshToken: request.cookies?.[REFRESH_COOKIE_NAME] as string | undefined,
  };
}

/**
 * F10-PASSKEY-05 — Sistema → Equipos autorizados. Bajo `/auth` y no bajo
 * `/devices` porque la cookie del equipo, como la de la sesión, solo viaja ahí.
 */
@ApiTags("auth")
@Controller("auth/devices")
@RequiresModule("trusted_devices")
@RequirePermissions("users:manage")
export class TrustedDevicesController {
  private readonly cookieEnv: RefreshCookieEnv;

  constructor(
    private readonly devices: TrustedDevicesService,
    configService: ConfigService<Env, true>,
  ) {
    this.cookieEnv = {
      NODE_ENV: configService.get("NODE_ENV", { infer: true }),
      REFRESH_COOKIE_PATH: configService.get("REFRESH_COOKIE_PATH", { infer: true }),
    };
  }

  @Get()
  list(@CurrentUser() user: AuthUser, @Req() request: Request) {
    return this.devices.list(user, ownBrowser(request, user).credential);
  }

  @Post()
  async authorizeOwn(
    @Body(authorizeBody()) dto: AuthorizeDeviceDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { list, deviceCookie } = await this.devices.authorizeOwn(
      user,
      dto,
      ownBrowser(request, user),
      metaFrom(request),
    );
    sendDeviceCookie(response, this.cookieEnv, deviceCookie);
    return list;
  }

  @Post(":id/approve")
  @HttpCode(200)
  approve(
    @UuidParam("id") id: string,
    @Body(authorizeBody()) dto: AuthorizeDeviceDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    const { credential } = ownBrowser(request, user);
    return this.devices.approve(user, id, dto, credential, metaFrom(request));
  }

  @Patch(":id")
  update(
    @UuidParam("id") id: string,
    @Body(updateBody()) dto: UpdateDeviceDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.devices.update(user, id, dto, ownBrowser(request, user), metaFrom(request));
  }

  @Delete(":id")
  remove(@UuidParam("id") id: string, @CurrentUser() user: AuthUser, @Req() request: Request) {
    return this.devices.remove(user, id, ownBrowser(request, user), metaFrom(request));
  }
}
