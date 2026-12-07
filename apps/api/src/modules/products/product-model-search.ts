import type { Prisma } from "../../generated/prisma/client";

/**
 * F10-VARIANT-14 — qué modelos encuentra un texto: el nombre o el código lo
 * contienen, sin distinguir mayúsculas, y sin los archivados salvo que se
 * pidan. Es UNA regla para dos lugares:
 *
 * - el listado de modelos (`GET /product-models`), que la caja usa para pintar
 *   arriba el renglón del modelo con «Elegir»;
 * - la búsqueda de la caja con `groupModels`, que deja fuera las variantes de
 *   esos mismos modelos.
 *
 * Si las dos se separaran, una variante podría quedar escondida sin su modelo
 * a la vista, y la caja ya no tendría cómo venderla buscándola por nombre.
 */
export function modelSearchWhere(
  tenantId: string,
  needle: string | undefined,
  includeArchived = false,
): Prisma.ProductModelWhereInput {
  const aguja = needle?.trim();
  return {
    tenantId,
    ...(includeArchived ? {} : { archivedAt: null }),
    ...(aguja
      ? {
          OR: [
            { name: { contains: aguja, mode: "insensitive" } },
            { code: { contains: aguja, mode: "insensitive" } },
          ],
        }
      : {}),
  };
}

/** El orden del listado de modelos: el mismo en la pantalla de Productos y en la caja. */
export const MODEL_SEARCH_ORDER: Prisma.ProductModelOrderByWithRelationInput[] = [
  { name: "asc" },
  { id: "asc" },
];
