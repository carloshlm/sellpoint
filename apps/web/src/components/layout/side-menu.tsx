import {
  Link,
  type LinkProps,
  useMatch,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import { ChevronDown, CornerDownLeft, Lock, Search, X } from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { useDocument } from "@/lib/inventory/hooks";
import {
  activeMenuLink,
  type Menu,
  type MenuLink,
  type MenuSearchEntry,
  type MenuSection,
  showsEverythingOpen,
} from "@/lib/nav/menu";
import { useMenu } from "@/lib/nav/use-menu";
import { useMenuSearch } from "@/lib/nav/use-menu-search";
import { cn } from "@/lib/utils";
import { useBillingStore } from "@/stores/billing.store";

// F6-RELEASE-04: versión y build bakeados por el Dockerfile del web; en local, 0.0.0/local.
const APP_VERSION = import.meta.env.VITE_APP_VERSION ?? "0.0.0";
const APP_BUILD = import.meta.env.VITE_APP_BUILD ?? "local";

/**
 * Dónde se quedó el desplazamiento del menú. Cada pantalla monta su propio
 * menú: sin esto, la lista regresaría arriba en cada clic.
 */
let lastScrollTop = 0;

/** 44 px de alto en el celular, lo que pide un dedo; 36 en la computadora. */
const ROW =
  "flex w-full items-center gap-3 rounded-md px-3 py-3 text-left font-medium text-sm hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring md:py-2 [&.active]:bg-sidebar-accent [&.active]:text-sidebar-accent-foreground";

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

/** Desplaza la lista lo justo para que se vea el elemento. Solo la lista: `scrollIntoView` movería también la página. */
function reveal(list: HTMLElement, element: Element) {
  const view = list.getBoundingClientRect();
  const target = element.getBoundingClientRect();
  const margin = 8;
  if (target.top < view.top) {
    list.scrollTop -= view.top - target.top + margin;
  } else if (target.bottom > view.bottom) {
    // Si no cabe entero, que se vea desde su principio.
    list.scrollTop += Math.min(target.bottom - view.bottom + margin, target.top - view.top);
  }
}

/** La opción de la pantalla abierta. */
function useActiveLink(menu: Menu, pathname: string) {
  const openDocument = useMatch({
    from: "/movements/documents/$documentId",
    shouldThrow: false,
  });
  // La misma consulta que la pantalla del detalle: el caché la comparte, así
  // que encender el menú no cuesta otra petición.
  const { data: document } = useDocument(openDocument?.params.documentId ?? null);
  return activeMenuLink(menu, pathname, openDocument ? document?.type : undefined);
}

interface SideMenuProps {
  /** Completo, o contraído a íconos. En el celular, abierto o cerrado. */
  expanded: boolean;
  /** Eligieron una opción: en el celular, el menú se cierra. */
  onNavigate: () => void;
  onExpand: () => void;
}

/**
 * F10-MENU — el menú lateral (Carlos, 2026-12-24).
 *
 * · En la computadora queda FIJO: tiene la altura de la pantalla y se desplaza
 *   por su cuenta. Antes se movía con la página, y para llegar a Sistema se
 *   perdían de vista la barra de arriba y lo que estabas haciendo.
 * · Las secciones se abren y se cierran, una a la vez. Punto de venta no se
 *   cierra, y con pocas opciones no se cierra ninguna.
 * · Arriba, un buscador que también encuentra los reportes y Mi perfil.
 */
export function SideMenu({ expanded, onNavigate, onExpand }: SideMenuProps) {
  const { t } = useTranslation();
  const menu = useMenu();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const activeTo = useActiveLink(menu, pathname);
  const [query, setQuery] = React.useState("");
  const results = useMenuSearch(menu, query);
  const searching = expanded && query.trim() !== "";
  const openPlansModal = useBillingStore((state) => state.openPlansModal);
  const navigate = useNavigate();

  const allOpen = !expanded || showsEverythingOpen(menu);
  const activeSection = menu.sections.find((section) =>
    section.links.some((link) => link.to === activeTo),
  )?.key;
  // Lo que la persona abrió o cerró vale solo en esta pantalla: al ir a otra,
  // manda la sección a la que fue.
  const [chosen, setChosen] = React.useState<{ pathname: string; key: string | null } | null>(null);
  const openSection = chosen?.pathname === pathname ? chosen.key : activeSection;

  const listRef = React.useRef<HTMLElement>(null);
  const justToggled = React.useRef<string | null>(null);

  // Al abrir una pantalla, el menú se queda donde estaba y con la opción
  // encendida a la vista. En el celular pasa al abrirlo, que es cuando mide algo.
  // biome-ignore lint/correctness/useExhaustiveDependencies: los tres cambian lo que hay en la lista
  React.useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || searching) return;
    list.scrollTop = lastScrollTop;
    const active = list.querySelector('[aria-current="page"]');
    if (active) reveal(list, active);
  }, [expanded, searching, activeTo]);

  // Al abrir una sección de abajo, sus opciones quedan a la vista; y al cerrarse
  // la de arriba, la que se tocó no se escapa de la pantalla.
  // biome-ignore lint/correctness/useExhaustiveDependencies: corre cuando cambia la sección abierta
  React.useLayoutEffect(() => {
    const list = listRef.current;
    const section = list?.querySelector(`[data-section="${justToggled.current}"]`);
    justToggled.current = null;
    if (list && section) reveal(list, section);
  }, [openSection]);

  function toggle(key: string) {
    justToggled.current = key;
    setChosen({ pathname, key: openSection === key ? null : key });
  }

  function leave() {
    setQuery("");
    onNavigate();
  }

  function openFirstResult() {
    const first = results[0];
    if (first === undefined) return;
    if (first.locked) {
      openPlansModal();
      return;
    }
    void navigate({ to: first.to as LinkProps["to"] });
    leave();
  }

  const row = (link: MenuLink) => (
    <MenuRow
      key={link.to}
      link={link}
      active={link.to === activeTo}
      expanded={expanded}
      onNavigate={leave}
    />
  );

  return (
    <aside
      id="app-sidebar"
      data-slot="sidebar"
      className={cn(
        "shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground",
        // En la computadora, pegado arriba y de la altura de la pantalla, menos
        // el aviso de «Ver como» cuando lo hay (`view-as-banner.tsx`).
        "md:sticky md:inset-auto md:top-[var(--view-as-height,0px)] md:z-auto md:flex md:h-[calc(100dvh-var(--view-as-height,0px))]",
        expanded ? "fixed inset-y-0 left-0 z-50 flex w-64" : "hidden md:w-16",
      )}
    >
      <div
        data-testid="sidebar-brand"
        className={cn(
          "flex h-14 shrink-0 items-center border-b border-sidebar-border px-4",
          expanded ? "justify-between gap-2" : "justify-center",
        )}
      >
        {expanded && <span className="truncate text-lg font-semibold">SellPointy</span>}
        <BrandLogo nombra={!expanded} />
      </div>

      <MenuSearch
        expanded={expanded}
        query={query}
        onChange={setQuery}
        onSubmit={openFirstResult}
        onExpand={onExpand}
      />

      {/* ── El menú se DESPLAZA cuando no cabe (2026-08-22) ──────────────
          En un celular de 700 px, este menú medía 844: «Roles» terminaba en el
          píxel 892 y no había forma de llegar a él. Las tres clases son
          necesarias y `min-h-0` es la que nadie recuerda — un hijo de flex
          tiene `min-height: auto` y se NIEGA a encoger por debajo de su
          contenido, así que sin ella `overflow-y-auto` nunca se activa.
          Fijado por `lib/ui/menu-desplazable.test.ts`. */}
      <nav
        ref={listRef}
        aria-label={t("common.layout.navLabel")}
        onScroll={(event) => {
          if (!searching) lastScrollTop = event.currentTarget.scrollTop;
        }}
        className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain p-2 pt-0 [scrollbar-color:var(--sidebar-border)_transparent] [scrollbar-width:thin]"
      >
        {searching ? (
          <SearchResults results={results} query={query.trim()} onNavigate={leave} />
        ) : (
          <>
            {menu.top.map(row)}
            {menu.sections.map((section) => (
              <Section
                key={section.key}
                section={section}
                expanded={expanded}
                open={allOpen || section.alwaysOpen === true || section.key === openSection}
                holdsActive={section.key === activeSection}
                onToggle={
                  allOpen || section.alwaysOpen === true ? undefined : () => toggle(section.key)
                }
              >
                {section.links.map(row)}
              </Section>
            ))}
            {/* F6-RELEASE-04: qué versión corre (package.json raíz, bakeada en el
                build); el sha corto va en el title para quien reporta un bug. */}
            {expanded && (
              <p
                data-testid="app-version"
                className="px-3 py-2 text-sidebar-section text-xs"
                title={t("common.layout.build", { build: APP_BUILD })}
              >
                v{APP_VERSION}
              </p>
            )}
          </>
        )}
      </nav>
    </aside>
  );
}

