import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ApiTags } from "@nestjs/swagger";
import type { Request, Response } from "express";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { Env } from "../../config/env.schema";
import { getLocale, type RequestWithLocale } from "../../i18n/request-locale";
import { AllowedInFreeTier } from "../billing/decorators/allowed-in-free-tier.decorator";
import { type TermsAcceptance, TermsService } from "../legal/terms.service";
import { AuthService, type LoginResult } from "./auth.service";
import {
  buildClearedRefreshCookieOptions,
  buildRefreshCookieOptions,
  REFRESH_COOKIE_NAME,
  type RefreshCookieEnv,
} from "./cookie/refresh-cookie";
import { CurrentUser } from "./decorators/current-user.decorator";
import { Public } from "./decorators/public.decorator";
import { type ChangePasswordDto, changePasswordSchema } from "./dto/change-password.dto";
import { type ForgotPasswordDto, forgotPasswordSchema } from "./dto/forgot-password.dto";
import { type LoginDto, loginSchema } from "./dto/login.dto";
import { type RegisterTenantDto, registerTenantSchema } from "./dto/register-tenant.dto";
import {
  type ResendVerificationDto,
  resendVerificationSchema,
} from "./dto/resend-verification.dto";
import { type ResetPasswordDto, resetPasswordSchema } from "./dto/reset-password.dto";
import { type VerifyEmailDto, verifyEmailSchema } from "./dto/verify-email.dto";
import { AuthEmailThrottlerGuard } from "./guards/auth-email-throttler.guard";
import {
  type PasskeyLoginDto,
  type PasskeySetupDto,
  passkeyLoginSchema,
  passkeySetupSchema,
  type RecoveryCodeLoginDto,
  recoveryCodeLoginSchema,
} from "./passkeys/passkey.schemas";
import { deviceCookieReader, sendDeviceCookie } from "./trusted-devices/device-credential";
import type { SessionMeta } from "./trusted-devices/device-gate.service";
import type { AuthUser } from "./types/auth-user";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Para lo que abre o renueva una sesión: lleva también la credencial del equipo. */
function sessionMeta(request: Request): SessionMeta {
  return {
    ip: request.ip,
    userAgent: request.headers["user-agent"],
    deviceCookie: deviceCookieReader(request),
  };
}

// f1-auth AUTH-REQ-12/U6-02: guard aplicado a NIVEL DE CONTROLLER — cubre
// todas las rutas de /auth/* con el chequeo de IP (design AD-7: "/auth/*"
// entero); el guard mismo restringe internamente el chequeo de email a
// login (`LOGIN_HANDLER`) y a forgot-password/resend-verification
// (`MAIL_HANDLERS`), cada uno con su presupuesto (F10-SEC2-11).
@ApiTags("auth")
@Controller("auth")
@UseGuards(AuthEmailThrottlerGuard)
export class AuthController {
  private readonly cookieEnv: RefreshCookieEnv;
  private readonly refreshTtlMs: number;

  constructor(
    private readonly authService: AuthService,
    configService: ConfigService<Env, true>,
    private readonly termsService: TermsService,
  ) {
    this.cookieEnv = {
      NODE_ENV: configService.get("NODE_ENV", { infer: true }),
      REFRESH_COOKIE_PATH: configService.get("REFRESH_COOKIE_PATH", { infer: true }),
    };
    this.refreshTtlMs = configService.get("REFRESH_TOKEN_TTL_DAYS", { infer: true }) * MS_PER_DAY;
  }

  @Public()
  @Post("register-tenant")
  @HttpCode(HttpStatus.CREATED)
  registerTenant(
    @Body(new ZodValidationPipe(registerTenantSchema, "auth.invalid_body")) dto: RegisterTenantDto,
    @Req() request: Request & RequestWithLocale,
  ) {
    // F1-LOCALE-09: si el body no trae `locale` explícito, cae al que
    // LocaleResolverMiddleware ya resolvió desde Accept-Language (no hay
    // Authorization en signup, así que acá la cascada práctica es
    // Accept-Language -> DEFAULT_LOCALE).
    return this.authService.registerTenant(
      { ...dto, locale: dto.locale ?? getLocale(request) },
      {
        ip: request.ip,
        userAgent: request.headers["user-agent"],
      },
    );
  }

  // POST, no GET (design §4): los escáneres de links de Outlook/Gmail hacen
  // prefetch de los GET y quemarían el token de un solo uso.
  @Public()
  @Post("verify-email")
  @HttpCode(HttpStatus.OK)
  async verifyEmail(
    @Body(new ZodValidationPipe(verifyEmailSchema, "auth.token_invalid")) dto: VerifyEmailDto,
    @Req() request: Request,
  ): Promise<{ verified: true }> {
    await this.authService.verifyEmail(dto.token, {
      ip: request.ip,
      userAgent: request.headers["user-agent"],
    });
    return { verified: true };
  }

