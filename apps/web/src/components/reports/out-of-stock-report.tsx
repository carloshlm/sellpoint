import { formatQuantityWithUnit } from "@sellpoint/shared";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { WarehouseSelect } from "@/components/inventory/warehouse-select";
import {
  type ReportColumn,
  type ReportQuery,
  ReportTable,
} from "@/components/reports/report-table";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SuccessNotice } from "@/components/ui/success-notice";
import { resolveUiLocale } from "@/lib/accept-language";
import { usePermissions } from "@/lib/auth/permissions";
import { usePlan } from "@/lib/billing/use-plan";
import type { DeactivateProductsResult } from "@/lib/catalog/api";
import { useDeactivateProducts } from "@/lib/catalog/hooks";
import { useKeptState } from "@/lib/nav/kept-filters";
import {
  downloadOutOfStockReport,
  type OutOfStockReportQuery,
  type OutOfStockReportRow,
} from "@/lib/reports/api";
import { useOutOfStockReport } from "@/lib/reports/hooks";
import { useDebouncedValue } from "@/lib/use-debounced-value";

/** Lo que no aplica se dice con una raya: un «0» de mínimo se leería como dato. */
const NO_DATA = "—";

/**
 * S7 — «Agotados» (Carlos, 2026-12-24: «que pueda desactivar productos del
 * catálogo para que no le salga en agotados o inventario»).
 *
 * Dos usos en una pantalla: ver qué falta resurtir y sacar del catálogo lo que
 * ya no se vende. Por eso cada renglón dice cuándo fue su última venta, y se
 * pueden elegir varios para desactivarlos juntos.
 *
 * La regla (existencias en cero en TODAS las sucursales) es del servidor: aquí
 * no se adivina. Con una sucursal elegida salen también productos con
 * existencias en otra; al desactivarlos, el servidor dice cuáles no se pudo y
 * dónde queda mercancía.
 */
