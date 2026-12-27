import { type Currency, formatMoney, SALE_CHANNEL_NONE } from "@sellpoint/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { DateRangeFilter, type RangoDeFechas } from "@/components/common/date-range-filter";
import { PrintTicketButton } from "@/components/pos/print-ticket-button";
import { Badge } from "@/components/ui/badge";
import { Paginator } from "@/components/ui/paginator";
import { ROW_ACTIONS_CELL, RowAction, RowActionsTh } from "@/components/ui/row-action";
import { ScrollableTable } from "@/components/ui/scrollable-table";
import { TABLE_HEAD_ROW, TABLE_ROW_HOVER } from "@/components/ui/table";
import { TableSkeleton } from "@/components/ui/table-skeleton";
import { usePermissions } from "@/lib/auth/permissions";
import { formatBusinessDate } from "@/lib/inventory/format-date";
import type { SaleRow } from "@/lib/pos/api";
import { useCancelSale, useSaleChannels, useSales } from "@/lib/pos/hooks";
import { paymentMethodKey } from "@/lib/pos/payment-label";
import { useFolioPrefix } from "@/lib/tenant/folio-prefix";
import { useAuthStore } from "@/stores/auth.store";

/**
 * F4-UI-03 — el historial de ventas.
 *
 * ── Las anuladas se VEN, marcadas ───────────────────────────────────────
 *
 * Esconderlas por defecto sería tentador —«ruido»— y sería exactamente lo
 * contrario de lo que necesita quien busca una venta que no cuadra:
 * encontrarla justo cuando está anulada. El filtro por estado existe para
 * quien quiera acotar, no para tapar.
 *
 * ── Por qué esta pantalla no es opcional ────────────────────────────────
 *
 * El API sabía anular desde F4-SALE-03 y ninguna persona podía llegar a eso:
 * una venta cobrada mal solo se arreglaba con `curl`. Un permiso que existe y
 * no tiene puerta es un permiso que nadie puede ejercer.
 */
