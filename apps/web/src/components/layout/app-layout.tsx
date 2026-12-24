import type { InventoryDocumentType } from "@sellpoint/shared";
import {
  Link,
  type LinkProps,
  useMatch,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  BarChart3,
  Building2,
  Calculator,
  CalendarClock,
  ChevronDown,
  ClipboardList,
  CreditCard,
  FileText,
  History,
  Inbox,
  LayoutDashboard,
  LineChart,
  Lock,
  LogOut,
  Menu,
  MonitorCheck,
  Package,
  Receipt,
  Settings,
  Shield,
  ShoppingCart,
  User,
  UserRound,
  Warehouse,
  Wrench,
} from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { BillingBanner } from "@/components/billing/billing-banner";
import { PlanGate } from "@/components/billing/plan-gate";
import { OfflineBanner } from "@/components/layout/offline-banner";
import { TermsGate } from "@/components/legal/terms-gate";
import { useLogout } from "@/lib/auth/hooks";
import { usePermissions } from "@/lib/auth/permissions";
import { closeViewAs } from "@/lib/auth/view-as";
import { usePlan } from "@/lib/billing/use-plan";
import { useDocument } from "@/lib/inventory/hooks";
import { SUPPLIERS_LINK, SUPPLIERS_MODULES } from "@/lib/modules/nav";
import { useModuleNav } from "@/lib/modules/use-module-nav";
import { useAuthStore } from "@/stores/auth.store";
import { useBillingStore } from "@/stores/billing.store";

// F6-RELEASE-04: versión y build bakeados por el Dockerfile del web; en local, 0.0.0/local.
const APP_VERSION = import.meta.env.VITE_APP_VERSION ?? "0.0.0";
const APP_BUILD = import.meta.env.VITE_APP_BUILD ?? "local";
/**
 * F1-WEB-AUTH-09: shell autenticado — sidebar colapsable + header con menú de
 * usuario. Reemplaza al nav placeholder de F0. SOLO tokens de marca
 * (`--sidebar*`, bg-card, border-border...): el theming por tenant repinta
 * todo sin tocar este componente.
 *
 * Un solo estado `expanded` con doble lectura responsive:
 * - Desktop (md+): expandido = rail ancho con labels; colapsado = rail de íconos.
 * - Móvil: expandido = drawer superpuesto con backdrop; colapsado = oculto.
 * El valor inicial sigue el viewport (matchMedia); en jsdom (sin matchMedia)
 * cae a expandido.
 */
/**
 * El logotipo de la marca en el sidebar.
 *
 * Son DOS archivos y no uno con filtros: el logotipo es un círculo macizo, y
 * el negro se pierde sobre un sidebar oscuro igual que el blanco sobre uno
 * claro. Las dos variantes viven en el DOM y `dark:` decide cuál se ve —
 * `applyTheme` enciende la clase `.dark` en <html>, así que un
 * `<picture media="(prefers-color-scheme: dark)">` miraría la preferencia del
 * SISTEMA y no el tema que la persona eligió en su perfil.
 *
 * `nombra` distingue los dos usos: con la palabra «SellPointy» al lado el
 * logotipo es decoración (`alt=""`, que además lo saca del árbol de
 * accesibilidad); contraído es lo único que queda, y ahí SÍ nombra la marca.
 */
function BrandLogo({ nombra }: { nombra: boolean }) {
  const alt = nombra ? "SellPointy" : "";
  return (
    <>
      <img
        src="/logo-light.png"
        alt={alt}
        width={32}
        height={32}
        className="size-8 shrink-0 dark:hidden"
      />
      <img
        src="/logo-dark.png"
        alt={alt}
        width={32}
        height={32}
        className="hidden size-8 shrink-0 dark:block"
      />
    </>
  );
}

/**
 * La sección del menú de cada tipo de documento de inventario. El detalle vive
 * en `/movements/documents/:id`, fuera de las rutas del menú, así que ningún
 * item se encendía al abrir un inventario o una entrada y uno se perdía
 * (Carlos, 2026-10-31). La decide el tipo del documento abierto.
 */
const MENU_POR_TIPO_DE_DOCUMENTO: Record<InventoryDocumentType, string> = {
  entry: "/movements/entries",
  exit: "/movements/exits",
  physical_count: "/movements/counts",
};

