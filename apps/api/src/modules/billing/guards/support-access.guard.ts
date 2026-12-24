import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { type ModuleKey, SUPPORT_BLOCKED_MODULES } from "@sellpoint/shared";
import { PrismaService } from "../../../infrastructure/prisma/prisma.service";
import type { AuthUser } from "../../auth/types/auth-user";
import { REQUIRES_MODULE_KEY } from "../decorators/requires-module.decorator";

/**
 * El usuario de soporte de SellPointy no abre los módulos de
 * `SUPPORT_BLOCKED_MODULES` (el Consultorio), ni para leer ni para escribir
 * (Carlos, 2026-12-24). Es la misma regla que `ViewAsGuard` pone en la vista,
 * para cuando soporte entra con un usuario propio en el negocio.
 *
 * No se quita el permiso del rol: con los permisos se decide también a quién
 * puede invitar o editar, y soporte tiene que poder ayudar con los usuarios.
 *
 * La marca se consulta en cada petición, y solo en las rutas de esos módulos:
 * así, marcar a alguien le cierra el Consultorio aunque ya tuviera la sesión
 * abierta. Si el usuario ya no existe, tampoco pasa.
 */
@Injectable()
export class SupportAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const moduleKey = this.reflector.getAllAndOverride<ModuleKey | undefined>(REQUIRES_MODULE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const { user } = context.switchToHttp().getRequest<{ user?: AuthUser }>();
    if (!user || !moduleKey || !SUPPORT_BLOCKED_MODULES.includes(moduleKey)) {
      return true;
    }

    const row = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      tx.user.findUnique({ where: { id: user.userId }, select: { isSupport: true } }),
    );
    if (!row || row.isSupport) {
      throw new ForbiddenException({ message: "auth.support_module_blocked" });
    }
    return true;
  }
}
