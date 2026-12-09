import { type Currency, formatMoney } from "@sellpoint/shared";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { usePermissions } from "@/lib/auth/permissions";
import { formatBusinessTime } from "@/lib/inventory/format-date";
import { useSession, useSessionTotals } from "@/lib/pos/hooks";
import { useAuthStore } from "@/stores/auth.store";

/**
 * El Panel de quien VENDE (Carlos, 2026-09-12: «¿qué podría ver un vendedor?
 * para que no salga así en blanco»).
 *
 * ── Qué se puede mostrar y qué no ───────────────────────────────────────
 *
 * Un Seller tiene `pos:sell`, `pos:quote`, `pos:view`, `products:read` y
 * `services:read`. NO tiene `reports:read`, así que las ventas del negocio,
 * la utilidad y los tops no son suyos y no se pintan (ese gateo ya vive en
 * cada widget). Pero SU TURNO sí es suyo: lo abre él, cobra él y lo cierra
 * él, y el API se lo da con `pos:sell` (`/pos/session`, `/pos/session/totals`).
 *
 * Por eso esta tarjeta no es «el panel recortado»: es otro panel. Responde
 * las tres preguntas del mostrador al llegar —¿tengo turno abierto?, ¿cuánto
 * llevo cobrado?, ¿por dónde sigo?— y ninguna de ellas es un reporte del
 * negocio. Un número que sí es del negocio (cuánto vendió el local hoy)
 * seguiría fuera aunque quedara hueco: el hueco es la respuesta correcta.
 *
 * Se pinta SOLO cuando la persona no puede ver reportes: quien sí puede ya
 * tiene sus KPIs arriba y esto sería ruido.
 *
 * ── Mientras carga (Carlos, 2026-12-08) ─────────────────────────────────
 *
 * «Mientras carga el panel, «Tu turno» dice «Sin turno abierto» por un
 * instante»: antes de que responda `/pos/session` no se sabe si hay turno, y
 * el panel lo pintaba como si no lo hubiera, con «Abrir turno» en el botón.
 * Ahora la línea del turno, las cifras y el botón principal van en silueta
 * hasta que llega la respuesta; los accesos que solo dependen del permiso no
 * esperan. Con el turno abierto, las cifras siguen en silueta hasta que llega
 * el arqueo: un «$0.00» de un instante también miente. Si una consulta falla,
 * su silueta se va y queda lo de siempre (sin turno, o las cifras en cero).
 * El aviso es el de las tarjetas del panel: `aria-busy` en la sección y un
 * «Cargando…» `sr-only`, sin `role="status"`.
 */
