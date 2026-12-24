import { formatMoney, formatQuantityWithUnit } from "@sellpoint/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { WarehouseSelect } from "@/components/inventory/warehouse-select";
import { ReportHeading } from "@/components/reports/report-heading";
import { type ReportQuery, ReportTable } from "@/components/reports/report-table";
import { Badge } from "@/components/ui/badge";
import { resolveUiLocale } from "@/lib/accept-language";
import { useAdminTenantScope, useScopedCurrency } from "@/lib/admin/scope";
import { downloadStockReport, type StockReportQuery } from "@/lib/reports/api";
import { useStockReport } from "@/lib/reports/hooks";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useAuthStore } from "@/stores/auth.store";

/**
 * F5-STK-04 — la pantalla del stock por almacén.
 *
 * Monta el componente común de F5-HUB-03 y se ocupa solo del cableado: qué
 * filtros existen, cómo se ven las columnas y qué se exporta. El orden y la
 * paginación son del servidor —ver el docblock de `ReportTable`—: acá solo se
 * reenvían.
 *
 * ── Por qué el detalle por lote cambia las COLUMNAS ─────────────────────
 *
 * Porque cambia la unidad de la fila. Sin detalle, una fila es «este producto
 * en esta bodega»; con detalle, es «este lote en esta ubicación». Mostrar las
 * dos formas con las mismas columnas obligaría a dejar celdas vacías que se
 * leen como datos faltantes.
 */
