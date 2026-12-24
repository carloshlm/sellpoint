import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { Injectable } from "@nestjs/common";
import type { PriceSnapshotProduct, PriceSnapshotResponse, TaxMode } from "@sellpoint/shared";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { type ContextoFiscal, contextoFiscal, grupoDe } from "./tax-resolver";
import { armarTotales } from "./totals";

/**
 * Cuántos productos lee cada consulta. El API es un solo proceso: entre tanda
 * y tanda vuelve a atender a las cajas.
 */
export const SNAPSHOT_BATCH = 200;

/** Cada cuántos productos se cede el turno mientras se calculan los precios de una tanda. */
const PRODUCTS_PER_YIELD = 50;

/**
 * Cuánto se mira hacia atrás de `since`. `updated_at` lleva la hora en que se
 * ESCRIBIÓ, pero el cambio se ve hasta que su transacción termina: una copia
 * armada en medio no lo vio, y su `generatedAt` ya lo dejó atrás. Una
 * transacción del API dura 10 s como mucho (`withTenantContext`); un minuto
 * deja aire. Repetir un producto no estorba: el equipo lo reemplaza.
 */
const SINCE_OVERLAP_MS = 60_000;

const PRODUCT_SELECT = {
  id: true,
  sku: true,
  name: true,
  baseUnit: true,
  location: true,
  isActive: true,
  taxGroupId: true,
  variantValue1: true,
  variantValue2: true,
  model: { select: { code: true, name: true } },
  presentations: {
    // Las mismas que ofrece la caja (`SELECT_PRODUCTO` en `lookup.strategies`).
    where: { isActive: true, isSellable: true },
    select: { id: true, name: true, factor: true, barcode: true, code: true, price: true },
    orderBy: [{ factor: "asc" }, { id: "asc" }],
  },
} as const satisfies Prisma.ProductSelect;

type ProductRow = Prisma.ProductGetPayload<{ select: typeof PRODUCT_SELECT }>;

/**
 * F10-OFFLINE-01 — la copia del catálogo que el equipo guarda para consultar
 * precios y ubicación sin conexión.
 *
 * No es `lookup` con otro tope: aquel trae existencias (que la copia no debe
 * llevar) y no trae la ubicación. Cada fila se arma campo por campo contra el
 * contrato de `@sellpoint/shared`; nada llega al equipo por estar en la tabla.
 *
 * ── Qué cuenta como cambio ──
 * El precio vive en la presentación y el nombre del modelo en el modelo, así
 * que se miran las tres tablas. Los impuestos, «Ubicaciones» y la moneda no
 * están en ninguna de las tres y cambian TODAS las filas: si se tocaron, la
 * respuesta es la copia entera.
 *
 * ── Lo que no se ve aquí ──
 * Un producto o una presentación que se BORRA no deja rastro. Por eso el
 * equipo pide la copia entera una vez al día (`lib/offline` en el web).
 */
@Injectable()
export class PriceSnapshotService {
  constructor(private readonly prisma: PrismaService) {}

