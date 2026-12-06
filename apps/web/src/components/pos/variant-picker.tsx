import { type Currency, formatMoney, formatQuantity, unitLabelFor } from "@sellpoint/shared";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import type { LookupProductItem } from "@/lib/pos/api";
import { displayedPrice } from "@/lib/pos/displayed-price";
import { useModelVariantsLookup } from "@/lib/pos/hooks";
import type { ProductModelDetail, ProductModelVariant } from "@/lib/product-models/api";
import { useProductModel } from "@/lib/product-models/hooks";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth.store";

/** El modelo que se abrió desde la búsqueda: lo que hace falta para el título. */
export interface PickedModel {
  id: string;
  code: string;
  name: string;
}

interface VariantPickerProps {
  model: PickedModel;
  /** El almacén para cotizar sin turno; con turno, manda el del turno (lo decide el API). */
  warehouseId?: string;
  /** La variante elegida, como el producto que daría la búsqueda. */
  onPick: (item: LookupProductItem) => void;
  onClose: () => void;
}

/**
 * F10-VARIANT-12 — en caja, elegir la talla y el color de un modelo.
 *
 * Un renglón por valor del primer eje («Talla 27») con un botón por valor del
 * segundo («Negro»), o solo los botones si el modelo tiene un eje. En vez de
 * una tabla, renglones que se parten: 8 colores no caben a lo ancho de un
 * celular de 390 px, y una tabla con scroll escondería justo la talla que se
 * busca. Cada botón se alcanza con Tab y se elige con Enter.
 *
 * Junta dos respuestas:
 * - la FORMA del modelo (sus ejes y qué variante es cada combinación), de
 *   `GET /product-models/:id`;
 * - lo que la caja VENDE de él, de `GET /pos/lookup/models/:id`, con las
 *   reglas de la caja ya aplicadas: la existencia del almacén del turno,
 *   «Vender sin existencias» y «Mostrar existencias».
 *
 * La variante que la caja no manda es la que no vendería: se ve agotada y no
 * se puede elegir. Con «Vender sin existencias» la agotada llega con 0: se
 * ve agotada, pero se elige como cualquiera. Elegir una manda al carrito el
 * mismo producto que daría la búsqueda.
 */
export function VariantPicker({ model, warehouseId, onPick, onClose }: VariantPickerProps) {
  const { t } = useTranslation();
  const detail = useProductModel(model.id);
  const forSale = useModelVariantsLookup(model.id, warehouseId);

  return (
    <Dialog open onClose={onClose} title={model.name}>
      <div className="flex flex-col gap-4" data-testid="variant-picker">
        <p className="text-muted-foreground text-sm">
          {model.code} · {t("pos.variants.hint")}
        </p>
        {detail.isError || forSale.isError ? (
          <p role="alert" className="text-destructive text-sm">
            {t("pos.variants.loadError")}
          </p>
        ) : detail.data === undefined || forSale.data === undefined ? (
          <p role="status" className="text-muted-foreground text-sm">
            {t("common.form.loading")}
          </p>
        ) : (
          <VariantChoices detail={detail.data} items={forSale.data.items} onPick={onPick} />
        )}
      </div>
    </Dialog>
  );
}

function VariantChoices({
  detail,
  items,
  onPick,
}: {
  detail: ProductModelDetail;
  items: LookupProductItem[];
  onPick: (item: LookupProductItem) => void;
}) {
  const { t } = useTranslation();
  const [rows, columns] = detail.axes;
  if (rows === undefined || rows.values.length === 0) {
    return <p className="text-muted-foreground text-sm">{t("pos.variants.empty")}</p>;
  }

  const itemsById = new Map(items.map((item) => [item.id, item]));
  /** La variante vigente con estos valores; la archivada ya no se vende. */
  const variantFor = (values: string[]) =>
    detail.variants.find(
      (variant) =>
        !variant.archived &&
        variant.values.length === values.length &&
        variant.values.every((value, index) => value === values[index]),
    );
  const cell = (values: string[], label: string) => {
    const variant = variantFor(values);
    return (
      <VariantCell
        key={values.join("\u0000")}
        values={values}
        label={label}
        variant={variant}
        item={variant === undefined ? undefined : itemsById.get(variant.id)}
        onPick={onPick}
      />
    );
  };

  if (columns === undefined) {
    return <div className="flex flex-wrap gap-2">{rows.values.map((row) => cell([row], row))}</div>;
  }

  return (
    <div className="flex flex-col gap-3">
      {rows.values.map((row) => (
        // Un `fieldset` por talla: el lector de pantalla anuncia «Talla 27»
        // al entrar a sus colores, que solos dirían «Negro», «Blanco».
        <fieldset key={row} className="m-0 min-w-0 border-0 p-0">
          <legend className="mb-1.5 p-0 font-medium text-sm">
            {rows.name} {row}
          </legend>
          <div className="flex flex-wrap gap-2">
            {columns.values.map((column) => cell([row, column], column))}
          </div>
        </fieldset>
      ))}
    </div>
  );
}

function VariantCell({
  values,
  label,
  variant,
  item,
  onPick,
}: {
  values: string[];
  label: string;
  variant: ProductModelVariant | undefined;
  item: LookupProductItem | undefined;
  onPick: (item: LookupProductItem) => void;
}) {
  const { t } = useTranslation();
  const locale = useAuthStore((s) => s.user?.locale ?? "es");
  const currency = (useAuthStore((s) => s.user?.tenant.currency) ?? "MXN") as Currency;

  // Una combinación sin variante vigente (su valor se quitó) no es «agotada»:
  // ya no se vende. Se marca con «—», sin botón.
  if (variant === undefined) {
    return (
      <span
        title={t("pos.variants.missing")}
        className="flex min-w-24 flex-col gap-0.5 rounded-lg border border-dashed px-3 py-2 text-muted-foreground text-sm"
      >
        <span>{label}</span>
        <span aria-hidden="true">—</span>
      </span>
    );
  }

  const soldOut = item === undefined || (item.available !== null && Number(item.available) <= 0);
  // F4-POSVIS: sin el dato (null) no se dice cuántas hay.
  const availability = soldOut
    ? t("pos.variants.soldOut")
    : item.available === null
      ? null
      : // El verbo concuerda con la cantidad: «1 pieza disponible».
        t("pos.variants.available", {
          count: Number(item.available),
          quantity: formatQuantity(item.available, item.baseUnit),
          unit: unitLabelFor(item.available, item.baseUnit, locale),
        });
  const valuesText = values.join(" · ");
  const price = item === undefined ? undefined : displayedPrice(item);

  return (
    <Button
      type="button"
      variant="outline"
      disabled={item === undefined}
      aria-label={availability === null ? valuesText : `${valuesText}: ${availability}`}
      className="h-auto min-w-24 flex-col items-start justify-start gap-0.5 whitespace-normal px-3 py-2 text-left"
      onClick={() => {
        if (item !== undefined) {
          onPick(item);
        }
      }}
    >
      <span className="font-medium">{label}</span>
      {availability !== null && (
        <span
          className={cn(
            "font-normal text-xs",
            soldOut ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {availability}
        </span>
      )}
      {price !== undefined && (
        <span className="font-normal text-xs tabular-nums">
          {price === null ? t("pos.cart.noPrice") : formatMoney(Number(price), currency, locale)}
        </span>
      )}
    </Button>
  );
}
