import type { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";

/**
 * Registra en la bitácora del negocio del OPERADOR, no en la del negocio
 * mirado: la de éste se borra con él, y lo que hizo el operador tiene que
 * sobrevivir. Va en la MISMA transacción que el cambio, por eso mueve el
 * contexto de RLS (`audit_logs` exige que `tenant_id` sea el del contexto): lo
 * que se lea después en esa transacción es del operador.
 */
export async function auditAsOperator(
  auditService: AuditService,
  tx: Parameters<AuditService["record"]>[0],
  admin: AuthUser,
  entrada: {
    action: string;
    tenantId: string;
    before?: Record<string, unknown>;
    after: Record<string, unknown>;
    meta: RequestMeta;
  },
): Promise<void> {
  await tx.$executeRaw`SELECT set_config('app.tenant_id', ${admin.tenantId}::text, true)`;
  await auditService.record(tx, {
    tenantId: admin.tenantId,
    userId: admin.userId,
    action: entrada.action,
    resourceType: "tenant",
    resourceId: entrada.tenantId,
    before: entrada.before as never,
    after: entrada.after as never,
    ip: entrada.meta.ip,
    userAgent: entrada.meta.userAgent,
  });
}