function Section({
  section,
  expanded,
  open,
  holdsActive,
  onToggle,
  children,
}: {
  section: MenuSection;
  expanded: boolean;
  open: boolean;
  holdsActive: boolean;
  /** Ausente en la que no se cierra: su título es texto, no un botón. */
  onToggle?: () => void;
  children: React.ReactNode;
}) {
  const listId = React.useId();
  const title = (
    <span
      aria-hidden={onToggle === undefined}
      data-slot="nav-section"
      className="truncate text-xs font-semibold text-sidebar-section uppercase"
    >
      {section.label}
    </span>
  );

  return (
    <fieldset
      aria-label={section.label}
      data-section={section.key}
      className={cn(
        "m-0 flex min-w-0 flex-col gap-1 border-0 p-0",
        // Sin títulos, una línea separa las secciones.
        !expanded && "border-t border-sidebar-border pt-1",
      )}
    >
      {expanded &&
        (onToggle === undefined ? (
          <div className="flex px-3 pt-2">{title}</div>
        ) : (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={listId}
            // Cerrada, todavía dice que ahí está la pantalla abierta.
            aria-current={holdsActive && !open ? "true" : undefined}
            onClick={onToggle}
            className="flex w-full items-center gap-2 rounded-md px-3 py-3.5 text-left hover:bg-sidebar-accent focus-visible:outline-2 focus-visible:outline-sidebar-ring md:py-2"
          >
            {title}
            {holdsActive && !open && (
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full bg-sidebar-primary"
              />
            )}
            <ChevronDown
              aria-hidden="true"
              className={cn(
                "ml-auto size-4 shrink-0 text-sidebar-section transition-transform motion-reduce:transition-none",
                open && "rotate-180",
              )}
            />
          </button>
        ))}
      <div id={listId} hidden={!open} className="flex flex-col gap-1">
        {open && children}
      </div>
    </fieldset>
  );
}

