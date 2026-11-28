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
  guests: true,
  openedAt: true,
  closedAt: true,
  canceledAt: true,
  cancelReason: true,
  table: { select: { id: true, name: true } },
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
      quote: { select: { folio: true, status: true, total: true, sale: { select: { id: true } } } },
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
    createdAt: c.createdAt.toISOString(),
  }));

  return {
    id: fila.id,
    folio: fila.folio,
    status: fila.status as RestaurantOrderStatus,
    warehouseId: fila.warehouseId,
    table: { id: fila.table.id, name: fila.table.name },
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