function AppLayout({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation();
  const documentoAbierto = useMatch({
    from: "/movements/documents/$documentId",
    shouldThrow: false,
  });
  // La misma consulta que la pantalla del detalle: el caché la comparte, así
  // que encender el menú no cuesta otra petición.
  const { data: documento } = useDocument(documentoAbierto?.params.documentId ?? null);
  const seccionDelDocumento =
    documentoAbierto && documento ? MENU_POR_TIPO_DE_DOCUMENTO[documento.type] : undefined;
  const { has } = usePermissions();
  // F7-WEB-07: el PERMISO decide si el ROL puede; el FEATURE si el PLAN
  // incluye. Lo que el plan no incluye se muestra CON CANDADO (no se
  // oculta): un SaaS que quiere upsell deja ver lo que te pierdes — el
  // click abre el modal de planes.
  const { hasFeature, hasModule } = usePlan();
  // F9-RECEP-18: el menú de los módulos llega RESUELTO (módulo, permiso y
  // configuración del negocio); el layout no sabe de ningún módulo.
  const modulos = useModuleNav();
  // En los menús de módulos un destino puede ser prefijo de otro (`/expenses` y
  // `/expenses/categories`): el router enciende los dos (Carlos, 2026-11-01).
  // Gana el MÁS específico que contiene la ruta actual, y solo ese; así
  // «Gastos» sigue encendido en «Registrar gasto» o en el detalle de un gasto.
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const enlaceDeModuloActivo = React.useMemo(
    () =>
      modulos
        .flatMap((grupo) => grupo.links.map((link) => link.to))
        .filter((to) => pathname === to || pathname.startsWith(`${to}/`))
        .sort((a, b) => b.length - a.length)[0],
    [modulos, pathname],
  );
  const openPlansModal = useBillingStore((state) => state.openPlansModal);
  const navLock = (
    label: string,
    Icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" | "false" }>,
  ) => (
    <button
      type="button"
      key={label}
      aria-label={label}
      onClick={openPlansModal}
      className="flex items-center gap-3 rounded-md px-3 py-2 text-left font-medium text-sm opacity-60 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring"
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      {expanded && <span className="truncate">{label}</span>}
      <Lock className="ml-auto size-3 shrink-0" aria-hidden="true" />
    </button>
  );
  const [expanded, setExpanded] = React.useState(
    () => window.matchMedia?.("(min-width: 768px)")?.matches ?? true,
  );
  // F1-WEB-USERS cross-cutting: "Sistema" es visible en modo SOLO LECTURA con
  // users:read O roles:read (decisión #327) — los controles de mutación
  // dentro de cada página se gatean por separado con `:manage`.
  const canSeeUsersNav = has("users:read");
  const canSeeRolesNav = has("roles:read");
  // F10-PASSKEY-05: autorizar equipos es de quien administra usuarios.
  const canSeeDevicesNav = has("users:manage") && hasModule("trusted_devices");
  // F10-SIGNINS: el historial de entradas, igual.
  const canSeeSignInsNav = has("users:manage") && hasModule("sign_in_history");
  const canSeeSystemNav = canSeeUsersNav || canSeeRolesNav || canSeeDevicesNav || canSeeSignInsNav;

  // F2: mismo criterio que "Sistema" — el grupo se ve con cualquier `:read`
  // del dominio, y cada link se gatea por SU permiso.
  // F4-CASHBOX-03 / F4-UI-03: el grupo del POS aparece si se puede vender O
  // consultar — un auditor con solo `pos:view` tiene que llegar al historial
  // sin poder cobrar nada. Cada item se gatea con SU permiso (regla del nav
  // de F2). La cotización llega con F4-QUOTE-03.
  const canSeeSellNav = has("pos:sell");
  const canSeeQuoteNav = has("pos:quote");
  const canSeeSalesNav = has("pos:view");
  const canSeePosNav = canSeeSellNav || canSeeQuoteNav || canSeeSalesNav;
  // F5-HUB-02: Reportes es un grupo de UNA entrada y no un ítem suelto, para
  // que el día que sume «Reportes programados» no haya que reacomodar el nav.
  const canSeeReportsNav = has("reports:read");
  const canSeeProductsNav = has("products:read");
  const canSeeListsNav = has("catalogs:read");
  const canSeeSchemaNav = has("catalogs:manage");
  const canSeeServicesNav = has("services:read");
  const canSeeWarehousesNav = has("warehouses:read");
  // Almacenes vive DENTRO del grupo Catálogos (Carlos, 2026-09-01): es un
  // catálogo más, con su código y su importación, y va primero. Proveedores
  // también (Carlos, 2026-09-12): sale de Compras/Gastos y entra acá, cuarto,
  // mientras el negocio tenga alguno de los dos módulos que le dan sentido.
  const canSeeSuppliersNav =
    has(SUPPLIERS_LINK.permission) && SUPPLIERS_MODULES.some((key) => hasModule(key));
  const canSeeCatalogNav =
    canSeeWarehousesNav || canSeeProductsNav || canSeeServicesNav || canSeeSuppliersNav;
  // Campos y Subcatálogos son el MOTOR (lo que el negocio define), no un
  // catálogo: van en su propio grupo, «Catálogos personalizados».
  const canSeeCustomCatalogNav = canSeeListsNav || canSeeSchemaNav;
  // F3-NAV-02: los cinco listados de movimientos se ven con `inventory:read`.
  // El botón de CREAR, que exige `inventory:movement`, vive dentro de cada
  // pantalla: quien audita tiene que poder mirar sin poder mover.
  const canSeeInventoryNav = has("inventory:read");
  // F7-WEB-09/10: Mi plan para quien administra el negocio; el backoffice
  // SOLO para el dueño de la plataforma (el server re-verifica igual).
  const canSeeBillingNav = has("tenants:manage");
  const isPlatformAdmin = useAuthStore((state) => state.user?.isPlatformAdmin === true);

  /**
   * Un grupo de módulo del menú. Se pinta en dos lugares: el restaurante bajo
   * Punto de venta (F10-TIPS-REG S11) y los demás en su bloque de siempre.
   */
  const grupoDeModulo = (grupo: (typeof modulos)[number]) => (
    <fieldset
      key={grupo.key}
      aria-label={grupo.label}
      className="m-0 flex flex-col gap-1 border-0 p-0"
    >
      {expanded && (
        <span
          aria-hidden="true"
          data-slot="nav-section"
          className="px-3 pt-2 text-xs font-semibold text-sidebar-section uppercase"
        >
          {grupo.label}
        </span>
      )}
      {grupo.links.map((link) => {
        const Icon = link.icon;
        if (link.locked) {
          return navLock(link.label, Icon);
        }
        return (
          <Link
            key={link.to}
            to={link.to as LinkProps["to"]}
            // El router solo enciende la coincidencia exacta; el resto
            // lo decide `enlaceDeModuloActivo`, uno solo a la vez.
            activeOptions={{ exact: true }}
            aria-label={link.label}
            aria-current={link.to === enlaceDeModuloActivo ? "page" : undefined}
            className={`flex items-center gap-3 rounded-md px-3 py-2 font-medium text-sm hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground${link.to === enlaceDeModuloActivo ? " active" : ""}`}
          >
            <Icon className="size-4 shrink-0" aria-hidden="true" />
            {expanded && <span className="truncate">{link.label}</span>}
          </Link>
        );
      })}
    </fieldset>
  );

  return (
    <div data-slot="app-shell" className="flex min-h-dvh bg-background text-foreground">
      {expanded && (
        <button
          type="button"
          aria-label={t("common.layout.sidebarClose")}
          onClick={() => setExpanded(false)}
          className="fixed inset-0 z-40 bg-foreground/40 md:hidden"
        />
      )}

      <aside
        id="app-sidebar"
        data-slot="sidebar"
        className={
          expanded
            ? "fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:static"
            : "hidden border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:flex md:w-16 md:flex-col"
        }
      >
        <div
          data-testid="sidebar-brand"
          className={
            expanded
              ? "flex h-14 shrink-0 items-center justify-between gap-2 border-b border-sidebar-border px-4"
              : "flex h-14 shrink-0 items-center justify-center border-b border-sidebar-border px-4"
          }
        >
          {expanded && <span className="truncate text-lg font-semibold">SellPointy</span>}
          <BrandLogo nombra={!expanded} />
        </div>
        {/* ── El menú se DESPLAZA cuando no cabe (2026-08-22) ──────────────
            En un celular de 700 px, este menú mide 844: «Roles» terminaba en el
            píxel 892 y no había forma de llegar a él. Las tres clases son
            necesarias y `min-h-0` es la que nadie recuerda — un hijo de flex
            tiene `min-height: auto` y se NIEGA a encoger por debajo de su
            contenido, así que sin ella `overflow-y-auto` nunca se activa.
            Fijado por `lib/ui/menu-desplazable.test.ts`. */}
        <nav
          aria-label={t("common.layout.navLabel")}
          className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2"
        >
          <Link
            to="/dashboard"
            aria-label={t("common.layout.nav.dashboard")}
            className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
          >
            <LayoutDashboard className="size-4 shrink-0" aria-hidden="true" />
            {expanded && <span className="truncate">{t("common.layout.nav.dashboard")}</span>}
          </Link>
          <Link
            to="/profile"
            aria-label={t("common.layout.nav.profile")}
            className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
          >
            <User className="size-4 shrink-0" aria-hidden="true" />
            {expanded && <span className="truncate">{t("common.layout.nav.profile")}</span>}
          </Link>
          {/* El backoffice es un GRUPO (Carlos, 2026-09-02): va a crecer. Va
              ANTES de Catálogo y con «Negocios» arriba (Carlos, 2026-09-04):
              quien administra la plataforma entra a ver negocios, no a
              vender; lo suyo va primero. */}
          {isPlatformAdmin && (
            <fieldset
              aria-label={t("common.layout.nav.backoffice")}
              className="m-0 flex flex-col gap-1 border-0 p-0"
            >
              {expanded && (
                <span
                  aria-hidden="true"
                  data-slot="nav-section"
                  className="px-3 pt-2 text-xs font-semibold text-sidebar-section uppercase"
                >
                  {t("common.layout.nav.backoffice")}
                </span>
              )}
              <Link
                to="/admin/tenants"
                aria-label={t("common.billing.admin.tenants.title")}
                className="flex items-center gap-3 rounded-md px-3 py-2 font-medium text-sm hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
              >
                <Building2 className="size-4 shrink-0" aria-hidden="true" />
                {expanded && (
                  <span className="truncate">{t("common.billing.admin.tenants.title")}</span>
                )}
              </Link>
              <Link
                to="/admin/billing"
                aria-label={t("common.billing.admin.title")}
                className="flex items-center gap-3 rounded-md px-3 py-2 font-medium text-sm hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
              >
                <Wrench className="size-4 shrink-0" aria-hidden="true" />
                {expanded && <span className="truncate">{t("common.billing.admin.title")}</span>}
              </Link>
              {/* F11-SITE-LEAD-08/09: el sitio público también es backoffice,
                  así que va al final del mismo grupo. */}
              <Link
                to="/admin/site/leads"
                aria-label={t("common.site.leads.title")}
                className="flex items-center gap-3 rounded-md px-3 py-2 font-medium text-sm hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
              >
                <Inbox className="size-4 shrink-0" aria-hidden="true" />
                {expanded && <span className="truncate">{t("common.site.leads.title")}</span>}
              </Link>
              <Link
                to="/admin/site/metrics"
                aria-label={t("common.site.metrics.title")}
                className="flex items-center gap-3 rounded-md px-3 py-2 font-medium text-sm hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
              >
                <LineChart className="size-4 shrink-0" aria-hidden="true" />
                {expanded && <span className="truncate">{t("common.site.metrics.title")}</span>}
              </Link>
            </fieldset>
          )}
          {/* Punto de venta va ANTES de Catálogos (Carlos, 2026-09-22), justo
              después del backoffice. */}
          {canSeePosNav && (
            <fieldset aria-label={t("pos.title")} className="m-0 flex flex-col gap-1 border-0 p-0">
              {expanded && (
                <span
                  aria-hidden="true"
                  data-slot="nav-section"
                  className="px-3 pt-2 text-xs font-semibold text-sidebar-section uppercase"
                >
                  {t("pos.title")}
                </span>
              )}
              {canSeeSellNav && (
                <Link
                  to="/pos"
                  // `/pos` es PREFIJO de `/pos/quotes`, `/pos/sales` y
                  // `/pos/close`: sin `exact`, TanStack lo marca activo en las
                  // cuatro y quedan DOS items resaltados a la vez (Carlos lo vio
                  // el 2026-08-22). Un menú con dos items encendidos deja de
                  // responder la única pregunta que tiene: «¿dónde estoy?».
                  // Fijado para toda la clase por `lib/ui/menu-activo-exacto.test.ts`.
                  activeOptions={{ exact: true }}
                  aria-label={t("pos.nav.sell")}
                  className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
                >
                  <ShoppingCart className="size-4 shrink-0" aria-hidden="true" />
                  {expanded && <span className="truncate">{t("pos.nav.sell")}</span>}
                </Link>
              )}
              {canSeeQuoteNav && !hasFeature("quotes") && navLock(t("pos.nav.quote"), FileText)}
              {canSeeQuoteNav && hasFeature("quotes") && (
                <Link
                  to="/pos/quotes"
                  aria-label={t("pos.nav.quote")}
                  className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
                >
                  <FileText className="size-4 shrink-0" aria-hidden="true" />
                  {expanded && <span className="truncate">{t("pos.nav.quote")}</span>}
                </Link>
              )}
              {canSeeSalesNav && (
                <Link
                  to="/pos/sales"
                  aria-label={t("pos.nav.history")}
                  className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
                >
                  <Receipt className="size-4 shrink-0" aria-hidden="true" />
                  {expanded && <span className="truncate">{t("pos.nav.history")}</span>}
                </Link>
              )}
              {canSeeSellNav && (
                <Link
                  to="/pos/close"
                  aria-label={t("pos.nav.close")}
                  className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
                >
                  <Calculator className="size-4 shrink-0" aria-hidden="true" />
                  {expanded && <span className="truncate">{t("pos.nav.close")}</span>}
                </Link>
              )}
            </fieldset>
          )}
          {/* F10-TIPS-REG S11 (Carlos, 2026-12-01): «El menú de restaurante está
              muy abajo, puedes ponerlo debajo del bloque de punto de Venta y
              antes de Catálogos». Las mismas condiciones de siempre: módulo,
              interruptor y permiso de cada enlace. */}
          {modulos.filter((grupo) => grupo.key === "restaurant").map(grupoDeModulo)}
          {canSeeCatalogNav && (
            <fieldset
              aria-label={t("catalogs.nav.group")}
              className="m-0 flex flex-col gap-1 border-0 p-0"
            >
              {expanded && (
                <span
                  aria-hidden="true"
                  data-slot="nav-section"
                  className="px-3 pt-2 text-xs font-semibold text-sidebar-section uppercase"
                >
                  {t("catalogs.nav.group")}
                </span>
              )}
              {canSeeWarehousesNav && (
                <Link
                  to="/warehouses"
                  aria-label={t("warehouses.nav.group")}
                  className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
                >
                  <Warehouse className="size-4 shrink-0" aria-hidden="true" />
                  {expanded && <span className="truncate">{t("warehouses.nav.group")}</span>}
                </Link>
              )}
              {canSeeProductsNav && (
                <Link
                  to="/catalog/products"
                  aria-label={t("catalogs.nav.products")}
                  className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
                >
                  <Package className="size-4 shrink-0" aria-hidden="true" />
                  {expanded && <span className="truncate">{t("catalogs.nav.products")}</span>}
                </Link>
              )}
              {canSeeServicesNav && (
                <Link
                  to="/catalog/services"
                  aria-label={t("services.nav.item")}
                  className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
                >
                  <Wrench className="size-4 shrink-0" aria-hidden="true" />
                  {expanded && <span className="truncate">{t("services.nav.item")}</span>}
                </Link>
              )}
              {canSeeSuppliersNav && (
                <Link
                  to={SUPPLIERS_LINK.to as LinkProps["to"]}
                  aria-label={t(SUPPLIERS_LINK.labelKey)}
                  className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
                >
                  <SUPPLIERS_LINK.icon className="size-4 shrink-0" aria-hidden="true" />
                  {expanded && <span className="truncate">{t(SUPPLIERS_LINK.labelKey)}</span>}
                </Link>
              )}
            </fieldset>
          )}
          {canSeeCustomCatalogNav && (
            <fieldset
              aria-label={t("catalogs.nav.customGroup")}
              className="m-0 flex flex-col gap-1 border-0 p-0"
            >
              {expanded && (
                <span
                  aria-hidden="true"
                  data-slot="nav-section"
                  className="px-3 pt-2 text-xs font-semibold text-sidebar-section uppercase"
                >
                  {t("catalogs.nav.customGroup")}
                </span>
              )}
              {canSeeSchemaNav &&
                !hasFeature("custom_fields") &&
                navLock(t("catalogs.nav.schema"), Settings)}
              {canSeeSchemaNav && hasFeature("custom_fields") && (
                <Link
                  to="/catalog/schema"
                  aria-label={t("catalogs.nav.schema")}
                  className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
                >
                  <Settings className="size-4 shrink-0" aria-hidden="true" />
                  {expanded && <span className="truncate">{t("catalogs.nav.schema")}</span>}
                </Link>
              )}
              {canSeeListsNav &&
                !hasFeature("custom_fields") &&
                navLock(t("catalogs.nav.lists"), Package)}
              {canSeeListsNav && hasFeature("custom_fields") && (
                <Link
                  to="/catalog/lists"
                  aria-label={t("catalogs.nav.lists")}
                  className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
                >
                  <Package className="size-4 shrink-0" aria-hidden="true" />
                  {expanded && <span className="truncate">{t("catalogs.nav.lists")}</span>}
                </Link>
              )}
            </fieldset>
          )}

          {canSeeInventoryNav && (
            <fieldset
              aria-label={t("inventory.nav.group")}
              className="m-0 flex flex-col gap-1 border-0 p-0"
            >
              {expanded && (
                <span
                  aria-hidden="true"
                  data-slot="nav-section"
                  className="px-3 pt-2 text-xs font-semibold text-sidebar-section uppercase"
                >
                  {t("inventory.nav.group")}
                </span>
              )}
              {(
                [
                  ["/movements/entries", "inventory.nav.entries", ArrowDownToLine, "movements"],
                  ["/movements/exits", "inventory.nav.exits", ArrowUpFromLine, "movements"],
                  ["/movements/transfers", "inventory.nav.transfers", ArrowLeftRight, "transfers"],
                  ["/movements/counts", "inventory.nav.counts", ClipboardList, "movements"],
                  ["/movements/expiring", "inventory.nav.expiring", CalendarClock, "lots"],
                ] as const
              ).map(([to, label, Icon, feature]) =>
                hasFeature(feature) ? (
                  <Link
                    key={to}
                    to={to}
                    aria-label={t(label)}
                    // En el detalle de un documento el router no enciende nada:
                    // se enciende a mano la sección de su tipo.
                    aria-current={seccionDelDocumento === to ? "page" : undefined}
                    className={`flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground${seccionDelDocumento === to ? " active" : ""}`}
                  >
                    <Icon className="size-4 shrink-0" aria-hidden="true" />
                    {expanded && <span className="truncate">{t(label)}</span>}
                  </Link>
                ) : (
                  navLock(t(label), Icon)
                ),
              )}
            </fieldset>
          )}

          {/*
            Reportes es su PROPIO grupo, con encabezado, como Catálogos (Carlos,
            2026-09-13). Antes era un fieldset sin título pegado a Punto de
            venta, y en el menú se leía como un item más de la caja. El grupo
            deja lugar para los reportes que vengan después de «generales».
          */}
          {canSeeReportsNav && (
            <fieldset
              aria-label={t("reports.nav.group")}
              className="m-0 flex flex-col gap-1 border-0 p-0"
            >
              {expanded && (
                <span
                  aria-hidden="true"
                  data-slot="nav-section"
                  className="px-3 pt-2 text-xs font-semibold text-sidebar-section uppercase"
                >
                  {t("reports.nav.group")}
                </span>
              )}
              <Link
                to="/reports"
                aria-label={t("reports.nav.general")}
                className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
              >
                <BarChart3 className="size-4 shrink-0" aria-hidden="true" />
                {expanded && <span className="truncate">{t("reports.nav.general")}</span>}
              </Link>
            </fieldset>
          )}

          {/* F9-MOD-08: los módulos avanzados del negocio, por mapa. Sin el
              módulo el grupo NO existe — ni candado. El restaurante no va aquí:
              sube bajo Punto de venta (F10-TIPS-REG S11). */}
          {modulos.filter((grupo) => grupo.key !== "restaurant").map(grupoDeModulo)}

          {canSeeSystemNav && (
            <fieldset
              aria-label={t("common.layout.nav.system")}
              className="m-0 flex flex-col gap-1 border-0 p-0"
            >
              {expanded && (
                <span
                  aria-hidden="true"
                  data-slot="nav-section"
                  className="px-3 pt-2 text-xs font-semibold text-sidebar-section uppercase"
                >
                  {t("common.layout.nav.system")}
                </span>
              )}
              {/* F1-WEB-USERS-05: cada link se gatea por SU PROPIO :read — un
                  actor con roles:read pero sin users:read (o viceversa) solo
                  ve el link de la página a la que en verdad puede entrar. */}
              {canSeeUsersNav && (
                <Link
                  to="/system/users"
                  aria-label={t("users.page.title")}
                  className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
                >
                  <Settings className="size-4 shrink-0" aria-hidden="true" />
                  {expanded && <span className="truncate">{t("users.page.title")}</span>}
                </Link>
              )}
              {canSeeRolesNav && (
                <Link
                  to="/system/roles"
                  aria-label={t("users.roles.page.title")}
                  className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
                >
                  <Shield className="size-4 shrink-0" aria-hidden="true" />
                  {expanded && <span className="truncate">{t("users.roles.page.title")}</span>}
                </Link>
              )}
              {canSeeDevicesNav && (
                <Link
                  to="/system/devices"
                  aria-label={t("users.devices.page.title")}
                  className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
                >
                  <MonitorCheck className="size-4 shrink-0" aria-hidden="true" />
                  {expanded && <span className="truncate">{t("users.devices.page.title")}</span>}
                </Link>
              )}
              {canSeeSignInsNav && (
                <Link
                  to="/system/sign-ins"
                  aria-label={t("users.signIns.page.title")}
                  className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
                >
                  <History className="size-4 shrink-0" aria-hidden="true" />
                  {expanded && <span className="truncate">{t("users.signIns.page.title")}</span>}
                </Link>
              )}
            </fieldset>
          )}

          {canSeeBillingNav && (
            <Link
              to="/settings/billing"
              aria-label={t("common.billing.me.title")}
              className="flex items-center gap-3 rounded-md px-3 py-2 font-medium text-sm hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground"
            >
              <CreditCard className="size-4 shrink-0" aria-hidden="true" />
              {expanded && <span className="truncate">{t("common.billing.me.title")}</span>}
            </Link>
          )}

          {/* F6-RELEASE-04: qué versión corre (package.json raíz, bakeada en el
              build); el sha corto va en el title para quien reporta un bug. */}
          {expanded && (
            <p
              data-testid="app-version"
              className="px-3 py-2 text-muted-foreground text-xs"
              title={t("common.layout.build", { build: APP_BUILD })}
            >
              v{APP_VERSION}
            </p>
          )}
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Arriba de TODO y a lo ancho: sin red, lo primero que hay que saber
            es qué no se puede hacer, antes de intentarlo. */}
        <OfflineBanner />

        <header
          data-slot="topbar"
          // `relative z-30`: la barra va POR ENCIMA del contenido. Con la piel
          // de los temas lleva `backdrop-filter`, que la vuelve su propio
          // contexto de apilamiento: el `z-50` del menú de usuario solo valía
          // dentro de ella y las tarjetas (`position: relative`) lo tapaban,
          // «Cerrar sesión» incluido (Carlos, 2026-10-22). Queda debajo del
          // velo del menú en celular (`z-40`).
          className="relative z-30 flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-4"
        >
          <button
            type="button"
            aria-label={t("common.layout.sidebarToggle")}
            aria-expanded={expanded}
            aria-controls="app-sidebar"
            onClick={() => setExpanded((value) => !value)}
            className="rounded-md p-2 text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Menu className="size-5" aria-hidden="true" />
          </button>
          <UserMenu />
        </header>
        {/*
          `min-w-0` NO es decorativo: un hijo de flexbox nace con
          `min-width: auto` y se niega a ser más angosto que su contenido. Sin
          esto, una tabla ancha estira el `<main>` en vez de scrollear dentro de
          su `overflow-x-auto`, y la PÁGINA entera se desborda — el encabezado
          queda cortado a mitad de pantalla y el celular arrastra el menú.

          El padding es menor en celular: 16px de cada lado sobre 390px de
          ancho se come el 8% de la pantalla.
        */}
        <BillingBanner />
        <main className="min-w-0 flex-1 overflow-x-hidden p-3 sm:p-4">{children}</main>
        <PlanGate />
        {/* F11-SITE-LEGAL-03: acá y no en el root porque es una pared para
            quien YA entró — en /login no hay a quién pedirle nada. Dormido no
            pinta nada, así que en el árbol de hoy es un `null`. */}
        <TermsGate />
      </div>
    </div>
  );
}

