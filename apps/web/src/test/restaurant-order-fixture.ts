import type {
  RestaurantCheck,
  RestaurantOrderDetail,
  RestaurantOrderLine,
  RestaurantSeatGroup,
} from "@sellpoint/shared";
import type { LookupProductItem, LookupServiceItem } from "@/lib/pos/api";

/**
 * F9-RESTO-23 a 25 — la cuenta de una mesa, como la responde
 * `GET /restaurant/orders/:id`: la Mesa 3 de la Sucursal Centro, para tres
 * personas. Cada prueba arma lo que necesita sobre estos moldes.
 */
export function buildOrderLine(extra: Partial<RestaurantOrderLine> = {}): RestaurantOrderLine {
  return {
    id: "l1",
    lineNo: 1,
    kind: "product",
    productId: "p-moll",
    serviceId: null,
    presentationId: "pr-moll",
    description: "Molletes con queso — Pieza",
    quantity: "2",
    seat: 1,
    note: null,
    state: "pending",
    checkId: null,
    unitPrice: "65.00",
    estimatedTotal: "130.00",
    stockShort: false,
    orderedAt: "2026-11-28T18:00:00.000Z",
    orderedByName: "Luis Pérez",
    voided: null,
    ...extra,
  };
}

export function buildSeatGroup(
  seat: number | null,
  lines: RestaurantOrderLine[],
  estimatedTotal = "0.00",
): RestaurantSeatGroup {
  return { seat, lines, estimatedTotal };
}

export function buildCheck(extra: Partial<RestaurantCheck> = {}): RestaurantCheck {
  return {
    id: "c1",
    checkNo: 1,
    label: null,
    quoteId: "q1",
    folio: "COT-000101",
    status: "pending",
    total: "144.00",
    saleId: null,
    saleFolio: null,
    saleStatus: null,
    createdAt: "2026-11-28T18:40:00.000Z",
    ...extra,
  };
}

/** Molletes para la persona 1 y un agua para compartir. */
export function buildOrderDetail(
  extra: Partial<RestaurantOrderDetail> = {},
): RestaurantOrderDetail {
  return {
    id: "o-1",
    folio: "CTA-000001",
    status: "open",
    warehouseId: "w1",
    warehouseName: "Central",
    table: { id: "t3", name: "Mesa 3" },
    joinedTables: [],
    guests: 3,
    openedAt: "2026-11-28T18:00:00.000Z",
    openedByName: "Luis Pérez",
    closedAt: null,
    canceledAt: null,
    cancelReason: null,
    taxMode: "included",
    seats: [
      buildSeatGroup(1, [buildOrderLine()], "130.00"),
      buildSeatGroup(
        null,
        [
          buildOrderLine({
            id: "l2",
            lineNo: 2,
            productId: "p-agua",
            presentationId: "pr-agua",
            description: "Agua natural 1 L — Pieza",
            quantity: "1",
            seat: null,
            unitPrice: "14.00",
            estimatedTotal: "14.00",
          }),
        ],
        "14.00",
      ),
    ],
    checks: [],
    estimatedTotal: "144.00",
    estimatedTaxTotal: "19.86",
    ...extra,
  };
}

/** Lo que el buscador de la caja responde por «Molletes». */
export const LOOKUP_MOLLETES: LookupProductItem = {
  type: "product",
  matchedBy: "text",
  id: "p-moll",
  sku: "MOLLETES",
  name: "Molletes con queso",
  baseUnit: "pz",
  isComposite: true,
  available: "12",
  expired: null,
  presentations: [
    {
      id: "pr-moll",
      name: "Pieza",
      factor: "1",
      price: "65.00",
      barcode: null,
      isDefaultSale: true,
      allowFractionalInput: false,
      isBase: true,
    },
  ],
  matchedPresentationId: null,
};

/** Un platillo con dos presentaciones que se venden. */
export const LOOKUP_CAFE: LookupProductItem = {
  type: "product",
  matchedBy: "text",
  id: "p-cafe",
  sku: "CAFE-LECHE",
  name: "Café con leche",
  baseUnit: "pz",
  isComposite: true,
  available: "40",
  expired: null,
  presentations: [
    {
      id: "pr-cafe",
      name: "Taza",
      factor: "1",
      price: "35.00",
      barcode: null,
      isDefaultSale: true,
      allowFractionalInput: false,
      isBase: true,
    },
    {
      id: "pr-cafe-jarra",
      name: "Jarra",
      factor: "4",
      price: "120.00",
      barcode: null,
      isDefaultSale: false,
      allowFractionalInput: false,
    },
  ],
  matchedPresentationId: null,
};

export const LOOKUP_DESCORCHE: LookupServiceItem = {
  type: "service",
  matchedBy: "service",
  id: "s-desc",
  code: "DESCORCHE",
  name: "Descorche",
  price: "150.00",
};