export function OutOfStockReport() {
  const { t, i18n } = useTranslation();
  const uiLocale = resolveUiLocale(i18n);
  const { has } = usePermissions();
  const { canWrite } = usePlan();
  // El mismo permiso, y el mismo candado del plan, que en el catálogo.
  const canDeactivate = has("products:manage") && canWrite;
  const canOpenProducts = has("products:read");

  const [searchText, setSearchText] = useKeptState("search", "");
  const search = useDebouncedValue(searchText.trim());
  const [warehouseId, setWarehouseId] = useKeptState<string | null>("warehouseId", null);
  const [page, setPage] = useKeptState("page", 1);

  // Solo lo que se VE: cambiar de página o de filtro suelta la selección, para
  // no desactivar algo que ya no está en la pantalla.
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<DeactivateProductsResult | null>(null);
  const deactivate = useDeactivateProducts();

  // Lo mismo para la tabla y para el Excel: exportar baja lo que se ve.
  const filters: Omit<OutOfStockReportQuery, "page" | "pageSize"> = {
    ...(search !== "" && { search }),
    ...(warehouseId !== null && { warehouseId }),
  };
  const { data, isPending, error } = useOutOfStockReport({ ...filters, page, pageSize: 20 });
  const pageRows = data?.rows ?? [];
  const selection = pageRows.filter((row) => selectedIds.includes(row.productId));

  function clearSelection() {
    setSelectedIds([]);
    setConfirming(false);
    setResult(null);
    deactivate.reset();
  }

  /** Cualquier cambio de filtro vuelve a la página 1: ver `ReportTable`. */
  function applyFilter(change: () => void) {
    change();
    setPage(1);
    clearSelection();
  }

  function changeQuery(query: ReportQuery) {
    setPage(query.page);
    clearSelection();
  }

  function confirmDeactivation() {
    const ids = selection.map((row) => row.productId);
    deactivate.mutate(ids, {
      onSuccess: (outcome) => {
        setResult(outcome);
        setSelectedIds([]);
        setConfirming(false);
        // Se vació la página: la que sigue en su lugar es la anterior.
        if (outcome.deactivated.length === pageRows.length) {
          setPage((current) => Math.max(1, current - 1));
        }
      },
    });
  }

  const columns: ReportColumn[] = [
    ...(canDeactivate
      ? [
          {
            key: "select",
            header: t("reports.outOfStock.selectAll"),
            headerContent: (
              <Checkbox
                aria-label={t("reports.outOfStock.selectAll")}
                checked={pageRows.length > 0 && selection.length === pageRows.length}
                onCheckedChange={(checked) =>
                  setSelectedIds(checked === true ? pageRows.map((row) => row.productId) : [])
                }
              />
            ),
          },
        ]
      : []),
    { key: "sku", header: t("products.form.sku") },
    { key: "name", header: t("reports.outOfStock.product"), itemName: true },
    { key: "lastSaleOn", header: t("reports.outOfStock.lastSale") },
    { key: "sold", header: t("reports.outOfStock.sold"), numeric: true },
    { key: "stockMin", header: t("reports.outOfStock.min"), numeric: true },
  ];

  // Un día del calendario del negocio, no un instante: la hora fija evita que
  // la zona del navegador lo corra al día anterior.
  const formatDay = (day: string) =>
    new Intl.DateTimeFormat(uiLocale, { dateStyle: "medium" }).format(new Date(`${day}T00:00:00`));

  const productName = (row: OutOfStockReportRow) =>
    canOpenProducts ? (
      <Link
        to="/catalog/products"
        search={{ open: row.productId }}
        className="underline-offset-2 hover:underline"
      >
        {row.name}
      </Link>
    ) : (
      row.name
    );

  const rows = pageRows.map((row) => ({
    select: (
      <Checkbox
        aria-label={t("reports.outOfStock.selectOne", { name: row.name })}
        checked={selectedIds.includes(row.productId)}
        onCheckedChange={(checked) =>
          setSelectedIds((current) =>
            checked === true
              ? [...current, row.productId]
              : current.filter((id) => id !== row.productId),
          )
        }
      />
    ),
    sku: row.sku,
    name: productName(row),
    lastSaleOn:
      row.lastSaleOn === null ? t("reports.outOfStock.neverSold") : formatDay(row.lastSaleOn),
    sold: formatQuantityWithUnit(row.soldLast30Days, row.baseUnit, uiLocale),
    // Un mínimo en cero significa «no llevo control».
    stockMin:
      row.stockMin === "0" ? NO_DATA : formatQuantityWithUnit(row.stockMin, row.baseUnit, uiLocale),
  }));

  const selectedNames = new Intl.ListFormat(uiLocale, { type: "conjunction" }).format(
    selection.map((row) => row.name),
  );

  return (
    <section className="flex flex-col gap-4" data-testid="out-of-stock-report">
      <h1 className="font-semibold text-xl">{t("reports.hub.outOfStock.title")}</h1>

      <p role="note" className="text-muted-foreground text-sm">
        {t("reports.outOfStock.notice")}
      </p>

      <div className="flex flex-wrap items-end gap-3">
        <label htmlFor="out-of-stock-search" className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t("reports.outOfStock.search")}</span>
          <input
            id="out-of-stock-search"
            type="search"
            className="h-9 w-64 max-w-full rounded-md border border-input bg-background px-2 text-sm"
            value={searchText}
            placeholder={t("reports.outOfStock.searchPlaceholder")}
            onChange={(e) => applyFilter(() => setSearchText(e.target.value))}
          />
        </label>

        <label htmlFor="out-of-stock-warehouse" className="flex min-w-48 flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t("reports.outOfStock.warehouse")}</span>
          <WarehouseSelect
            id="out-of-stock-warehouse"
            value={warehouseId}
            // "" es «Todas las sucursales» (allowAll): no se manda.
            onChange={(value) => applyFilter(() => setWarehouseId(value === "" ? null : value))}
            scoped
            allowAll
          />
        </label>

        {canDeactivate && (
          <Button
            type="button"
            variant="outline"
            disabled={selection.length === 0 || deactivate.isPending}
            onClick={() => {
              setResult(null);
              deactivate.reset();
              setConfirming(true);
            }}
          >
            {selection.length === 0
              ? t("common.actions.deactivate")
              : t("reports.outOfStock.deactivateCount", { count: selection.length })}
          </Button>
        )}
      </div>

      {confirming && selection.length > 0 && (
        <ConfirmDialog
          title={t("reports.outOfStock.confirmTitle")}
          body={t("reports.outOfStock.confirmBody", {
            count: selection.length,
            names: selectedNames,
          })}
          confirmLabel={t("common.actions.deactivate")}
          cancelLabel={t("common.form.cancel")}
          // Tiene vuelta atrás: se reactiva desde el catálogo.
          confirmVariant="default"
          busy={deactivate.isPending}
          error={deactivate.error?.message}
          onConfirm={confirmDeactivation}
          onCancel={() => setConfirming(false)}
        />
      )}

      {result !== null && result.deactivated.length > 0 && (
        <SuccessNotice testId="out-of-stock-done">
          {t("reports.outOfStock.done", { count: result.deactivated.length })}
        </SuccessNotice>
      )}
      {result !== null && result.rejected.length > 0 && (
        <div
          role="alert"
          data-testid="out-of-stock-rejected"
          className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm"
        >
          <p>{t("reports.outOfStock.rejected", { count: result.rejected.length })}</p>
          <ul className="list-disc pl-5">
            {result.rejected.map((rejection) => (
              <li key={rejection.id}>
                {rejection.name !== null && <strong>{rejection.name}: </strong>}
                {rejection.message}
                {rejection.warehouses !== undefined &&
                  ` (${rejection.warehouses.map((w) => `${w.name}: ${w.quantity}`).join(" · ")})`}
              </li>
            ))}
          </ul>
        </div>
      )}

      <ReportTable
        columns={columns}
        rows={rows}
        total={data?.total ?? 0}
        page={page}
        pageSize={data?.pageSize ?? 20}
        isPending={isPending}
        error={error === null ? null : (error?.message ?? null)}
        onQueryChange={changeQuery}
        onExport={() => void downloadOutOfStockReport(filters)}
        // Con un filtro puesto, «no hay agotados» sería mentira: manda el aviso
        // de siempre, que habla de los filtros.
        {...(Object.keys(filters).length === 0 && {
          empty: <p className="text-muted-foreground text-sm">{t("reports.outOfStock.empty")}</p>,
        })}
      />
    </section>
  );
}
