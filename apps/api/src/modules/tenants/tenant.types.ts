import { Logger } from "@nestjs/common";
import {
  type BusinessType,
  type FolioLanguage,
  folioLanguageForCountry,
  isFolioLanguage,
  type TaxMode,
  toBusinessType,
} from "@sellpoint/shared";
/**
 * F1-WEB-ONBOARD (design A1): shape de tenant compartido entre `GET /me`
 * (users.service.ts), `POST /auth/login` (auth.service.ts) y `GET/PATCH
 * /tenants/me` (tenant-profile.service.ts). UN solo tipo, UN solo mapper —
 * evita la divergencia de shapes entre los DOS emisores del store de auth
 * documentada en el discovery "El store de auth se llena por DOS emisores
 * con shapes divergentes" (login vs /me).
 *
 * `country` (ad-hoc post-Fase 1, 2026-08-16, MERCADOS.md §2): ISO 3166-1
 * alpha-2 o `null` en un tenant que todavía no pasó el paso 1 del wizard con
 * el campo país. Se guarda como `string` (no `CountryCode`) porque una fila
 * ya persistida podría no pasar la validación estricta si el catálogo
 * compartido cambia — el mapper es un pass-through, no revalida.
 */
export interface TenantBlock {
  id: string;
  name: string;
  legalName: string | null;
  taxId: string | null;
  address: string | null;
  /** F1-ADDR-03: la dirección estructurada; `address` es la línea 1. */
  addressLine2: string | null;
  city: string | null;
  postalCode: string | null;
  phone: string | null;
  theme: string | null;
  timezone: string;
  currency: string;
  templateChoice: string | null;
  /**
   * F10-BIZTYPE-02: el tipo de negocio (el giro), un código de `BUSINESS_TYPES`
   * o `null` si el negocio no lo ha elegido. Lo que la base guarde fuera de la
   * lista sale como `null`, con aviso en el log. El código no lo compara: pregunta
   * por un rasgo con `businessTypeHasTrait` (`@sellpoint/shared`).
   */
  businessType: BusinessType | null;
  onboarded: boolean;
  country: string | null;
  /**
   * El juego de prefijos de folio del negocio (`es`: `VTA`, `TUR`…; `en`:
   * `SLS`, `SHF`…). Si todavía no emite su primer folio, el que le tocaría
   * por su país hoy: es lo que muestran los ejemplos de folio de la pantalla.
   */
  folioLanguage: FolioLanguage;
  // F7-POS-05: el toggle "Vender sin existencias" — el front lo pinta en los
  // ajustes del negocio (editable con plan con control; fijo en Basic/Free).
  sellWithoutStock: boolean;
  // El interruptor de UBICACIONES: la ficha del producto muestra "Ubicación"
  // y la hoja del inventario se ordena por recorrido del almacén.
  usesLocations: boolean;
  /** F4-POSVIS: si el vendedor ve existencias en el punto de venta. */
  posShowsStock: boolean;
  /** F10-TIPCALC: la calculadora de propina del cobro (la propina no se registra). */
  showsTipCalculator: boolean;
  /** F9-PO-02: pedido → recepciones parciales → compra sobre lo recibido. */
  usesPurchaseOrders: boolean;
  /**
   * F9-RESTO-32: «Usar mesas y cuentas». El módulo viaja con el plan Plus, así
   * que el menú solo pinta «Restaurante» con este interruptor encendido.
   */
  usesRestaurant: boolean;
  /**
   * F10-VARIANT-08: «Usar modelos con tallas y colores». El módulo `variants`
   * viaja con el plan Plus, así que también se enciende por negocio.
   */
  usesVariants: boolean;
  /**
   * F10-BRANCHTAG: ¿hay más de una sucursal activa? Con una sola, la app no
   * nombra la sucursal en cada pantalla. Viaja aquí y no se deduce de la lista
   * de sucursales porque el cajero y el mesero no la pueden leer
   * (`warehouses:read`), y son quienes más lo necesitan.
   */
  hasMultipleWarehouses: boolean;
  // F5-DASH-02: la meta mensual de ventas, como string decimal («800000») o
  // null. String y no number: es un Decimal de Prisma y el JSON del resto del
  // sistema ya serializa el dinero así.
  monthlySalesGoal: string | null;
  /**
   * F4-TAX-16: ¿el precio de catálogo ya incluye el impuesto? El carrito lo
   * consulta para calcular con la MISMA aritmética que el servidor.
   */
  taxMode: TaxMode;
  /**
   * F9-COSTMODE-02: ¿el COSTO se captura con el impuesto adentro? Gobierna la
   * etiqueta del costo en los catálogos y el modo con que nacen compras y
   * órdenes; el neto se materializa donde se computa dinero.
   */
  costTaxMode: TaxMode;
  /** F4-TAX-16: provincia o estado (ISO 3166-2 sin prefijo), solo CA y US. */
  region: string | null;
  /**
   * F4-DISC: cuándo se configuró el PIN de descuentos (ISO) o null si no hay.
   * El hash JAMÁS viaja: el cliente solo necesita saber si existe.
   */
  discountCodeSetAt: string | null;
  /** F4-DISC: tope del descuento por ticket en % del subtotal («20») o null. */
  discountMaxPercent: string | null;
}

