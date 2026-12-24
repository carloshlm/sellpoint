import type { PlanFeatures } from "@sellpoint/shared";
import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  BarChart3,
  Building2,
  Calculator,
  CalendarClock,
  ClipboardList,
  CreditCard,
  FileText,
  History,
  Inbox,
  LayoutDashboard,
  LineChart,
  ListTree,
  MonitorCheck,
  Package,
  Receipt,
  Settings,
  Shield,
  ShoppingCart,
  Users,
  Warehouse,
  Wrench,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { usePermissions } from "@/lib/auth/permissions";
import { usePlan } from "@/lib/billing/use-plan";
import { type NavIcon, SUPPLIERS_LINK, SUPPLIERS_MODULES } from "@/lib/modules/nav";
import { useModuleNav } from "@/lib/modules/use-module-nav";
import { useAuthStore } from "@/stores/auth.store";
import type { Menu, MenuLink, MenuSection } from "./menu";

/**
 * F10-MENU — el menú de quien entró: qué ve y en qué orden (Carlos,
 * 2026-12-24: ocho secciones en lugar de once).
 *
 * F7-WEB-07: el PERMISO decide si el ROL puede; el FEATURE, si el PLAN lo
 * incluye. Sin permiso, la opción no existe. Sin el plan, se ve CON CANDADO: un
 * SaaS que quiere vender deja ver lo que te pierdes, y el clic abre los planes.
 *
 * Cada opción se decide por SU permiso, y una sección sin opciones no se pinta.
 */
