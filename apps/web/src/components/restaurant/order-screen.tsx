import {
  DEFAULT_RESTAURANT_SETTINGS,
  type RestaurantOrderDetail,
  type RestaurantSeatGroup,
} from "@sellpoint/shared";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Money } from "@/components/common/money";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SuccessNotice } from "@/components/ui/success-notice";
import { apiErrorMessage } from "@/lib/api-error-message";
import { usePermissions } from "@/lib/auth/permissions";
import { usePlan } from "@/lib/billing/use-plan";
import { formatBusinessTime } from "@/lib/inventory/format-date";
import { useRestaurantOrder, useRestaurantSettings } from "@/lib/restaurant/hooks";
import { orderTablesLabel } from "@/lib/restaurant/tables-label";
import { useAuthStore } from "@/stores/auth.store";
import { OrderActions } from "./order-actions";
import { OrderChecks } from "./order-checks";
import { ChangeGuestsButton } from "./order-guests";
import { OrderLineItem } from "./order-line";
import { OrderNoticeProvider, useOrderNotice } from "./order-notice";
import { OrderRound } from "./order-round";
import { SplitDialog } from "./split-dialog";
import { FLOOR_REFRESH_MS } from "./tables-floor";

/**
 * F9-RESTO-23 a 25 — la cuenta de una mesa: lo que se pidió, por persona, pedir
 * más, corregir y anular renglones, cambiarla de mesa, cancelarla y pedir la
 * cuenta (con la lista de cuentas por cobrar). Pensada primero para el celular
 * del mesero.
 *
 * Los renglones van por persona («Persona 1») y al final lo de compartir;
 * con «Llevar la cuenta por persona» apagado (y sin renglones con persona),
 * van en una sola lista. Cada renglón dice su estado: pendiente, por cobrar
 * (ya va en una cuenta a pagar), cobrado o anulado, y si ya no alcanzaría
 * con lo comprometido en las cuentas abiertas. El total es un ESTIMADO con
 * los precios de hoy: lo que se cobra es lo que diga la caja (invariante 4).
 *
 * Se vuelve a pedir cada 15 s, como el salón (`FLOOR_REFRESH_MS`): otro
 * mesero pudo pedir en la misma cuenta, o la caja cobrar una de sus cuentas a
 * pagar.
 *
 * F9-RESTO-35 — junto a las personas, «Cambiar» (`ChangeGuestsButton`): la
 * cuenta acepta de 1 a 30, aunque la mesa sea para menos. F9-RESTO-36 — con
 * mesas unidas, el título las nombra todas y «Unir mesa» y «Separar» van con
 * las demás acciones de la cuenta (`OrderActions`).
 *
 * F9-RESTO-28 — una cuenta cerrada o cancelada se abre desde «Cuentas», el
 * historial: se ve en solo lectura y su enlace de regreso va al historial. En
 * lugar del estimado dice el «Total cobrado».
 */
export function OrderScreen({ orderId }: { orderId: string }) {
  const { t } = useTranslation();
  const orderQuery = useRestaurantOrder(orderId, { refetchInterval: FLOOR_REFRESH_MS });
  const settingsQuery = useRestaurantSettings();

  if (orderQuery.isPending) {
    return (
      <p role="status" className="text-muted-foreground text-sm">
        {t("common.form.loading")}
      </p>
    );
  }
  if (orderQuery.isError) {
    return (
      <div className="flex flex-col items-start gap-2">
        <p role="alert" className="text-destructive text-sm">
          {apiErrorMessage(t, orderQuery.error, "restaurant.order.loadFailed")}
        </p>
        <VolverAMesas />
      </div>
    );
  }
  // Mientras la configuración no llega no se pinta lo que depende de ella: el
  // panel «Pedir» preguntaría a quién va cada cosa y luego dejaría de hacerlo.
  const settingsReady = !settingsQuery.isPending;
  const useSeats = settingsQuery.data?.useSeats ?? DEFAULT_RESTAURANT_SETTINGS.useSeats;
  // Por cuenta: el aviso de una no pasa a la siguiente que se abra.
  return (
    <OrderNoticeProvider key={orderId}>
      <OrderView order={orderQuery.data} useSeats={useSeats} settingsReady={settingsReady} />
    </OrderNoticeProvider>
  );
}

