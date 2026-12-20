import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from "@nestjs/common";
import type { Request } from "express";
import { finalize, type Observable } from "rxjs";
import type { AuthUser } from "../auth/types/auth-user";
import { FloorMemo } from "./floor-memo";

/** Los métodos que solo leen: no cambian el salón y no tiran nada. */
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * F10-SEC2-17 — lo que escribe el restaurante tira las lecturas del salón de
 * su negocio (`FloorMemo`) en cuanto termina.
 *
 * Va en los controllers que cambian lo que pinta el salón (mesas, cuentas y
 * cuentas a pagar), a nivel de clase: una ruta que escriba y se agregue
 * mañana queda cubierta sin acordarse de nada.
 *
 * Corre al TERMINAR la escritura (bien o con error), cuando su transacción ya
 * se confirmó o se deshizo: quien hizo el cambio lo ve en su siguiente
 * lectura. Una lectura que empezó antes y siga calculando ya no queda
 * guardada, porque se tira junto con las demás.
 */
@Injectable()
export class InvalidateFloorMemoInterceptor implements NestInterceptor {
  constructor(private readonly floorMemo: FloorMemo) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const tenantId = req.user?.tenantId;
    if (READ_METHODS.has(req.method) || tenantId === undefined) {
      return next.handle();
    }
    return next.handle().pipe(finalize(() => this.floorMemo.invalidate(tenantId)));
  }
}
