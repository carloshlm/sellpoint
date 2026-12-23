import {
  countDocumentLines,
  formatQuantity,
  isPackagePresentation,
  unitName,
} from "@sellpoint/shared";
import { useTranslation } from "react-i18next";
import { resolveUiLocale } from "@/lib/accept-language";

/** Lo que el conteo necesita de un renglón, esté guardado o a medio teclear. */
export interface CountedLine {
  /** En la presentación elegida; vacía o `null` si todavía no se captura. */
  quantity: string | null;
  presentationId: string | null;
  product:
    | {
        baseUnit: string;
        presentations: readonly { id: string; factor: string; isBase?: boolean }[];
      }
    | undefined;
}

/**
 * «Renglones» y «Piezas» debajo de la tabla de una compra, una orden, una
 * recepción o un movimiento (Carlos, 2026-12-23).
 *
 * La factura del proveedor trae esos números al pie: verlos aquí mientras se
 * captura dice si faltó un renglón antes de comparar importes. Lo que va a
 * granel lleva su propia fila, con el nombre de su unidad. La regla es
 * `countDocumentLines`, la misma del papel.
 */
export function LineCounts({ lines }: { lines: readonly CountedLine[] }) {
  const { t, i18n } = useTranslation();
  const locale = resolveUiLocale(i18n);
  const { pieces, measures, ...conteo } = countDocumentLines(
    lines.map(({ quantity, presentationId, product }) => ({
      quantity,
      baseUnit: product?.baseUnit ?? null,
      isPackage: isPackagePresentation(product?.presentations.find((p) => p.id === presentationId)),
    })),
  );
  const filas = [
    { label: t("common.lineCounts.lines"), value: conteo.lines },
    ...(pieces === null ? [] : [{ label: t("common.lineCounts.pieces"), value: pieces }]),
    ...measures.map(({ unit, quantity }) => ({
      label: unitName(unit, locale, { plural: true }),
      value: formatQuantity(quantity, unit),
    })),
  ];
  return (
    <dl className="ml-auto flex w-64 flex-col gap-1 text-sm" data-testid="line-counts">
      {filas.map(({ label, value }) => (
        <div key={label} className="flex justify-between gap-4">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
