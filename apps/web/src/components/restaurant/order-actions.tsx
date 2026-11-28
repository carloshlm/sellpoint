import { RESTAURANT_REASON_MAX, type RestaurantOrderDetail } from "@sellpoint/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { TextAreaField } from "@/components/form/text-area-field";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { SuccessNotice } from "@/components/ui/success-notice";
import { apiErrorMessage } from "@/lib/api-error-message";
import {
  useCancelRestaurantOrder,
  useMoveRestaurantOrder,
  useRestaurantTables,
} from "@/lib/restaurant/hooks";
import { useOrderNotice } from "./order-notice";

/**
 * F9-RESTO-24 — lo que se hace con la cuenta entera: «Cambiar de mesa» (a una
 * libre de la misma sucursal) y «Cancelar cuenta» (con su motivo, solo si nada
 * se cobró). Cada rechazo del API se ve donde se pidió, con su mensaje.
 */
export function OrderActions({ order }: { order: RestaurantOrderDetail }) {
  const { t } = useTranslation();
  const [moving, setMoving] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const { notice, show, clear } = useOrderNotice();
  const movedTo = notice?.kind === "moved" ? notice.table : null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            clear("moved");
            setMoving(true);
          }}
        >
          {t("restaurant.order.move.open")}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="text-destructive hover:text-destructive"
          onClick={() => setCanceling(true)}
        >
          {t("restaurant.order.cancel.open")}
        </Button>
      </div>
      {movedTo !== null && (
        <SuccessNotice>{t("restaurant.order.move.done", { name: movedTo })}</SuccessNotice>
      )}
      {canceling && <CancelOrderConfirm order={order} onClose={() => setCanceling(false)} />}
      {moving && (
        <MoveTableDialog
          order={order}
          onClose={() => setMoving(false)}
          onMoved={(name) => {
            setMoving(false);
            show({ kind: "moved", table: name });
          }}
        />
      )}
    </div>
  );
}

/**
 * Las mesas a las que se puede pasar la cuenta: las LIBRES y activas de su
 * sucursal, salvo la suya. Si otro mesero abre la elegida en ese instante, el
 * API responde 409 y su mensaje se ve aquí.
 */
function MoveTableDialog({
  order,
  onClose,
  onMoved,
}: {
  order: RestaurantOrderDetail;
  onClose: () => void;
  onMoved: (tableName: string) => void;
}) {
  const { t } = useTranslation();
  const move = useMoveRestaurantOrder(order.id);
  const tables = useRestaurantTables({ warehouseId: order.warehouseId, active: true });
  const libres = (tables.data ?? []).filter(
    (table) => table.state === "free" && table.id !== order.table.id,
  );

  return (
    <Dialog open onClose={onClose} title={t("restaurant.order.move.title")}>
      <div className="flex flex-col gap-4">
        <p className="text-sm">{t("restaurant.order.move.body", { name: order.table.name })}</p>
        {tables.isError ? (
          <p role="alert" className="text-destructive text-sm">
            {apiErrorMessage(t, tables.error, "restaurant.floor.loadFailed")}
          </p>
        ) : tables.isPending ? (
          <p role="status" className="text-muted-foreground text-sm">
            {t("common.form.loading")}
          </p>
        ) : libres.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("restaurant.order.move.none")}</p>
        ) : (
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {libres.map((table) => (
              <li key={table.id}>
                <Button
                  type="button"
                  variant="outline"
                  className="h-auto min-h-14 w-full flex-col items-start gap-0.5 whitespace-normal py-2 text-left"
                  disabled={move.isPending}
                  onClick={() =>
                    move.mutate({ tableId: table.id }, { onSuccess: () => onMoved(table.name) })
                  }
                >
                  <span className="font-semibold">{table.name}</span>
                  <span className="text-muted-foreground text-xs">
                    {t("restaurant.order.move.seats", { count: table.seats })}
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        )}
        {move.isError && (
          <p
            role="alert"
            className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm"
          >
            {apiErrorMessage(t, move.error, "restaurant.order.move.failed")}
          </p>
        )}
        <div>
          <Button type="button" variant="outline" onClick={onClose} disabled={move.isPending}>
            {t("common.form.cancel")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/**
 * Cancelar la cuenta: el motivo es obligatorio. Al cancelarse, la mesa queda
 * libre y la pantalla muestra la cuenta cancelada, ya sin acciones.
 */
function CancelOrderConfirm({
  order,
  onClose,
}: {
  order: RestaurantOrderDetail;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const cancel = useCancelRestaurantOrder(order.id);
  const { clear } = useOrderNotice();
  const [reason, setReason] = useState("");
  return (
    <ConfirmDialog
      title={t("restaurant.order.cancel.title", { name: order.table.name })}
      body={t("restaurant.order.cancel.body")}
      confirmLabel={t("restaurant.order.cancel.confirm")}
      cancelLabel={t("restaurant.order.cancel.keep")}
      busy={cancel.isPending}
      confirmDisabled={reason.trim() === ""}
      error={
        cancel.isError
          ? apiErrorMessage(t, cancel.error, "restaurant.order.cancel.failed")
          : undefined
      }
      onConfirm={() =>
        cancel.mutate(
          { reason: reason.trim() },
          {
            onSuccess: () => {
              clear();
              onClose();
            },
          },
        )
      }
      onCancel={onClose}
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
