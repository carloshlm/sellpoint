import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Env } from "../../../config/env.schema";
import type { Prisma } from "../../../generated/prisma/client";
import { CLOCK, type ClockPort } from "../../../infrastructure/clock/clock.port";
import { IpCountryService } from "../../../infrastructure/geo/ip-country.service";
import { PrismaService } from "../../../infrastructure/prisma/prisma.service";
import { PermEpochService } from "../../../infrastructure/redis/perm-epoch.service";
import { AuditService } from "../../audit/audit.service";
import type { RequestMeta } from "../auth.service";
import { AuthRepository } from "../repositories/auth.repository";
import { OneTimeTokenService } from "../services/one-time-token.service";
import { resolveOwnFamilyId } from "../services/own-family";
import type { AuthUser } from "../types/auth-user";
import { groupSessionsByFamily, type SessionSummary } from "./session-list";

/** Lo que tarda de más un reloj o un viaje a Redis: la marca no puede vencer antes que el token. */
const ACCESS_TTL_MARGIN_SECONDS = 60;

/**
 * F10-SESS — ver dónde está abierta una cuenta y cerrarla desde lejos. Cada quien
 * las suyas («Mi perfil»), y quien administra usuarios las de su gente.
 *
 * Cerrar son dos cortes: la familia de refresh se revoca en la base, con la
 * persona tomada para que ninguna se abra o se renueve en medio, y el acceso ya
 * emitido se marca en Redis (`cutAccess`), siempre DESPUÉS de guardar.
 */
