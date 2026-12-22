import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Env } from "../../config/env.schema";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Cuánto se guarda un enlace de correo (verificar cuenta o restablecer la
 * contraseña) después de vencer. Una semana deja investigar un «el enlace no
 * me funcionó» sin guardar para siempre un hash que ya no abre nada.
 */
export const EMAIL_TOKEN_GRACE_DAYS = 7;

/**
 * Cuánto se guarda una visita del sitio. Trece meses y no doce: así siempre se
 * puede comparar un mes contra el mismo mes del año anterior. Las visitas no
 * identifican a nadie (sin IP ni cookies), pero tampoco tienen por qué
 * crecer sin fin.
 */
export const SITE_EVENTS_RETENTION_MONTHS = 13;

/** Cuántas filas borró cada parte. Solo conteos: nunca qué filas. */
export interface ExpiredDataRetentionResult {
  refreshTokens: number;
  emailVerificationTokens: number;
  passwordResetTokens: number;
  authChallenges: number;
  siteEvents: number;
}

/**
 * F10-SEC2-21 — la limpieza diaria de lo que ya venció.
 *
 * Lógica PURA sin reloj, como `SiteLeadsRetentionJob`: el `now` lo pone el
 * registrador (reloj de pared) o el spec (reloj simulado). Cada `DELETE` es
 * idempotente: la segunda pasada borra cero filas.
 *
 * ── Por qué el corte de los refresh tokens es tan largo ─────────────────
 * El tope de 30 días de una sesión se mide con el token MÁS VIEJO de su
 * familia (`isFamilyOverCap`). Si se borrara un token de una familia todavía
 * viva, la familia «rejuvenecería» y su tope se alargaría. Por eso solo se va
 * lo que ya expiró Y nació antes de `REFRESH_FAMILY_MAX_DAYS +
 * REFRESH_TOKEN_TTL_DAYS`: dos tokens seguidos de una familia nacen a lo más
 * un TTL de distancia, así que una familia con un token así de viejo ya pasó
 * su tope y el que queda sigue siendo lo bastante viejo para delatarlo.
 *
 * Ninguna de estas cinco tablas tiene RLS, y el rol del runtime tiene
 * `DELETE` sobre todas: no hace falta contexto de negocio.
 */
@Injectable()
export class ExpiredDataRetentionJob {
  private readonly logger = new Logger(ExpiredDataRetentionJob.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService<Env, true>,
  ) {}

  async run(now: Date): Promise<ExpiredDataRetentionResult> {
    const familyMaxDays = this.configService.get("REFRESH_FAMILY_MAX_DAYS", { infer: true });
    const ttlDays = this.configService.get("REFRESH_TOKEN_TTL_DAYS", { infer: true });
    const refreshCutoff = new Date(now.getTime() - (familyMaxDays + ttlDays) * DAY_MS);
    const emailTokenCutoff = new Date(now.getTime() - EMAIL_TOKEN_GRACE_DAYS * DAY_MS);
    const siteEventsCutoff = new Date(now.getTime());
    siteEventsCutoff.setUTCMonth(siteEventsCutoff.getUTCMonth() - SITE_EVENTS_RETENTION_MONTHS);

    const refreshTokens = await this.prisma.$executeRaw`
      DELETE FROM refresh_tokens
       WHERE created_at < ${refreshCutoff}
         AND expires_at < ${now}
    `;
    const emailVerificationTokens = await this.prisma.$executeRaw`
      DELETE FROM email_verification_tokens WHERE expires_at < ${emailTokenCutoff}
    `;
    const passwordResetTokens = await this.prisma.$executeRaw`
      DELETE FROM password_reset_tokens WHERE expires_at < ${emailTokenCutoff}
    `;
    // F10-PASSKEY: un reto dura cinco minutos y nadie pregunta por él después;
    // los intentos fallidos ya quedaron en la bitácora.
    const authChallenges = await this.prisma.$executeRaw`
      DELETE FROM auth_challenges WHERE expires_at < ${now}
    `;
    const siteEvents = await this.prisma.$executeRaw`
      DELETE FROM site_events WHERE created_at < ${siteEventsCutoff}
    `;

    const result = {
      refreshTokens,
      emailVerificationTokens,
      passwordResetTokens,
      authChallenges,
      siteEvents,
    };
    this.logger.log(
      `Limpieza diaria: ${refreshTokens} sesiones, ${emailVerificationTokens} enlaces de ` +
        `verificación, ${passwordResetTokens} enlaces de contraseña, ` +
        `${authChallenges} retos de passkey y ${siteEvents} visitas`,
    );
    return result;
  }
}