/** El regreso: al salón mientras la cuenta sigue abierta; al historial («Cuentas») si ya no. */
function VolverAMesas({ toOrders = false }: { toOrders?: boolean }) {
  const { t } = useTranslation();
  return (
    <Link
      to={toOrders ? "/restaurant/orders" : "/restaurant/tables"}
      className="text-primary text-sm underline-offset-4 hover:underline"
    >
      {t(toOrders ? "restaurant.order.backToOrders" : "restaurant.order.back")}
    </Link>
  );
}

function OrderView({
  order,
  useSeats,
  settingsReady,
}: {
  order: RestaurantOrderDetail;
  useSeats: boolean;
  settingsReady: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { has } = usePermissions();
  const { canWrite } = usePlan();
  const timeZone = useAuthStore((s) => s.user?.tenant?.timezone);
  const abierta = order.status === "open";
  const canAttend = abierta && has("restaurant:attend") && canWrite;
  // Con renglones por persona se agrupan aunque el negocio haya apagado
  // «por persona» después: lo que ya se pidió sigue diciendo a quién va.
  const porPersona = useSeats || order.seats.some((group) => group.seat !== null);
  const hayRenglones = order.seats.some((group) => group.lines.length > 0);
  const hayPendientes = order.seats.some((group) =>
    group.lines.some((line) => line.state === "pending"),
  );
  const [splitting, setSplitting] = useState(false);
  /** F9-RESTO-36: con mesas unidas, el encabezado las nombra todas («Mesa 3 + Mesa 1»). */
  const mesas = orderTablesLabel(order);
  const { notice, show } = useOrderNotice();
  /** Los folios de las cuentas recién pedidas: «Lista para cobrar en caja con el folio …». */
  const listos = notice?.kind === "ready" ? notice.folios : [];
  const folios = new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(listos);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <VolverAMesas toOrders={!abierta} />
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="font-semibold text-xl">{mesas}</h1>
          {!abierta && (
            <Badge variant={order.status === "canceled" ? "destructive" : "default"}>
              {t(`restaurant.order.status.${order.status}`)}
            </Badge>
          )}
        </div>
        {/* F9-RESTO-35: «Cambiar» va junto a las personas, no al final del renglón. */}
        <p className="flex flex-wrap items-baseline gap-x-1.5 text-muted-foreground text-sm">
          <span>{order.folio}</span>
          <span aria-hidden="true">·</span>
          <span data-testid="restaurant-order-guests">
            {t("restaurant.order.guests", { count: order.guests })}
          </span>
          {canAttend && <ChangeGuestsButton order={order} tablesLabel={mesas} />}
          <span aria-hidden="true">·</span>
          <span>
            {t("restaurant.order.openedAt", {
              time: formatBusinessTime(order.openedAt, i18n.language, timeZone),
            })}
          </span>
        </p>
        {order.status === "canceled" && order.cancelReason && (
          <p className="text-sm">
            {t("restaurant.order.canceledBecause", { reason: order.cancelReason })}
          </p>
        )}
        {canAttend && (
          <div className="mt-2">
            <OrderActions order={order} />
          </div>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:items-start">
        <div className="flex flex-col gap-4">
          {listos.length > 0 && (
            <SuccessNotice>
              {t("restaurant.order.checks.ready", { count: listos.length, folios })}
            </SuccessNotice>
          )}
          <OrderChecks order={order} canAttend={canAttend} />

          {hayRenglones ? (
            order.seats.map((group) => (
              <SeatGroup
                key={group.seat ?? "shared"}
                order={order}
                group={group}
                titled={porPersona}
                editable={canAttend}
              />
            ))
          ) : (
            <p className="text-muted-foreground text-sm">{t("restaurant.order.empty")}</p>
          )}

          {/* Abierta, lo que falta cobrar con los precios de hoy; cerrada o
              cancelada ya no falta nada, y el estimado diría «$0.00» con una
              leyenda que engaña (QA, 2026-11-28): dice lo cobrado. */}
          <div
            data-testid="restaurant-order-total"
            className="flex flex-col gap-1 rounded-lg border bg-card p-4"
          >
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-medium">
                {t(abierta ? "restaurant.order.total.label" : "restaurant.order.total.charged")}
              </span>
              <span className="font-semibold text-lg tabular-nums">
                <Money value={abierta ? order.estimatedTotal : cobradoDe(order)} />
              </span>
            </div>
            {abierta && order.taxMode === "excluded" && (
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="text-muted-foreground">{t("restaurant.order.total.tax")}</span>
                <span className="tabular-nums">
                  <Money value={order.estimatedTaxTotal} />
                </span>
              </div>
            )}
            {abierta && (
              <p className="text-muted-foreground text-xs">{t("restaurant.order.total.legend")}</p>
            )}
          </div>

          {canAttend && hayPendientes && (
            <Button
              type="button"
              className="h-11 self-stretch sm:self-start"
              onClick={() => setSplitting(true)}
            >
              {t("restaurant.order.split.open")}
            </Button>
          )}
        </div>

        {/* En el celular, «Pedir» va debajo de lo que ya se pidió; en una
            pantalla ancha, a un lado. */}
        {canAttend && settingsReady && <OrderRound order={order} useSeats={useSeats} />}
      </div>

      {splitting && (
        <SplitDialog
          order={order}
          onClose={() => setSplitting(false)}
          onSplit={(nuevos) => {
            setSplitting(false);
            show({ kind: "ready", folios: nuevos });
          }}
        />
      )}
    </div>
  );
}

/**
 * Lo cobrado de una cuenta: la suma de sus cuentas a pagar ya cobradas, las
 * mismas que la lista de arriba marca «Cobrada» con su total. Se suma en
 * centavos: los totales llegan como decimal en texto.
 */
function cobradoDe(order: RestaurantOrderDetail): number {
  const centavos = order.checks
    .filter((check) => check.status === "charged")
    .reduce((suma, check) => suma + Math.round(Number(check.total) * 100), 0);
  return centavos / 100;
}

/**
 * Lo que consumió una persona (o lo de compartir): lo cobrado de cada renglón
 * más lo que falta cobrar, sin lo anulado. El `estimatedTotal` del grupo solo
 * cuenta lo que falta, y en una cuenta cerrada decía $0.00 (QA en sandbox,
 * 2026-11-28). Se suma en centavos para no arrastrar decimales.
 */
function consumidoDe(group: RestaurantSeatGroup): number {
  const centavos = group.lines
    .filter((line) => line.state !== "voided")
    .reduce(
      (suma, line) =>
        suma + Math.round(Number(line.estimatedTotal ?? line.chargedTotal ?? 0) * 100),
      0,
    );
  return centavos / 100;
}

/** Los renglones de una persona, o los de compartir, con lo que suman. */
function SeatGroup({
  order,
  group,
  titled,
  editable,
}: {
  order: RestaurantOrderDetail;
  group: RestaurantSeatGroup;
  titled: boolean;
  editable: boolean;
}) {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-2">
      {titled && (
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="font-semibold">
            {group.seat === null
              ? t("restaurant.order.shared")
              : t("restaurant.order.seat", { seat: group.seat })}
          </h2>
          <span className="text-muted-foreground text-sm tabular-nums">
            <Money value={consumidoDe(group)} />
          </span>
        </div>
      )}
      <ul className="flex flex-col divide-y rounded-lg border bg-card">
        {group.lines.map((line) => (
          <OrderLineItem
            key={line.id}
            orderId={order.id}
            line={line}
            guests={order.guests}
            bySeat={titled}
            editable={editable}
          />
        ))}
      </ul>
    </section>
  );
}
