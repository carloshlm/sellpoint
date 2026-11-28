import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import type { Env } from "../../src/config/env.schema";
import { Prisma } from "../../src/generated/prisma/client";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import type { UserScope } from "../../src/infrastructure/warehouse-scope/request-warehouse-scope";
import type { AuthUser } from "../../src/modules/auth/types/auth-user";
import type { CashboxService } from "../../src/modules/pos/cashbox.service";
import { QuotesService } from "../../src/modules/pos/quotes.service";

/**
 * F9-RESTO-09 a 13 — el escenario de las pruebas de integración de la cuenta
 * abierta (Postgres real): un negocio con su salón, platillos con existencias
 * y la mano para fingir lo que llega en el bloque E (las cuentas a pagar).
 *
 * Vive fuera de `src/` a propósito: el build excluye `test/`, y estas
 * funciones escriben directo en la base.
 */

export const TODAS: UserScope = { warehouseIds: "all" };

export async function prismaDePruebas(): Promise<PrismaService> {
  const prisma = new PrismaService(
    new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
  );
  await prisma.onModuleInit();
  return prisma;
}

/**
 * El motor de la caja que el módulo usa por dentro. Resolver renglones solo
 * necesita la base: el turno de caja no interviene al cotizar.
 */
export function quotesDePruebas(prisma: PrismaService): QuotesService {
  return new QuotesService(prisma, {} as CashboxService, entitlementsDePruebas());
}

/**
 * Las existencias se controlan en el plan de prueba: `allowNegativeStock`
 * solo depende entonces de «Vender sin existencias» del negocio.
 */
export function entitlementsDePruebas() {
  // biome-ignore lint/suspicious/noExplicitAny: el doble solo contesta lo que lee `allowNegativeStock`.
  return { resolve: async () => ({ stockControl: true }) } as any;
}

export interface Salon {
  tenantId: string;
  duena: AuthUser;
  centro: string;
  norte: string;
  /** «Mesa 1» a «Mesa 3» del Centro, activas. */
  mesas: [string, string, string];
  mesaNorte: string;
  mesaInactiva: string;
}

export interface OpcionesDeNegocio {
  country?: string;
  taxMode?: "included" | "excluded";
  usesRestaurant?: boolean;
  sellWithoutStock?: boolean;
}

/** Un negocio con el módulo encendido, su dueña, dos sucursales y su salón. */
export async function negocioConSalon(
  prisma: PrismaService,
  opciones: OpcionesDeNegocio = {},
): Promise<Salon> {
  const tenantId = (
    await prisma.tenant.create({
      data: {
        name: `Restaurante ${randomUUID().slice(0, 8)}`,
        country: opciones.country ?? "MX",
        taxMode: opciones.taxMode ?? "included",
        usesRestaurant: opciones.usesRestaurant ?? true,
        sellWithoutStock: opciones.sellWithoutStock ?? false,
      },
    })
  ).id;
  return prisma.withTenantContext(tenantId, async (tx) => {
    const usuario = await tx.user.create({
      data: {
        tenantId,
        email: `resto-${randomUUID()}@example.com`,
        firstName: "Ana",
        lastName: "Dueña",
      },
    });
    const centro = await tx.warehouse.create({ data: { tenantId, code: "CEN", name: "Centro" } });
    const norte = await tx.warehouse.create({ data: { tenantId, code: "NTE", name: "Norte" } });
    const mesa = (warehouseId: string, name: string, isActive = true) =>
      tx.restaurantTable.create({
        data: { tenantId, warehouseId, name, seats: 4, isActive, createdBy: usuario.id },
        select: { id: true },
      });
    const m1 = await mesa(centro.id, "Mesa 1");
    const m2 = await mesa(centro.id, "Mesa 2");
    const m3 = await mesa(centro.id, "Mesa 3");
    const n1 = await mesa(norte.id, "Mesa 1");
    const inactiva = await mesa(centro.id, "Terraza", false);
    const duena: AuthUser = {
      userId: usuario.id,
      tenantId,
      permissions: ["restaurant:read", "restaurant:attend", "restaurant:manage"],
      locale: "es",
    };
    return {
      tenantId,
      duena,
      centro: centro.id,
      norte: norte.id,
      mesas: [m1.id, m2.id, m3.id],
      mesaNorte: n1.id,
      mesaInactiva: inactiva.id,
    };
  });
}

export interface Producto {
  productId: string;
  presentationId: string;
}

export interface OpcionesDeProducto {
  name: string;
  /** Precio de la presentación base; `null` = sin precio (no se vende). */
  price: number | null;
  baseUnit?: string;
  /** Existencias en el Centro, en unidad base. */
  stock?: number;
  /** Receta: el producto es compuesto y no lleva existencias propias. */
  recipe?: { componentId: string; quantity: number; waste?: number }[];
  taxGroupId?: string;
  /** `false`: la presentación se vende solo en piezas enteras (por omisión admite decimales). */
  allowFractionalInput?: boolean;
}