  @Public()
  @Post("login")
  @HttpCode(HttpStatus.OK)
  async login(
    @Body(new ZodValidationPipe(loginSchema, "auth.invalid_credentials")) dto: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.authService.login(dto, sessionMeta(request));

    // F10-PASSKEY-05: este equipo necesita permiso. La única cookie es la suya,
    // para reconocerlo cuando lo aprueben.
    if ("deviceApprovalRequired" in result) {
      const { deviceCookie, ...body } = result;
      sendDeviceCookie(response, this.cookieEnv, deviceCookie);
      return body;
    }
    // F10-PASSKEY: falta el segundo paso. Sin cookie y sin token: todavía no
    // hay sesión.
    if ("passkeyRequired" in result || "passkeySetupRequired" in result) {
      return result;
    }
    return this.startSession(response, result);
  }

  @Public()
  @Post("login/passkey")
  @HttpCode(HttpStatus.OK)
  async loginWithPasskey(
    @Body(new ZodValidationPipe(passkeyLoginSchema, "auth.passkey_invalid")) dto: PasskeyLoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.authService.loginWithPasskey(
      dto.challengeToken,
      dto.response,
      sessionMeta(request),
    );
    return this.startSession(response, result);
  }

  // F10-PASSKEY-03: su administrador se la exige y no tenía. Entra y se lleva
  // los códigos de respaldo, que no se vuelven a mostrar.
  @Public()
  @Post("login/new-passkey")
  @HttpCode(HttpStatus.OK)
  async loginWithNewPasskey(
    @Body(new ZodValidationPipe(passkeySetupSchema, "auth.passkey_not_registered"))
    dto: PasskeySetupDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.authService.loginWithNewPasskey(
      dto.challengeToken,
      dto,
      sessionMeta(request),
    );
    return {
      ...this.startSession(response, result),
      recoveryCodes: result.recoveryCodes,
    };
  }

  @Public()
  @Post("login/recovery-code")
  @HttpCode(HttpStatus.OK)
  async loginWithRecoveryCode(
    @Body(new ZodValidationPipe(recoveryCodeLoginSchema, "auth.recovery_code_invalid"))
    dto: RecoveryCodeLoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.authService.loginWithRecoveryCode(
      dto.challengeToken,
      dto.code,
      sessionMeta(request),
    );
    return this.startSession(response, result);
  }

  private startSession(response: Response, result: LoginResult) {
    response.cookie(
      REFRESH_COOKIE_NAME,
      result.refreshToken,
      buildRefreshCookieOptions(this.cookieEnv, this.refreshTtlMs),
    );
    sendDeviceCookie(response, this.cookieEnv, result.deviceCookie);
    return { accessToken: result.accessToken, expiresIn: result.expiresIn, user: result.user };
  }

  // AUTH-REQ-05/06: cualquier fallo (token ausente/inválido/reusado/expirado)
  // limpia la cookie — un catch genérico evita duplicar esa lógica en cada
  // rama del servicio.
  @Public()
  @Post("refresh")
  @HttpCode(HttpStatus.OK)
  async refresh(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const rawToken = request.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;

    try {
      const result = await this.authService.refresh(rawToken, sessionMeta(request));

      response.cookie(
        REFRESH_COOKIE_NAME,
        result.refreshToken,
        buildRefreshCookieOptions(this.cookieEnv, this.refreshTtlMs),
      );

      return { accessToken: result.accessToken, expiresIn: result.expiresIn };
    } catch (error) {
      response.cookie(REFRESH_COOKIE_NAME, "", buildClearedRefreshCookieOptions(this.cookieEnv));
      throw error;
    }
  }

  @Public()
  @Post("logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    const rawToken = request.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;

    await this.authService.logout(rawToken, {
      ip: request.ip,
      userAgent: request.headers["user-agent"],
    });

    response.cookie(REFRESH_COOKIE_NAME, "", buildClearedRefreshCookieOptions(this.cookieEnv));
  }

  // AUTH-REQ-08 (a prueba de enumeración): SIEMPRE 202 con el MISMO body,
  // exista o no el email — el trabajo real (token + mail) vive adentro de
  // authService.forgotPassword y nunca se filtra acá.
  @Public()
  @Post("forgot-password")
  @HttpCode(HttpStatus.ACCEPTED)
  async forgotPassword(
    @Body(new ZodValidationPipe(forgotPasswordSchema, "auth.invalid_body")) dto: ForgotPasswordDto,
    @Req() request: Request,
  ): Promise<{ accepted: true }> {
    await this.authService.forgotPassword(dto.email, {
      ip: request.ip,
      userAgent: request.headers["user-agent"],
    });
    return { accepted: true };
  }

