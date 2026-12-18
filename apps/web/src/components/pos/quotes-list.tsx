import { type Currency, formatMoney } from "@sellpoint/shared";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { DateRangeFilter, type RangoDeFechas } from "@/components/common/date-range-filter";
import { PrintTicketButton } from "@/components/pos/print-ticket-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paginator } from "@/components/ui/paginator";
import { ROW_ACTIONS_CELL, RowAction, RowActionsTh } from "@/components/ui/row-action";
import { ScrollableTable } from "@/components/ui/scrollable-table";
import { TABLE_HEAD_ROW, TABLE_ROW_HOVER } from "@/components/ui/table";
import { TableSkeleton } from "@/components/ui/table-skeleton";
import { formatBusinessDate } from "@/lib/inventory/format-date";
import { moduleNameKey } from "@/lib/modules/nav";
import type { QuoteOrigin, QuoteRow } from "@/lib/pos/api";
import { useCancelQuote, useQuotes } from "@/lib/pos/hooks";
import { useFolioPrefix } from "@/lib/tenant/folio-prefix";
import { useAuthStore } from "@/stores/auth.store";

/**
 * F4-QUOTE-03 — el listado de cotizaciones.
 *
 * La búsqueda por folio es **parcial y server-side**: el cliente llama y dicta
 * "cero cero uno", no el prefijo completo. Filtrar en el cliente solo acotaría
 * la página que ya llegó, que es justo la que no contiene lo que se busca.
 *
 * F9-RESTO-29 — el filtro «Origen» abre en «Del mostrador» (decisión de
 * Carlos, 2026-11-27): un módulo que emite decenas de cotizaciones al día
 * llenaría la lista. La caja no sabe qué módulo es cuál; solo pregunta si la
 * cotización vino de uno. Con un folio escrito el API busca en todas, y aquí
 * no se esconde nada de lo que devuelva.
 */
export function QuotesList() {
  const { t, i18n } = useTranslation();
  const prefijoFolio = useFolioPrefix("quote");
  const locale = useAuthStore((s) => s.user?.locale ?? "es");
  const currency = (useAuthStore((s) => s.user?.tenant.currency) ?? "MXN") as Currency;

  const [folio, setFolio] = useState("");
  const [estado, setEstado] = useState<"todas" | "open" | "loaded" | "canceled">("todas");
  const [origen, setOrigen] = useState<QuoteOrigin>("direct");
  /**
   * Sin rango al abrir, a diferencia del Kardex: acá se entra a buscar «la
   * cotización de la semana pasada», y un rango
   * por defecto escondería justo lo que se busca.
   */
  const [rango, setRango] = useState<RangoDeFechas>({ from: "", to: "" });

  const [pagina, setPagina] = useState(1);

  // Cualquier filtro vuelve a la página 1: quedarse en la 3 de un filtro que
  // ahora tiene una sola página muestra una tabla vacía que parece un bug.
  // biome-ignore lint/correctness/useExhaustiveDependencies: las deps SON los filtros
  useEffect(() => {
    setPagina(1);
  }, [folio, estado, origen, rango.from, rango.to]);

  const { data, isPending, error } = useQuotes({
    ...(folio.trim() !== "" && { folio: folio.trim() }),
    ...(estado !== "todas" && { status: estado }),
    // Siempre viaja, también «Todas»: así la consulta dice lo que se pidió.
    origin: origen,
    // Solo viajan si tienen valor: mandar `from: ""` haría que el API
    // rechace la consulta por formato.
    ...(rango.from !== "" && { from: rango.from }),
    ...(rango.to !== "" && { to: rango.to }),
    page: pagina,
  });

  return (
    <section className="flex flex-col gap-4" data-testid="quotes-list">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h1 className="font-semibold text-xl">{t("pos.quote.listTitle")}</h1>
        <Button asChild>
          <Link to="/pos/quotes/new">{t("pos.quote.new")}</Link>
        </Button>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          {t("pos.quote.folio")}
          <input
            id="quotes-folio"
            name="folio"
            className="h-9 rounded-md border bg-background px-2"
            value={folio}
            placeholder={`${prefijoFolio}-000001`}
            onChange={(e) => setFolio(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("pos.history.status")}
          <select
            id="quotes-status"
            name="status"
            className="h-9 rounded-md border bg-background px-2"
            value={estado}
            onChange={(e) => setEstado(e.target.value as typeof estado)}
          >
            <option value="todas">{t("pos.history.all")}</option>
            <option value="open">{t("pos.quote.status.open")}</option>
            <option value="loaded">{t("pos.quote.status.loaded")}</option>
            <option value="canceled">{t("pos.quote.status.canceled")}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("pos.quote.origin.label")}
          <select
            id="quotes-origin"
            name="origin"
            className="h-9 rounded-md border bg-background px-2"
            value={origen}
            onChange={(e) => setOrigen(e.target.value as QuoteOrigin)}
          >
            <option value="direct">{t("pos.quote.origin.direct")}</option>
            <option value="module">{t("pos.quote.origin.module")}</option>
            <option value="all">{t("pos.quote.origin.all")}</option>
          </select>
        </label>

        <DateRangeFilter id="quotes" from={rango.from} to={rango.to} onChange={setRango} />
      </div>

      {isPending && <TableSkeleton columns={6} />}
      {error !== null && error !== undefined && (
        <p role="alert" className="text-destructive text-sm">
          {error.message}
        </p>
      )}

      {data !== undefined &&
        (data.rows.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("pos.quote.empty")}</p>
        ) : (
          <ScrollableTable>
            <table className="w-full text-sm">
              <thead>
                <tr className={`border-b ${TABLE_HEAD_ROW}`}>
                  <th className="p-2">{t("pos.quote.folio")}</th>
                  <th className="p-2">{t("pos.history.date")}</th>
                  <th className="p-2">{t("pos.quote.author")}</th>
                  <th className="p-2 text-right">{t("pos.quote.reference")}</th>
                  <th className="p-2">{t("pos.history.status")}</th>
                  <RowActionsTh className="p-2" />
                </tr>
              </thead>
              <tbody>
                {data.rows.map((q) => (
                  <QuoteRowView
                    key={q.id}
                    cotizacion={q}
                    locale={locale}
                    currency={currency}
                    uiLocale={i18n.language}
                  />
                ))}
              </tbody>
            </table>
          </ScrollableTable>
        ))}
      <Paginator
        page={pagina}
        pageSize={data?.pageSize ?? 20}
        total={data?.total ?? 0}
        onPageChange={setPagina}
      />
    </section>
  );
}

