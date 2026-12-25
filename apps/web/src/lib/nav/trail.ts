import type { FileRoutesByFullPath } from "@/routeTree.gen";
import { type Menu, menuLinks } from "./menu";

/**
 * F10-TRAIL — en qué NIVEL está cada pantalla (Carlos, 2026-12-25). De aquí
 * salen las dos cosas que responden «¿dónde estoy?»: la ruta de la barra de
 * arriba (`screen-trail.tsx`) y la opción encendida del menú (`side-menu.tsx`).
 * Es una sola tabla para que no se contradigan.
 */
export type ScreenPath = keyof FileRoutesByFullPath;

/** Un nivel de arriba: una pantalla que se puede abrir. */
export interface TrailLevel {
  label: string;
  to: string;
  search?: Record<string, string>;
}

export interface ScreenPlace {
  /**
   * La opción del menú de la que cuelga: el primer nivel. `null` si solo se sabe
   * con los datos cargados (un documento de inventario, por su tipo).
   */
  under: string | null;
  /** Los niveles de en medio, cuando no dependen de los datos. */
  between?: readonly { to: string; titleKey: string }[];
  /** Cómo se llama. Ausente si se llama como lo que muestra: ver `useOpenScreen`. */
  titleKey?: string;
}

/**
 * - `"first"`: es una opción del menú (o Mi perfil). No hay a dónde subir.
 * - `"outside"`: no lleva la barra: las de antes de entrar y la consulta sin red.
 *
 * El tipo obliga a declarar TODAS las rutas: una pantalla nueva no compila
 * hasta decidir en qué nivel va.
 */
export const SCREEN_PLACES: Record<ScreenPath, ScreenPlace | "first" | "outside"> = {
  "/": "outside",
  "/accept-invitation": "outside",
  "/forgot-password": "outside",
  "/login": "outside",
  "/onboarding": "outside",
  "/price-check": "outside",
  "/register": "outside",
  "/reset-password": "outside",
  "/verify": "outside",
  "/verify-email": "outside",
  "/view-as": "outside",

  "/dashboard": "first",
  "/profile": "first",

  "/admin/tenants/": "first",
  "/admin/tenants/$tenantId": { under: "/admin/tenants" },
  "/admin/billing": "first",
  "/admin/site/leads": "first",
  "/admin/site/metrics": "first",

  "/pos/": "first",
  "/pos/quotes/": "first",
  "/pos/quotes/new": { under: "/pos/quotes", titleKey: "pos.quote.newTitle" },
  "/pos/sales": "first",
  "/pos/close": "first",

  "/restaurant/tables": "first",
  "/restaurant/orders/": "first",
  // Abierta cuelga de Mesas; cerrada, de Cuentas. Lo dice la pantalla.
  "/restaurant/orders/$orderId": { under: "/restaurant/tables" },
  "/restaurant/setup": "first",

  "/warehouses": "first",
  "/catalog/products": "first",
  "/catalog/products/quick": { under: "/catalog/products", titleKey: "products.quick.title" },
  "/catalog/product-models/new": {
    under: "/catalog/products",
    titleKey: "products.models.form.title",
  },
  "/catalog/product-models/$modelId": { under: "/catalog/products" },
  "/catalog/services": "first",
  "/catalog/schema": "first",
  "/catalog/lists": "first",
  "/suppliers/": "first",
  "/suppliers/new": { under: "/suppliers", titleKey: "suppliers.form.createTitle" },
  "/suppliers/$supplierId": { under: "/suppliers" },

  "/movements/entries": "first",
  "/movements/exits": "first",
  "/movements/transfers": "first",
  "/movements/counts": "first",
  "/movements/expiring": "first",
  "/movements/documents/$documentId": { under: null },

  "/purchases/": "first",
  "/purchases/new": { under: "/purchases", titleKey: "purchases.new.title" },
  "/purchases/$purchaseId": { under: "/purchases" },
  "/purchase-orders/": "first",
  "/purchase-orders/new": { under: "/purchase-orders", titleKey: "purchaseOrders.new.title" },
  "/purchase-orders/$orderId": { under: "/purchase-orders" },
  "/purchase-orders/$orderId/receipts/$receiptId": { under: "/purchase-orders" },
  "/expenses/": "first",
  "/expenses/new": { under: "/expenses", titleKey: "expenses.form.createTitle" },
  "/expenses/$expenseId": { under: "/expenses" },
  "/expenses/categories": "first",

  "/reception/customers/": "first",
  "/reception/customers/new": { under: "/reception/customers" },
  "/reception/customers/$customerId": { under: "/reception/customers" },
  "/reception/turns": "first",

  "/medical-clinic/lab-studies": "first",
  "/medical-clinic/diagnostic-studies": "first",
  "/medical-clinic/attend": "first",
  "/medical-clinic/patients/new": {
    under: "/medical-clinic/attend",
    titleKey: "medicalClinic.patient.newTitle",
  },
  "/medical-clinic/patients/$customerId/": { under: "/medical-clinic/attend" },
  "/medical-clinic/records/": "first",
  "/medical-clinic/records/$recordId/": { under: "/medical-clinic/attend" },
  "/medical-clinic/records/$recordId/orders/": { under: "/medical-clinic/attend" },
  "/medical-clinic/records/$recordId/orders/$orderKind": { under: "/medical-clinic/attend" },
  "/medical-clinic/records/$recordId/sections/$sectionKey": { under: "/medical-clinic/attend" },

  "/reports/": "first",
  "/reports/sales": { under: "/reports", titleKey: "reports.hub.sales.title" },
  "/reports/sales-by-product": { under: "/reports", titleKey: "reports.hub.salesByProduct.title" },
  "/reports/sales-by-service": { under: "/reports", titleKey: "reports.hub.salesByService.title" },
  "/reports/top-sold": { under: "/reports", titleKey: "reports.hub.topSold.title" },
  "/reports/top-profit": { under: "/reports", titleKey: "reports.hub.topProfit.title" },
  "/reports/margins": { under: "/reports", titleKey: "reports.hub.margins.title" },
  // No tiene tarjeta en Reportes: es el detalle de «Costo contra precio».
  "/reports/below-cost": {
    under: "/reports",
    between: [{ to: "/reports/margins", titleKey: "reports.hub.margins.title" }],
    titleKey: "reports.hub.belowCost.title",
  },
  "/reports/shifts": { under: "/reports", titleKey: "reports.shifts.title" },
  "/reports/taxes": { under: "/reports", titleKey: "reports.taxes.title" },
  "/reports/stock": { under: "/reports", titleKey: "reports.hub.stock.title" },
  "/reports/out-of-stock": { under: "/reports", titleKey: "reports.hub.outOfStock.title" },

  "/system/users": "first",
  "/system/roles": "first",
  "/system/devices": "first",
  "/system/sign-ins": "first",
  "/settings/billing": "first",
};

