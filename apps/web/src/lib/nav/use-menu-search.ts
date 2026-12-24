import { UserRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import { usePermissions } from "@/lib/auth/permissions";
import { REPORT_SECTIONS } from "@/lib/reports/report-cards";
import { type Menu, type MenuSearchEntry, menuLinks, searchMenu } from "./menu";

/**
 * Las otras palabras con que la gente busca cada pantalla, por su dirección:
 * `common.layout.menuSearch.keywords.<clave>`. Una pantalla sin entrada se
 * encuentra por su nombre y el de su sección.
 */
const KEYWORDS: Record<string, string> = {
  "/dashboard": "dashboard",
  "/reports": "reports",
  "/pos": "sell",
  "/pos/quotes": "quotes",
  "/pos/sales": "sales",
  "/pos/close": "shiftClose",
  "/restaurant/tables": "tables",
  "/restaurant/orders": "orders",
  "/restaurant/setup": "tableSetup",
  "/warehouses": "warehouses",
  "/catalog/products": "products",
  "/catalog/services": "services",
  "/suppliers": "suppliers",
  "/catalog/schema": "schema",
  "/catalog/lists": "lists",
  "/movements/entries": "entries",
  "/movements/exits": "exits",
  "/movements/transfers": "transfers",
  "/movements/counts": "counts",
  "/movements/expiring": "expiring",
  "/reception/customers": "customers",
  "/reception/turns": "turns",
  "/medical-clinic/lab-studies": "labStudies",
  "/medical-clinic/diagnostic-studies": "diagnosticStudies",
  "/medical-clinic/attend": "attend",
  "/medical-clinic/records": "records",
  "/purchases": "purchases",
  "/purchase-orders": "purchaseOrders",
  "/expenses": "expenses",
  "/expenses/categories": "expenseCategories",
  "/system/users": "users",
  "/system/roles": "roles",
  "/system/devices": "devices",
  "/system/sign-ins": "signIns",
  "/settings/billing": "billing",
  "/reports/sales": "reportSales",
  "/reports/sales-by-product": "reportSalesByProduct",
  "/reports/top-sold": "reportTopSold",
  "/reports/top-profit": "reportTopProfit",
  "/reports/margins": "reportMargins",
  "/reports/shifts": "reportShifts",
  "/reports/taxes": "reportTaxes",
  "/reports/stock": "reportStock",
  "/reports/out-of-stock": "reportOutOfStock",
};

/**
 * F10-MENU — lo que encuentra el buscador del menú: sus opciones y, además, lo
 * que no tiene renglón propio, cada reporte y Mi perfil. Solo lo que esa persona
 * puede abrir: el menú ya viene filtrado y cada reporte trae su permiso.
 */
export function useMenuSearch(menu: Menu, query: string): MenuSearchEntry[] {
  const { t } = useTranslation();
  const { has } = usePermissions();
  if (query.trim() === "") return [];

  const keywordsOf = (key: string | undefined) =>
    key === undefined ? "" : t(`common.layout.menuSearch.keywords.${key}`);
  const contextOf = new Map(
    menu.sections.flatMap((section) => section.links.map((link) => [link.to, section.label])),
  );

  const options = menuLinks(menu);
  const inMenu = new Set(options.map((link) => link.to));
  // Kardex, Vencimientos y En tránsito abren pantallas que ya están en el menú.
  const reports = REPORT_SECTIONS.flatMap((section) => section.cards).flatMap((card) =>
    card.to !== undefined && has(card.permission) && !inMenu.has(card.to)
      ? [
          {
            to: card.to,
            label: t(`reports.hub.${card.key}.title`),
            icon: card.icon,
            locked: false,
            context: t("reports.nav.item"),
          },
        ]
      : [],
  );
  const profile = {
    to: "/profile",
    label: t("common.layout.userMenu.profile"),
    icon: UserRound,
    locked: false,
    context: null,
    // Las tarjetas del negocio solo las ve quien lo administra.
    keywords: [keywordsOf("profile"), has("tenants:manage") ? keywordsOf("business") : ""].join(),
  };

  return searchMenu(
    [
      ...[
        ...options.map((link) => ({ ...link, context: contextOf.get(link.to) ?? null })),
        ...reports,
      ].map((entry) => ({ ...entry, keywords: keywordsOf(KEYWORDS[entry.to]) })),
      profile,
    ],
    query,
  );
}
