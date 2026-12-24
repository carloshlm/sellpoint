import { Module } from "@nestjs/common";
import { GeoModule } from "../../infrastructure/geo/geo.module";
import { AuditModule } from "../audit/audit.module";
import { BillingModule } from "../billing/billing.module";
import { LegalModule } from "../legal/legal.module";
import { MailModule } from "../mail/mail.module";
import { TenantsModule } from "../tenants/tenants.module";
import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { AuthEmailThrottlerGuard } from "./guards/auth-email-throttler.guard";
import { AuthChallengeService } from "./passkeys/auth-challenge.service";
import { PasskeysController } from "./passkeys/passkeys.controller";
import { PasskeysService } from "./passkeys/passkeys.service";
import { SecondStepService } from "./passkeys/second-step.service";
import { WebauthnService } from "./passkeys/webauthn.service";
import { AuthRepository } from "./repositories/auth.repository";
import { OneTimeTokenService } from "./services/one-time-token.service";
import { RefreshTokenService } from "./services/refresh-token.service";
import { TokenService } from "./services/token.service";
import { SessionsController } from "./sessions/sessions.controller";
import { SessionsService } from "./sessions/sessions.service";
import { SignInsController } from "./sign-ins/sign-ins.controller";
import { SignInsService } from "./sign-ins/sign-ins.service";
import { DeviceGateService } from "./trusted-devices/device-gate.service";
import { TrustedDevicesController } from "./trusted-devices/trusted-devices.controller";
import { TrustedDevicesService } from "./trusted-devices/trusted-devices.service";

// f1-auth design §2: auth → tenants, auth → mail, auth → audit — nunca al
// revés. TokenService se muda ACÁ desde U3 (login lo necesita para firmar) y
// se EXPORTA porque AppModule lo sigue inyectando en JwtAuthGuard (APP_GUARD
// global) — Nest resuelve esa dependencia vía el import de AuthModule en
// AppModule, sin duplicar el provider.
@Module({
  imports: [TenantsModule, MailModule, AuditModule, BillingModule, LegalModule, GeoModule],
  controllers: [
    AuthController,
    PasskeysController,
    SessionsController,
    SignInsController,
    TrustedDevicesController,
  ],
  providers: [
    AuthService,
    AuthRepository,
    OneTimeTokenService,
    RefreshTokenService,
    TokenService,
    AuthEmailThrottlerGuard,
    WebauthnService,
    AuthChallengeService,
    SecondStepService,
    PasskeysService,
    SessionsService,
    SignInsService,
    DeviceGateService,
    TrustedDevicesService,
  ],
  // AuthRepository + OneTimeTokenService se exportan para
  // `UserInvitationService` (gap S1, UsersModule): la invitación emite un
  // `PasswordResetToken` real y debe pasar por el MISMO repositorio y el
  // MISMO generador de tokens que forgot-password — nunca por SQL propio.
  // PasskeysService (F10-PASSKEY): el rescate desde Usuarios y el backoffice.
  // SessionsService (F10-SESS): las sesiones de alguien, desde Usuarios.
  exports: [
    TokenService,
    AuthRepository,
    OneTimeTokenService,
    PasskeysService,
    SessionsService,
    SignInsService,
  ],
})
export class AuthModule {}
