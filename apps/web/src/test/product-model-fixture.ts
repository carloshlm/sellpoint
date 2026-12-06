import type {
  ProductModelDetail,
  ProductModelStock,
  ProductModelVariant,
  SubscriptionBlock,
} from "@sellpoint/shared";
import type { ProductListItemWithModel } from "@/lib/product-models/api";
import type { AuthUser } from "@/stores/auth.store";
import { buildAuthUser } from "./auth-fixture";
import { SUBSCRIPTION_PLUS } from "./subscription-fixture";
import { buildTenantBlock } from "./tenant-fixture";

/**
 * F10-VARIANT-09 a 11 — los moldes de las pruebas de los modelos: el «Tenis
 * Runner» en tres tallas y dos colores, como lo responde el API, y quien lo
 * mira con el módulo encendido (plan con `variants` y el interruptor de Mi
 * perfil prendido) o apagado.
 */
export const SUBSCRIPTION_WITH_VARIANTS: SubscriptionBlock = {
  ...SUBSCRIPTION_PLUS,
  modules: ["variants"],
};

/** Quien usa los modelos: el plan los incluye y «Usar modelos con tallas y colores» está encendido. */
export function variantsUser(
  permissions: string[],
  options: { inPlan?: boolean; switchedOn?: boolean } = {},
): AuthUser {
  const { inPlan = true, switchedOn = true } = options;
  return buildAuthUser({
    permissions,
    subscription: inPlan ? SUBSCRIPTION_WITH_VARIANTS : SUBSCRIPTION_PLUS,
    tenant: buildTenantBlock({ usesVariants: switchedOn }),
  });
}

const TALLAS = ["26", "27", "28"];
const COLORES = ["Negro", "Blanco"];

/** Una variante del tenis, con el id, el SKU y el nombre que le pondría el API. */
export function tenisVariant(
  talla: string,
  color: string,
  extra: Partial<ProductModelVariant> = {},
): ProductModelVariant {
  const sku = `TENRUN-${talla}-${color.toUpperCase()}`;
  return {
    id: `var-${talla}-${color.toLowerCase()}`,
    sku,
    name: `Tenis Runner · ${talla} · ${color}`,
    values: [talla, color],
    price: "899.00",
    cost: "450.00",
    barcode: null,
    archived: false,
    ...extra,
  };
}

/** El modelo con sus seis variantes, como `GET /product-models/:id`. */
export function buildTenisModel(extra: Partial<ProductModelDetail> = {}): ProductModelDetail {
  return {
    id: "model-tenis",
    code: "TENRUN",
    name: "Tenis Runner",
    archived: false,
    axes: [
      { name: "Talla", values: [...TALLAS] },
      { name: "Color", values: [...COLORES] },
    ],
    variants: TALLAS.flatMap((talla) => COLORES.map((color) => tenisVariant(talla, color))),
    ...extra,
  };
}

/**
 * La existencia de cada variante, como `GET /product-models/:id/stock`. Por
 * omisión, 4 de cada una y el 28 Blanco en cero.
 */
export function buildTenisStock(
  quantities: Record<string, string> = { "TENRUN-28-BLANCO": "0" },
  extra: Partial<ProductModelStock> = {},
): ProductModelStock {
  const model = buildTenisModel();
  return {
    id: model.id,
    code: model.code,
    name: model.name,
    warehouseId: null,
    axes: model.axes,
    variants: model.variants.map((variant) => ({
      id: variant.id,
      sku: variant.sku,
      values: variant.values,
      quantity: quantities[variant.sku] ?? "4",
    })),
    ...extra,
  };
}

/** Una variante del tenis como renglón del listado de productos (`GET /products`). */
export function tenisListItem(talla: string, color: string): ProductListItemWithModel {
  const variant = tenisVariant(talla, color);
  return {
    id: variant.id,
    sku: variant.sku,
    name: variant.name,
    baseUnit: "unit",
    isComposite: false,
    isActive: true,
    taxGroupId: null,
    attributes: {},
    price: variant.price,
    model: { id: "model-tenis", code: "TENRUN", name: "Tenis Runner" },
  };
}

/** Las seis variantes del tenis como renglones del listado. */
export function tenisListItems(): ProductListItemWithModel[] {
  return TALLAS.flatMap((talla) => COLORES.map((color) => tenisListItem(talla, color)));
}
