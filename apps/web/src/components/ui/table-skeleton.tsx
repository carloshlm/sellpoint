import { useTranslation } from "react-i18next";
import { Skeleton } from "@/components/ui/skeleton";
import { SURFACE } from "@/components/ui/surface";
import { TABLE_HEAD_ROW } from "@/components/ui/table";
import { cn } from "@/lib/utils";

interface TableSkeletonProps {
  /** Las columnas de la tabla que va a aparecer. */
  columns: number;
  /** El aviso para el lector de pantalla; por omisión, «Cargando…». */
  label?: string;
}

/** Las filas: más o menos la altura de una tabla con datos, sin exagerar. */
const ROWS = 6;

/**
 * Los anchos de los recuadros, que se van turnando por fila y por columna:
 * renglones del mismo largo se ven como un bloque macizo y no como texto.
 */
const CELL_WIDTHS = ["w-3/4", "w-1/2", "w-2/3", "w-2/5", "w-3/5", "w-1/3"] as const;
const HEAD_WIDTHS = ["w-1/2", "w-2/5", "w-1/3", "w-3/5"] as const;

/** `n` elementos con su llave estable. */
function range(n: number): number[] {
  return Array.from({ length: n }, (_, i) => i);
}

/**
 * La silueta de un listado mientras llegan sus filas (Carlos, 2026-12-08:
 * «Usar las mismas siluetas en los listados»). Es la hermana de las del panel
 * (`dashboard/skeletons.tsx`): los mismos recuadros de `Skeleton`, con la
 * forma de la tabla que va a aparecer.
 *
 * - **Ocupa el lugar de la tabla.** La misma superficie de tarjeta
 *   (`SURFACE`), un encabezado de 40 px con el fondo de `TABLE_HEAD_ROW` y
 *   seis filas de 45 px, como las de `TableCell` (`p-3` y una línea `text-sm`).
 *   Cuando llegan las filas, la tabla aparece donde estaba la silueta.
 * - **Tiene las columnas de su tabla.** Quien la usa dice cuántas; cada
 *   columna mide al menos 5rem, así que en un celular se ven las primeras y
 *   el resto queda fuera, como en la tabla, que ahí se desliza.
 * - **Avisa UNA vez.** Es un `status` ocupado (`aria-busy`) con «Cargando…»
 *   `sr-only`. Aquí sí va `role="status"`, a diferencia de las tarjetas del
 *   panel: hay UNA por pantalla, así que el lector la anuncia una sola vez.
 *   Los recuadros van escondidos del lector (`Skeleton` lo hace solo).
 * - **El texto sale de `useTranslation`**, como en `Paginator` o en
 *   `ScrollHint`. `label` existe para la pantalla que ya decía algo más
 *   preciso, como «Cargando usuarios…».
 */
function TableSkeleton({ columns, label }: TableSkeletonProps) {
  const { t } = useTranslation();
  // Las columnas son un número que solo se sabe en la pantalla: una clase
  // `grid-cols-N` de Tailwind tendría que existir de antemano para cada N.
  const grid = { gridTemplateColumns: `repeat(${columns}, minmax(5rem, 1fr))` };

  return (
    <div
      role="status"
      aria-busy="true"
      data-testid="table-skeleton"
      className={cn("overflow-hidden", SURFACE)}
    >
      <span className="sr-only">{label ?? t("common.form.loading")}</span>
      <div
        data-slot="table-skeleton-head"
        className={cn("grid h-10 items-center border-b border-border", TABLE_HEAD_ROW)}
        style={grid}
      >
        {range(columns).map((column) => (
          <div key={column} className="px-3">
            <Skeleton className={cn("h-3", HEAD_WIDTHS[column % HEAD_WIDTHS.length])} />
          </div>
        ))}
      </div>
      {range(ROWS).map((row) => (
        <div
          key={row}
          data-slot="table-skeleton-row"
          className="grid border-b border-border last:border-0"
          style={grid}
        >
          {range(columns).map((column) => (
            <div key={column} className="p-3">
              <Skeleton
                className={cn("my-0.5 h-4", CELL_WIDTHS[(row + column) % CELL_WIDTHS.length])}
              />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export { TableSkeleton };
