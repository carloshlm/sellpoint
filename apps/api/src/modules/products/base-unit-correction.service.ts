import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";
import {
  type BaseUnitCorrectionPreview,
  followBaseUnitChange,
  previewBaseUnitCorrection,
} from "./base-unit";

/**
 * F10-UNITFIX — corregir la unidad base de un producto que ya tiene historial
 * (las reglas y el porqué, en `assertBaseUnitCorrectable`). Es una acción
 * APARTE del formulario: el PATCH y la importación siguen rechazando el cambio
 * con historial, para que una corrección nunca se cuele en un guardado.
 */
@Injectable()
export class BaseUnitCorrectionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  preview(user: AuthUser, productId: string, to: string): Promise<BaseUnitCorrectionPreview> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const current = await tx.product.findFirst({
        where: { id: productId, tenantId: user.tenantId },
        select: { baseUnit: true },
      });
      if (!current) {
        throw new NotFoundException({ message: "products.not_found" });
      }
      return previewBaseUnitCorrection(tx, productId, { from: current.baseUnit, to });
    });
  }

  async correct(user: AuthUser, productId: string, to: string, meta: RequestMeta): Promise<void> {
    await this.prisma.withTenantContext(user.tenantId, async (tx) => {
      // Dos correcciones a la vez sobre el mismo producto se forman en fila:
      // la segunda lee la unidad que dejó la primera, y la auditoría dice
      // «de qué unidad» con la verdad.
      await tx.$queryRaw`SELECT id FROM products WHERE id = ${productId}::uuid FOR UPDATE`;
      const current = await tx.product.findFirst({
        where: { id: productId, tenantId: user.tenantId },
        select: { baseUnit: true },
      });
      if (!current) {
        throw new NotFoundException({ message: "products.not_found" });
      }

      const change = { from: current.baseUnit, to };
      const preview = await previewBaseUnitCorrection(tx, productId, change);

      await tx.product.update({ where: { id: productId }, data: { baseUnit: to } });
      // La presentación base acompaña a la unidad igual que en un cambio sin
      // historial (F10-BULK-14): nombre por omisión y «Solo enteros».
      await followBaseUnitChange(tx, productId, { ...change, locale: user.locale });

      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "products.base_unit_corrected",
        resourceType: "product",
        resourceId: productId,
        before: { baseUnit: change.from },
        after: { baseUnit: to, movements: preview.movements, stock: preview.stock },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    });
  }
}
