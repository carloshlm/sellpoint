import { Injectable } from "@nestjs/common";
import type { PasskeyRescueInput } from "@sellpoint/shared";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import { PasskeysService } from "../auth/passkeys/passkeys.service";
import type { AuthUser } from "../auth/types/auth-user";
import { auditAsOperator } from "./operator-audit";
import { platformAdminActor } from "./platform-actor";

/**
 * F10-PASSKEY — el rescate del último administrador: perdió su passkey y sus
 * códigos, y en su negocio no hay nadie más que se la pueda quitar. Lo pide a
 * soporte y se le quita desde el backoffice, con motivo obligatorio.
 *
 * Queda en las dos bitácoras: la de su negocio (lo que le pasó a la cuenta) y
 * la del operador (quién lo hizo y por qué).
 */
@Injectable()
export class PasskeyRescueService {
  constructor(
    private readonly passkeys: PasskeysService,
    private readonly auditService: AuditService,
  ) {}

  reset(
    admin: AuthUser,
    tenantId: string,
    userId: string,
    { reason }: PasskeyRescueInput,
    meta: RequestMeta,
  ) {
    return this.passkeys.resetOf(platformAdminActor(tenantId, admin), userId, meta, {
      record: (tx, removed) =>
        auditAsOperator(this.auditService, tx, admin, {
          action: "admin.passkeys_reset",
          tenantId,
          before: { userId, passkeys: removed },
          after: { userId, passkeys: 0, reason },
          meta,
        }),
    });
  }
}
