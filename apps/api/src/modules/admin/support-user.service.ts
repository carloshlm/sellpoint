import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";
import { auditAsOperator } from "./operator-audit";

export interface SupportUserView {
  id: string;
  isSupport: boolean;
}

/**
 * F10-SIGNINS-02 — quién es de soporte en un negocio. Sus accesos dejan de salir
 * en los «Inicios de sesión» que ve el negocio, así que solo se marca desde el
 * backoffice: si el negocio pudiera, un administrador escondería a un empleado.
 */
@Injectable()
export class SupportUserService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async set(
    admin: AuthUser,
    tenantId: string,
    userId: string,
    isSupport: boolean,
    meta: RequestMeta,
  ): Promise<SupportUserView> {
    await this.prisma.withTenantContext(tenantId, async (tx) => {
      const { count } = await tx.user.updateMany({
        where: { id: userId, tenantId, isSupport: !isSupport },
        data: { isSupport },
      });
      if (count === 0) {
        // Ya estaba así, y no hay nada que registrar; o no es de este negocio.
        const user = await tx.user.findFirst({
          where: { id: userId, tenantId },
          select: { id: true },
        });
        if (!user) {
          throw new NotFoundException({ message: "users.not_found" });
        }
        return;
      }
      await auditAsOperator(this.auditService, tx, admin, {
        action: isSupport ? "admin.support_user_marked" : "admin.support_user_unmarked",
        tenantId,
        before: { userId, isSupport: !isSupport },
        after: { userId, isSupport },
        meta,
      });
    });
    return { id: userId, isSupport };
  }
}