export function SalesHistory() {
  const { t, i18n } = useTranslation();
  const prefijoFolio = useFolioPrefix("sale");
  const locale = useAuthStore((s) => s.user?.locale ?? "es");
  const currency = (useAuthStore((s) => s.user?.tenant.currency) ?? "MXN") as Currency;
  const { has } = usePermissions();

  const [estado, setEstado] = useState<"todas" | "completed" | "canceled">("todas");
  // El buscador del código de barras del ticket (2026-08-24): se escanea el
  // papel con la cámara o una pistola USB sobre este campo y aparece la venta
  // para reimprimir o anular. Parcial: también sirve dictado por teléfono.
  const [folio, setFolio] = useState("");
  const [pagina, setPagina] = useState(1);
  /**
   * Sin rango al abrir, a diferencia del Kardex: acá se entra a buscar «la
   * venta que no cuadra» o «la cotización de la semana pasada», y un rango
   * por defecto escondería justo lo que se busca.
   */
  const [rango, setRango] = useState<RangoDeFechas>({ from: "", to: "" });
  // F10-CHANNEL-10: "" = todos los canales; `none` = sin canal; si no, un id.
  // Sin canales en el negocio, ni el filtro ni la columna aparecen.
  const [canal, setCanal] = useState("");
  const { data: canales } = useSaleChannels();
  const conCanales = (canales?.length ?? 0) > 0;

  const { data, isPending, error } = useSales({
    ...(estado !== "todas" && { status: estado }),
    ...(folio.trim() !== "" && { folio: folio.trim() }),
    // Solo viajan si tienen valor: mandar `from: ""` haría que el API
    // rechace la consulta por formato.
    ...(rango.from !== "" && { from: rango.from }),
    ...(rango.to !== "" && { to: rango.to }),
    ...(conCanales && canal !== "" && { channelId: canal }),
    page: pagina,
    pageSize: 20,
  });

  const puedeAnular = has("pos:cancel");

  const total = data?.total ?? 0;

  return (
    <section className="flex flex-col gap-4" data-testid="sales-history">
      <h1 className="font-semibold text-xl">{t("pos.history.title")}</h1>

      {/* `items-end` y etiqueta ENCIMA: el filtro de fechas trae su etiqueta
          arriba, así que un «Estado» con la etiqueta al costado dejaba los
          controles a distinto nivel (Carlos, 2026-08-24). Un solo molde. */}
      <div className="flex flex-wrap items-end gap-3">
        <label htmlFor="sales-folio" className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t("pos.history.folio")}</span>
          <input
            id="sales-folio"
            type="search"
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
            value={folio}
            placeholder={`${prefijoFolio}-000001 · 202608240045`}
            onChange={(e) => {
              setFolio(e.target.value);
              setPagina(1);
            }}
          />
        </label>

        <label htmlFor="sales-status" className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t("pos.history.status")}</span>
          <select
            id="sales-status"
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
            value={estado}
            onChange={(e) => {
              setEstado(e.target.value as typeof estado);
              // Volver a la página 1: quedarse en la 3 de un filtro que ahora
              // tiene una sola página muestra una tabla vacía que parece un bug.
              setPagina(1);
            }}
          >
            <option value="todas">{t("pos.history.all")}</option>
            <option value="completed">{t("pos.history.completed")}</option>
            <option value="canceled">{t("pos.history.canceled")}</option>
          </select>
        </label>

        {conCanales && (
          <label htmlFor="sales-channel" className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">{t("pos.history.channel")}</span>
            <select
              id="sales-channel"
              className="h-9 rounded-md border border-input bg-background px-2 text-sm"
              value={canal}
              onChange={(e) => {
                setCanal(e.target.value);
                setPagina(1);
              }}
            >
              <option value="">{t("pos.history.channelAll")}</option>
              {(canales ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
              <option value={SALE_CHANNEL_NONE}>{t("pos.history.channelNone")}</option>
            </select>
          </label>
        )}

        <DateRangeFilter
          id="sales"
          from={rango.from}
          to={rango.to}
          onChange={(nuevo) => {
            setRango(nuevo);
            // Volver a la página 1: quedarse en la 3 de un filtro que ahora
            // tiene una sola página muestra una tabla vacía que parece un bug.
            setPagina(1);
          }}
        />
      </div>

      {/* El cargando y el error van ACÁ y no en un `return` temprano: cambiar
          un filtro estrena una consulta sin caché, así que el early return
          reemplazaba la pantalla ENTERA —incluida la barra de filtros que el
          usuario estaba tocando— por «Cargando…». Lo destapó el test del
          rango de fechas, que no encontraba el campo «Hasta» tras cambiar el
          «Desde». */}
      {isPending ? (
        <TableSkeleton columns={conCanales ? 10 : 9} />
      ) : error !== null ? (
        <p role="alert" className="text-destructive text-sm">
          {error.message}
        </p>
      ) : data?.rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("pos.history.empty")}</p>
      ) : (
        // Diez columnas con los canales: en un monitor de 1280 se salía
        // «Cancelar». Menos aire entre columnas y los encabezados sin el
        // espaciado que les ponen algunos temas.
        <ScrollableTable>
          <table className="w-full text-sm max-2xl:[--skin-table-head-tracking:0] max-2xl:[&_:is(td,th)]:px-1">
            <thead>
              <tr className={`border-b ${TABLE_HEAD_ROW}`}>
                <th className="p-2">{t("pos.history.folioColumn")}</th>
                <th className="p-2">{t("pos.history.barcode")}</th>
                <th className="p-2">{t("pos.history.date")}</th>
                <th className="p-2">{t("pos.history.seller")}</th>
                <th className="p-2">{t("pos.history.method")}</th>
                {conCanales && <th className="p-2">{t("pos.history.channel")}</th>}
                <th className="p-2 text-right">{t("pos.history.discount")}</th>
                <th className="p-2 text-right">{t("pos.history.total")}</th>
                <th className="p-2">{t("pos.history.state")}</th>
                <RowActionsTh className="p-2" />
              </tr>
            </thead>
            <tbody>
              {(data?.rows ?? []).map((venta) => (
                <SaleRowView
                  key={venta.id}
                  venta={venta}
                  locale={locale}
                  currency={currency}
                  uiLocale={i18n.language}
                  puedeAnular={puedeAnular}
                  conCanales={conCanales}
                />
              ))}
            </tbody>
          </table>
        </ScrollableTable>
      )}

      <Paginator
        page={pagina}
        pageSize={data?.pageSize ?? 20}
        total={total}
        onPageChange={setPagina}
      />
    </section>
  );
}

