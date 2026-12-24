import {
  Boxes,
  ClipboardCheck,
  ClipboardList,
  Coins,
  FileSpreadsheet,
  Package,
  PackageSearch,
  PackageX,
  Percent,
  Scale,
  ScrollText,
  Timer,
  TrendingUp,
  Truck,
  Users,
  Wrench,
} from "lucide-react";
import type { NavIcon } from "@/lib/modules/nav";

/**
 * Qué reportes hay y quién los ve. Lo leen la pantalla de Reportes
 * (`reports-hub.tsx`) y el buscador del menú (F10-MENU): un reporte nuevo se
 * agrega aquí y sale en los dos.
 */
export interface ReportCard {
  key: string;
  icon: NavIcon;
  /** Adónde lleva. Ausente en las que descargan sin moverse. */
  to?: string;
  /**
   * El permiso que hace falta. Vencimientos y tránsito piden `inventory:read`
   * y no `reports:read`: exportar la pantalla que ya estás viendo no puede
   * exigir un permiso nuevo (mismo criterio que «reimprimir es leer»).
   */
  permission: string;
}

/**
 * F10-RPT-05 — las tarjetas van en cinco secciones (Carlos, 2026-11-25: «se
 * pueden agrupar los reportes de ventas, otra agrupación por control de
 * Inventario … y otras agrupaciones que me recomiendes»). Cada sección tiene
 * su título y una línea de ayuda (`reports.hub.sections.<key>`).
 */
export interface ReportSection {
  key: "sales" | "profit" | "cash" | "inventory" | "downloads";
  cards: readonly ReportCard[];
}

export const REPORT_SECTIONS: readonly ReportSection[] = [
  {
    key: "sales",
    cards: [
      // Con sus pantallas ya construidas (F5-SALES-03) vuelven a ser enlaces:
      // ahí se filtra y desde ahí se exporta con los filtros puestos, que es
      // más útil que bajar el universo entero desde el hub.
      { key: "sales", icon: FileSpreadsheet, to: "/reports/sales", permission: "reports:read" },
      // Ventas con más resolución: una línea de ticket por renglón. Mismo
      // permiso que Ventas; el catálogo de servicios solo pide un permiso
      // (`services:read`) y Ventas por producto tampoco pide el de productos.
      {
        key: "salesByProduct",
        icon: PackageSearch,
        to: "/reports/sales-by-product",
        permission: "reports:read",
      },
      {
        key: "salesByService",
        icon: Wrench,
        to: "/reports/sales-by-service",
        permission: "reports:read",
      },
      // F10-RPT-04: el reporte por artículo, en sus tres vistas.
      { key: "topSold", icon: TrendingUp, to: "/reports/top-sold", permission: "reports:read" },
    ],
  },
  {
    key: "profit",
    cards: [
      { key: "topProfit", icon: Coins, to: "/reports/top-profit", permission: "reports:read" },
      // S6: lo de HOY; el de arriba lee lo ya vendido. «Vendidos bajo su costo» no
      // tiene tarjeta: es su detalle, y se abre desde ahí y desde el Panel.
      { key: "margins", icon: Scale, to: "/reports/margins", permission: "reports:read" },
    ],
  },
  {
    key: "cash",
    cards: [
      // F5-SHIFT-04: cada turno con su arqueo; quien lee ventas lee cierres.
      { key: "shifts", icon: ClipboardCheck, to: "/reports/shifts", permission: "reports:read" },
      // F4-TAX-21: lo cobrado por impuesto y tasa; quien lee ventas lo declara.
      { key: "taxes", icon: Percent, to: "/reports/taxes", permission: "reports:read" },
    ],
  },
  {
    key: "inventory",
    cards: [
      { key: "stock", icon: Package, to: "/reports/stock", permission: "reports:read" },
      // S7: qué resurtir y qué retirar del catálogo.
      {
        key: "outOfStock",
        icon: PackageX,
        to: "/reports/out-of-stock",
        permission: "reports:read",
      },
      // El kardex necesita un producto ELEGIDO, así que la tarjeta lleva al
      // catálogo: desde ahí se abre la ficha y su pestaña de Kardex, donde
      // está el botón de exportar (F5-KDX-02). Una pantalla nueva acá pediría
      // el mismo buscador de productos que el catálogo ya tiene.
      { key: "kardex", icon: ScrollText, to: "/catalog/products", permission: "reports:read" },
      { key: "expiring", icon: Timer, to: "/movements/expiring", permission: "inventory:read" },
      { key: "inTransit", icon: Truck, to: "/movements/transfers", permission: "inventory:read" },
    ],
  },
  {
    key: "downloads",
    cards: [
      { key: "products", icon: ClipboardList, permission: "reports:read" },
      { key: "users", icon: Users, permission: "reports:read" },
      { key: "warehouses", icon: Boxes, permission: "reports:read" },
    ],
  },
];
