import { HttpException, Injectable } from "@nestjs/common";
import type { Locale } from "@sellpoint/shared";
import { I18nService } from "nestjs-i18n";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";
import { ProductsService } from "./products.service";

export interface DeactivatedProduct {
  id: string;
  sku: string;
  name: string;
}

export interface RejectedProduct {
  id: string;
  /** `null` solo si el producto no existe (o es de otro negocio, que es lo mismo). */
  sku: string | null;
  name: string | null;
  /** La clave del rechazo, y su texto en el idioma de quien lo pide. */
  code: string;
  message: string;
  /** Dónde quedan existencias, si el motivo es ese. */
  warehouses?: { name: string; quantity: string }[];
}

export interface DeactivateProductsResult {
  deactivated: DeactivatedProduct[];
  rejected: RejectedProduct[];
}

/** El cuerpo de los rechazos de `ProductsService.update`. */
interface RejectionBody {
  message?: string;
  args?: Record<string, unknown>;
  warehouses?: { name: string; quantity: string }[];
}

/**
 * S7.3 — desactivar varios productos de una vez.
 *
 * NO es otro camino: cada uno pasa por `ProductsService.update`, el mismo de
 * la ficha y del listado, con su regla (existencias en cero en TODAS las
 * sucursales) y su rastro. Aquí solo se recorre la lista.
 *
 * Cada producto va en SU transacción, y uno que no se puede no detiene a los
 * demás: quien eligió veinte agotados y uno tiene piezas en otra sucursal
 * quiere los otros diecinueve fuera, y saber cuál faltó.
 */
@Injectable()
export class DeactivateProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly products: ProductsService,
    private readonly i18n: I18nService,
  ) {}

  async run(
    user: AuthUser,
    ids: readonly string[],
    meta: RequestMeta,
    locale: Locale,
  ): Promise<DeactivateProductsResult> {
    // Los nombres se leen antes: un rechazo se dice por nombre, y el error de
    // `update` no lo trae.
    const known = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      tx.product.findMany({
        where: { tenantId: user.tenantId, id: { in: [...ids] } },
        select: { id: true, sku: true, name: true },
      }),
    );
    const byId = new Map(known.map((product) => [product.id, product]));

    const result: DeactivateProductsResult = { deactivated: [], rejected: [] };
    // De uno en uno y no en paralelo: cien transacciones a la vez dejarían a
    // las cajas sin conexiones.
    for (const id of ids) {
      try {
        const { sku, name } = await this.products.update(user, id, { isActive: false }, meta);
        result.deactivated.push({ id, sku, name });
      } catch (error) {
        // Solo un rechazo de regla (404, 409…) es de ESE producto. Una falla
        // nuestra no se disfraza de «este no se pudo».
        if (!(error instanceof HttpException) || error.getStatus() >= 500) {
          throw error;
        }
        const { message, args, warehouses } = error.getResponse() as RejectionBody;
        const code = message ?? "products.invalid_body";
        result.rejected.push({
          id,
          sku: byId.get(id)?.sku ?? null,
          name: byId.get(id)?.name ?? null,
          code,
          message: String(this.i18n.translate(code, { lang: locale, ...(args && { args }) })),
          ...(warehouses !== undefined && { warehouses }),
        });
      }
    }
    return result;
  }
}