  // F10-MANFIX-11: el MISMO contrato que forgot-password — SIEMPRE 202 con el
  // MISMO body, exista o no la cuenta y esté o no verificada; el trabajo real
  // vive adentro de authService.resendVerification. El nombre del método es
  // el contrato del límite por email en `AuthEmailThrottlerGuard`
  // (`MAIL_HANDLERS`): renombrarlo le quita ese límite en silencio, y
  // por eso lo vigila `auth-throttling.e2e-spec.ts` pasando por esta ruta.
  @Public()
  @Post("resend-verification")
  @HttpCode(HttpStatus.ACCEPTED)
  async resendVerification(
    @Body(new ZodValidationPipe(resendVerificationSchema, "auth.invalid_body"))
    dto: ResendVerificationDto,
    @Req() request: Request,
  ): Promise<{ accepted: true }> {
    await this.authService.resendVerification(dto.email, {
      ip: request.ip,
      userAgent: request.headers["user-agent"],
    });
    return { accepted: true };
  }

  @Public()
  @Post("reset-password")
  @HttpCode(HttpStatus.NO_CONTENT)
  async resetPassword(
    @Body(new ZodValidationPipe(resetPasswordSchema, "auth.token_invalid")) dto: ResetPasswordDto,
    @Req() request: Request,
  ): Promise<void> {
    await this.authService.resetPassword(dto.token, dto.password, {
      ip: request.ip,
      userAgent: request.headers["user-agent"],
    });
  }

  /**
   * W1 de f1-auth. SIN `@Public()`: el JwtAuthGuard global exige un access
   * token válido. La cookie `sp_refresh` viaja igual (su path es `/auth`) y
   * es la que identifica cuál familia NO revocar — la sesión desde la que el
   * usuario está cambiando su password sobrevive; las otras mueren.
   *
   * Devuelve un access token NUEVO firmado DESPUÉS del bump de epoch: el
   * cliente debe guardarlo, porque el que traía quedó obsoleto en el mismo
   * bump que mató a las otras sesiones.
   */
  @Post("change-password")
  @HttpCode(HttpStatus.OK)
  changePassword(
    @Body(new ZodValidationPipe(changePasswordSchema, "auth.invalid_body"))
    dto: ChangePasswordDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.authService.changePassword(
      user,
      dto,
      request.cookies?.[REFRESH_COOKIE_NAME] as string | undefined,
      sessionMeta(request),
    );
  }

  /**
   * F1-WEB-AUTH-10: sesiones activas (= familias de refresh vivas). También
   * autenticado. `RefreshToken` no guarda userAgent ni IP, así que la lista
   * expone solo lo que existe — y JAMÁS el hash del token.
   *
   * El nombre del método es el contrato del exento de throttle en
   * `AuthEmailThrottlerGuard` (`IP_THROTTLE_EXEMPT_HANDLERS`); si se renombra,
   * el guard vuelve a aplicarle 5/900s por IP y el test de allá lo grita.
   */
  /**
   * F11-SITE-LEGAL-03: aceptar los términos desde una sesión ya viva — para
   * quien creó su cuenta ANTES de que los textos existieran.
   *
   * Sin `@Public()`: es un acto identificado, y sin saber quién acepta no hay
   * nada que sellar. Con `@AllowedInFreeTier()` porque aceptar no es operar:
   * un negocio con el plan vencido tiene que poder decir que sí — si no,
   * quedaría atrapado entre un diálogo que no se puede ignorar y un 402.
   *
   * Devuelve un OBJETO siempre (nunca `null` suelto, que deja el cuerpo
   * vacío): dormido, los dos campos vienen en null.
   *
   * El nombre del método es el contrato del exento de throttle en
   * `AuthEmailThrottlerGuard` — ver `IP_THROTTLE_EXEMPT_HANDLERS`.
   */
  @AllowedInFreeTier()
  @Post("accept-terms")
  @HttpCode(HttpStatus.OK)
  acceptTerms(@CurrentUser() user: AuthUser, @Req() request: Request): Promise<TermsAcceptance> {
    return this.termsService.accept(user, {
      ip: request.ip,
      userAgent: request.headers["user-agent"],
    });
  }

  @Get("sessions")
  listSessions(@CurrentUser() user: AuthUser, @Req() request: Request) {
    return this.authService.listSessions(
      user,
      request.cookies?.[REFRESH_COOKIE_NAME] as string | undefined,
    );
  }
}