/** Un renglón del menú: la opción o, si el plan no la incluye, su candado. */
function MenuRow({
  link,
  active = false,
  expanded,
  context = null,
  opensWithEnter = false,
  onNavigate,
}: {
  link: MenuLink;
  active?: boolean;
  expanded: boolean;
  /** En los resultados del buscador, la sección donde está. */
  context?: string | null;
  opensWithEnter?: boolean;
  onNavigate: () => void;
}) {
  const openPlansModal = useBillingStore((state) => state.openPlansModal);
  const Icon = link.icon;
  const name = context === null ? link.label : `${link.label}, ${context}`;
  // Contraído, el nombre sale al pasar el mouse.
  const title = expanded ? undefined : link.label;
  const content = (
    <>
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      {expanded && (
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{link.label}</span>
          {context !== null && (
            <span className="truncate font-normal text-xs opacity-75">{context}</span>
          )}
        </span>
      )}
      {expanded && link.locked && <Lock className="ml-auto size-3 shrink-0" aria-hidden="true" />}
      {expanded && !link.locked && opensWithEnter && (
        <CornerDownLeft
          className="ml-auto hidden size-3.5 shrink-0 opacity-60 md:block"
          aria-hidden="true"
        />
      )}
    </>
  );

  if (link.locked) {
    return (
      <button
        type="button"
        aria-label={name}
        title={title}
        onClick={openPlansModal}
        className={cn(ROW, "opacity-60", !expanded && "justify-center px-0")}
      >
        {content}
      </button>
    );
  }
  return (
    <Link
      to={link.to as LinkProps["to"]}
      // El router solo enciende la coincidencia exacta; lo demás lo decide
      // `activeMenuLink`, una sola a la vez.
      activeOptions={{ exact: true }}
      aria-label={name}
      title={title}
      aria-current={active ? "page" : undefined}
      onClick={onNavigate}
      className={cn(ROW, !expanded && "justify-center px-0", active && "active")}
    >
      {content}
    </Link>
  );
}