/** Lo que una pantalla abierta dice de sí misma: ver `useOpenScreen`. */
export interface OpenScreen {
  name: string;
  /** Si cuelga de otra opción que la de su ruta. */
  under?: string;
  /** Los niveles de en medio que salen de los datos: el paciente, la orden. */
  between?: readonly TrailLevel[];
  /** Con qué filtro regresa al primer nivel. */
  search?: Record<string, string>;
}

export interface Trail {
  /** La opción del menú que se enciende. */
  menuLink: string | undefined;
  /** De arriba hacia abajo. Vacío en el primer nivel. */
  parents: TrailLevel[];
  /** `undefined` mientras cargan los datos de los que sale el nombre. */
  current: string | undefined;
}

export function buildTrail({
  path,
  menu,
  open,
  t,
}: {
  path: ScreenPath | undefined;
  menu: Menu;
  open: OpenScreen | null;
  t: (key: string) => string;
}): Trail {
  const place = path === undefined ? undefined : SCREEN_PLACES[path];
  if (path === undefined || place === undefined || place === "outside") {
    return { menuLink: undefined, parents: [], current: undefined };
  }
  // Un detalle que se abre dentro de su lista (la ficha de un producto) comparte
  // la ruta con ella: es un segundo nivel en cuanto dice su nombre.
  const own = place === "first" ? path.replace(/\/$/, "") : null;
  if (own !== null && open === null) {
    return { menuLink: own, parents: [], current: undefined };
  }
  const under = open?.under ?? own ?? (place === "first" ? null : place.under);
  const fixed = place === "first" ? [] : (place.between ?? []);
  const titleKey = place === "first" ? undefined : place.titleKey;
  // El nombre del primer nivel es el del menú, y si no está en el menú de quien
  // entró es que no lo puede abrir: no se le ofrece.
  const first = menuLinks(menu).find((link) => link.to === under);

  return {
    menuLink: under ?? undefined,
    parents:
      first === undefined
        ? []
        : [
            { label: first.label, to: first.to, ...(open?.search && { search: open.search }) },
            ...fixed.map((level) => ({ label: t(level.titleKey), to: level.to })),
            ...(open?.between ?? []),
          ],
    current: open?.name ?? (titleKey === undefined ? undefined : t(titleKey)),
  };
}
