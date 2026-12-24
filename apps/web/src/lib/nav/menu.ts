import type { InventoryDocumentType } from "@sellpoint/shared";
import type { NavIcon } from "@/lib/modules/nav";
import { fold } from "@/lib/text/fold";

/**
 * F10-MENU — el menú como DATOS: qué hay, en qué orden y qué está encendido.
 * Quién ve qué lo resuelve `use-menu.ts`; cómo se pinta, `side-menu.tsx`.
 */
export interface MenuLink {
  to: string;
  label: string;
  icon: NavIcon;
  /** El plan no lo incluye: se ve con candado y abre los planes (F7-WEB-07). */
  locked: boolean;
}

export interface MenuSection {
  key: string;
  label: string;
  links: MenuLink[];
  /** No se cierra nunca. Es de Punto de venta: cobrar no puede costar un clic más. */
  alwaysOpen?: boolean;
}

export interface Menu {
  /** Las opciones sueltas de arriba, sin sección. */
  top: MenuLink[];
  sections: MenuSection[];
}

/**
 * Hasta cuántas opciones el menú se queda todo abierto. Doce caben en la
 * pantalla de una laptop chica; con menos, cerrar secciones solo agregaría
 * clics a quien ve poco, como un cajero.
 */
const ALL_OPEN_MAX_LINKS = 12;

export function menuLinks(menu: Menu): MenuLink[] {
  return [...menu.top, ...menu.sections.flatMap((section) => section.links)];
}

export function showsEverythingOpen(menu: Menu): boolean {
  return menuLinks(menu).length <= ALL_OPEN_MAX_LINKS;
}

/** Pantallas cuya dirección no empieza con la de su opción del menú. */
const SCREENS_ELSEWHERE: Record<string, string> = {
  "/catalog/product-models": "/catalog/products",
  "/medical-clinic/patients": "/medical-clinic/attend",
};

/**
 * La sección del menú de cada tipo de documento de inventario. El detalle vive
 * en `/movements/documents/:id`, fuera de las rutas del menú, así que ningún
 * item se encendía al abrir un inventario o una entrada y uno se perdía
 * (Carlos, 2026-10-31). La decide el tipo del documento abierto.
 */
const LINK_BY_DOCUMENT_TYPE: Record<InventoryDocumentType, string> = {
  entry: "/movements/entries",
  exit: "/movements/exits",
  physical_count: "/movements/counts",
};

const contains = (to: string, pathname: string) => pathname === to || pathname.startsWith(`${to}/`);

/**
 * La opción encendida, UNA sola: un menú con dos encendidas deja de responder
 * la única pregunta que tiene, «¿dónde estoy?». Un destino puede ser prefijo de
 * otro (`/pos` y `/pos/quotes`, `/expenses` y `/expenses/categories`), así que
 * gana el más específico que contiene la pantalla.
 */
export function activeMenuLink(
  menu: Menu,
  pathname: string,
  documentType?: InventoryDocumentType,
): string | undefined {
  if (documentType) return LINK_BY_DOCUMENT_TYPE[documentType];
  const elsewhere = Object.keys(SCREENS_ELSEWHERE).find((to) => contains(to, pathname));
  if (elsewhere) return SCREENS_ELSEWHERE[elsewhere];
  return menuLinks(menu)
    .map((link) => link.to)
    .filter((to) => contains(to, pathname))
    .sort((a, b) => b.length - a.length)[0];
}

export interface MenuSearchEntry extends MenuLink {
  /** Dónde está: el nombre de su sección. `null` si está suelta. */
  context: string | null;
  /** Otras palabras con que la gente la busca, separadas por comas. */
  keywords: string;
}

/**
 * Los resultados del buscador, del más parecido al menos. Se busca por el
 * INICIO de las palabras: «iva» no debe traer todo lo que la lleve por dentro.
 * Solo el nombre se busca también por dentro, y va al final.
 */
export function searchMenu(entries: readonly MenuSearchEntry[], query: string): MenuSearchEntry[] {
  const wanted = fold(query).trim();
  if (wanted === "") return [];
  const wantedWords = wanted.split(/\s+/);

  const rank = (entry: MenuSearchEntry): number | null => {
    const label = fold(entry.label);
    if (label.startsWith(wanted)) return 0;
    if (label.includes(` ${wanted}`)) return 1;
    const words = fold(`${entry.label} ${entry.context ?? ""} ${entry.keywords}`).split(/[\s,]+/);
    if (wantedWords.every((wantedWord) => words.some((word) => word.startsWith(wantedWord)))) {
      return 2;
    }
    return label.includes(wanted) ? 3 : null;
  };

  return entries
    .map((entry) => ({ entry, rank: rank(entry) }))
    .filter((found): found is { entry: MenuSearchEntry; rank: number } => found.rank !== null)
    .sort((a, b) => a.rank - b.rank)
    .map((found) => found.entry);
}