function MenuSearch({
  expanded,
  query,
  onChange,
  onSubmit,
  onExpand,
}: {
  expanded: boolean;
  query: string;
  onChange: (query: string) => void;
  onSubmit: () => void;
  onExpand: () => void;
}) {
  const { t } = useTranslation();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const focusWhenExpanded = React.useRef(false);

  React.useEffect(() => {
    if (expanded && focusWhenExpanded.current) inputRef.current?.focus();
    focusWhenExpanded.current = false;
  }, [expanded]);

  if (!expanded) {
    return (
      <div className="shrink-0 p-2">
        <button
          type="button"
          aria-label={t("common.layout.menuSearch.label")}
          title={t("common.layout.menuSearch.label")}
          onClick={() => {
            focusWhenExpanded.current = true;
            onExpand();
          }}
          className={cn(ROW, "justify-center px-0")}
        >
          <Search className="size-4 shrink-0" aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <search className="shrink-0 p-2">
      <form
        className="relative"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 opacity-70"
        />
        <input
          ref={inputRef}
          id="menu-search"
          type="search"
          data-slot="menu-search"
          aria-label={t("common.layout.menuSearch.label")}
          placeholder={t("common.layout.menuSearch.label")}
          autoComplete="off"
          enterKeyHint="go"
          value={query}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onChange("");
          }}
          // 16 px en el celular: con menos, el iPhone acerca la pantalla al tocarlo.
          className="h-11 w-full rounded-md border border-sidebar-border bg-sidebar px-9 text-base text-sidebar-foreground outline-none placeholder:text-sidebar-foreground placeholder:opacity-70 focus-visible:outline-2 focus-visible:outline-sidebar-ring md:h-9 md:text-sm [&::-webkit-search-cancel-button]:hidden"
        />
        {query !== "" && (
          <button
            type="button"
            aria-label={t("common.layout.menuSearch.clear")}
            onClick={() => {
              onChange("");
              inputRef.current?.focus();
            }}
            className="absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-md opacity-70 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-sidebar-ring"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        )}
      </form>
    </search>
  );
}

function SearchResults({
  results,
  query,
  onNavigate,
}: {
  results: MenuSearchEntry[];
  query: string;
  onNavigate: () => void;
}) {
  const { t } = useTranslation();
  if (results.length === 0) {
    return (
      <p role="status" className="px-3 py-2 text-sm">
        {t("common.layout.menuSearch.empty", { query })}
      </p>
    );
  }
  return results.map((entry, index) => (
    <MenuRow
      key={entry.to}
      link={entry}
      expanded
      context={entry.context}
      opensWithEnter={index === 0}
      onNavigate={onNavigate}
    />
  ));
}
