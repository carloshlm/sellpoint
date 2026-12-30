import { formatMoney, MARGIN_STATUSES, type MarginStatus } from "@sellpoint/shared";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { MarginEditor } from "@/components/reports/margin-editor";
import { MarginStatusBadge } from "@/components/reports/margin-status";
import {
  type ReportColumn,
  type ReportQuery,
  ReportTable,
} from "@/components/reports/report-table";
import { RowAction } from "@/components/ui/row-action";
import { SuccessNotice } from "@/components/ui/success-notice";
import { useScopedCurrency } from "@/lib/admin/scope";
import { usePermissions } from "@/lib/auth/permissions";
import { useKeptState } from "@/lib/nav/kept-filters";
import {
  downloadMarginsReport,
  type MarginsReportQuery,
  type MarginsReportRow,
} from "@/lib/reports/api";
import { useMarginsReport } from "@/lib/reports/hooks";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useAuthStore } from "@/stores/auth.store";

type Sorting = Required<Pick<MarginsReportQuery, "sortBy" | "sortDir">>;

/** Las columnas que el API sabe ordenar. */
const SORTABLE_COLUMNS: readonly Sorting["sortBy"][] = ["name", "profit", "margin"];

/** Lo que el API acepta en «Margen menor que»; lo demás no se manda (sería un 400). */
const PERCENT_PATTERN = /^-?\d{1,9}(\.\d{1,4})?$/;

/** Lo que falta se dice con una raya: un $0.00 o un 0% se leerían como dato. */
const NO_DATA = "—";

/**
 * S6 — «Costo contra precio» (Carlos, 2026-12-24: «lo que quiero es saber que
 * margen de utilidad se tiene y que se pueda ordenar por porcentaje, también
 * ver si estoy perdiendo en la venta»).
 *
 * Un renglón por presentación que se vende, con el precio y el costo de HOY.
 * Abre con el margen más chico arriba: lo que pierde es lo primero que se lee.
 * El orden, los filtros y el resumen son del servidor; aquí solo se reenvían.
 */