  async snapshot(
    tenantId: string,
    since: string | undefined,
    { batchSize = SNAPSHOT_BATCH }: { batchSize?: number } = {},
  ): Promise<PriceSnapshotResponse> {
    // Antes de leer nada: lo que cambie mientras se arma entra en la siguiente.
    const generatedAt = new Date();
    // `tenants` no lleva RLS: una lectura por clave, fuera de transacción.
    const tenant = await this.prisma.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { currency: true, taxMode: true, usesLocations: true, updatedAt: true },
    });
    const changedFrom = await this.changedFrom(tenantId, tenant.updatedAt, since, generatedAt);

    const products: PriceSnapshotProduct[] = [];
    const removedProductIds: string[] = [];
    let lastId: string | undefined;
    while (true) {
      const { rows, fiscal } = await this.batch(tenantId, changedFrom, lastId, batchSize);
      for (const [i, row] of rows.entries()) {
        if (i > 0 && i % PRODUCTS_PER_YIELD === 0) await yieldToEventLoop();
        if (row.isActive) {
          products.push(toSnapshotProduct(row, fiscal, tenant.usesLocations));
        } else {
          removedProductIds.push(row.id);
        }
      }
      lastId = rows.at(-1)?.id;
      if (rows.length < batchSize || lastId === undefined) break;
    }

    return {
      generatedAt: generatedAt.toISOString(),
      full: changedFrom === null,
      taxMode: tenant.taxMode as TaxMode,
      currency: tenant.currency,
      products,
      removedProductIds,
    };
  }

  /** Desde cuándo buscar cambios; `null` = la copia entera. */
  private async changedFrom(
    tenantId: string,
    tenantUpdatedAt: Date,
    since: string | undefined,
    now: Date,
  ): Promise<Date | null> {
    if (since === undefined) return null;
    const sinceDate = new Date(since);
    // Un `since` por delante del reloj no encontraría ningún cambio.
    if (sinceDate > now) return null;
    const from = new Date(sinceDate.getTime() - SINCE_OVERLAP_MS);
    if (tenantUpdatedAt >= from) return null;
    // Guardar los impuestos reescribe el grupo aunque solo cambie una tasa
    // (`TaxSettingsService`), así que basta con la fecha del grupo.
    const taxChanges = await this.prisma.withTenantContext(tenantId, (tx) =>
      tx.taxGroup.count({ where: { tenantId, updatedAt: { gte: from } } }),
    );
    return taxChanges > 0 ? null : from;
  }

  /**
   * Una tanda, en su propia transacción: así ninguna conexión se queda ocupada
   * mientras se arma el resto. Avanza por `id > último` y no con el cursor de
   * Prisma: si el último producto se borra entre dos tandas, el cursor no lo
   * encuentra, contesta vacío y la copia quedaría cortada sin aviso.
   */
  private batch(
    tenantId: string,
    changedFrom: Date | null,
    lastId: string | undefined,
    batchSize: number,
  ): Promise<{ rows: ProductRow[]; fiscal: ContextoFiscal }> {
    const changed = changedFrom === null ? null : { updatedAt: { gte: changedFrom } };
    return this.prisma.withTenantContext(tenantId, async (tx) => {
      const rows = await tx.product.findMany({
        where: {
          tenantId,
          ...(changed === null
            ? { isActive: true }
            : { OR: [changed, { presentations: { some: changed } }, { model: { is: changed } }] }),
          ...(lastId !== undefined && { id: { gt: lastId } }),
        },
        orderBy: { id: "asc" },
        take: batchSize,
        select: PRODUCT_SELECT,
      });
      const fiscal = await contextoFiscal(
        tx,
        tenantId,
        rows.map((row) => row.taxGroupId),
      );
      return { rows, fiscal };
    });
  }
}

function toSnapshotProduct(
  row: ProductRow,
  fiscal: ContextoFiscal,
  usesLocations: boolean,
): PriceSnapshotProduct {
  const group = grupoDe(fiscal, row.taxGroupId);
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    baseUnit: row.baseUnit,
    location: usesLocations ? row.location : null,
    model: row.model === null ? null : { code: row.model.code, name: row.model.name },
    variantValues: [row.variantValue1, row.variantValue2].filter((v): v is string => v !== null),
    presentations: row.presentations.map((presentation) => ({
      id: presentation.id,
      name: presentation.name,
      factor: presentation.factor.toString(),
      barcode: presentation.barcode,
      code: presentation.code,
      price:
        presentation.price === null ? null : priceToPay(presentation.price, group, fiscal.mode),
    })),
  };
}

/** Lo que pagaría el cliente por una: el total de una venta de un solo renglón. */
function priceToPay(
  price: Prisma.Decimal,
  group: ReturnType<typeof grupoDe>,
  mode: TaxMode,
): string {
  return armarTotales(
    [
      {
        unitPrice: price,
        quantity: new Prisma.Decimal(1),
        discount: new Prisma.Decimal(0),
        grupo: group,
      },
    ],
    mode,
  ).total.toString();
}