function QuoteRowView({
  cotizacion,
  locale,
  currency,
  uiLocale,
}: {
  cotizacion: QuoteRow;
  locale: "es" | "en";
  currency: Currency;
  uiLocale: string;
}) {
  const { t } = useTranslation();
  const timeZone = useAuthStore((s) => s.user?.tenant.timezone);
  const cancelar = useCancelQuote();
  const [cancelando, setCancelando] = useState(false);
  const nombreDelModulo =
    cotizacion.sourceModule === null ? null : moduleNameKey(cotizacion.sourceModule);
  const [error, setError] = useState<string | null>(null);

  return (
    <>
      <tr
        className={`border-b ${TABLE_ROW_HOVER} ${cotizacion.status !== "open" ? "text-muted-foreground" : ""}`}
      >
        <td className="p-2 font-medium tabular-nums">
          {cotizacion.folio}
          {cotizacion.sourceModule !== null && (
            // Emitida por un módulo: se dice de dónde vino, con el nombre que
            // le da el menú (el catálogo genérico de módulos: la caja no sabe
            // cuál es cuál). Una clave que el web no conoce se muestra tal cual.
            <Badge variant="default" className="ml-2 font-normal">
              {nombreDelModulo === null ? cotizacion.sourceModule : t(nombreDelModulo)}
            </Badge>
          )}
        </td>
        <td className="p-2 tabular-nums">
          {formatBusinessDate(cotizacion.createdAt, uiLocale, timeZone, true)}
        </td>
        <td className="p-2">{cotizacion.author.name}</td>
        <td className="p-2 text-right tabular-nums">
          {/* De REFERENCIA, no lo que se va a cobrar: al cargarla en el POS los
              precios se releen del catálogo vigente. */}
          {formatMoney(Number(cotizacion.total), currency, locale)}
        </td>
        <td className="p-2">
          {/* El semáforo de estados de todos los listados (Carlos, 2026-08-25):
              ámbar lo pendiente, verde lo asentado, rojo lo cancelado. */}
          <Badge
            variant={
              cotizacion.status === "open"
                ? "warning"
                : cotizacion.status === "loaded"
                  ? "success"
                  : "destructive"
            }
          >
            {t(`pos.quote.status.${cotizacion.status}`)}
          </Badge>
        </td>
        <td className={`p-2 ${ROW_ACTIONS_CELL}`}>
          {/* items-center: Reimprimir y Cancelar conviven en la celda y sin el
              flex quedaban a alturas distintas (captura de Carlos). */}
          <div className="flex items-center justify-end gap-1">
            {/* El cliente perdió el papel: se reimprime en cualquier estado. */}
            <PrintTicketButton
              kind="quote"
              id={cotizacion.id}
              folio={cotizacion.folio}
              label={t("pos.ticket.reprint")}
            />
            {/* Solo una `open` se cancela. Una `loaded` ya se convirtió en venta,
                y lo que hay que deshacer es esa venta, no el papel que la
                originó. */}
            {cotizacion.status === "open" ? (
              <RowAction
                intent="delete"
                onClick={() => {
                  setError(null);
                  setCancelando(true);
                }}
              >
                {t("pos.quote.cancel")}
              </RowAction>
            ) : (
              // Hueco del MISMO ancho que «Cancelar»: sin él, Reimprimir
              // zigzagueaba verticalmente entre filas con y sin la acción
              // (captura de Carlos, 2026-08-25).
              <span aria-hidden="true" className="invisible">
                <RowAction intent="delete" disabled tabIndex={-1}>
                  {t("pos.quote.cancel")}
                </RowAction>
              </span>
            )}
          </div>
        </td>
      </tr>

      {/* F10-MANFIX-12 — cancelar pregunta, como la venta: actuaba de un clic
          y no tiene vuelta atrás (el papel que el cliente se llevó deja de
          cobrarse). Sin motivo, a diferencia de la venta: la cotización no
          movió dinero ni inventario, no hay nada que auditar. */}
      {cancelando && (
        <tr>
          <td colSpan={6} className="p-2">
            <ConfirmDialog
              data-testid={`cancel-${cotizacion.folio}`}
              title={t("pos.quote.cancelTitle", { folio: cotizacion.folio })}
              body={t("pos.quote.cancelBody", { folio: cotizacion.folio })}
              confirmLabel={t("pos.quote.cancelConfirm")}
              cancelLabel={t("common.form.cancel")}
              busy={cancelar.isPending}
              {...(error !== null && { error })}
              onCancel={() => setCancelando(false)}
              onConfirm={() => {
                setError(null);
                cancelar.mutate(
                  { id: cotizacion.id },
                  {
                    onSuccess: () => setCancelando(false),
                    onError: (e) => setError(e.message || t("pos.quote.cancelFailed")),
                  },
                );
              }}
            />
          </td>
        </tr>
      )}
    </>
  );
}
