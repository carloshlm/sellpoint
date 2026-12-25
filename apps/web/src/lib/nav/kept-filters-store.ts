/**
 * F10-KEEPFILTERS — dónde se guardan los filtros de las listas: ver
 * `kept-filters.ts`, que es quien los usa. Va aparte, sin React ni router, para
 * que lo pueda limpiar quien no pinta nada: la caché de consultas al cambiar de
 * persona y `test/setup.ts` entre pruebas.
 */
type Kept = Map<string, unknown>;

/** Lo de cada visita. Son objetos vivos: `branch` ve los cambios de `visits`. */
const visits = new Map<string, Kept>();
/** La última visita a la pantalla abierta y a las que tiene por encima. */
const branch = new Map<string, Kept>();

/** Una pestaña abierta por semanas no acumula visitas sin fin. */
const MAX_VISITS = 100;

/** Lo guardado de una visita. La primera vez, lo de la visita de la que se regresa. */
export function visit(key: string, path: string): Kept {
  const known = visits.get(key);
  if (known !== undefined) return known;
  const kept: Kept = new Map(branch.get(path));
  visits.set(key, kept);
  if (visits.size > MAX_VISITS) {
    visits.delete(visits.keys().next().value as string);
  }
  return kept;
}

/** Se está en `path`: solo siguen a la mano ella y las que tiene por encima. */
export function settleOn(key: string, path: string, above: readonly string[]) {
  const alive = new Set([path, ...above]);
  for (const other of branch.keys()) {
    if (!alive.has(other)) branch.delete(other);
  }
  branch.set(path, visit(key, path));
}

/** Lo siguiente que se abra empieza limpio: el menú no es regresar. */
export function startOver() {
  branch.clear();
}

export function forgetKeptFilters() {
  visits.clear();
  branch.clear();
}
