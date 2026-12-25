import type { NavIcon } from "@/lib/modules/nav";
import { fold } from "@/lib/text/fold";

/**
 * F10-MENU — el menú como DATOS: qué hay y en qué orden. Quién ve qué lo
 * resuelve `use-menu.ts`; qué está encendido, `trail.ts`; cómo se pinta,
 * `side-menu.tsx`.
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
