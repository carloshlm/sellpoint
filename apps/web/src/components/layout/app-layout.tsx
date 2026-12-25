import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronDown, LogOut, Menu, User, UserRound } from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { BillingBanner } from "@/components/billing/billing-banner";
import { PlanGate } from "@/components/billing/plan-gate";
import { OfflineBanner } from "@/components/layout/offline-banner";
import { ScreenTrail } from "@/components/layout/screen-trail";
import { SideMenu } from "@/components/layout/side-menu";
import { TermsGate } from "@/components/legal/terms-gate";
import { useLogout } from "@/lib/auth/hooks";
import { closeViewAs } from "@/lib/auth/view-as";
import { isMenuCollapsed, rememberMenuCollapsed } from "@/lib/nav/collapsed-menu";
import { startOver } from "@/lib/nav/kept-filters-store";
import { OpenScreenProvider } from "@/lib/nav/open-screen";
import { useIsDesktop } from "@/lib/ui/use-is-desktop";
import { useAuthStore } from "@/stores/auth.store";

/**
 * F1-WEB-AUTH-09: shell autenticado — menú lateral (`side-menu.tsx`) + barra con
 * el menú de usuario. SOLO tokens de marca (`--sidebar*`, bg-card,
 * border-border...): el theming por tenant repinta todo sin tocar este
 * componente.
 *
 * `expanded` tiene doble lectura según la pantalla:
 * - Computadora (md+): completo, o contraído a íconos. Se recuerda (F10-MENU).
 * - Celular: abierto encima de la pantalla, o escondido. Siempre empieza
 *   escondido, y abrirlo no cambia lo que recuerda la computadora.
 */
function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <OpenScreenProvider>
      <Shell>{children}</Shell>
    </OpenScreenProvider>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation();
  const isDesktop = useIsDesktop();
  const [collapsed, setCollapsed] = React.useState(isMenuCollapsed);
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const expanded = isDesktop ? !collapsed : drawerOpen;

  function setExpanded(value: boolean) {
    if (!isDesktop) {
      setDrawerOpen(value);
      return;
    }
    setCollapsed(!value);
    rememberMenuCollapsed(!value);
  }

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

      <SideMenu
        expanded={expanded}
        onNavigate={() => {
          startOver();
          setDrawerOpen(false);
        }}
        onExpand={() => setExpanded(true)}
      />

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
            onClick={() => setExpanded(!expanded)}
            className="rounded-md p-2 text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Menu className="size-5" aria-hidden="true" />
          </button>
          <ScreenTrail />
          <UserMenu />
        </header>
        {/*
          `min-w-0` NO es decorativo: un hijo de flexbox nace con
          `min-width: auto` y se niega a ser más angosto que su contenido. Sin
          esto, una tabla ancha estira el `<main>` en vez de scrollear dentro de
          su `overflow-x-auto`, y la PÁGINA entera se desborda — el encabezado
          queda cortado a mitad de pantalla y el celular arrastra el menú.

          Con una barra pegada abajo (`data-slot="bottom-bar"`) recorta con
          `clip`: `hidden` vuelve al `<main>` su propia caja con scroll, y ahí
          la barra se queda al final del contenido. Solo en esas pantallas,
          para no despertar otros `sticky` que hoy no hacen nada.

          El padding es menor en celular: 16px de cada lado sobre 390px de
          ancho se come el 8% de la pantalla.
        */}
        <BillingBanner />
        <main className="min-w-0 flex-1 overflow-x-hidden p-3 has-data-[slot=bottom-bar]:overflow-x-clip sm:p-4">
          {children}
        </main>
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
