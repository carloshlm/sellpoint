import type { RestaurantCheck, RestaurantOrderDetail } from "@sellpoint/shared";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Money } from "@/components/common/money";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiErrorMessage } from "@/lib/api-error-message";
import { usePermissions } from "@/lib/auth/permissions";
import { posFolioLink } from "@/lib/pos/folio-link";
import { printRestaurantCheck } from "@/lib/restaurant/api";
import { useUndoRestaurantCheck } from "@/lib/restaurant/hooks";
import { useOrderNotice } from "./order-notice";

/**
 * F9-RESTO-25 — las cuentas por cobrar de la mesa: cada una es una cotización
 * que la caja cobra por su folio. Dice su número («Cuenta 2 de 3», como el
 * papel: sin «1 de 1»), a nombre de quién, el folio, el total y si ya se
 * cobró. Las pendientes ofrecen «Imprimir cuenta», «Cobrar» (abre la caja con
 * ese folio, solo con `pos:sell`) y «Rehacer» (cancela su cotización y sus
 * renglones vuelven a pendientes). Las rehechas (canceladas) ya no se listan.
 *
 * Cobro directo (2026-11-28, Carlos): la cuenta ya se revisó en la mesa, así
 * que «Cobrar» pide a la caja cargarla sola y abrir el cobro, y regresar a
 * esta cuenta con «Volver a Mesa 2». La caja no sabe qué es una mesa: el
 * enlace se lo pide.
 */
export function OrderChecks({
  order,
  canAttend,
}: {
  order: RestaurantOrderDetail;
  /** Quien mira atiende la mesa: imprime y rehace. */
  canAttend: boolean;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const vivas = order.checks.filter((check) => check.status !== "canceled");
  if (vivas.length === 0) {
    return null;
  }
  // «de 3» es el número más alto entre las vivas, como lo imprime el ticket.
  const de = Math.max(...vivas.map((check) => check.checkNo));

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2">
      <h2 id={titleId} className="font-semibold">
        {t("restaurant.order.checks.title")}
      </h2>
      <ul className="flex flex-col divide-y rounded-lg border bg-card">
        {vivas.map((check) => (
          <CheckRow
            key={check.id}
            orderId={order.id}
            tableName={order.table.name}
            check={check}
            of={de}
            canAttend={canAttend && order.status === "open"}
          />
        ))}
      </ul>
    </section>
  );
}

function CheckRow({
  orderId,
  tableName,
  check,
  of,
  canAttend,
}: {
  orderId: string;
  /** El nombre de la mesa: «Volver a Mesa 2» en la caja. */
  tableName: string;
  check: RestaurantCheck;
  of: number;
  canAttend: boolean;
}) {
  const { t } = useTranslation();
  const { has } = usePermissions();
  const undo = useUndoRestaurantCheck(orderId);
  const { clear } = useOrderNotice();
  const [printFailed, setPrintFailed] = useState(false);
  const pendiente = check.status === "pending";
  const numero =
    of > 1
      ? t("restaurant.order.checks.numbered", { n: check.checkNo, m: of })
      : t("restaurant.order.checks.single");
  const nombre = check.label ? `${numero} · ${check.label}` : numero;

  const imprimir = () => {
    setPrintFailed(false);
    printRestaurantCheck(check.id, check.folio).catch(() => setPrintFailed(true));
  };

  return (
    <li data-testid={`restaurant-check-${check.id}`} className="flex flex-col gap-2 px-3 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <span className="flex min-w-0 flex-col">
          <span className="font-medium">{nombre}</span>
          <span className="font-mono text-muted-foreground text-sm">{check.folio}</span>
        </span>
        <span className="flex flex-col items-end gap-1">
          <span className="font-semibold tabular-nums">
            <Money value={check.total} />
          </span>
          <Badge variant={pendiente ? "warning" : "success"}>
            {t(`restaurant.order.checks.status.${check.status}`)}
          </Badge>
        </span>
      </div>
      {pendiente && (
        <div className="flex flex-wrap gap-2">
          {canAttend && (
            <Button type="button" size="sm" variant="outline" onClick={imprimir}>
              {t("restaurant.order.checks.print")}
            </Button>
          )}
          {has("pos:sell") && (
            <Button asChild size="sm">
              <Link
                {...posFolioLink(check.folio, {
                  charge: true,
                  back: `/restaurant/orders/${orderId}`,
                  backLabel: tableName,
                })}
              >
                {t("restaurant.order.checks.charge")}
              </Link>
            </Button>
          )}
          {canAttend && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-warning hover:text-warning"
              disabled={undo.isPending}
              // Rehacer es la siguiente acción: el aviso «Lista para cobrar…»
              // nombraría el folio que se acaba de cancelar.
              onClick={() => undo.mutate(check.id, { onSuccess: () => clear() })}
            >
              {t("restaurant.order.checks.undo")}
            </Button>
          )}
        </div>
      )}
      {printFailed && (
        <p role="alert" className="text-destructive text-sm">
          {t("restaurant.order.checks.printFailed")}
        </p>
      )}
      {undo.isError && (
        <p role="alert" className="text-destructive text-sm">
          {apiErrorMessage(t, undo.error, "restaurant.order.checks.undoFailed")}
        </p>
      )}
    </li>
  );
}
