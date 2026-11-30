import type { Prisma } from "../../generated/prisma/client";
import type { AuthUser } from "../auth/types/auth-user";

/**
 * F10-CASHCAT-02 — LA regla de qué categorías ve un usuario en la caja. Una
 * sola, para que lo que la caja ofrece y lo que la caja acepta no se separen
 * nunca: la usan `GET /expenses/cashbox/categories` (`forCashbox`) y las tres
 * rutas que registran con una categoría (el pago, la entrada y el retiro).
 *
 * La ve si es de su negocio, está activa, tiene «Desde la caja» Y la ven
 * todos los roles (`cashboxAllRoles`) o ALGUNO de los roles del usuario está
 * en su lista. Sin excepciones por rol: el Administrador también obedece la
 * lista. Si se borró el único rol de una restringida, no la ve nadie.
 *
 * Es un WHERE de Prisma y no un filtro en memoria: el JWT no trae los roles
 * (`AuthUser` solo lleva permisos), así que `user_roles` (N:M) se cruza en la
 * MISMA consulta con un EXISTS. Ni una consulta para cargar los roles antes,
 * ni una por categoría. `roles` tiene RLS por negocio y la consulta corre
 * dentro de `withTenantContext`: un rol de otro negocio nunca empata.
 */
export function cashboxVisibleWhere(
  user: Pick<AuthUser, "tenantId" | "userId">,
): Prisma.ExpenseCategoryWhereInput {
  return {
    tenantId: user.tenantId,
    isActive: true,
    cashboxEnabled: true,
    OR: [
      { cashboxAllRoles: true },
      { cashboxRoles: { some: { role: { users: { some: { userId: user.userId } } } } } },
    ],
  };
}

/**
 * La misma regla para UNA categoría que el cajero manda: `true` si la vería
 * en su lista. Las rutas que registran ya comprobaron antes que existe (404)
 * y su clase (422); esto decide el resto del 422
 * `expenses.category_not_for_cashbox`.
 */
export async function isVisibleAtCashbox(
  tx: Prisma.TransactionClient,
  user: Pick<AuthUser, "tenantId" | "userId">,
  categoryId: string,
): Promise<boolean> {
  const vista = await tx.expenseCategory.findFirst({
    where: { AND: [{ id: categoryId }, cashboxVisibleWhere(user)] },
    select: { id: true },
  });
  return vista !== null;
}
