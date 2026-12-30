import { formatMoney } from "@sellpoint/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { type ReportQuery, ReportTable } from "@/components/reports/report-table";
import {
  SalesFilterBar,
  type SalesFiltersInitial,
  useSalesFilters,
} from "@/components/reports/sales-filters";
import { useAdminTenantScope, useScopedCurrency, useScopedTimezone } from "@/lib/admin/scope";
import { formatBusinessDate } from "@/lib/inventory/format-date";
import { useSaleChannels } from "@/lib/pos/hooks";
import { paymentMethodKey } from "@/lib/pos/payment-label";
import { downloadSalesReport, type SalesReportRow } from "@/lib/reports/api";
import { useSalesReport } from "@/lib/reports/hooks";
import { useFolioPrefix } from "@/lib/tenant/folio-prefix";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useAuthStore } from "@/stores/auth.store";

/**
 * F5-SALES-03 — las ventas del período, para analizar.
 *
 * NO reemplaza al historial del POS y no lo duplica: son dos audiencias. El
 * historial es el mostrador —`pos:view`, sin alcance, para encontrar el ticket
 * que el cliente trae en la mano— y esta pantalla es el análisis
 * (`reports:read`, con alcance). Lo que comparten vive en el servidor, en el
 * builder del `where`.
 */
