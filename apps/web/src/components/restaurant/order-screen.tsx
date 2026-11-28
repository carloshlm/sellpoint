import {
  DEFAULT_RESTAURANT_SETTINGS,
  formatQuantityWithDecimals,
  type RestaurantOrderDetail,
  type RestaurantOrderLine,
  type RestaurantSeatGroup,
} from "@sellpoint/shared";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Money } from "@/components/common/money";
import { Badge } from "@/components/ui/badge";
import { apiErrorMessage } from "@/lib/api-error-message";
import { usePermissions } from "@/lib/auth/permissions";
import { usePlan } from "@/lib/billing/use-plan";
import { formatBusinessTime } from "@/lib/inventory/format-date";
import { useRestaurantOrder, useRestaurantSettings } from "@/lib/restaurant/hooks";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth.store";
import { OrderRound } from "./order-round";
import { FLOOR_REFRESH_MS } from "./tables-floor";

/** Hasta cuántos decimales se lee una cantidad: «2», «0.25». */
const DECIMALES_DE_CANTIDAD = 3;

const BADGE_DEL_RENGLON = {
  billing: "warning",
  charged: "success",
  voided: "default",
} as const satisfies Record<
  Exclude<RestaurantOrderLine["state"], "pending">,
  "warning" | "success" | "default"
>;

/**
 * F9-RESTO-23 — la cuenta de una mesa: lo que se pidió, por persona, y pedir
 * más. Pensada primero para el celular del mesero.
 *
 * Los renglones van por persona («Persona 1») y al final lo de compartir;
 * con «Llevar la cuenta por persona» apagado (y sin renglones con persona),
 * van en una sola lista. Cada renglón dice su estado: pendiente, por cobrar
 * (ya va en una cuenta a pagar), cobrado o anulado, y si ya no alcanzaría
 * con lo comprometido en las cuentas abiertas. El total es un ESTIMADO con
 * los precios de hoy: lo que se cobra es lo que diga la caja (invariante 4).
 *
 * Se vuelve a pedir cada 10 s, como el salón: otro mesero pudo pedir en la
 * misma cuenta, o la caja cobrar una de sus cuentas a pagar.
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
  return <OrderView order={orderQuery.data} useSeats={useSeats} settingsReady={settingsReady} />;
}

function VolverAMesas() {
  const { t } = useTranslation();
  return (
    <Link
      to="/restaurant/tables"
      className="text-primary text-sm underline-offset-4 hover:underline"
    >
      {t("restaurant.order.back")}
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

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <VolverAMesas />
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="font-semibold text-xl">{order.table.name}</h1>
          {!abierta && (
            <Badge variant={order.status === "canceled" ? "destructive" : "default"}>
              {t(`restaurant.order.status.${order.status}`)}
            </Badge>
          )}
        </div>
        <p className="text-muted-foreground text-sm">
          {t("restaurant.order.meta", {
            folio: order.folio,
            guests: t("restaurant.order.guests", { count: order.guests }),
            time: formatBusinessTime(order.openedAt, i18n.language, timeZone),
          })}
        </p>
        {order.status === "canceled" && order.cancelReason && (
          <p className="text-sm">
            {t("restaurant.order.canceledBecause", { reason: order.cancelReason })}
          </p>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:items-start">
        <div className="flex flex-col gap-4">
          {hayRenglones ? (
            order.seats.map((group) => (
              <SeatGroup key={group.seat ?? "shared"} group={group} titled={porPersona} />
            ))
          ) : (
            <p className="text-muted-foreground text-sm">{t("restaurant.order.empty")}</p>
          )}

          <div
            data-testid="restaurant-order-total"
            className="flex flex-col gap-1 rounded-lg border bg-card p-4"
          >
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-medium">{t("restaurant.order.total.label")}</span>
              <span className="font-semibold text-lg tabular-nums">
                <Money value={order.estimatedTotal} />
              </span>
            </div>
            {order.taxMode === "excluded" && (
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="text-muted-foreground">{t("restaurant.order.total.tax")}</span>
                <span className="tabular-nums">
                  <Money value={order.estimatedTaxTotal} />
                </span>
              </div>
            )}
            <p className="text-muted-foreground text-xs">{t("restaurant.order.total.legend")}</p>
          </div>
        </div>

        {/* En el celular, «Pedir» va debajo de lo que ya se pidió; en una
            pantalla ancha, a un lado. */}
        {canAttend && settingsReady && <OrderRound order={order} useSeats={useSeats} />}
      </div>
    </div>
  );
}

/** Los renglones de una persona, o los de compartir, con lo que suman. */
function SeatGroup({ group, titled }: { group: RestaurantSeatGroup; titled: boolean }) {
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
            <Money value={group.estimatedTotal} />
          </span>
        </div>
      )}
      <ul className="flex flex-col divide-y rounded-lg border bg-card">
        {group.lines.map((line) => (
          <OrderLineItem key={line.id} line={line} />
        ))}
      </ul>
    </section>
  );
}

/** Un renglón: cuánto, qué, la nota para la cocina, su estado y lo que suma al estimado. */
function OrderLineItem({ line }: { line: RestaurantOrderLine }) {
  const { t } = useTranslation();
  const anulado = line.state === "voided";
  return (
    <li data-testid={`restaurant-line-${line.id}`} className="flex flex-col gap-1 px-3 py-2">
      <div className="flex items-start justify-between gap-3">
        <span
          className={cn("min-w-0 break-words", anulado && "text-muted-foreground line-through")}
        >
          <span className="font-semibold tabular-nums">
            {formatQuantityWithDecimals(line.quantity, DECIMALES_DE_CANTIDAD)}
          </span>{" "}
          × {line.description}
        </span>
        <span className="shrink-0 tabular-nums">
          {line.estimatedTotal !== null && <Money value={line.estimatedTotal} />}
        </span>
      </div>
      {line.note && <span className="text-muted-foreground text-sm italic">{line.note}</span>}
      {(line.state !== "pending" || line.stockShort) && (
        <span className="flex flex-wrap gap-1">
          {line.state !== "pending" && (
            <Badge variant={BADGE_DEL_RENGLON[line.state]}>
              {t(`restaurant.order.lineState.${line.state}`)}
            </Badge>
          )}
          {line.stockShort && line.state === "pending" && (
            <Badge variant="destructive">{t("restaurant.order.stockShort")}</Badge>
          )}
        </span>
      )}
      {line.voided && (
        <span className="text-muted-foreground text-xs">
          {t("restaurant.order.voidedBecause", { reason: line.voided.reason })}
        </span>
      )}
    </li>
  );
}
