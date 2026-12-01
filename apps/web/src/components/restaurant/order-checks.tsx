import {
  RESTAURANT_REASON_MAX,
  type RestaurantCheck,
  type RestaurantOrderDetail,
} from "@sellpoint/shared";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Money } from "@/components/common/money";
import { TextAreaField } from "@/components/form/text-area-field";
import { PrintTicketButton } from "@/components/pos/print-ticket-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiErrorMessage } from "@/lib/api-error-message";
import { usePermissions } from "@/lib/auth/permissions";
import { posFolioLink } from "@/lib/pos/folio-link";
import { printRestaurantCheck } from "@/lib/restaurant/api";
import {
  useCancelRestaurantCheck,
  useUndoRestaurantCheck,
  useVoidRestaurantCheckCharge,
} from "@/lib/restaurant/hooks";
import { useOrderNotice } from "./order-notice";

/**
 * El motivo más corto para anular un cobro: el mismo que pide anular una
 * venta en el historial. Decirlo antes del clic es mejor que chocar con el 422.
 */
const VOID_REASON_MIN = 3;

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
 * enlace se lo pide. F10-RESTO-CUENTAS: con más de una cuenta viva, el enlace
 * también dice cuál se cobra («Cobrando: Mesa 2 · Cuenta 2 de 4»).
 *
 * F10-RESTO-CUENTAS — cuenta por cuenta, con su motivo y solo con la mesa
 * abierta: la pendiente ofrece «Cancelar» (ya no se cobra y sus renglones
 * quedan anulados); la cobrada, con `pos:cancel`, «Anular cobro» (anula su
 * venta como el historial y la cuenta vuelve a «Por cobrar» con un folio
 * nuevo), o «Volver a cobrar» si esa venta ya se anuló en el historial.
 */
export function OrderChecks({
  order,
  canAttend,
}: {
  order: RestaurantOrderDetail;
  /** Quien mira atiende la mesa: imprime, rehace, cancela y anula cobros. */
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
            tellPos={vivas.length > 1}
            canAttend={canAttend && order.status === "open"}
          />
        ))}
      </ul>
    </section>
  );
}

/** Lo que se confirma en una cuenta: cancelarla, anular su cobro o re-emitirla. */
type CheckAction = "cancel" | "voidCharge" | "recharge";

