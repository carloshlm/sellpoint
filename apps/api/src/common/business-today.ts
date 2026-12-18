import { localCalendarDate, lotExpiryToday } from "@sellpoint/shared";
import type { Prisma } from "../generated/prisma/client";

/**
 * El «hoy» del calendario del NEGOCIO (`tenants.timezone`), nunca el UTC del
 * servidor: a las 11 de la noche en Ciudad de México, «hoy» en UTC ya es
 * mañana y una factura del día rebotaría sin razón. Lo comparten Compras,
 * Órdenes de compra y Gastos para «esta fecha no puede ser de mañana»; vive en
 * `common` porque saber qué día es hoy no es asunto de ningún módulo en
 * particular.
 */
export async function hoyDelNegocio(
  tx: Prisma.TransactionClient,
  tenantId: string,
): Promise<string> {
  return localCalendarDate(await zonaDelNegocio(tx, tenantId), new Date());
}

/**
 * El mismo «hoy», como lo cuenta una caducidad (`lotExpiryToday`): la fecha a
 * medianoche UTC, igual que la columna DATE `expires_at` que devuelve Prisma.
 * Con él deciden qué lote ya venció la venta (FEFO), las entradas, las
 * existencias y «próximos a vencer» (Carlos, 2026-12-18: antes era el día de
 * UTC, y desde las 18:00 de CDMX un lote que caducaba ese día ya contaba como
 * vencido).
 */
export async function hoyDeCaducidad(
  tx: Prisma.TransactionClient,
  tenantId: string,
): Promise<Date> {
  return lotExpiryToday(await zonaDelNegocio(tx, tenantId));
}

async function zonaDelNegocio(tx: Prisma.TransactionClient, tenantId: string): Promise<string> {
  const negocio = await tx.tenant.findUnique({
    where: { id: tenantId },
    select: { timezone: true },
  });
  return negocio?.timezone ?? "UTC";
}
