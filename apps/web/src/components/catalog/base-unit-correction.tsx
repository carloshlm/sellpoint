import { formatQuantity, UNIT_CODES, unitName } from "@sellpoint/shared";
import { Lock } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SelectField } from "@/components/form/select-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { resolveUiLocale } from "@/lib/accept-language";
import type { ProductDetail } from "@/lib/products/api";
import { useBaseUnitCorrectionPreview, useCorrectBaseUnit } from "@/lib/products/hooks";

const ALERT_CLASS = "rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm";

/**
 * F10-UNITFIX — corregir la unidad base de un producto que ya tiene historial,
 * cuando se eligió mal al darlo de alta (Carlos, 2026-12-21: una farmacia dio
 * de alta unos óvulos en Litro y siempre registró cajas).
 *
 * No convierte nada: lo registrado como 1 litro pasa a leerse como 1 pieza.
 * Por eso, antes de confirmar, el diálogo enseña con los números del producto
 * lo que va a cambiar, y si el API la rechaza (decimales, componente de otro
 * producto) dice por qué y no deja confirmar. Solo lo ve quien tiene
 * `inventory:manage`, el permiso que el API exige: el dueño.
 */
export function BaseUnitCorrection({
  product,
  onCorrected,
}: {
  product: ProductDetail;
  onCorrected: (corrected: ProductDetail) => void;
}) {
  const { t } = useTranslation();
  const [abierto, setAbierto] = useState(false);

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-fit"
        onClick={() => setAbierto(true)}
      >
        {/* El mismo candado que «Cambiar» en el código de barras: la unidad
            está protegida y este botón la corrige a propósito. */}
        <Lock className="size-3.5" aria-hidden="true" />
        {t("products.form.correctUnit")}
      </Button>
      <Dialog
        open={abierto}
        onClose={() => setAbierto(false)}
        title={t("products.form.correctUnitTitle")}
        closeOnOutside={false}
      >
        <CorrectionBody
          product={product}
          onCancel={() => setAbierto(false)}
          onDone={(corrected) => {
            setAbierto(false);
            onCorrected(corrected);
          }}
        />
      </Dialog>
    </>
  );
}

function CorrectionBody({
  product,
  onCancel,
  onDone,
}: {
  product: ProductDetail;
  onCancel: () => void;
  onDone: (corrected: ProductDetail) => void;
}) {
  const { t, i18n } = useTranslation();
  const uiLocale = resolveUiLocale(i18n);
  const opciones = UNIT_CODES.filter((code) => code !== product.baseUnit);
  // Propone Pieza: el error de alta que trae aquí casi siempre es contar algo
  // en una unidad de medida.
  const [to, setTo] = useState<string>(opciones.includes("unit") ? "unit" : (opciones[0] ?? ""));
  const preview = useBaseUnitCorrectionPreview(product.id, to);
  const corregir = useCorrectBaseUnit();

  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted-foreground text-sm">{t("products.form.correctUnitIntro")}</p>
      <SelectField
        label={t("products.form.correctUnitTo")}
        value={to}
        options={opciones.map((code) => ({
          value: code,
          label: `${unitName(code, uiLocale)} (${code})`,
        }))}
        onChange={(event) => {
          setTo(event.target.value);
          corregir.reset();
        }}
      />
      {preview.isPending && (
        <p className="text-muted-foreground text-sm">{t("common.form.loading")}</p>
      )}
      {preview.error && (
        <p role="alert" className={ALERT_CLASS}>
          {preview.error.message}
        </p>
      )}
      {preview.data && (
        <p role="status" className="rounded-md bg-muted px-3 py-2 text-sm">
          {t("products.form.correctUnitPreview", {
            count: preview.data.movements,
            stock: formatQuantity(preview.data.stock, to),
            unit: unitName(to, uiLocale, { plural: true }).toLowerCase(),
          })}
        </p>
      )}
      {corregir.error && (
        <p role="alert" className={ALERT_CLASS}>
          {corregir.error.message}
        </p>
      )}
      <DialogFooter>
        <Button
          type="button"
          disabled={!preview.data || corregir.isPending}
          onClick={() => corregir.mutate({ id: product.id, baseUnit: to }, { onSuccess: onDone })}
        >
          {corregir.isPending ? t("common.form.submitting") : t("products.form.correctUnitConfirm")}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t("common.form.cancel")}
        </Button>
      </DialogFooter>
    </div>
  );
}