function CheckRow({
  orderId,
  tableName,
  check,
  of,
  tellPos,
  canAttend,
}: {
  orderId: string;
  /** El nombre de la mesa: «Volver a Mesa 2» en la caja. */
  tableName: string;
  check: RestaurantCheck;
  of: number;
  /** Hay más de una cuenta viva: la caja dice cuál se cobra («Cuenta 2 de 4»). */
  tellPos: boolean;
  canAttend: boolean;
}) {
  const { t } = useTranslation();
  const { has } = usePermissions();
  const undo = useUndoRestaurantCheck(orderId);
  const { clear } = useOrderNotice();
  const [printFailed, setPrintFailed] = useState(false);
  const [confirming, setConfirming] = useState<CheckAction | null>(null);
  const pendiente = check.status === "pending";
  const numero =
    of > 1
      ? t("restaurant.order.checks.numbered", { n: check.checkNo, m: of })
      : t("restaurant.order.checks.single");
  const nombre = check.label ? `${numero} · ${check.label}` : numero;
  // Anular un cobro es anular una venta: pide el permiso de la caja además
  // de atender la mesa.
  const puedeAnular = canAttend && check.status === "charged" && has("pos:cancel");
  const accionCobrada: CheckAction | null = !puedeAnular
    ? null
    : check.saleStatus === "completed"
      ? "voidCharge"
      : check.saleStatus === "canceled"
        ? "recharge"
        : null;

  // F10-RESTO-CUENTAS — el ticket de la VENTA de una cobrada (no el papel de la
  // cuenta): lo reimprime quien puede sacar tickets de venta (`pos:view` el de
  // cualquiera, `pos:sell` los suyos; el API decide el resto).
  const ventaViva = check.status === "charged" && check.saleStatus === "completed";
  const puedeReimprimir =
    ventaViva &&
    check.saleId !== null &&
    check.saleFolio !== null &&
    (has("pos:view") || has("pos:sell"));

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
          {/* Carlos (2026-12-01): «Si una cuenta ya fue cobrada también quiero que
              muestres el folio de la venta». */}
          {check.status === "charged" && check.saleFolio !== null && (
            <span className="font-mono text-muted-foreground text-sm">
              {t(
                check.saleStatus === "canceled"
                  ? "restaurant.order.checks.saleFolioCanceled"
                  : "restaurant.order.checks.saleFolio",
                { folio: check.saleFolio },
              )}
            </span>
          )}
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
                  ...(tellPos && { backNote: nombre }),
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
          {canAttend && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-destructive hover:text-destructive"
              onClick={() => setConfirming("cancel")}
            >
              {t("restaurant.order.checks.cancel")}
            </Button>
          )}
        </div>
      )}
      {(puedeReimprimir || accionCobrada !== null) && (
        <div className="flex flex-wrap gap-2">
          {/* «Reimprimir ticket de venta» y no «Imprimir cuenta»: este es el
              papel de la venta, no el de la cotización. */}
          {puedeReimprimir && check.saleId !== null && check.saleFolio !== null && (
            <PrintTicketButton
              kind="sale"
              id={check.saleId}
              folio={check.saleFolio}
              label={t("restaurant.order.checks.reprintSale")}
            />
          )}
          {accionCobrada !== null && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-destructive hover:text-destructive"
              onClick={() => setConfirming(accionCobrada)}
            >
              {t(
                accionCobrada === "voidCharge"
                  ? "restaurant.order.checks.voidCharge"
                  : "restaurant.order.checks.recharge",
              )}
            </Button>
          )}
        </div>
      )}
      {confirming !== null && (
        <CheckActionConfirm
          orderId={orderId}
          check={check}
          action={confirming}
          name={numero}
          shortName={
            of > 1
              ? t("restaurant.order.checks.short", { n: check.checkNo })
              : t("restaurant.order.checks.single")
          }
          onDone={() => setConfirming(null)}
        />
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

/**
 * La confirmación de una acción sobre una cuenta, con su «Motivo»: cancelar
 * la por cobrar, o anular el cobro (o re-emitir) la cobrada. El rechazo del
 * API se ve dentro, donde se pidió.
 */
function CheckActionConfirm({
  orderId,
  check,
  action,
  name,
  shortName,
  onDone,
}: {
  orderId: string;
  check: RestaurantCheck;
  action: CheckAction;
  /** «Cuenta 2 de 4»: el título. */
  name: string;
  /** «Cuenta 2»: el cuerpo de «Cancelar». */
  shortName: string;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const cancel = useCancelRestaurantCheck(orderId);
  const voidCharge = useVoidRestaurantCheckCharge(orderId);
  const mutation = action === "cancel" ? cancel : voidCharge;
  const { clear } = useOrderNotice();
  const [reason, setReason] = useState("");
  const minimo = action === "cancel" ? 1 : VOID_REASON_MIN;
  const saleFolio = check.saleFolio ?? "";
  const textos = {
    cancel: {
      title: t("restaurant.order.checks.cancelTitle", { name }),
      body: t("restaurant.order.checks.cancelBody", { check: shortName, folio: check.folio }),
      confirm: t("restaurant.order.checks.cancelConfirm"),
      keep: t("restaurant.order.checks.cancelKeep"),
      failed: "restaurant.order.checks.cancelFailed",
    },
    voidCharge: {
      title: t("restaurant.order.checks.voidChargeTitle", { name }),
      body: t("restaurant.order.checks.voidChargeBody", { folio: saleFolio }),
      confirm: t("restaurant.order.checks.voidCharge"),
      keep: t("restaurant.order.checks.voidChargeKeep"),
      failed: "restaurant.order.checks.voidChargeFailed",
    },
    recharge: {
      title: t("restaurant.order.checks.rechargeTitle", { name }),
      body: t("restaurant.order.checks.rechargeBody", { folio: saleFolio }),
      confirm: t("restaurant.order.checks.recharge"),
      keep: t("common.form.cancel"),
      failed: "restaurant.order.checks.rechargeFailed",
    },
  }[action];

  return (
    <ConfirmDialog
      title={textos.title}
      body={textos.body}
      confirmLabel={textos.confirm}
      cancelLabel={textos.keep}
      busy={mutation.isPending}
      confirmDisabled={reason.trim().length < minimo}
      error={mutation.isError ? apiErrorMessage(t, mutation.error, textos.failed) : undefined}
      onConfirm={() =>
        mutation.mutate(
          { checkId: check.id, reason: reason.trim() },
          {
            // El aviso «Lista para cobrar…» nombraría un folio que ya no se cobra.
            onSuccess: () => {
              clear();
              onDone();
            },
          },
        )
      }
      onCancel={onDone}
    >
      <TextAreaField
        label={t("restaurant.order.reason")}
        name="reason"
        rows={2}
        maxLength={RESTAURANT_REASON_MAX}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
    </ConfirmDialog>
  );
}
