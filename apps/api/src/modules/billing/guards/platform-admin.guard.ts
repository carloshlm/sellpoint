import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Env } from "../../../config/env.schema";
import { PrismaService } from "../../../infrastructure/prisma/prisma.service";
import type { AuthUser } from "../../auth/types/auth-user";
import { holdsPlatformAdminKeys } from "./platform-admin-keys";

type AuthenticatedRequest = { user?: AuthUser };

/**
 * F7-ADMIN-01 — la puerta del backoffice de la plataforma: CUATRO llaves en
 * AND. No existe SuperAdmin (los roles son POR tenant), así que el plano de
 * administración del dueño se gatea con:
 *
 *   users.is_platform_admin  Y  email ∈ BILLING_ADMIN_EMAILS (env)
 *   Y  status = active       Y  email verificado
 *
 * Dos llaves de fondo para que ninguna falla baste sola: un UPDATE malicioso
 * al flag no sirve sin la whitelist del env, y un email reasignado en la
 * whitelist no sirve sin el flag. El flag NO viaja en el JWT a propósito: un
 * token de 15 minutos conservaría el privilegio tras revocarlo — se consulta
 * por PK en cada request, y solo /admin/* paga esa query.
 */
@Injectable()
export class PlatformAdminGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService<Env, true>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;
    // Un token de «Ver como» lleva la identidad de la persona vista: por
    // construcción no abre el backoffice, sea de quien sea.
    if (
      !user ||
      user.viewAs ||
      !(await holdsPlatformAdminKeys(this.prisma, this.configService, user))
    ) {
      throw new ForbiddenException({ message: "billing.not_platform_admin" });
    }

    return true;
  }
}
