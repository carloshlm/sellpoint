import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Reflector } from "@nestjs/core";
import { type ModuleKey, VIEW_AS_BLOCKED_MODULES } from "@sellpoint/shared";
import type { Env } from "../../../config/env.schema";
import { PrismaService } from "../../../infrastructure/prisma/prisma.service";
import type { AuthUser } from "../../auth/types/auth-user";
import { REQUIRES_MODULE_KEY } from "../decorators/requires-module.decorator";
import { holdsPlatformAdminKeys } from "./platform-admin-keys";

type AuthenticatedRequest = { method: string; user?: AuthUser };

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * «Ver como este usuario» (2026-12-20) — lo que hace que la vista sea de SOLO
 * LECTURA. Corre en todas las rutas, justo después de `JwtAuthGuard`, y no se
 * apoya en el rol de la persona vista ni en el plan de su negocio: el plan
 * vencido también es «solo lectura», pero deja vender y abrir caja.
 *
 *  1. Una sesión normal pasa sin que se consulte nada.
 *  2. Lo que no sea GET, HEAD u OPTIONS → 403. Es una lista de lo PERMITIDO:
 *     un método nuevo nace rechazado. Vale también en rutas `@Public()` y
 *     `@AllowedInFreeTier()`.
 *  3. Los módulos de `VIEW_AS_BLOCKED_MODULES` (el Consultorio) → 403 aunque
 *     sea una lectura.
 *  4. El operador tiene que seguir siéndolo: se consulta en cada petición, igual
 *     que en el backoffice. Si perdió una llave → 401 y la vista termina.
 *
 * ⚠ La regla 2 descansa en que un GET no escribe datos del negocio (revisado en
 * las 170 rutas GET que había el 2026-12-20; solo tocan cachés). Un GET que
 * escriba rompería la promesa de la vista: que sea un POST.
 */
@Injectable()
export class ViewAsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService<Env, true>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const { method, user } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!user?.viewAs) {
      return true;
    }

    if (!READ_METHODS.has(method)) {
      throw new ForbiddenException({ message: "auth.view_as_read_only" });
    }

    const moduleKey = this.reflector.getAllAndOverride<ModuleKey | undefined>(REQUIRES_MODULE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (moduleKey && VIEW_AS_BLOCKED_MODULES.includes(moduleKey)) {
      throw new ForbiddenException({ message: "auth.view_as_module_blocked" });
    }

    const { adminId, adminTenantId } = user.viewAs;
    const vigente = await holdsPlatformAdminKeys(this.prisma, this.configService, {
      userId: adminId,
      tenantId: adminTenantId,
    });
    if (!vigente) {
      throw new UnauthorizedException({ message: "auth.view_as_ended" });
    }

    return true;
  }
}
