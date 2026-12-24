import {
  calculateMargin,
  formatMoney,
  parseMoneyInput,
  splitLineTax,
  type TaxMode,
} from "@sellpoint/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { MoneyField } from "@/components/form/money-field";
import { MarginStatusBadge } from "@/components/reports/margin-status";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { useScopedCurrency } from "@/lib/admin/scope";
import { mismoImporte, moneyInitialValue, moneyInputError } from "@/lib/money";
import { useUpdatePresentation } from "@/lib/products/hooks";
import type { MarginsReportRow } from "@/lib/reports/api";
import { useAuthStore } from "@/stores/auth.store";

const NO_DATA = "—";

/**
 * Corregir el costo y el precio de UN renglón de «Costo contra precio» sin
 * salir del reporte (Carlos, 2026-12-24).
 *
 * Es una ventana y no la celda porque la tabla muestra los montos SIN impuesto:
 * quien vende en $116.00 con el IVA incluido lee ahí $100.00, y escribir 110 en
 * esa celda «para subirlo» lo habría bajado. Aquí se escribe lo mismo que en la
 * ficha, en la base del negocio, y lo que sale sin impuesto se lee abajo.
 *
 * Guarda la presentación del renglón, así que una caja también recibe su costo:
 * ninguna otra pantalla lo pide.
 */
export function MarginEditor({
  row,
  lowMarginPct,
  onSaved,
  onCancel,
}: {
  row: MarginsReportRow;
  lowMarginPct: number;
  /** El margen con lo que se guardó; null si todavía no se puede calcular. */
  onSaved: (margin: number | null) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const locale = useAuthStore((s) => s.user?.locale ?? "es");
  const costMode = useAuthStore((s) => s.user?.tenant?.costTaxMode ?? "excluded");
  const priceMode = useAuthStore((s) => s.user?.tenant?.taxMode ?? "included");
  const currency = useScopedCurrency();
  const update = useUpdatePresentation(row.productId);
  const [cost, setCost] = useState(moneyInitialValue(row.catalogCost));
  const [price, setPrice] = useState(moneyInitialValue(row.catalogPrice));

  // Lo que ya tenía importe no se borra desde aquí: sin precio no se puede
  // vender, y sin costo pasaría a valer un promedio que esta ventana no conoce.
  const costError =
    cost.trim() === "" && row.catalogCost !== null
      ? "reports.margins.edit.costRequired"
      : moneyInputError(cost);
  const priceError =
    price.trim() === "" && row.catalogPrice !== null
      ? "products.quick.priceRequired"
      : moneyInputError(price);
  const changesCost = !mismoImporte(cost, row.catalogCost);
  const changesPrice = !mismoImporte(price, row.catalogPrice);
  const canSave = costError === null && priceError === null && (changesCost || changesPrice);

  /** Lo tecleado, sin su impuesto y en centavos; null si falta o está mal escrito. */
  const netCents = (raw: string, mode: TaxMode, error: string | null) => {
    const amount = error === null ? parseMoneyInput(raw) : null;
    return amount === null
      ? null
      : splitLineTax({
          amountCents: Math.round(amount * 100),
          mode,
          components: [{ code: "TAX", name: "TAX", rate: row.taxRate }],
        }).netCents;
  };
  // Sin costo en la ficha, el renglón vale el promedio de las compras.
  const usesAverage = row.catalogCost === null && row.cost !== null && cost.trim() === "";
  const netCostCents = usesAverage
    ? Math.round(Number(row.cost) * 100)
    : netCents(cost, costMode, costError);
  const netPriceCents = netCents(price, priceMode, priceError);
  const margin = calculateMargin({ netPriceCents, netCostCents, lowMarginPct });

  const money = (cents: number | null) =>
    cents === null ? NO_DATA : formatMoney(cents / 100, currency, locale);
  // Sin impuesto que quitar, el neto es el mismo número del campo: no se repite.
  const taxed = Number(row.taxRate) > 0;
  const showsNetCost = taxed && costMode === "included" && !usesAverage;
  const showsNetPrice = taxed && priceMode === "included";
  const { error } = update;

  return (
    <Dialog
      open
      onClose={onCancel}
      closeOnOutside={false}
      title={t("reports.margins.edit.title", { name: `${row.name} · ${row.presentation}` })}
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSave || update.isPending) {
            return;
          }
          update.mutate(
            {
              presentationId: row.presentationId,
              input: {
                ...(changesCost && { cost: Number(cost) }),
                ...(changesPrice && { price: Number(price) }),
              },
            },
            { onSuccess: () => onSaved(margin.marginPct) },
          );
        }}
      >
        {error && (
          <p
            role="alert"
            className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm"
          >
            {error.statusCode === 0 ? t("common.errors.network") : error.message}
          </p>
        )}
        {/* De un empaque es fácil escribir el importe de la pieza. */}
        {!row.isDefaultSale && (
          <p className="text-muted-foreground text-sm">
            {t("reports.margins.edit.unit", { presentation: row.presentation })}
          </p>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField
            label={t("products.form.cost", { context: costMode })}
            hint={
              usesAverage
                ? t("reports.margins.edit.averageCost", { amount: money(netCostCents) })
                : undefined
            }
            error={costError === null ? undefined : t(costError)}
            value={cost}
            onChange={setCost}
          />
          <MoneyField
            label={t("products.form.price", { context: priceMode })}
            error={priceError === null ? undefined : t(priceError)}
            value={price}
            onChange={setPrice}
          />
        </div>
        <div role="status" data-testid="margin-preview" className="rounded-md bg-muted/40 p-3">
          <dl className="flex flex-wrap items-baseline gap-x-6 gap-y-2 text-sm">
            {showsNetCost && (
              <PreviewItem label={t("reports.margins.edit.netCost")} value={money(netCostCents)} />
            )}
            {showsNetPrice && (
              <PreviewItem label={t("reports.margins.price")} value={money(netPriceCents)} />
            )}
            <PreviewItem label={t("reports.margins.profit")} value={money(margin.profitCents)} />
            <PreviewItem
              label={t("reports.margins.margin")}
              value={margin.marginPct === null ? NO_DATA : `${margin.marginPct}%`}
            />
            <div>
              <dt className="sr-only">{t("reports.margins.status")}</dt>
              <dd>
                <MarginStatusBadge status={margin.status} />
              </dd>
            </div>
          </dl>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!canSave || update.isPending}>
            {update.isPending ? t("common.form.submitting") : t("common.form.save")}
          </Button>
          <Button type="button" variant="outline" disabled={update.isPending} onClick={onCancel}>
            {t("common.form.cancel")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function PreviewItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  );
}