export function SalesReport({ initialFilters }: { initialFilters?: SalesFiltersInitial } = {}) {
  const { t, i18n } = useTranslation();
  const locale = useAuthStore((s) => s.user?.locale ?? "es");
  const timeZone = useScopedTimezone();
  const currency = useScopedCurrency();
  // F9-ADMIN-11: desde el expediente del backoffice, el archivo y la consulta
  // van al negocio mirado; el filtro de almacén no aplica (sería el del admin).
  const { reportsPath, tenantId: negocioAjeno } = useAdminTenantScope();

  // Los filtros —y el rango con que abre: desde hoy— son los mismos de
  // Ventas por producto y por servicio. F10-KPI-12: «Solo con descuento» es
  // solo de esta pantalla, y un enlace puede traer los filtros puestos.
  const { filtros, page, setPage, barra } = useSalesFilters({
    showDiscounted: true,
    showChannel: true,
    ...(initialFilters !== undefined && { initial: initialFilters }),
  });
  // F10-CHANNEL-10: los canales del negocio deciden si hay columna, filtro y
  // pie por canal. Desde el backoffice el catálogo sería el del admin, así que
  // no se pide: ahí la columna y el pie salen si las ventas traen canal, y el
  // filtro no se ofrece (como el de sucursal).
  const { data: canales } = useSaleChannels(negocioAjeno === null);
  const [sortBy, setSortBy] = useState<string | undefined>(undefined);
  const [sortDir, setSortDir] = useState<"asc" | "desc" | undefined>(undefined);

  // Carlos (2026-12-20): «Folio o código», como el Historial del punto de
  // venta: el folio o el código de barras del ticket, completo o un pedazo. Se
  // suma a los demás filtros, también a las fechas. Vacío no se manda.
  const prefijoFolio = useFolioPrefix("sale");
  const [busqueda, setBusqueda] = useState("");
  const buscado = useDebouncedValue(busqueda.trim());
  // Lo mismo para la tabla y para el Excel: exportar baja lo que se ve.
  const consulta = { ...filtros, ...(buscado !== "" && { folio: buscado }) };

  const { data, isPending, error } = useSalesReport({ ...consulta, page, pageSize: 20 });
  const conCanales =
    (canales?.length ?? 0) > 0 ||
    (data?.channelTotals ?? []).some((fila) => fila.channel !== null) ||
    (data?.rows ?? []).some((venta) => (venta.channel ?? null) !== null);

  const columnas = [
    { key: "folio", header: t("reports.sales.folio") },
    { key: "barcode", header: t("reports.sales.barcode") },
    { key: "createdAt", header: t("reports.sales.date") },
    { key: "sellerName", header: t("reports.sales.seller") },
    { key: "warehouseName", header: t("reports.sales.warehouse") },
    { key: "statusLabel", header: t("reports.sales.status") },
    { key: "methodLabel", header: t("reports.sales.method") },
    // F10-CHANNEL-10: el canal junto al pago, solo si el negocio usa canales.
    ...(conCanales ? [{ key: "channelLabel", header: t("reports.sales.channel") }] : []),
    // F10-KPI-12: el descuento al lado del total, que ya lo trae restado; el
    // motivo al final, porque es el texto más largo.
    { key: "discount", header: t("reports.sales.discount"), numeric: true },
    { key: "total", header: t("reports.sales.total"), numeric: true },
    { key: "reason", header: t("reports.sales.reason") },
  ];

  const filas = (data?.rows ?? []).map((venta) => ({
    folio: venta.folio,
    // Vacío y no un guion: la celda vacía ya significa «no hay dato», y esta
    // tabla se copia y pega a una hoja de cálculo.
    barcode: venta.barcode ?? "",
    createdAt: formatBusinessDate(venta.createdAt, i18n.language, timeZone, true),
    sellerName: venta.seller.name,
    warehouseName: venta.warehouse.name,
    statusLabel:
      venta.status === "canceled" ? t("pos.history.canceled") : t("pos.history.completed"),
    // F10-SPLITPAY: «Varios métodos» si se pagó con más de uno.
    methodLabel: t(paymentMethodKey(venta)),
    channelLabel: etiquetaDeCanal(venta),
    // Sin descuento, la celda vacía (como el código de barras): así resaltan
    // las que sí llevan. Un API anterior no lo manda y queda igual.
    discount:
      venta.discount !== undefined && Number(venta.discount) > 0
        ? formatMoney(Number(venta.discount), currency, locale)
        : "",
    total: formatMoney(Number(venta.total), currency, locale),
    reason: <Motivo texto={motivo(venta)} />,
  }));

  return (
    <section className="flex flex-col gap-4" data-testid="sales-report">
      <h1 className="font-semibold text-xl">{t("reports.hub.sales.title")}</h1>

      <SalesFilterBar
        id="sales-report"
        showWarehouse={negocioAjeno === null}
        {...barra}
        channels={canales ?? []}
        leading={
          <label htmlFor="sales-report-folio" className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">{t("reports.sales.searchFolio")}</span>
            <input
              id="sales-report-folio"
              type="search"
              // El API acepta hasta 32 caracteres: más no le llega.
              maxLength={32}
              className="h-9 w-64 max-w-full rounded-md border border-input bg-background px-2 text-sm"
              value={busqueda}
              placeholder={`${prefijoFolio}-000001 · 202608240045`}
              onChange={(e) => {
                setBusqueda(e.target.value);
                setPage(1);
              }}
            />
          </label>
        }
      />

      <ReportTable
        columns={columnas}
        rows={filas}
        total={data?.total ?? 0}
        page={page}
        pageSize={data?.pageSize ?? 20}
        isPending={isPending}
        {...(sortBy !== undefined && { sortBy })}
        {...(sortDir !== undefined && { sortDir })}
        error={error === null ? null : (error?.message ?? null)}
        onQueryChange={(query: ReportQuery) => {
          setPage(query.page);
          setSortBy(query.sortBy);
          setSortDir(query.sortDir);
        }}
        onExport={() =>
          void (negocioAjeno === null
            ? downloadSalesReport(consulta)
            : downloadSalesReport(consulta, "xlsx", reportsPath))
        }
      />

      {/* Los totales son del PERÍODO entero, no de la página: un pie que solo
          sumara lo visible sería un número que nadie puede usar. */}
      {(data?.totals.length ?? 0) > 0 && (
        <dl
          className="flex flex-wrap gap-4 rounded-lg border bg-card p-3 text-sm"
          data-testid="sales-report-totals"
        >
          {data?.totals.map((fila) => (
            <div key={fila.paymentMethod} className="flex items-baseline gap-2">
              <dt className="text-muted-foreground">{t(`pos.payment.${fila.paymentMethod}`)}</dt>
              <dd className="font-medium tabular-nums">
                {formatMoney(Number(fila.total), currency, locale)}
              </dd>
            </div>
          ))}
          {/* F10-KPI-12: lo que se fue en descuentos en el periodo, de lo
              cobrado. Aparte de las formas de pago: no es dinero que entró. */}
          {data?.discountTotal !== undefined && (
            <div className="flex items-baseline gap-2 border-l pl-4">
              <dt className="text-muted-foreground">{t("reports.sales.discountTotal")}</dt>
              <dd className="font-medium tabular-nums">
                {formatMoney(Number(data.discountTotal), currency, locale)}
              </dd>
            </div>
          )}
        </dl>
      )}

      {/* F10-CHANNEL-10: lo cobrado por canal, junto al pie por forma de pago:
          las dos listas suman lo mismo. Solo si el negocio usa canales. */}
      {conCanales && (data?.channelTotals?.length ?? 0) > 0 && (
        <div
          className="flex flex-wrap items-baseline gap-4 rounded-lg border bg-card p-3 text-sm"
          data-testid="sales-report-channel-totals"
        >
          <span className="font-medium">{t("reports.sales.channelTotals")}</span>
          <dl className="flex flex-wrap gap-4" aria-label={t("reports.sales.channelTotals")}>
            {data?.channelTotals?.map((fila) => (
              <div key={fila.channel?.id ?? "none"} className="flex items-baseline gap-2">
                <dt className="text-muted-foreground">
                  {fila.channel?.name ?? t("reports.sales.channelNone")}
                </dt>
                <dd className="font-medium tabular-nums">
                  {formatMoney(Number(fila.total), currency, locale)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </section>
  );
}

/**
 * «Uber Eats · 4F2A», «Mostrador» o «—» si la venta no tiene canal: el mismo
 * guion del historial de ventas (Carlos, 2026-11-28). A diferencia del código
 * de barras, aquí la celda vacía se leía como un dato que faltó cargar.
 */
function etiquetaDeCanal(venta: SalesReportRow): React.ReactNode {
  const canal = venta.channel ?? null;
  if (canal === null) {
    return <span className="text-muted-foreground">—</span>;
  }
  return venta.channelRef ? `${canal.name} · ${venta.channelRef}` : canal.name;
}

/**
 * F10-KPI-12 — el motivo que cuenta en cada venta: el de la cancelación en una
 * cancelada (por qué no entró ese dinero) y el del descuento en una cobrada.
 */
function motivo(venta: SalesReportRow): string {
  return (venta.status === "canceled" ? venta.cancelReason : venta.discountReason) ?? "";
}

/**
 * Un motivo largo ocupa hasta dos renglones y se lee completo al pasar el
 * cursor. La columna se angosta cuando falta lugar: con ancho fijo, en un
 * monitor de 1280 empujaba el propio motivo fuera de la vista.
 */
function Motivo({ texto }: { texto: string }) {
  if (texto === "") {
    return "";
  }
  return (
    <span className="wrap-anywhere line-clamp-2 min-w-20 max-w-56" title={texto}>
      {texto}
    </span>
  );
}