/**
 * F1-WEB-AUTH-11 (container): el menú del header con el logout. Revoca la
 * familia en el backend, pero pase lo que pase (`onSettled`) limpia la sesión
 * local y navega a /login — con la red caída no podemos revocar, pero jamás
 * dejamos al usuario "atrapado" logueado en el cliente.
 */
function UserMenu() {
  const { t } = useTranslation();
  const [open, setOpen] = React.useState(false);
  const user = useAuthStore((state) => state.user);
  const clearAuth = useAuthStore((state) => state.clearAuth);
  const navigate = useNavigate();
  const logoutMutation = useLogout();

  const viewing = user?.viewAs !== undefined;

  const handleLogout = () => {
    setOpen(false);
    // En «Ver como» no hay sesión que cerrar: la cookie que hay es la del operador.
    if (viewing) {
      closeViewAs();
      return;
    }
    logoutMutation.mutate(undefined, {
      onSettled: () => {
        clearAuth();
        navigate({ to: "/login" });
      },
    });
  };

  // Fallback si el user aún no llegó (bootstrap a medias): label genérico.
  const displayName = user?.firstName ?? user?.email ?? t("common.layout.userMenu.label");
  const fullName = user ? `${user.firstName} ${user.lastName}`.trim() : displayName;

  return (
    <div className="relative">
      {/* La persona de perfil a la izquierda del nombre (Carlos, 2026-10-22).
          El ícono y la flecha son `aria-hidden`: el botón se sigue llamando
          por el nombre, que es lo que lee un lector de pantalla. */}
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex max-w-56 items-center gap-2 rounded-full border border-border py-1 pr-2.5 pl-1 text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span
          aria-hidden="true"
          className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary"
        >
          <UserRound className="size-4" />
        </span>
        <span className="truncate">{displayName}</span>
        <ChevronDown
          aria-hidden="true"
          className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <div
          role="menu"
          data-slot="user-menu"
          aria-label={t("common.layout.userMenu.label")}
          onKeyDown={(event) => {
            if (event.key === "Escape") setOpen(false);
          }}
          className="absolute right-0 z-50 mt-2 w-64 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
        >
          {user && (
            <div className="flex items-center gap-3 border-b border-border px-2 pt-1.5 pb-2.5">
              <span
                aria-hidden="true"
                className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary"
              >
                <UserRound className="size-5" />
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-semibold">{fullName}</span>
                <span className="truncate text-xs text-muted-foreground">{user.email}</span>
              </span>
            </div>
          )}
          <Link
            to="/profile"
            role="menuitem"
            data-slot="user-menu-item"
            onClick={() => setOpen(false)}
            className="mt-1 flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <User className="size-4" aria-hidden="true" />
            {t("common.layout.userMenu.profile")}
          </Link>
          <button
            type="button"
            role="menuitem"
            data-slot="user-menu-item"
            onClick={handleLogout}
            disabled={logoutMutation.isPending}
            className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <LogOut className="size-4" aria-hidden="true" />
            {viewing ? t("common.viewAs.exit") : t("common.layout.userMenu.logout")}
          </button>
        </div>
      )}
    </div>
  );
}

export { AppLayout };
