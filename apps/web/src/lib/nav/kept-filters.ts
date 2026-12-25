import { useRouter, useRouterState } from "@tanstack/react-router";
import * as React from "react";
import { settleOn, visit } from "./kept-filters-store";
import type { Trail } from "./trail";

/**
 * F10-KEEPFILTERS — al regresar a una lista, está como la dejaste: sus filtros
 * y su página (Carlos, 2026-12-25). Se regresa de dos maneras:
 *
 * - **Atrás o adelante** del navegador: cada visita guarda lo suyo con la llave
 *   de su entrada en el historial.
 * - **Subir un nivel** (la ruta de arriba, «Cancelar», después de guardar o de
 *   borrar): se toma lo de la última visita, mientras no se haya salido de lo
 *   que cuelga de esa lista. Por el menú se empieza limpio (`startOver`).
 *
 * Vive en MEMORIA y no en la dirección: ahí el nombre de un paciente quedaría
 * en el historial del navegador. Se borra al cambiar de persona, junto con la
 * caché de consultas (`query-client.ts`).
 */

const clean = (path: string) => path.replace(/(.)\/$/, "$1");

function useVisit() {
  const key = useRouterState({ select: (state) => state.location.state.__TSR_key ?? "" });
  const path = useRouterState({ select: (state) => clean(state.location.pathname) });
  return { key, path };
}

/**
 * Un `useState` que se conserva al regresar a esta pantalla. `name` lo distingue
 * de los demás de la MISMA pantalla.
 */
export function useKeptState<T>(name: string, initial: T | (() => T)) {
  const router = useRouter();
  const { key, path } = useVisit();
  // De quién es: al navegar, la dirección cambia antes de que esta pantalla se
  // desmonte, y sin esto escribiría lo suyo en la visita de la siguiente.
  const [own] = React.useState(() => clean(router.state.location.pathname));
  const [value, setValue] = React.useState<T>(() => {
    const kept = visit(key, path);
    if (kept.has(name)) return kept.get(name) as T;
    return typeof initial === "function" ? (initial as () => T)() : initial;
  });
  React.useEffect(() => {
    if (path === own) visit(key, path).set(name, value);
  }, [key, path, own, name, value]);
  return [value, setValue] as const;
}

/**
 * La página de una lista. Cambiar cualquier filtro regresa a la 1 —quedarse en
 * la 3 de un filtro que ahora tiene una sola página muestra una tabla vacía que
 * parece un error—, pero abrir la pantalla no: ahí se conserva la que había.
 */
export function useKeptPage(filters: readonly unknown[]) {
  const [page, setPage] = useKeptState("page", 1);
  const content = JSON.stringify(filters);
  const last = React.useRef(content);
  React.useEffect(() => {
    if (last.current === content) return;
    last.current = content;
    setPage(1);
  }, [content, setPage]);
  return [page, setPage] as const;
}

/**
 * Suelta lo de las listas de las que la pantalla abierta ya no cuelga. Lo llama
 * la barra de arriba, que es quien sabe en qué nivel se está.
 */
export function useKeptBranch({ menuLink, parents, current }: Trail) {
  const { key, path } = useVisit();
  // Los niveles salen de la pantalla PINTADA y la dirección cambia antes: en ese
  // instante son los de la pantalla que se deja, y soltarían su propia lista.
  const painted = useRouterState({ select: (state) => state.matches.at(-1)?.pathname });
  const settled = painted !== undefined && clean(painted) === path;
  // De dónde cuelga un detalle puede depender de sus datos: hasta que llegan
  // (y dice su nombre) no se suelta nada.
  const known = settled && (parents.length === 0 ? menuLink !== undefined : current !== undefined);
  const above = parents.map((level) => clean(level.to)).join(" ");
  React.useEffect(() => {
    if (!known) return;
    settleOn(key, path, above.split(" "));
  }, [known, above, key, path]);
}