/** Select de Prisma que alimenta `toTenantBlock` — un solo lugar para los 3 consumidores. */
export const TENANT_SELECT = {
  id: true,
  name: true,
  legalName: true,
  taxId: true,
  address: true,
  addressLine2: true,
  city: true,
  postalCode: true,
  phone: true,
  theme: true,
  timezone: true,
  currency: true,
  templateChoice: true,
  businessType: true,
  onboarded: true,
  country: true,
  folioLanguage: true,
  sellWithoutStock: true,
  usesLocations: true,
  posShowsStock: true,
  showsTipCalculator: true,
  usesPurchaseOrders: true,
  usesRestaurant: true,
  usesVariants: true,
  monthlySalesGoal: true,
  taxMode: true,
  costTaxMode: true,
  region: true,
  discountCodeSetAt: true,
  discountMaxPercent: true,
  _count: { select: { warehouses: { where: { isActive: true } } } },
} as const;

export type TenantRow = {
  id: string;
  name: string;
  legalName: string | null;
  taxId: string | null;
  address: string | null;
  /** F1-ADDR-03: la dirección estructurada; `address` es la línea 1. */
  addressLine2: string | null;
  city: string | null;
  postalCode: string | null;
  phone: string | null;
  theme: string | null;
  timezone: string;
  currency: string;
  templateChoice: string | null;
  /** F10-BIZTYPE-02: opcional en los literales de prueba (un negocio sin tipo). */
  businessType?: string | null;
  onboarded: boolean;
  country: string | null;
  /** NULL hasta el primer folio (ver `folioLanguageOf`). Opcional en los literales de prueba. */
  folioLanguage?: string | null;
  sellWithoutStock: boolean;
  usesLocations: boolean;
  /** F4-POSVIS: si el vendedor ve existencias en el punto de venta. */
  posShowsStock: boolean;
  showsTipCalculator: boolean;
  usesPurchaseOrders: boolean;
  usesRestaurant: boolean;
  usesVariants: boolean;
  monthlySalesGoal: { toString(): string } | null;
  taxMode: string;
  costTaxMode: string;
  region: string | null;
  discountCodeSetAt: Date | null;
  discountMaxPercent: { toString(): string } | null;
  /** Las sucursales ACTIVAS. Opcional en los literales de prueba (ninguna). */
  _count?: { warehouses: number };
};

const logger = new Logger("TenantBlock");

/**
 * F10-BIZTYPE-02: la base no tiene CHECK con la lista (los tipos son código):
 * un valor que ya no esté en `BUSINESS_TYPES` se lee como «sin tipo» y deja
 * aviso, en lugar de reventar el login o `GET /me`.
 */
function readBusinessType(value: string | null | undefined, tenantId: string): BusinessType | null {
  const type = toBusinessType(value);
  if (type !== null || value == null) return type;
  logger.warn(
    `tipo de negocio desconocido «${value}» en el negocio ${tenantId}: se lee como sin tipo`,
  );
  return null;
}

/** Función pura: fila de Prisma → `TenantBlock`. Testeable sin DB. */
export function toTenantBlock(row: TenantRow): TenantBlock {
  return {
    id: row.id,
    name: row.name,
    legalName: row.legalName,
    taxId: row.taxId,
    address: row.address,
    addressLine2: row.addressLine2,
    city: row.city,
    postalCode: row.postalCode,
    phone: row.phone,
    theme: row.theme,
    timezone: row.timezone,
    currency: row.currency,
    templateChoice: row.templateChoice,
    businessType: readBusinessType(row.businessType, row.id),
    onboarded: row.onboarded,
    country: row.country,
    folioLanguage: isFolioLanguage(row.folioLanguage)
      ? row.folioLanguage
      : folioLanguageForCountry(row.country),
    sellWithoutStock: row.sellWithoutStock,
    usesLocations: row.usesLocations,
    posShowsStock: row.posShowsStock,
    showsTipCalculator: row.showsTipCalculator,
    usesPurchaseOrders: row.usesPurchaseOrders,
    usesRestaurant: row.usesRestaurant,
    usesVariants: row.usesVariants,
    hasMultipleWarehouses: (row._count?.warehouses ?? 0) > 1,
    monthlySalesGoal: row.monthlySalesGoal?.toString() ?? null,
    taxMode: row.taxMode as TaxMode,
    costTaxMode: row.costTaxMode as TaxMode,
    region: row.region,
    discountCodeSetAt: row.discountCodeSetAt?.toISOString() ?? null,
    discountMaxPercent: row.discountMaxPercent?.toString() ?? null,
  };
}
