import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { VIEW_AS_BLOCKED_MODULES, VIEW_AS_TTL_MIN, type ViewAsInput } from "@sellpoint/shared";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import { AuthRepository } from "../auth/repositories/auth.repository";
import { TokenService } from "../auth/services/token.service";
import type { AuthUser } from "../auth/types/auth-user";
import { auditAsOperator } from "./operator-audit";

export interface ViewAsSession {
  accessToken: string;
  expiresAt: string;
}

/**
 * «Ver como este usuario» (Carlos, 2026-12-20): emite el token con el que el
 * operador del backoffice abre la aplicación como la ve una persona.
 *
 * Es SOLO un access token: sin refresh token no hay sesión que aparezca en
 * «Sesiones activas» de esa persona, ni forma de renovar la vista. Que no pueda
 * escribir lo garantiza `ViewAsGuard`, no los permisos que lleva.
 *
 * Queda en la bitácora del operador en la misma transacción que lee a la
 * persona: si no se pudo registrar, no hay token.
 */
@Injectable()
export class ViewAsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly authRepository: AuthRepository,
    private readonly tokenService: TokenService,
  ) {}

  async start(
    admin: AuthUser,
    tenantId: string,
    userId: string,
    { reason }: ViewAsInput,
    meta: RequestMeta,
  ): Promise<ViewAsSession> {
    const negocio = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { suspendedAt: true },
    });
    if (!negocio) {
      throw new NotFoundException({ message: "billing.tenant_not_found" });
    }
    if (negocio.suspendedAt) {
      throw new ConflictException({ message: "admin.view_as_tenant_suspended" });
    }

    return this.prisma.withTenantContext(tenantId, async (tx) => {
      const persona = await this.authRepository.findUserById(tx, userId);
      if (!persona) {
        throw new NotFoundException({ message: "users.not_found" });
      }
      if (persona.isPlatformAdmin) {
        throw new ConflictException({ message: "admin.view_as_platform_admin" });
      }
      if (persona.status !== "active") {
        throw new ConflictException({ message: "admin.view_as_user_not_active" });
      }

      const accessToken = this.tokenService.signAccessToken(
        {
          sub: persona.id,
          tenantId,
          permissions: withoutBlockedModules(
            await this.authRepository.resolvePermissionCodes(tx, persona.id),
          ),
          locale: persona.locale === "en" ? "en" : "es",
          viewAs: { adminId: admin.userId, adminTenantId: admin.tenantId },
        },
        { ttlMin: VIEW_AS_TTL_MIN },
      );
      const { exp } = this.tokenService.verifyAccessToken(accessToken);
      const expiresAt = new Date(exp * 1000).toISOString();

      await auditAsOperator(this.auditService, tx, admin, {
        action: "admin.view_as_started",
        tenantId,
        after: { userId: persona.id, email: persona.email, reason, expiresAt },
        meta,
      });

      return { accessToken, expiresAt };
    });
  }
}

/** El guard ya rechaza esas rutas; sin el permiso, además, el menú no las ofrece. */
function withoutBlockedModules(codes: string[]): string[] {
  return codes.filter(
    (code) => !VIEW_AS_BLOCKED_MODULES.some((moduleKey) => code.startsWith(`${moduleKey}:`)),
  );
}