export function MarginsReport() {
  const { t } = useTranslation();
  const locale = useAuthStore((s) => s.user?.locale ?? "es");
  const currency = useScopedCurrency();
  const { has } = usePermissions();
  const canOpenProducts = has("products:read");
  const canEdit = has("products:manage");

  const [searchText, setSearchText] = useKeptState("search", "");
  const search = useDebouncedValue(searchText.trim());
  const [status, setStatus] = useKeptState<MarginStatus | "">("status", "");
  const [maxMarginText, setMaxMarginText] = useKeptState("maxMargin", "");
  const maxMargin = useDebouncedValue(maxMarginText.trim());
  const [sorting, setSorting] = useKeptState<Sorting>("sorting", {
    sortBy: "margin",
    sortDir: "asc",
  });
  const [page, setPage] = useKeptState("page", 1);
  const [editing, setEditing] = useState<MarginsReportRow | null>(null);
  // El renglón guardado puede cambiar de lugar, o irse si ya no cumple el
  // filtro: el aviso dice cómo quedó aunque ya no esté a la vista.
  const [saved, setSaved] = useState<{ row: MarginsReportRow; margin: number | null } | null>(null);

  // Lo mismo para la tabla y para el Excel: exportar baja lo que se ve.
  const filters: Omit<MarginsReportQuery, "page" | "pageSize"> = {
    ...(search !== "" && { search }),
    ...(status !== "" && { status }),
    ...(PERCENT_PATTERN.test(maxMargin) && { maxMargin }),
    ...sorting,
  };
  const { data, isPending, error } = useMarginsReport({ ...filters, page, pageSize: 20 });

  // Al corregir el último renglón de la última página, esa página se vacía.
  const lastPage = data === undefined ? 1 : Math.max(1, Math.ceil(data.total / data.pageSize));
  const pageIsGone = data !== undefined && data.rows.length === 0 && page > lastPage;
  useEffect(() => {
    if (pageIsGone) {
      setPage(lastPage);
    }
  }, [pageIsGone, lastPage, setPage]);

  const money = (value: string | null) =>
    value === null ? NO_DATA : formatMoney(Number(value), currency, locale);
  const percent = (value: number | null) => (value === null ? NO_DATA : `${value}%`);

  const columns: ReportColumn[] = [
    { key: "sku", header: t("products.form.sku") },
    { key: "name", header: t("reports.margins.product"), itemName: true, sortable: true },
    { key: "presentation", header: t("reports.margins.presentation") },
    { key: "cost", header: t("reports.margins.cost"), numeric: true },
    { key: "price", header: t("reports.margins.price"), numeric: true },
    { key: "profit", header: t("reports.margins.profit"), numeric: true, sortable: true },
    { key: "margin", header: t("reports.margins.margin"), numeric: true, sortable: true },
    { key: "status", header: t("reports.margins.status") },
    ...(canEdit ? [{ key: "actions", header: t("common.actions.column"), actions: true }] : []),
  ];

  // El nombre lleva a donde se corrige ESE renglón: la ficha guarda el costo y
  // el precio de la presentación que se vende por omisión; el precio de las
  // demás está en Presentaciones, que no tiene costo.
  const productName = (row: MarginsReportRow) =>
    canOpenProducts ? (
      <Link
        to="/catalog/products"
        search={{ open: row.productId, tab: row.isDefaultSale ? "info" : "presentations" }}
        className="underline-offset-2 hover:underline"
      >
        {row.name}
      </Link>
    ) : (
      row.name
    );

  const rows = (data?.rows ?? []).map((row) => ({
    sku: row.sku,
    name: productName(row),
    presentation: row.presentation,
    cost: money(row.cost),
    price: money(row.price),
    profit: (
      <span className={row.status === "loss" ? "text-destructive" : undefined}>
        {money(row.profit)}
      </span>
    ),
    margin: percent(row.margin),
    status: <MarginStatusBadge status={row.status} />,
    actions: (
      <RowAction
        intent="edit"
        onClick={() => {
          setSaved(null);
          setEditing(row);
        }}
      />
    ),
  }));

  function savedMessage({ row, margin }: NonNullable<typeof saved>) {
    const name = `${row.name} · ${row.presentation}`;
    if (margin === null) {
      return t("reports.margins.edit.saved", { name });
    }
    return row.margin === null || row.margin === margin
      ? t("reports.margins.edit.savedMargin", { name, margin })
      : t("reports.margins.edit.savedChange", { name, from: row.margin, to: margin });
  }

  function changeQuery(query: ReportQuery) {
    setSaved(null);
    setPage(query.page);
    const sortBy = SORTABLE_COLUMNS.find((column) => column === query.sortBy);
    if (sortBy !== undefined) {
      setSorting({ sortBy, sortDir: query.sortDir ?? "asc" });
    }
  }

  /** Cualquier cambio de filtro vuelve a la página 1: ver `ReportTable`. */
  function applyFilter(change: () => void) {
    change();
    setSaved(null);
    setPage(1);
  }

  const statusLabel = (candidate: MarginStatus) =>
    candidate === "low" && data !== undefined
      ? t("reports.margins.lowMarginOption", { percent: data.lowMarginPct })
      : t(`reports.margins.statuses.${candidate}`);

  return (
    <section className="flex flex-col gap-4" data-testid="margins-report">
      <h1 className="font-semibold text-xl">{t("reports.hub.margins.title")}</h1>

      <p role="note" className="text-muted-foreground text-sm">
        {t("reports.margins.notice")}
      </p>

      {/* Lo ya vendido puede perder aunque el precio de hoy esté bien: por un
          descuento, por ejemplo. Ese detalle vive en su propio reporte. */}
      <Link to="/reports/below-cost" className="w-fit text-primary text-sm hover:underline">
        {t("reports.margins.belowCostLink")} →
      </Link>

      <div className="flex flex-wrap items-end gap-3">
        <label htmlFor="margins-search" className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t("reports.margins.search")}</span>
          <input
            id="margins-search"
            type="search"
            className="h-9 w-64 max-w-full rounded-md border border-input bg-background px-2 text-sm"
            value={searchText}
            placeholder={t("reports.margins.searchPlaceholder")}
            onChange={(e) => applyFilter(() => setSearchText(e.target.value))}
          />
        </label>

        <label htmlFor="margins-status" className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t("reports.margins.status")}</span>
          <select
            id="margins-status"
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
            value={status}
            onChange={(e) => applyFilter(() => setStatus(e.target.value as MarginStatus | ""))}
          >
            <option value="">{t("reports.margins.allStatuses")}</option>
            {MARGIN_STATUSES.map((candidate) => (
              <option key={candidate} value={candidate}>
                {statusLabel(candidate)}
              </option>
            ))}
          </select>
        </label>

        <label htmlFor="margins-max" className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t("reports.margins.maxMargin")}</span>
          <input
            id="margins-max"
            type="number"
            step="any"
            className="h-9 w-32 rounded-md border border-input bg-background px-2 text-sm"
            value={maxMarginText}
            onChange={(e) => applyFilter(() => setMaxMarginText(e.target.value))}
          />
        </label>
      </div>

      {/* Arriba y no al pie: «¿con cuántos pierdo?» es la pregunta del reporte.
          De TODO lo filtrado, no de la página. */}
      {data !== undefined && data.total > 0 && (
        <dl
          className="flex flex-wrap gap-x-6 gap-y-2 rounded-lg border bg-card p-3 text-sm"
          aria-label={t("reports.margins.summaryLabel")}
          data-testid="margins-report-summary"
        >
          <div className="flex items-baseline gap-2">
            <dt className="text-muted-foreground">{t("reports.margins.statuses.loss")}</dt>
            <dd
              className={`font-medium tabular-nums ${data.summary.losing > 0 ? "text-destructive" : ""}`}
            >
              {data.summary.losing}
            </dd>
          </div>
          <div className="flex items-baseline gap-2">
            <dt className="text-muted-foreground">{t("reports.margins.statuses.no-cost")}</dt>
            <dd className="font-medium tabular-nums">{data.summary.withoutCost}</dd>
          </div>
          <div className="flex flex-wrap items-baseline gap-2">
            <dt className="text-muted-foreground">{t("reports.margins.averageMargin")}</dt>
            <dd className="font-medium tabular-nums">{percent(data.summary.averageMargin)}</dd>
            <dd className="text-muted-foreground text-xs">
              {t("reports.margins.averageMarginHint")}
            </dd>
          </div>
        </dl>
      )}

      {saved !== null && (
        <SuccessNotice testId="margins-saved">{savedMessage(saved)}</SuccessNotice>
      )}

      {editing !== null && data !== undefined && (
        <MarginEditor
          row={editing}
          lowMarginPct={data.lowMarginPct}
          onCancel={() => setEditing(null)}
          onSaved={(margin) => {
            setSaved({ row: editing, margin });
            setEditing(null);
          }}
        />
      )}

      <ReportTable
        columns={columns}
        rows={rows}
        total={data?.total ?? 0}
        page={page}
        pageSize={data?.pageSize ?? 20}
        isPending={isPending}
        sortBy={sorting.sortBy}
        sortDir={sorting.sortDir}
        error={error === null ? null : (error?.message ?? null)}
        onQueryChange={changeQuery}
        onExport={() => void downloadMarginsReport(filters)}
      />
    </section>
  );
}
