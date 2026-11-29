import { ConflictException } from "@nestjs/common";
import { FOLIO_PREFIX_SETS, type Locale } from "@sellpoint/shared";
import type { Prisma } from "../../generated/prisma/client";

type Tx = Prisma.TransactionClient;

/** La mesa con su candado: lo que abrir, mover, unir y separar revalidan bajo él. */
export interface MesaBloqueada {
  id: string;
  warehouseId: string;
  isActive: boolean;
  /** F9-RESTO-36 — la cuenta a la que está unida; puede ser un puntero viejo (cuenta ya no abierta). */
  joinedToOrderId: string | null;
}

interface FilaMesa {
  id: string;
  warehouse_id: string;
  is_active: boolean;
  joined_to_order_id: string | null;
}

/**
 * F9-RESTO-36 — la fila de la mesa con `FOR UPDATE`.
 *
 * ── El orden de los candados del módulo ────────────────────────────────
 *
 * Cotizaciones (`tomarCotizaciones`) → cuentas (`bloquearCuenta`, varias en
 * orden de id) → mesa. Abrir no toma ninguna cuenta: toma la mesa antes de
 * insertar la suya. Mover toma su cuenta y después la mesa destino. Unir
 * toma las dos cuentas en orden de id y después la mesa. Nadie que tenga una
 * mesa espera por una cuenta: si unir descubre bajo el candado de la mesa una
 * cuenta que no tomó (alguien la abrió mientras), responde 409 en lugar de
 * pedirla tarde, y así no hay ciclo.
 *
 * Con la mesa tomada, quien llega detrás (abrir esa mesa, unirla a otra
 * cuenta, mover una cuenta a ella) lee lo que el primero dejó: su cuenta
 * propia o su puntero. `null` si la mesa no es del negocio.
 */
export async function bloquearMesa(
  tx: Tx,
  tenantId: string,
  tableId: string,
): Promise<MesaBloqueada | null> {
  const [fila] = await tx.$queryRaw<FilaMesa[]>`
    SELECT id, warehouse_id, is_active, joined_to_order_id
      FROM restaurant_tables
     WHERE id = ${tableId}::uuid AND tenant_id = ${tenantId}::uuid
       FOR UPDATE`;
  return fila === undefined
    ? null
    : {
        id: fila.id,
        warehouseId: fila.warehouse_id,
        isActive: fila.is_active,
        joinedToOrderId: fila.joined_to_order_id,
      };
}

/** La cuenta que ocupa una mesa, para el cuerpo de un 409. */
export interface Ocupante {
  id: string;
  folio: string;
}

/**
 * Quién ocupa la mesa: su propia cuenta abierta o, si está unida, la cuenta
 * ABIERTA a la que se unió (la principal). Un puntero a una cuenta cerrada o
 * cancelada no ocupa nada (F9-RESTO-36, derivado). `null` si está libre.
 */
export async function ocupanteDeLaMesa(
  tx: Tx,
  tenantId: string,
  tableId: string,
): Promise<Ocupante | null> {
  const propia = await tx.restaurantOrder.findFirst({
    where: { tenantId, tableId, status: "open" },
    select: { id: true, folio: true },
  });
  if (propia !== null) return propia;
  const mesa = await tx.restaurantTable.findFirst({
    where: { id: tableId, tenantId },
    select: { joinedTo: { select: { id: true, folio: true, status: true } } },
  });
  const principal = mesa?.joinedTo;
  return principal?.status === "open" ? { id: principal.id, folio: principal.folio } : null;
}

/**
 * El 409 de una mesa ocupada, con el folio (para el texto) y el id de la
 * cuenta (para que la pantalla lleve a ella) en la raíz del cuerpo. Lo usan
 * `restaurant.table_busy` (abrir o mover a una mesa ocupada, también si está
 * unida: lleva a la principal) y `restaurant.table_joined` (unir una mesa que
 * ya está unida a otra cuenta).
 */
export function mesaOcupadaPor(
  message: "restaurant.table_busy" | "restaurant.table_joined",
  ocupante: Ocupante | null,
): ConflictException {
  return new ConflictException({
    message,
    args: { folio: ocupante?.folio ?? "" },
    folio: ocupante?.folio ?? null,
    orderId: ocupante?.id ?? null,
  });
}

/**
 * El idioma de los papeles del negocio, del folio de una cuenta (`CTA-` o
 * `TAB-`): un texto que se GUARDA (el motivo de una cuenta fusionada) va en el
 * idioma de sus folios, como las anotaciones de la venta
 * (`restaurant-sale.hook.ts` hace la misma lectura para «2 de 3»).
 */
export function folioLocale(folio: string): Locale {
  const prefijo = folio.split("-")[0];
  const idioma = (Object.keys(FOLIO_PREFIX_SETS) as Locale[]).find(
    (lang) => FOLIO_PREFIX_SETS[lang].restaurant_order === prefijo,
  );
  return idioma ?? "es";
}