export function SellerPanel() {
  const { t, i18n } = useTranslation();
  const { has } = usePermissions();
  const locale = useAuthStore((s) => s.user?.locale ?? "es");
  const currency = (useAuthStore((s) => s.user?.tenant?.currency) ?? "MXN") as Currency;
  const timeZone = useAuthStore((s) => s.user?.tenant?.timezone);

  const puedeVender = has("pos:sell");
  const esDelMostrador = puedeVender && !has("reports:read");
  const sesionQuery = useSession(esDelMostrador);
  const turno = sesionQuery.data?.session ?? null;
  const abierto = turno !== null && turno.status === "open";
  const arqueoQuery = useSessionTotals(esDelMostrador && abierto);
  const arqueo = arqueoQuery.data;
  // `isPending` es «todavía sin respuesta»: si la consulta falla, deja de
  // estarlo y el panel vuelve a lo de siempre en vez de latir para siempre.
  const turnoCargando = sesionQuery.isPending;
  const cifrasCargando = abierto && arqueoQuery.isPending;
  const cargando = turnoCargando || cifrasCargando;

  if (!esDelMostrador) {
    return null;
  }

  const vendido = (arqueo?.totals ?? []).reduce((suma, fila) => suma + Number(fila.total), 0);
  const tickets = (arqueo?.totals ?? []).reduce((suma, fila) => suma + fila.count, 0);
  // F10-MANFIX-16: la misma hora que la barra del punto de venta, con el
  // formato de hora de la app. Antes decía «08:45 a.m.» y la barra «08:45».
  const desde = turno === null ? null : formatBusinessTime(turno.openedAt, i18n.language, timeZone);

  return (
    <section
      data-testid="seller-panel"
      aria-labelledby="seller-panel-title"
      aria-busy={cargando}
      className="flex flex-col gap-3 rounded-md border border-border bg-card p-4"
    >
      <h2 id="seller-panel-title" className="font-medium">
        {t("dashboard.seller.title")}
      </h2>
      {cargando && <span className="sr-only">{t("common.form.loading")}</span>}

      {turnoCargando ? (
        <div data-testid="seller-panel-skeleton" className="flex flex-col gap-3">
          <ShiftLineSkeleton />
          <FiguresSkeleton />
        </div>
      ) : abierto ? (
        <div className="flex flex-col gap-3">
          <p className="text-muted-foreground text-sm" data-testid="seller-shift">
            {t("pos.session.openSince", { time: desde })}
            {turno !== null && ` · ${turno.warehouse.name}`}
          </p>
          {/* Lo cobrado en SU turno, no lo vendido por el negocio. */}
          {cifrasCargando ? (
            <FiguresSkeleton />
          ) : (
            <div className="flex flex-wrap gap-6">
              <div className="flex flex-col">
                <span className="text-muted-foreground text-xs">
                  {t("dashboard.seller.charged")}
                </span>
                <span className="font-semibold text-2xl tabular-nums" data-testid="seller-charged">
                  {formatMoney(vendido, currency, locale)}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-muted-foreground text-xs">
                  {t("dashboard.seller.tickets")}
                </span>
                <span className="font-semibold text-2xl tabular-nums" data-testid="seller-tickets">
                  {tickets}
                </span>
              </div>
            </div>
          )}
        </div>
      ) : (
        <p className="text-muted-foreground text-sm" data-testid="seller-shift">
          {t("dashboard.seller.noShift")}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {/* Los accesos de siempre, por permiso: el mostrador entra a vender
            con un clic, no buscando en el menú. */}
        {turnoCargando ? (
          // El botón principal: «Venta» o «Abrir turno», según lo que responda.
          <Skeleton data-testid="seller-main-action-skeleton" className="h-8 w-20 rounded-lg" />
        ) : (
          <Button asChild>
            <Link to="/pos">{abierto ? t("pos.nav.sell") : t("pos.session.open")}</Link>
          </Button>
        )}
        {has("pos:quote") && (
          <Button asChild variant="outline">
            <Link to="/pos/quotes">{t("pos.nav.quote")}</Link>
          </Button>
        )}
        {has("pos:view") && (
          <Button asChild variant="outline">
            <Link to="/pos/sales">{t("pos.nav.history")}</Link>
          </Button>
        )}
        {abierto && (
          <Button asChild variant="outline">
            <Link to="/pos/close">{t("pos.nav.close")}</Link>
          </Button>
        )}
      </div>
    </section>
  );
}

/** La línea del turno: «Turno abierto desde 9:30 · Sucursal», en `text-sm`. */
function ShiftLineSkeleton() {
  return <Skeleton className="my-0.5 h-4 w-56 max-w-full" />;
}

/** Las dos cifras del turno: su etiqueta en `text-xs` y el número en `text-2xl`. */
function FiguresSkeleton() {
  return (
    <div data-testid="seller-figures-skeleton" className="flex flex-wrap gap-6">
      {[0, 1].map((figure) => (
        <div key={figure} className="flex flex-col">
          <Skeleton className="my-0.5 h-3 w-28" />
          <Skeleton className="my-1 h-6 w-24" />
        </div>
      ))}
    </div>
  );
}
