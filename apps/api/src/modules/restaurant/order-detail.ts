import { ConflictException, NotFoundException } from "@nestjs/common";
import {
  type RestaurantCheck,
  type RestaurantOrderDetail,
  type RestaurantOrderLine,
  type RestaurantOrderStatus,
  type RestaurantSeatGroup,
  shortName,
} from "@sellpoint/shared";
import { Prisma } from "../../generated/prisma/client";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { shortLineIds } from "./committed-stock";
import { type EstimadoDeCuenta, estimarCuentas } from "./order-estimate";
import { checkStatus, lineState } from "./order-state";
import { enElAlcance, sucursalEnElAlcance } from "./scope";

type Tx = Prisma.TransactionClient;

/** La cuenta abierta con su candado: lo que las acciones necesitan saber de ella. */
export interface CuentaBloqueada {
  id: string;
  folio: string;
  status: RestaurantOrderStatus;
  warehouseId: string;
  tableId: string;
  guests: number;
}

interface FilaBloqueada {
  id: string;
  folio: string;
  status: RestaurantOrderStatus;
  warehouse_id: string;
  table_id: string;
  guests: number;
}

/**
 * La cuenta por su id, con `FOR UPDATE`: dos meseros que piden a la vez en
 * la misma cuenta se forman aquí, y el segundo ve los renglones del primero
 * (así `line_no` no se repite ni deja huecos). Fuera del negocio o del
 * alcance del usuario no existe: 404.
 */
export async function bloquearCuenta(
  tx: Tx,
  tenantId: string,
  scope: UserScope,
  orderId: string,
): Promise<CuentaBloqueada> {
  const [fila] = await tx.$queryRaw<FilaBloqueada[]>`
    SELECT id, folio, status, warehouse_id, table_id, guests
      FROM restaurant_orders
     WHERE id = ${orderId}::uuid AND tenant_id = ${tenantId}::uuid
       FOR UPDATE`;
  if (fila === undefined || !sucursalEnElAlcance(scope, fila.warehouse_id)) {
    throw new NotFoundException({ message: "restaurant.order_not_found" });
  }
  return {
    id: fila.id,
    folio: fila.folio,
    status: fila.status,
    warehouseId: fila.warehouse_id,
    tableId: fila.table_id,
    guests: Number(fila.guests),
  };
}

/**
 * F9-RESTO-36 — varias cuentas con `FOR UPDATE`, SIEMPRE en orden de id: dos
 * meseros que unen A←B y B←A al mismo tiempo se forman en la misma cuenta en
 * lugar de tomar una cada uno y esperarse (40P01). Las que no son del
 * negocio no vuelven; el alcance lo revisa quien llama.
 */
export async function bloquearCuentas(
  tx: Tx,
  tenantId: string,
  orderIds: readonly string[],
): Promise<Map<string, CuentaBloqueada>> {
  const filas = await tx.$queryRaw<FilaBloqueada[]>`
    SELECT id, folio, status, warehouse_id, table_id, guests
      FROM restaurant_orders
     WHERE id = ANY(${[...orderIds]}::uuid[]) AND tenant_id = ${tenantId}::uuid
     ORDER BY id
       FOR UPDATE`;
  return new Map(
    filas.map((fila) => [
      fila.id,
      {
        id: fila.id,
        folio: fila.folio,
        status: fila.status,
        warehouseId: fila.warehouse_id,
        tableId: fila.table_id,
        guests: Number(fila.guests),
      },
    ]),
  );
}

/**
 * ── El orden de los candados: primero la cotización, después la cuenta ──
 *
 * La venta toma la cotización que cobra (`updateMany … status = 'open'` del
 * núcleo) y, ya en el gancho del módulo, la cuenta abierta
 * (`restaurant-sale.hook.ts`). Quien toque una cotización existente de la
 * cuenta (rehacer una cuenta a pagar, cancelar la cuenta) la toma ANTES de
 * `bloquearCuenta`, en el mismo orden que la venta: si la tomara después, la
 * venta y el mesero quedarían esperándose y Postgres abortaría a uno (40P01,
 * un 500 para el mesero o para la cajera). Así, la venta que ya tomó la
 * cotización siempre termina, y quien llega detrás la encuentra cobrada y
 * responde su 409. Varias cotizaciones se toman en orden de id, para que dos
 * meseros sobre la misma cuenta no se crucen entre ellos.
 *
 * Lo que solo LEE el estado de una cotización (dividir, corregir o anular un
 * renglón) o crea cotizaciones nuevas (dividir) no la toma: no hay ciclo.
 */
export async function tomarCotizaciones(
  tx: Tx,
  tenantId: string,
  quoteIds: readonly string[],
): Promise<void> {
  if (quoteIds.length === 0) return;
  await tx.$queryRaw`
    SELECT id FROM quotes
     WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${[...quoteIds]}::uuid[])
     ORDER BY id
       FOR NO KEY UPDATE`;
}

