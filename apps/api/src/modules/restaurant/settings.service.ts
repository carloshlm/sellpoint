import { Injectable } from "@nestjs/common";
import {
  businessTypeHasTrait,
  DEFAULT_RESTAURANT_SETTINGS,
  type RestaurantSettings,
  type RestaurantSettingsView,
} from "@sellpoint/shared";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";
import { findAvailableChannel } from "../pos/sale-channels.service";
import type { RestaurantSettingsUpdateDto } from "./dto/settings.dto";

/**
 * F9-RESTO-07 — la configuración del restaurante: si la cuenta se lleva por
 * persona y con qué canal registra la caja lo que se cobra en mesa. Molde:
 * `medical-clinic/settings.service.ts`.
 *
 * Una fila por negocio. `get` no la crea: sin fila responde los valores de
 * fábrica (`DEFAULT_RESTAURANT_SETTINGS`, los mismos que la columna), así que
 * «nunca configuré» y «configuré y no toqué nada» son lo mismo. `update` hace
 * upsert, audita el antes y el después, y exige que el canal de mesa sea un
 * canal ACTIVO de este negocio (`findAvailableChannel`, 422 si no): un id de
 * otro negocio no existe aquí.
 */
@Injectable()
export class RestaurantSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  /**
   * La configuración y `offered` (F9-RESTO-34): si Mi perfil le ofrece la
   * tarjeta al negocio. Se pregunta por el RASGO del tipo, nunca por su código
   * (`businessTypeHasTrait`, F10-BIZTYPE-07); las mesas dadas de alta solo se
   * buscan si ni el tipo ni el interruptor ya lo dijeron.
   */
  async get(user: AuthUser): Promise<RestaurantSettingsView> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const configuracion = await this.leer(tx, user.tenantId);
      const negocio = await tx.tenant.findUniqueOrThrow({
        where: { id: user.tenantId },
        select: { businessType: true, usesRestaurant: true },
      });
      const offered =
        businessTypeHasTrait(negocio.businessType, "tableService") ||
        negocio.usesRestaurant ||
        (await tx.restaurantTable.findFirst({
          where: { tenantId: user.tenantId },
          select: { id: true },
        })) !== null;
      return { ...configuracion, offered };
    });
  }

  /**
   * La lectura dentro de una transacción ajena: pedir la cuenta (F9-RESTO-14)
   * toma el canal de mesa en la suya.
   */
  async leer(tx: Prisma.TransactionClient, tenantId: string): Promise<RestaurantSettings> {
    const fila = await tx.restaurantSettings.findUnique({ where: { tenantId } });
    return fila === null ? { ...DEFAULT_RESTAURANT_SETTINGS } : toView(fila);
  }

  async update(
    user: AuthUser,
    input: RestaurantSettingsUpdateDto,
    meta: RequestMeta,
  ): Promise<RestaurantSettings> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      if (input.dineInChannelId != null) {
        await findAvailableChannel(tx, user.tenantId, input.dineInChannelId);
      }
      const antes = await this.leer(tx, user.tenantId);
      const fila = await tx.restaurantSettings.upsert({
        where: { tenantId: user.tenantId },
        create: { tenantId: user.tenantId, ...input, updatedBy: user.userId },
        update: { ...input, updatedBy: user.userId },
      });
      const despues = toView(fila);
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "restaurant.settings.update",
        resourceType: "restaurant_settings",
        resourceId: user.tenantId,
        before: { ...antes },
        after: { ...despues },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return despues;
    });
  }
}

function toView(fila: RestaurantSettings): RestaurantSettings {
  return { useSeats: fila.useSeats, dineInChannelId: fila.dineInChannelId };
}
