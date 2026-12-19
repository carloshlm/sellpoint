import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Env } from "../../../config/env.schema";
import type { Prisma } from "../../../generated/prisma/client";
import { CLOCK, type ClockPort } from "../../../infrastructure/clock/clock.port";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * F10-SEC2-15 — la ventana de gracia del reuso. Un token ya rotado que vuelve
 * dentro de este tiempo es una respuesta que se perdió (o dos pestañas que
 * renovaron a la vez), no un robo: se emite otro token de la misma familia
 * en vez de revocarla y sacar al cajero. Pasada la ventana, el reuso revoca
 * la familia entera como siempre.
 */
export const REFRESH_REUSE_GRACE_MS = 30_000;

/** Qué pasó al consumir un token: rotó, cayó en la gracia, o es un reuso. */
export type RefreshRotation = "rotated" | "grace" | "reused";

/**
 * f1-auth AD-6: mecánica de rotación de familia de refresh tokens.
 * `markUsedOrRevokeFamily` es el UPDATE condicional atómico —
 * `affectedRows === 0` significa que otro refresh (concurrente o un
 * atacante reusando un token ya rotado) ganó la carrera primero, así que
 * revoca TODA la familia. Cierra la carrera SIN locks ni `SELECT FOR
 * UPDATE`: la atomicidad la da el propio `WHERE used_at IS NULL AND
 * revoked_at IS NULL` del UPDATE.
 *
 * Recibe siempre el `tx` de `withTenantContext` — igual que `AuditService`,
 * nunca abre su propia transacción (regla dura de AD-1).
 */
@Injectable()
export class RefreshTokenService {
  private readonly ttlDays: number;
  private readonly familyMaxDays: number;

  constructor(
    @Inject(CLOCK) private readonly clock: ClockPort,
    configService: ConfigService<Env, true>,
  ) {
    this.ttlDays = configService.get("REFRESH_TOKEN_TTL_DAYS", { infer: true });
    this.familyMaxDays = configService.get("REFRESH_FAMILY_MAX_DAYS", { infer: true });
  }

  /** Sliding window: cada rotación emite un token nuevo con TTL fresco. */
  buildExpiry(): Date {
    return new Date(this.clock.now().getTime() + this.ttlDays * MS_PER_DAY);
  }

  /**
   * Cap absoluto de familia (AD-6): sin esto, una sesión robada y rotada
   * indefinidamente vive para siempre pese al sliding TTL.
   */
  isFamilyOverCap(oldestCreatedAt: Date): boolean {
    const ageMs = this.clock.now().getTime() - oldestCreatedAt.getTime();
    return ageMs > this.familyMaxDays * MS_PER_DAY;
  }

  /**
   * F10-SEC2-15: ¿este token ya usado volvió dentro de la ventana de gracia?
   * Un token revocado nunca cae en la gracia.
   */
  isWithinReuseGrace(usedAt: Date | null, revokedAt: Date | null): boolean {
    if (usedAt === null || revokedAt !== null) return false;
    return this.clock.now().getTime() - usedAt.getTime() <= REFRESH_REUSE_GRACE_MS;
  }

  /**
   * `rotated`: el token seguía vigente y quedó marcado `usedAt`.
   * `grace`: otro lo consumió hace menos de `REFRESH_REUSE_GRACE_MS` (una
   * respuesta perdida o dos pestañas a la vez): el caller emite otro token de
   * la misma familia, sin revocarla.
   * `reused`: alguien más lo consumió antes de la gracia, o ya estaba
   * revocado — la familia entera YA quedó revocada y el caller es
   * responsable de auditar `auth.refresh.reuse_detected` y limpiar la cookie.
   */
  async markUsedOrRevokeFamily(
    tx: Prisma.TransactionClient,
    tokenId: string,
    familyId: string,
  ): Promise<RefreshRotation> {
    const now = this.clock.now();
    const { count } = await tx.refreshToken.updateMany({
      where: { id: tokenId, usedAt: null, revokedAt: null },
      data: { usedAt: now },
    });
    if (count === 1) return "rotated";

    // Perdió la carrera: la otra renovación ya comiteó su `usedAt`, que aquí
    // se lee para decidir si es gracia o robo.
    const actual = await tx.refreshToken.findUnique({
      where: { id: tokenId },
      select: { usedAt: true, revokedAt: true },
    });
    if (actual !== null && this.isWithinReuseGrace(actual.usedAt, actual.revokedAt)) {
      return "grace";
    }
    await this.revokeFamily(tx, familyId);
    return "reused";
  }

  async revokeFamily(tx: Prisma.TransactionClient, familyId: string): Promise<void> {
    await tx.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: this.clock.now() },
    });
  }
}
