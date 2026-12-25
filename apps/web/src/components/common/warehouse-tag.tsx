import { Store } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { useHasMultipleWarehouses, useIsOtherWarehouse } from "@/lib/warehouses/branches";

/**
 * Los dos colores de la sucursal, los mismos en la etiqueta y en el selector.
 * El azul va sobre el color de tarjeta y no transparente: encima del fondo de
 * la página, en Espresso, el nombre no llegaba al contraste mínimo (4.34).
 * El `!` es por el selector: el estilo general de los campos (`.skinned select`,
 * index.css) le gana a una clase normal, y también lo quitaría al enfocarlo.
 */
export const WAREHOUSE_COLORS = {
  own: "border-primary/50! bg-[color-mix(in_oklab,var(--primary)_10%,var(--card))]! text-primary",
  other: "border-warning! bg-warning-soft! text-foreground",
};

interface WarehouseTagProps {
  warehouse: { id: string; name: string };
  className?: string;
}

/**
 * F10-BRANCHTAG (Carlos, 2026-12-25) — en qué sucursal se está vendiendo,
 * registrando o moviendo mercancía. Es LA etiqueta de sucursal: la misma en
 * todas las pantallas, junto al título o al folio, para que se busque siempre
 * en el mismo lugar y con el mismo aspecto.
 *
 * En ámbar si no es la asignada de la persona, y dicho con palabras: el color
 * solo no lo ve todo el mundo. No bloquea nada, porque a veces es a propósito.
 *
 * Con una sola sucursal no se pinta. Un selector (`WarehouseSelect`) no lleva
 * esta etiqueta al lado: se resalta él mismo con `highlighted`.
 */
export function WarehouseTag({ warehouse, className }: WarehouseTagProps) {
  const { t } = useTranslation();
  const several = useHasMultipleWarehouses();
  const other = useIsOtherWarehouse(warehouse.id);
  if (!several) return null;

  return (
    <span
      data-testid="warehouse-tag"
      data-other={other}
      className={cn(
        "inline-flex w-fit max-w-full items-center gap-2 rounded-lg border px-2.5 py-1 text-sm",
        other ? WAREHOUSE_COLORS.other : WAREHOUSE_COLORS.own,
        className,
      )}
    >
      <Store aria-hidden="true" className="size-4 shrink-0" />
      <span className="wrap-anywhere min-w-0">
        <span className="sr-only">{t("inventory.warehouse.label")}: </span>
        <span className="font-semibold">{warehouse.name}</span>
        {other && ` · ${t("inventory.warehouse.notYours")}`}
      </span>
    </span>
  );
}