/** Un producto con su presentación base vendible y, si se pide, existencias o receta. */
export async function producto(
  prisma: PrismaService,
  salon: Salon,
  opciones: OpcionesDeProducto,
): Promise<Producto> {
  return prisma.withTenantContext(salon.tenantId, async (tx) => {
    const creado = await tx.product.create({
      data: {
        tenantId: salon.tenantId,
        sku: `SKU-${randomUUID().slice(0, 8)}`,
        name: opciones.name,
        baseUnit: opciones.baseUnit ?? "unit",
        isComposite: opciones.recipe !== undefined,
        ...(opciones.taxGroupId !== undefined && { taxGroupId: opciones.taxGroupId }),
      },
    });
    const presentacion = await tx.productPresentation.create({
      data: {
        tenantId: salon.tenantId,
        productId: creado.id,
        name: opciones.baseUnit === "kg" ? "Kilo" : "Pieza",
        factor: 1,
        price: opciones.price,
        isDefaultSale: true,
        allowFractionalInput: opciones.allowFractionalInput ?? true,
      },
    });
    for (const componente of opciones.recipe ?? []) {
      await tx.productComposition.create({
        data: {
          tenantId: salon.tenantId,
          parentProductId: creado.id,
          componentProductId: componente.componentId,
          quantity: componente.quantity,
          wastePercentage: componente.waste ?? 0,
        },
      });
    }
    if (opciones.stock !== undefined) {
      await tx.stockByWarehouse.create({
        data: {
          tenantId: salon.tenantId,
          productId: creado.id,
          warehouseId: salon.centro,
          quantity: opciones.stock,
        },
      });
    }
    return { productId: creado.id, presentationId: presentacion.id };
  });
}

/** Un servicio que se ofrece en el Centro. */
export async function servicio(
  prisma: PrismaService,
  salon: Salon,
  opciones: { name: string; price: number },
): Promise<string> {
  return prisma.withTenantContext(salon.tenantId, async (tx) => {
    const creado = await tx.service.create({
      data: {
        tenantId: salon.tenantId,
        code: `SRV-${randomUUID().slice(0, 8)}`,
        name: opciones.name,
        price: opciones.price,
      },
    });
    await tx.serviceWarehouse.create({
      data: { tenantId: salon.tenantId, serviceId: creado.id, warehouseId: salon.centro },
    });
    return creado.id;
  });
}

/** Un grupo de impuestos por omisión del negocio («GST 5% + PST 7%»). */
export async function impuestoPorOmision(
  prisma: PrismaService,
  salon: Salon,
  rates: { code: string; name: string; rate: string }[],
): Promise<string> {
  return prisma.withTenantContext(salon.tenantId, async (tx) => {
    const grupo = await tx.taxGroup.create({
      data: {
        tenantId: salon.tenantId,
        code: rates.map((r) => r.code).join("_"),
        name: rates.map((r) => r.name).join(" + "),
        isDefault: true,
        rates: {
          create: rates.map((r, i) => ({
            tenantId: salon.tenantId,
            code: r.code,
            name: r.name,
            rate: new Prisma.Decimal(r.rate),
            sortOrder: i,
          })),
        },
      },
    });
    return grupo.id;
  });
}

/**
 * Una cuenta a pagar fingida, como la emitirá F9-RESTO-14: su cotización del
 * módulo (`open` = pendiente, `loaded` = cobrada) y los renglones apuntándole.
 */
export async function cuentaAPagar(
  prisma: PrismaService,
  salon: Salon,
  orderId: string,
  lineIds: readonly string[],
  estado: "open" | "loaded",
  checkNo = 1,
): Promise<{ checkId: string; quoteId: string }> {
  return prisma.withTenantContext(salon.tenantId, async (tx) => {
    const checkId = randomUUID();
    const quote = await tx.quote.create({
      data: {
        tenantId: salon.tenantId,
        folio: `COT-T${randomUUID().slice(0, 8)}`,
        warehouseId: salon.centro,
        total: 100,
        createdBy: salon.duena.userId,
        sourceModule: "restaurant",
        sourceRef: checkId,
        ...(estado === "loaded" && { status: "loaded", loadedAt: new Date() }),
      },
    });
    await tx.restaurantCheck.create({
      data: {
        id: checkId,
        tenantId: salon.tenantId,
        orderId,
        checkNo,
        quoteId: quote.id,
        createdBy: salon.duena.userId,
      },
    });
    await tx.restaurantOrderLine.updateMany({
      where: { id: { in: [...lineIds] } },
      data: { checkId },
    });
    return { checkId, quoteId: quote.id };
  });
}

/** Cuántos movimientos de inventario tiene el negocio: pedir no escribe ninguno. */
export function movimientosDe(prisma: PrismaService, salon: Salon): Promise<number> {
  return prisma.withTenantContext(salon.tenantId, (tx) =>
    tx.stockMovement.count({ where: { tenantId: salon.tenantId } }),
  );
}