@Injectable()
export class SessionsService {
  private readonly accessTtlSeconds: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly authRepository: AuthRepository,
    private readonly oneTimeTokenService: OneTimeTokenService,
    private readonly auditService: AuditService,
    private readonly permEpochService: PermEpochService,
    private readonly ipCountry: IpCountryService,
    @Inject(CLOCK) private readonly clock: ClockPort,
    configService: ConfigService<Env, true>,
  ) {
    this.accessTtlSeconds =
      configService.get("JWT_ACCESS_TTL_MIN", { infer: true }) * 60 + ACCESS_TTL_MARGIN_SECONDS;
  }

  // ── Las propias ──────────────────────────────────────────────────────────

  async listOwn(user: AuthUser, refreshToken: string | undefined): Promise<SessionSummary[]> {
    const current = await this.currentFamilyId(user, refreshToken);
    return this.prisma.withTenantContext(user.tenantId, (tx) =>
      this.read(tx, user.userId, current),
    );
  }

  /** La actual no: para esa está «Cerrar sesión», que además borra la cookie. */
  async closeOwn(
    user: AuthUser,
    familyId: string,
    refreshToken: string | undefined,
    meta: RequestMeta,
  ): Promise<SessionSummary[]> {
    const current = await this.currentFamilyId(user, refreshToken);
    if (familyId === current) {
      throw new ConflictException({ message: "auth.session_is_current" });
    }
    return this.closeAndList(user.tenantId, user.userId, current, async (tx) => {
      const closed = await this.close(tx, user.userId, { familyId });
      if (closed.length === 0) {
        throw new NotFoundException({ message: "auth.session_not_found" });
      }
      await this.audit(tx, user, user.userId, "auth.session.closed", closed, meta);
      return closed;
    });
  }

  async closeOthers(
    user: AuthUser,
    refreshToken: string | undefined,
    meta: RequestMeta,
  ): Promise<SessionSummary[]> {
    const current = await this.currentFamilyId(user, refreshToken);
    return this.closeAndList(user.tenantId, user.userId, current, async (tx) => {
      const closed = await this.close(
        tx,
        user.userId,
        current ? { familyId: { not: current } } : {},
      );
      await this.audit(tx, user, user.userId, "auth.session.others_closed", closed, meta);
      return closed;
    });
  }

  // ── Las de su gente ──────────────────────────────────────────────────────

  /**
   * Las del usuario de soporte de SellPointy no: el negocio no ve desde dónde
   * entra (F10-SIGNINS-02). Se responde que no se muestran, no una lista vacía,
   * que se leería como que no hay ninguna.
   */
  listOf(actor: AuthUser, userId: string): Promise<SessionSummary[]> {
    return this.prisma.withTenantContext(actor.tenantId, async (tx) => {
      const { isSupport } = await this.findPerson(tx, userId);
      if (isSupport) {
        throw new ForbiddenException({ message: "users.support_sessions_hidden" });
      }
      return this.read(tx, userId, actor.sessionId ?? null);
    });
  }

  /**
   * Una, o todas si no se dice cuál. Sin mirar si esa persona puede más: cerrar
   * una sesión no quita ni da permisos, y suspenderla, que hace más, tampoco lo
   * mira. Las de soporte también se cierran, sin decir cuáles quedan.
   */
  async closeOf(
    actor: AuthUser,
    userId: string,
    familyId: string | null,
    meta: RequestMeta,
  ): Promise<SessionSummary[]> {
    if (actor.userId === userId) {
      throw new ConflictException({ message: "users.cannot_close_own_sessions" });
    }
    let hidden = false;
    const left = await this.closeAndList(actor.tenantId, userId, null, async (tx) => {
      hidden = (await this.findPerson(tx, userId)).isSupport;
      const closed = await this.close(tx, userId, familyId ? { familyId } : {});
      if (familyId && closed.length === 0) {
        throw new NotFoundException({ message: "auth.session_not_found" });
      }
      const action = familyId ? "user.session_closed" : "user.sessions_closed";
      await this.audit(tx, actor, userId, action, closed, meta);
      return closed;
    });
    return hidden ? [] : left;
  }

  // ── Para quien ya tiene su transacción (suspender) ───────────────────────

  /** Cierra todas. Devuelve cuáles, para `cutAccess` después de guardar. */
  closeAll(tx: Prisma.TransactionClient, userId: string): Promise<string[]> {
    return this.close(tx, userId, {});
  }

  /** Sin esperar los quince minutos del acceso vigente. */
  cutAccess(familyIds: string[]): Promise<void> {
    return this.permEpochService.closeSessions(familyIds, this.accessTtlSeconds);
  }

  // ── Por dentro ───────────────────────────────────────────────────────────

  private async closeAndList(
    tenantId: string,
    userId: string,
    currentFamilyId: string | null,
    close: (tx: Prisma.TransactionClient) => Promise<string[]>,
  ): Promise<SessionSummary[]> {
    const { closed, list } = await this.prisma.withTenantContext(tenantId, async (tx) => {
      const families = await close(tx);
      return { closed: families, list: await this.read(tx, userId, currentFamilyId) };
    });
    await this.cutAccess(closed);
    return list;
  }

  private async close(
    tx: Prisma.TransactionClient,
    userId: string,
    which: Pick<Prisma.RefreshTokenWhereInput, "familyId">,
  ): Promise<string[]> {
    await this.authRepository.blockNewSessions(tx, userId);
    const now = this.clock.now();
    const open = await tx.refreshToken.findMany({
      where: { userId, ...which, revokedAt: null, expiresAt: { gt: now } },
      distinct: ["familyId"],
      select: { familyId: true },
    });
    const familyIds = open.map(({ familyId }) => familyId);
    await tx.refreshToken.updateMany({
      where: { userId, familyId: { in: familyIds }, revokedAt: null },
      data: { revokedAt: now },
    });
    return familyIds;
  }

  /** Todas las filas vivas de cada familia: la rotación crea varias. */
  private async read(
    tx: Prisma.TransactionClient,
    userId: string,
    currentFamilyId: string | null,
  ): Promise<SessionSummary[]> {
    const rows = await tx.refreshToken.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: this.clock.now() } },
      select: {
        familyId: true,
        createdAt: true,
        expiresAt: true,
        userAgent: true,
        ip: true,
        device: { select: { name: true } },
      },
    });
    return groupSessionsByFamily(rows, currentFamilyId, (ip) => this.ipCountry.lookup(ip));
  }

  /** `refresh_tokens` no tiene RLS: que la persona sea de este negocio se revisa aquí. */
  private async findPerson(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<{ isSupport: boolean }> {
    const person = await tx.user.findUnique({
      where: { id: userId },
      select: { isSupport: true },
    });
    if (!person) {
      throw new NotFoundException({ message: "users.not_found" });
    }
    return person;
  }

  /** Por el token; por la cookie, si se firmó antes de que llevara la sesión. */
  private async currentFamilyId(
    user: AuthUser,
    refreshToken: string | undefined,
  ): Promise<string | null> {
    return (
      user.sessionId ??
      resolveOwnFamilyId(this.authRepository, this.oneTimeTokenService, refreshToken, user.userId)
    );
  }

  private audit(
    tx: Prisma.TransactionClient,
    actor: AuthUser,
    userId: string,
    action: string,
    familyIds: string[],
    meta: RequestMeta,
  ): Promise<void> {
    return this.auditService.record(tx, {
      tenantId: actor.tenantId,
      userId: actor.userId,
      action,
      resourceType: "user",
      resourceId: userId,
      after: { sessions: familyIds },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  }
}