export function useMenu(): Menu {
  const { t } = useTranslation();
  const { has } = usePermissions();
  const { hasFeature, hasModule } = usePlan();
  // F9-RECEP-18: el menú de los módulos llega RESUELTO (módulo, permiso y
  // configuración del negocio); aquí no se sabe de ningún módulo por dentro.
  const modules = useModuleNav();
  // El backoffice es SOLO del dueño de la plataforma (el server re-verifica igual).
  const isPlatformAdmin = useAuthStore((state) => state.user?.isPlatformAdmin === true);

  const link = (
    allowed: boolean,
    to: string,
    label: string,
    icon: NavIcon,
    feature?: keyof PlanFeatures,
  ): MenuLink[] =>
    allowed ? [{ to, label, icon, locked: feature !== undefined && !hasFeature(feature) }] : [];
  const moduleSection = (key: string): MenuSection[] =>
    modules.filter((group) => group.key === key);

  // Compras y Gastos son dos módulos de cuatro opciones entre los dos: con
  // ambos van juntos; con uno solo, la sección lleva el nombre de ese.
  const spending = [...moduleSection("purchases"), ...moduleSection("expenses")];

  const sections: MenuSection[] = [
    // Lo de quien administra la plataforma va primero (Carlos, 2026-09-04):
    // entra a ver negocios, no a vender.
    {
      key: "backoffice",
      label: t("common.layout.nav.backoffice"),
      links: [
        ...link(
          isPlatformAdmin,
          "/admin/tenants",
          t("common.billing.admin.tenants.title"),
          Building2,
        ),
        ...link(isPlatformAdmin, "/admin/billing", t("common.billing.admin.title"), Wrench),
        ...link(isPlatformAdmin, "/admin/site/leads", t("common.site.leads.title"), Inbox),
        ...link(isPlatformAdmin, "/admin/site/metrics", t("common.site.metrics.title"), LineChart),
      ],
    },
    // F4-UI-03: aparece si se puede vender O consultar. Un auditor con solo
    // `pos:view` tiene que llegar al historial sin poder cobrar nada.
    {
      key: "pos",
      label: t("pos.title"),
      alwaysOpen: true,
      links: [
        ...link(has("pos:sell"), "/pos", t("pos.nav.sell"), ShoppingCart),
        ...link(has("pos:quote"), "/pos/quotes", t("pos.nav.quote"), FileText, "quotes"),
        ...link(has("pos:view"), "/pos/sales", t("pos.nav.history"), Receipt),
        ...link(has("pos:sell"), "/pos/close", t("pos.nav.close"), Calculator),
      ],
    },
    // F10-TIPS-REG S11 (Carlos, 2026-12-01): el restaurante, bajo Punto de venta.
    ...moduleSection("restaurant"),
    // Sucursales es un catálogo más y va primero (Carlos, 2026-09-01), y
    // Proveedores también lo es (2026-09-12), mientras el negocio tenga alguno
    // de los dos módulos que le dan sentido. Campos y Subcatálogos, al final:
    // son con lo que se arman los catálogos.
    {
      key: "catalogs",
      label: t("catalogs.nav.group"),
      links: [
        ...link(has("warehouses:read"), "/warehouses", t("warehouses.nav.group"), Warehouse),
        ...link(has("products:read"), "/catalog/products", t("catalogs.nav.products"), Package),
        ...link(has("services:read"), "/catalog/services", t("services.nav.item"), Wrench),
        ...link(
          has(SUPPLIERS_LINK.permission) && SUPPLIERS_MODULES.some((key) => hasModule(key)),
          SUPPLIERS_LINK.to,
          t(SUPPLIERS_LINK.labelKey),
          SUPPLIERS_LINK.icon,
        ),
        ...link(
          has("catalogs:manage"),
          "/catalog/schema",
          t("catalogs.nav.schema"),
          Settings,
          "custom_fields",
        ),
        ...link(
          has("catalogs:read"),
          "/catalog/lists",
          t("catalogs.nav.lists"),
          ListTree,
          "custom_fields",
        ),
      ],
    },
    // F3-NAV-02: los cinco listados se ven con `inventory:read`. El botón de
    // CREAR vive en cada pantalla: quien audita mira sin poder mover.
    {
      key: "movements",
      label: t("inventory.nav.group"),
      links: (
        [
          ["/movements/entries", "inventory.nav.entries", ArrowDownToLine, "movements"],
          ["/movements/exits", "inventory.nav.exits", ArrowUpFromLine, "movements"],
          ["/movements/transfers", "inventory.nav.transfers", ArrowLeftRight, "transfers"],
          ["/movements/counts", "inventory.nav.counts", ClipboardList, "movements"],
          ["/movements/expiring", "inventory.nav.expiring", CalendarClock, "lots"],
        ] as const
      ).flatMap(([to, label, icon, feature]) =>
        link(has("inventory:read"), to, t(label), icon, feature),
      ),
    },
    // Pegados a Movimientos: una compra se recibe con una entrada (Carlos, 2026-12-24).
    ...(spending.length > 1
      ? [
          {
            key: "spending",
            label: t("common.layout.nav.purchasesAndExpenses"),
            links: spending.flatMap((group) => group.links),
          },
        ]
      : spending),
    // F9-MOD-08: los demás módulos, en el orden de siempre. Sin el módulo la
    // sección NO existe, ni con candado.
    ...modules.filter((group) => !["restaurant", "purchases", "expenses"].includes(group.key)),
    {
      key: "system",
      label: t("common.layout.nav.system"),
      links: [
        ...link(has("users:read"), "/system/users", t("users.page.title"), Users),
        ...link(has("roles:read"), "/system/roles", t("users.roles.page.title"), Shield),
        // F10-PASSKEY-05 y F10-SIGNINS: son de quien administra usuarios.
        ...link(
          has("users:manage") && hasModule("trusted_devices"),
          "/system/devices",
          t("users.devices.page.title"),
          MonitorCheck,
        ),
        ...link(
          has("users:manage") && hasModule("sign_in_history"),
          "/system/sign-ins",
          t("users.signIns.page.title"),
          History,
        ),
        ...link(
          has("tenants:manage"),
          "/settings/billing",
          t("common.billing.me.title"),
          CreditCard,
        ),
      ],
    },
  ];

  return {
    top: [
      ...link(true, "/dashboard", t("common.layout.nav.dashboard"), LayoutDashboard),
      ...link(has("reports:read"), "/reports", t("reports.nav.item"), BarChart3),
    ],
    sections: sections.filter((section) => section.links.length > 0),
  };
}