function SaleRowView({
  venta,
  locale,
  currency,
  uiLocale,
  puedeAnular,
  conCanales,
}: {
  venta: SaleRow;
  locale: "es" | "en";
  currency: Currency;
  uiLocale: string;
  puedeAnular: boolean;
  conCanales: boolean;
}) {
  const { t } = useTranslation();
  const timeZone = useAuthStore((s) => s.user?.tenant.timezone);
  const [anulando, setAnulando] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const anular = useCancelSale();

  const anulada = venta.status === "canceled";

  return (
    <>
      <tr className={`border-b ${TABLE_ROW_HOVER} ${anulada ? "text-muted-foreground" : ""}`}>
        <td className="p-2 font-medium tabular-nums">{venta.folio}</td>
        {/* Las ventas anteriores al cambio (2026-08-24) no se backfillearon:
            el guion dice «esta venta no tiene código» en vez de dejar un hueco
            que se lee como dato perdido. */}
        <td className="p-2 tabular-nums">
          {venta.barcode ?? <span className="text-muted-foreground">—</span>}
        </td>
        <td className="p-2 tabular-nums">
          {/* `createdAt` es un INSTANTE, no una fecha de calendario: se muestra
              en la zona del NEGOCIO, no en la del navegador, para que el día
              coincida con el filtro Desde/Hasta del API (Carlos, 2026-09-02;
              ver `format-date.ts`). */}
          {formatBusinessDate(venta.createdAt, uiLocale, timeZone, true)}
        </td>
        <td className="p-2">{venta.seller.name}</td>
        <td className="p-2">
          {t(paymentMethodKey(venta))}
          {/* F10-SPLITPAY: con varios métodos, cuánto entró por cada uno, en chico. */}
          {(venta.payments?.length ?? 0) > 1 && (
            <span
              className="block font-normal text-muted-foreground text-xs"
              data-testid="sale-payments"
            >
              {venta.payments
                ?.map(
                  (p) =>
                    `${t(`pos.payment.${p.method}`)} ${formatMoney(Number(p.amount), currency, locale)}`,
                )
                .join(" · ")}
            </span>
          )}
        </td>
        {/* F10-CHANNEL-10: el canal y, si lo hubo, el número de pedido. */}
        {conCanales && (
          <td className="p-2">
            {venta.channel ? (
              [venta.channel.name, venta.channelRef].filter(Boolean).join(" · ")
            ) : (
              <span className="text-muted-foreground">—</span>
            )}
          </td>
        )}
        {/* F4-DISC: lo descontado, con signo; sin descuento, el guion. */}
        <td className="p-2 text-right tabular-nums">
          {Number(venta.discount) > 0 ? (
            `−${formatMoney(Number(venta.discount), currency, locale)}`
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </td>
        <td className="p-2 text-right tabular-nums">
          {formatMoney(Number(venta.total), currency, locale)}
          {/* F10-TIPS-REG: la propina va aparte del total, en chico. */}
          {/* `!= null`: un API anterior no manda el campo (undefined) durante un deploy. */}
          {venta.tipAmount != null && (
            <span
              className="block font-normal text-muted-foreground text-xs"
              data-testid="sale-tip"
            >
              {t("pos.history.tip", {
                amount: formatMoney(Number(venta.tipAmount), currency, locale),
              })}
            </span>
          )}
        </td>
        <td className="p-2">
          {/* El estado SIEMPRE como badge de token — el mismo semáforo de
              todos los listados (Carlos, 2026-08-25): verde lo asentado,
              rojo lo cancelado. */}
          <Badge variant={anulada ? "destructive" : "success"}>
            {t(anulada ? "pos.history.canceled" : "pos.history.completed")}
          </Badge>
        </td>
        <td className={`p-2 ${ROW_ACTIONS_CELL}`}>
          <div className="flex items-center justify-end gap-1">
            {/* Reimprimir es LEER: se ofrece aunque la venta esté cancelada,
                porque quien reclama trae en la mano el ticket de la que se
                canceló. */}
            <PrintTicketButton
              kind="sale"
              id={venta.id}
              folio={venta.folio}
              label={t("pos.ticket.reprint")}
            />
            {/* Cancelar una venta ya cancelada no existe: el API contesta 409
                y el botón mentiría. Y sin `pos:cancel` no se pinta — deshacer
                una operación asentada es decisión de gestión, no de
                mostrador. */}
            {!anulada && puedeAnular ? (
              <RowAction
                intent="delete"
                onClick={() => {
                  setError(null);
                  setMotivo("");
                  setAnulando(true);
                }}
              >
                {t("pos.history.cancel")}
              </RowAction>
            ) : (
              // Hueco del MISMO ancho que «Cancelar»: sin él, Reimprimir
              // zigzagueaba verticalmente entre filas con y sin la acción
              // (captura de Carlos, 2026-08-25).
              <span aria-hidden="true" className="invisible">
                <RowAction intent="delete" disabled tabIndex={-1}>
                  {t("pos.history.cancel")}
                </RowAction>
              </span>
            )}
          </div>
        </td>
      </tr>

      {anulando && (
        <tr>
          <td colSpan={conCanales ? 10 : 9} className="p-2">
            <ConfirmDialog
              data-testid={`cancel-${venta.folio}`}
              title={t("pos.history.cancelTitle", { folio: venta.folio })}
              body={t("pos.history.cancelBody", { folio: venta.folio })}
              confirmLabel={t("pos.history.cancelConfirm")}
              cancelLabel={t("common.form.cancel")}
              busy={anular.isPending}
              // El motivo es obligatorio en el API (mínimo 3). Decirlo ANTES
              // del clic es mejor que dejar chocar con el 422.
              confirmDisabled={motivo.trim().length < 3}
              {...(error !== null && { error })}
              onCancel={() => setAnulando(false)}
              onConfirm={() => {
                setError(null);
                anular.mutate(
                  { id: venta.id, reason: motivo.trim() },
                  {
                    onSuccess: () => setAnulando(false),
                    onError: (e) => setError(e.message || t("pos.history.cancelFailed")),
                  },
                );
              }}
            >
              <label className="flex flex-col gap-1 text-sm">
                {t("pos.history.reason")}
                <input
                  name="reason"
                  className="h-9 rounded-md border bg-background px-2"
                  value={motivo}
                  placeholder={t("pos.history.reasonPlaceholder")}
                  onChange={(e) => setMotivo(e.target.value)}
                />
              </label>
            </ConfirmDialog>
          </td>
        </tr>
      )}
    </>
  );
}