/**
 * Para la cotización que apareció DESPUÉS de tomar las conocidas (una
 * división que terminó mientras se esperaba la cuenta): con la cuenta ya
 * tomada no se puede esperar por ella sin volver al ciclo, así que se toma
 * solo si nadie la tiene (`SKIP LOCKED`). Devuelve cuántas se tomaron: si
 * faltan, una venta la está cobrando.
 */
export async function tomarCotizacionesLibres(
  tx: Tx,
  tenantId: string,
  quoteIds: readonly string[],
): Promise<number> {
  if (quoteIds.length === 0) return 0;
  const tomadas = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM quotes
     WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${[...quoteIds]}::uuid[])
     ORDER BY id
       FOR NO KEY UPDATE SKIP LOCKED`;
  return tomadas.length;
}

/** Lo que solo se hace sobre una cuenta abierta: pedir, corregir, cambiar de mesa, cancelar. */
export function assertAbierta(cuenta: { status: RestaurantOrderStatus }): void {
  if (cuenta.status !== "open") {
    throw new ConflictException({ message: "restaurant.order_not_open" });
  }
}

const SELECT_DETALLE = {
  id: true,
  folio: true,
  status: true,
  warehouseId: true,
  warehouse: { select: { name: true } },
  guests: true,
  openedAt: true,
  closedAt: true,
  canceledAt: true,
  cancelReason: true,
  table: { select: { id: true, name: true } },
  // F9-RESTO-36 — «Mesa 2 + Mesa 3». F9-RESTO-42: en el orden del salón, por
  // `sort_order` y después por nombre (solo por nombre, «Mesa 10» salía antes
  // que «Mesa 2»). El web lo pinta en el orden en que llega.
  joinedTables: {
    select: { id: true, name: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }, { id: "asc" }],
  },
  opener: { select: { firstName: true, lastName: true } },
  lines: {
    orderBy: { lineNo: "asc" },
    select: {
      id: true,
      lineNo: true,
      kind: true,
      productId: true,
      serviceId: true,
      presentationId: true,
      description: true,
      quantity: true,
      seat: true,
      note: true,
      checkId: true,
      createdAt: true,
      voidedAt: true,
      voidReason: true,
      creator: { select: { firstName: true, lastName: true } },
      voider: { select: { firstName: true, lastName: true } },
      check: { select: { canceledAt: true, quote: { select: { status: true } } } },
    },
  },
  checks: {
    orderBy: [{ checkNo: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      checkNo: true,
      label: true,
      quoteId: true,
      canceledAt: true,
      createdAt: true,
      quote: {
        select: {
          folio: true,
          status: true,
          total: true,
          // F10-RESTO-CUENTAS: su folio y su estado dicen si «Anular cobro»
          // o «Volver a cobrar», en la misma lectura.
          sale: { select: { id: true, folio: true, status: true } },
          // Lo cobrado de cada renglón: el renglón de la cotización que lo
          // trajo (`source_ref`), en la misma lectura y no uno por uno.
          lines: {
            where: { sourceModule: "restaurant" },
            select: { sourceRef: true, lineTotal: true },
          },
        },
      },
    },
  },
} as const satisfies Prisma.RestaurantOrderSelect;

type FilaDetalle = Prisma.RestaurantOrderGetPayload<{ select: typeof SELECT_DETALLE }>;

/** Opciones del detalle. */
export interface OpcionesDeDetalle {
  /**
   * F9-RESTO-11: ¿el negocio vende sin existencias? En `false`, el detalle
   * marca los renglones que ya no alcanzarían (`stockShort`); en `true`, o
   * sin el dato (al abrir, sin renglones), no marca ninguno ni lo calcula.
   */
  allowNegative?: boolean;
}

/**
 * La cuenta como la pinta la pantalla: renglones por persona, cuentas a pagar
 * con su estado derivado y el total ESTIMADO de lo que falta cobrar.
 * `scope` acota la lectura (`GET`); las acciones ya validaron el alcance al
 * tomar el candado y releen sin él.
 */
export async function detalleDeCuenta(
  tx: Tx,
  tenantId: string,
  orderId: string,
  scope: UserScope | null,
  opciones: OpcionesDeDetalle = {},
): Promise<RestaurantOrderDetail> {
  const fila = await tx.restaurantOrder.findFirst({
    where: { id: orderId, tenantId, ...(scope === null ? {} : enElAlcance(scope)) },
    select: SELECT_DETALLE,
  });
  if (fila === null) {
    throw new NotFoundException({ message: "restaurant.order_not_found" });
  }
  const { mode, porCuenta } = await estimarCuentas(tx, tenantId, [fila.id]);
  const estimado = porCuenta.get(fila.id);
  const pidePorRevisar =
    opciones.allowNegative === false &&
    fila.status === "open" &&
    fila.lines.some((l) => l.productId !== null && l.voidedAt === null);
  const cortos = pidePorRevisar
    ? await shortLineIds(tx, tenantId, fila.warehouseId)
    : new Set<string>();
  return toDetail(fila, mode, estimado, cortos);
}

function toDetail(
  fila: FilaDetalle,
  taxMode: RestaurantOrderDetail["taxMode"],
  estimado: EstimadoDeCuenta | undefined,
  cortos: ReadonlySet<string>,
): RestaurantOrderDetail {
  const cotizado = cotizadoPorRenglon(fila);
  const renglones: RestaurantOrderLine[] = fila.lines.map((l) => {
    const state = lineState(l);
    const precio = estimado?.lines.get(l.id);
    return {
      id: l.id,
      lineNo: l.lineNo,
      kind: l.kind as RestaurantOrderLine["kind"],
      productId: l.productId,
      serviceId: l.serviceId,
      presentationId: l.presentationId,
      description: l.description,
      quantity: l.quantity.toString(),
      seat: l.seat,
      note: l.note,
      state,
      checkId: state === "billing" || state === "charged" ? l.checkId : null,
      unitPrice: precio?.unitPrice.toFixed(2) ?? null,
      estimatedTotal: precio?.lineTotal.toFixed(2) ?? null,
      chargedTotal:
        state === "charged" ? (cotizado.get(`${l.checkId}:${l.id}`)?.toFixed(2) ?? null) : null,
      stockShort: state !== "voided" && state !== "charged" && cortos.has(l.id),
      orderedAt: l.createdAt.toISOString(),
      orderedByName: shortName(l.creator),
      voided:
        l.voidedAt === null
          ? null
          : {
              at: l.voidedAt.toISOString(),
              byName: l.voider === null ? "" : shortName(l.voider),
              reason: l.voidReason ?? "",
            },
    };
  });

  const checks: RestaurantCheck[] = fila.checks.map((c) => ({
    id: c.id,
    checkNo: c.checkNo,
    label: c.label,
    quoteId: c.quoteId,
    folio: c.quote.folio,
    status: checkStatus(c),
    total: c.quote.total.toFixed(2),
    saleId: c.quote.sale?.id ?? null,
    saleFolio: c.quote.sale?.folio ?? null,
    saleStatus: c.quote.sale?.status ?? null,
    createdAt: c.createdAt.toISOString(),
  }));

  return {
    id: fila.id,
    folio: fila.folio,
    status: fila.status as RestaurantOrderStatus,
    warehouseId: fila.warehouseId,
    warehouseName: fila.warehouse.name,
    table: { id: fila.table.id, name: fila.table.name },
    // Un puntero a una cuenta que ya no está abierta no une nada (derivado).
    joinedTables:
      fila.status === "open" ? fila.joinedTables.map((m) => ({ id: m.id, name: m.name })) : [],
    guests: fila.guests,
    openedAt: fila.openedAt.toISOString(),
    openedByName: shortName(fila.opener),
    closedAt: fila.closedAt?.toISOString() ?? null,
    canceledAt: fila.canceledAt?.toISOString() ?? null,
    cancelReason: fila.cancelReason,
    taxMode,
    seats: porPersona(renglones),
    checks,
    estimatedTotal: (estimado?.total ?? new Prisma.Decimal(0)).toFixed(2),
    estimatedTaxTotal: (estimado?.taxTotal ?? new Prisma.Decimal(0)).toFixed(2),
  };
}

/**
 * Los renglones de las cotizaciones de la cuenta, por `cuenta a pagar:renglón`:
 * su `line_total`, con el impuesto como lo suma el estimado (aparte: con él;
 * incluido: ya lo trae). El detalle lo pone como lo COBRADO solo en un
 * renglón cobrado (su cotización `loaded`). La caja pudo cobrar otra cosa en
 * la venta; esto es lo que la cuenta mandó a cobrar.
 */
function cotizadoPorRenglon(fila: FilaDetalle): Map<string, Prisma.Decimal> {
  const cotizado = new Map<string, Prisma.Decimal>();
  for (const c of fila.checks) {
    for (const q of c.quote.lines) {
      if (q.sourceRef !== null) cotizado.set(`${c.id}:${q.sourceRef}`, q.lineTotal);
    }
  }
  return cotizado;
}

/** De la persona 1 en adelante y al final lo de compartir; solo las que tienen renglones. */
function porPersona(renglones: RestaurantOrderLine[]): RestaurantSeatGroup[] {
  const grupos = new Map<number | null, RestaurantOrderLine[]>();
  for (const r of renglones) {
    const actual = grupos.get(r.seat) ?? [];
    actual.push(r);
    grupos.set(r.seat, actual);
  }
  return [...grupos.entries()]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a - b))
    .map(([seat, lines]) => ({
      seat,
      lines,
      estimatedTotal: lines
        .reduce(
          (suma, l) =>
            l.estimatedTotal === null ? suma : suma.plus(new Prisma.Decimal(l.estimatedTotal)),
          new Prisma.Decimal(0),
        )
        .toFixed(2),
    }));
}
