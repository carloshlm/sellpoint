import { Injectable } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client";
import type { PlanLimitDimension } from "./decorators/check-plan-limit.decorator";
import { EntitlementsService } from "./entitlements.service";
import { PlanRequiredException } from "./plan-required.exception";

/**
 * F10-SEC2-18 — el límite del plan, contado DENTRO de la transacción que ocupa
 * el lugar.
 *
 * El `@CheckPlanLimit` del guard cuenta antes de entrar al servicio y fuera de
 * su transacción: dos altas a la vez veían el mismo conteo y pasaban las dos
 * por el último lugar libre. Y reactivar o importar no pasaban por él. Este
 * servicio es la cuenta que vale: toma un candado por negocio y dimensión
 * (`pg_advisory_xact_lock`, se suelta solo al terminar la transacción), cuenta
 * lo que ya ocupa lugar y rechaza si lo que se agrega no cabe.
 *
 * Con el aislamiento por omisión (READ COMMITTED), la consulta que cuenta
 * corre DESPUÉS de obtener el candado, así que ve lo que confirmó quien lo
 * tenía antes.
 *
 * Qué ocupa lugar es lo mismo que contaba el guard: los usuarios que no están
 * suspendidos (los invitados sí) y las sucursales activas. NULL = ilimitado,
 * ni se cuenta ni se bloquea.
 */
@Injectable()
export class PlanLimitService {
  constructor(private readonly entitlements: EntitlementsService) {}

  async assertRoomFor(
    tx: Prisma.TransactionClient,
    tenantId: string,
    dimension: PlanLimitDimension,
    adding = 1,
  ): Promise<void> {
    if (adding <= 0) {
      return;
    }
    const { maxUsers, maxWarehouses } = await this.entitlements.resolve(tenantId);
    const limit = dimension === "users" ? maxUsers : maxWarehouses;
    if (limit === null) {
      return;
    }

    const clave = `plan-limit:${dimension}:${tenantId}`;
    await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${clave}, 0))`;

    const current =
      dimension === "users"
        ? await tx.user.count({ where: { tenantId, status: { not: "suspended" } } })
        : await tx.warehouse.count({ where: { tenantId, isActive: true } });

    if (current + adding > limit) {
      throw new PlanRequiredException(
        dimension === "users" ? "billing.user_limit_reached" : "billing.warehouse_limit_reached",
        { limit },
      );
    }
  }
}
