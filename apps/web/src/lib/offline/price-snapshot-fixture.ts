import type { PriceSnapshotProduct, PriceSnapshotResponse } from "@sellpoint/shared";
import type { StoredSnapshot } from "./snapshot-store";

/** Solo para pruebas: un producto de la copia; cada prueba escribe lo que le importa. */
export function snapshotProduct(
  overrides: Partial<PriceSnapshotProduct> & { id: string },
): PriceSnapshotProduct {
  return {
    sku: `SKU-${overrides.id}`,
    name: `Producto ${overrides.id}`,
    baseUnit: "unit",
    location: null,
    model: null,
    variantValues: [],
    presentations: [
      {
        id: `pres-${overrides.id}`,
        name: "Pieza",
        factor: "1",
        barcode: null,
        code: null,
        price: "25",
      },
    ],
    ...overrides,
  };
}

export function snapshotResponse(
  overrides: Partial<PriceSnapshotResponse> = {},
): PriceSnapshotResponse {
  return {
    generatedAt: "2026-12-22T16:30:00.000Z",
    full: true,
    taxMode: "included",
    currency: "MXN",
    products: [],
    removedProductIds: [],
    ...overrides,
  };
}

export function storedSnapshot(overrides: Partial<StoredSnapshot> = {}): StoredSnapshot {
  const syncedAt = overrides.syncedAt ?? Date.now();
  return {
    owner: "tenant-1:u1",
    generatedAt: new Date(syncedAt).toISOString(),
    syncedAt,
    fullAt: syncedAt,
    timezone: "America/Mexico_City",
    taxMode: "included",
    currency: "MXN",
    products: [],
    ...overrides,
  };
}
