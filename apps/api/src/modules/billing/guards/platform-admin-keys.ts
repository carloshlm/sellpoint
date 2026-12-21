import type { ConfigService } from "@nestjs/config";
import { platformAdminEmails } from "../../../common/config/platform-admin-emails";
import type { Env } from "../../../config/env.schema";
import type { PrismaService } from "../../../infrastructure/prisma/prisma.service";

/**
 * Las CUATRO llaves del administrador de plataforma (F7-ADMIN-01), leídas de la
 * base en el momento: el flag, el correo en la whitelist del env, la cuenta
 * activa y el correo verificado. Las preguntan `PlatformAdminGuard` (la puerta
 * del backoffice) y `ViewAsGuard` (que la vista siga siendo de un operador).
 */
export async function holdsPlatformAdminKeys(
  prisma: PrismaService,
  configService: ConfigService<Env, true>,
  { userId, tenantId }: { userId: string; tenantId: string },
): Promise<boolean> {
  const whitelist = platformAdminEmails(configService);

  const fila = await prisma.withTenantContext(tenantId, (tx) =>
    tx.user.findUnique({
      where: { id: userId },
      select: { isPlatformAdmin: true, email: true, status: true, emailVerifiedAt: true },
    }),
  );

  if (!fila) {
    return false;
  }
  return (
    fila.isPlatformAdmin &&
    whitelist.includes(fila.email.toLowerCase()) &&
    fila.status === "active" &&
    fila.emailVerifiedAt !== null
  );
}