export function StockReport({
  initialBelowMin = false,
  initialOutOfStock = false,
}: {
  initialBelowMin?: boolean;
  initialOutOfStock?: boolean;
} = {}) {
  const { t, i18n } = useTranslation();
  const locale = useAuthStore((s) => s.user?.locale ?? "es");
  const currency = useScopedCurrency();
  // F9-ADMIN-11: desde el expediente del backoffice, el archivo y la consulta
  // van al negocio mirado; el filtro de almacén no aplica (sería el del admin).
  const { reportsPath, tenantId: negocioAjeno } = useAdminTenantScope();

  const [warehouseId, setWarehouseId] = useState<string | null>(null);
  const [belowMin, setBelowMin] = useState(initialBelowMin);
  // F10-OUTSTK (Carlos, 2026-11-24): «Productos agotados son los que tienen un
  // valor en mínimo y la cantidad es cero».
  const [outOfStock, setOutOfStock] = useState(initialOutOfStock);
  const [detalle, setDetalle] = useState(false);
  const [page, setPage] = useState(1);
  // Carlos (2026-10-30): el buscador va al API —que busca por nombre o SKU—
  // porque el reporte pagina en el servidor. Vacío no se manda: el schema
  // rechaza `search` sin texto.
  const [busqueda, setBusqueda] = useState("");
  const buscado = useDebouncedValue(busqueda.trim());

  /**
   * Los FILTROS van separados de la paginación, y no es cosmético: el endpoint
   * de export no pagina y su schema es `.strict()`, así que mandarle `page`
   * responde 400. Se descubrió en producción, no en los tests —el mock de la
   * API acepta cualquier objeto—.
   */
  const filtros: StockReportQuery = {
    ...(buscado !== "" && { search: buscado }),
    ...(warehouseId !== null && { warehouseId }),
    ...(belowMin && { belowMin: true }),
    ...(outOfStock && { outOfStock: true }),
    ...(detalle && { detail: "lots" as const }),
  };

  const { data, isPending, error } = useStockReport({ ...filtros, page, pageSize: 20 });

  const columnas = detalle
    ? [
        // El código interno primero, en los dos modos (Carlos, 2026-12-20).
        { key: "sku", header: t("products.form.sku") },
        { key: "name", header: t("reports.stock.product") },
        { key: "warehouseName", header: t("reports.stock.warehouse") },
        { key: "lotCode", header: t("reports.stock.lot") },
        { key: "expiresAt", header: t("reports.stock.expiresAt") },
        { key: "location", header: t("reports.stock.location") },
        { key: "quantity", header: t("reports.stock.quantity"), numeric: true },
      ]
    : [
        { key: "sku", header: t("products.form.sku") },
        { key: "name", header: t("reports.stock.product") },
        { key: "warehouseName", header: t("reports.stock.warehouse") },
        { key: "quantity", header: t("reports.stock.quantity"), numeric: true },
        { key: "stockMin", header: t("reports.stock.min"), numeric: true },
        // Carlos (2026-11-14): el promedio de las compras, después el costo y
        // el precio que hoy tiene la ficha del producto (por unidad base) y,
        // al final, lo que vale ese stock a precio de venta.
        { key: "avgCost", header: t("reports.stock.avgCost"), numeric: true },
        { key: "catalogCost", header: t("reports.stock.catalogCost"), numeric: true },
        { key: "catalogPrice", header: t("reports.stock.catalogPrice"), numeric: true },
        { key: "valueAtPrice", header: t("reports.stock.valueAtPrice"), numeric: true },
      ];

  /**
   * Los importes se formatean acá y no en la tabla: la tabla no sabe —ni tiene
   * por qué saber— cuáles columnas son dinero.
   *
   * El `?? null` cubre los DOS huecos, y no es lo mismo: `null` es «este
   * producto no tiene ese dato» y `undefined` es «esta consulta no trae esa
   * columna» (el detalle por lote no devuelve costos). Los dos terminan en
   * celda vacía, pero tratar solo el `null` mandaba `Number(undefined)` —o
   * sea `NaN`— al formateador y reventaba la pantalla entera.
   */
  const dinero = (valor: string | null | undefined) =>
    valor === null || valor === undefined ? "" : formatMoney(Number(valor), currency, locale);

  /**
   * F10-BULK-16 — la cantidad con su unidad: «2.5» no dice si son kilos o
   * piezas. La regla (redondo en piezas, tres decimales en lo que se pesa) y
   * el plural son de `formatQuantityWithUnit`, la misma que usa la pestaña de
   * stock del producto, en el idioma que la persona lee. El detalle por lote
   * no trae mínimo: su `undefined` queda como celda vacía, igual que el
   * dinero.
   */
  const uiLocale = resolveUiLocale(i18n);
  const cantidad = (valor: string | undefined, baseUnit: string) =>
    valor === undefined ? "" : formatQuantityWithUnit(valor, baseUnit, uiLocale);

  const filas = (data?.rows ?? []).map((fila) => ({
    ...fila,
    // Un desactivado sale solo si su mercancía volvió. Sin decirlo, parecería
    // que nadie lo retiró. `=== false`: un API de antes no manda el dato.
    name:
      fila.isActive === false ? (
        <>
          {fila.name}
          <Badge variant="default" className="ml-2">
            {t("reports.stock.deactivated")}
          </Badge>
        </>
      ) : (
        fila.name
      ),
    quantity: cantidad(fila.quantity, fila.baseUnit),
    stockMin: cantidad(fila.stockMin, fila.baseUnit),
    // Lo que no tiene lote llega con el código vacío, y una celda de lote
    // vacía junto a una cantidad se lee como un dato perdido (Carlos,
    // 2026-10-31).
    ...(fila.unlotted === true && { lotCode: t("reports.stock.noLot") }),
    avgCost: dinero(fila.avgCost),
    catalogCost: dinero(fila.catalogCost),
    catalogPrice: dinero(fila.catalogPrice),
    valueAtPrice: dinero(fila.valueAtPrice),
    expiresAt:
      fila.expiresAt === null || fila.expiresAt === undefined
        ? ""
        : new Intl.DateTimeFormat(i18n.language, { dateStyle: "short" }).format(
            new Date(`${fila.expiresAt}T00:00:00`),
          ),
  }));

  // Sin orden por columna (Carlos, 2026-09-01): el API ordena siempre por
  // nombre y una flecha que no cambia nada es peor que ninguna.
  function cambiarConsulta(query: ReportQuery) {
    setPage(query.page);
  }

  /** Cualquier cambio de filtro vuelve a la página 1: ver `ReportTable`. */
  function alFiltrar(accion: () => void) {
    accion();
    setPage(1);
  }

  return (
    <section className="flex flex-col gap-4" data-testid="stock-report">
      <ReportHeading title={t("reports.hub.stock.title")} />

      <div className="flex flex-wrap items-end gap-3">
        <label htmlFor="stock-search" className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t("reports.stock.search")}</span>
          <input
            id="stock-search"
            type="search"
            className="h-9 w-64 max-w-full rounded-md border border-input bg-background px-2 text-sm"
            value={busqueda}
            placeholder={t("reports.stock.searchPlaceholder")}
            onChange={(e) => alFiltrar(() => setBusqueda(e.target.value))}
          />
        </label>

        {negocioAjeno === null && (
          <label htmlFor="stock-warehouse" className="flex min-w-48 flex-col gap-1 text-sm">
            <span className="text-muted-foreground">{t("reports.stock.warehouse")}</span>
            <WarehouseSelect
              id="stock-warehouse"
              value={warehouseId}
              // F10-MANFIX-02: "" es «Todas las sucursales» (allowAll) — se
              // traduce a `null` para que `filtros` NO mande `warehouseId`.
              onChange={(valor) => alFiltrar(() => setWarehouseId(valor === "" ? null : valor))}
              scoped
              allowAll
            />
          </label>
        )}

        <label className="flex items-center gap-2 pb-2 text-sm">
          <input
            type="checkbox"
            name="belowMin"
            checked={belowMin}
            onChange={(e) => alFiltrar(() => setBelowMin(e.target.checked))}
          />
          {t("reports.stock.onlyBelowMin")}
        </label>

        <label className="flex items-center gap-2 pb-2 text-sm">
          <input
            type="checkbox"
            name="outOfStock"
            checked={outOfStock}
            onChange={(e) => alFiltrar(() => setOutOfStock(e.target.checked))}
          />
          {t("reports.stock.onlyOutOfStock")}
        </label>

        <label className="flex items-center gap-2 pb-2 text-sm">
          <input
            type="checkbox"
            name="byLot"
            checked={detalle}
            onChange={(e) => alFiltrar(() => setDetalle(e.target.checked))}
          />
          {t("reports.stock.byLot")}
        </label>
      </div>

      <ReportTable
        columns={columnas}
        rows={filas}
        total={data?.total ?? 0}
        page={page}
        pageSize={data?.pageSize ?? 20}
        isPending={isPending}
        error={error === null ? null : (error?.message ?? null)}
        onQueryChange={cambiarConsulta}
        onExport={() =>
          void (negocioAjeno === null
            ? downloadStockReport(filtros)
            : downloadStockReport(filtros, "xlsx", reportsPath))
        }
      />
    </section>
  );
}
