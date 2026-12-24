import {
  RESTAURANT_REASON_MAX,
  type RestaurantOrderDetail,
  type RestaurantTable,
} from "@sellpoint/shared";
import type { TFunction } from "i18next";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { TextAreaField } from "@/components/form/text-area-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { SuccessNotice } from "@/components/ui/success-notice";
import { apiErrorMessage } from "@/lib/api-error-message";
import {
  useCancelRestaurantOrder,
  useJoinRestaurantTable,
  useMoveRestaurantOrder,
  useRestaurantTables,
  useUnjoinRestaurantTable,
} from "@/lib/restaurant/hooks";
import { orderTablesLabel } from "@/lib/restaurant/tables-label";
import { type OrderNotice, useOrderNotice } from "./order-notice";

/**
 * F9-RESTO-24 — lo que se hace con la cuenta entera: «Cambiar de mesa» (a una
 * libre de la misma sucursal) y «Cancelar la mesa» (con su motivo, solo si
 * nada se cobró). Cada rechazo del API se ve donde se pidió, con su mensaje.
 *
 * F9-RESTO-36 — «Unir mesa», cuando el cliente junta dos mesas, y la lista de
 * las mesas unidas, cada una con «Separar».
 *
 * F10-RESTO-CUENTAS — «Cancelar cuenta» pasó a «Cancelar la mesa», para no
 * confundirse con «Cancelar» de una cuenta por cobrar. Con alguna cuenta
 * cobrada ya no se puede: sale deshabilitado y dice por qué (lo que queda se
 * cancela cuenta por cuenta).
 */
export function OrderActions({ order }: { order: RestaurantOrderDetail }) {
  const { t } = useTranslation();
  const [moving, setMoving] = useState(false);
  const [joining, setJoining] = useState(false);
  const [separating, setSeparating] = useState<{ id: string; name: string } | null>(null);
  const [canceling, setCanceling] = useState(false);
  const { notice, show, clear } = useOrderNotice();
  const aviso = avisoDeMesas(t, notice);
  const joinedId = useId();
  const hasChargesId = useId();
  const conCobros = order.checks.some((check) => check.status === "charged");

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
          onClick={() => {
            clear("joined");
            setJoining(true);
          }}
        >
          {t("restaurant.order.join.open")}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="text-destructive hover:text-destructive"
          disabled={conCobros}
          aria-describedby={conCobros ? hasChargesId : undefined}
          onClick={() => setCanceling(true)}
        >
          {t("restaurant.order.cancel.open")}
        </Button>
      </div>
      {conCobros && (
        <p id={hasChargesId} className="text-muted-foreground text-sm">
          {t("restaurant.order.cancel.hasCharges")}
        </p>
      )}
      {order.joinedTables.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span id={joinedId} className="text-muted-foreground text-sm">
            {t("restaurant.order.join.list")}
          </span>
          <ul aria-labelledby={joinedId} className="flex flex-wrap items-center gap-2">
            {order.joinedTables.map((table) => (
              <li
                key={table.id}
                className="flex items-center gap-1 rounded-md border bg-card py-0.5 pr-0.5 pl-2.5 text-sm"
              >
                <span>{table.name}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={t("restaurant.order.join.separateAria", { name: table.name })}
                  onClick={() => setSeparating(table)}
                >
                  {t("restaurant.order.join.separate")}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {aviso !== null && <SuccessNotice>{aviso}</SuccessNotice>}
      {separating !== null && (
        <SeparateTableConfirm
          order={order}
          table={separating}
          onClose={() => setSeparating(null)}
          onSeparated={() => {
            setSeparating(null);
            show({ kind: "separated", table: separating.name });
          }}
        />
      )}
      {canceling && !conCobros && (
        <CancelOrderConfirm order={order} onClose={() => setCanceling(false)} />
      )}
      {joining && (
        <JoinTableDialog
          order={order}
          onClose={() => setJoining(false)}
          onJoined={(table, folio) => {
            setJoining(false);
            show({ kind: "joined", table, folio });
          }}
        />
      )}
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
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={move.isPending}>
            {t("common.form.cancel")}
          </Button>
        </DialogFooter>
      </div>
    </Dialog>
  );
}

/** El aviso de lo último que se hizo con las mesas de la cuenta, o `null` si el aviso es de otra cosa. */
function avisoDeMesas(t: TFunction, notice: OrderNotice | null): string | null {
  switch (notice?.kind) {
    case "moved":
      return t("restaurant.order.move.done", { name: notice.table });
    case "joined":
      return notice.folio === null
        ? t("restaurant.order.join.done", { name: notice.table })
        : t("restaurant.order.join.merged", { name: notice.table, folio: notice.folio });
    case "separated":
      return t("restaurant.order.join.separated", { name: notice.table });
    default:
      return null;
  }
}

/**
 * Lo que se puede unir a la cuenta, de SU sucursal: las mesas libres y las
 * ocupadas cuya cuenta todavía no pidió la cuenta (esa cuenta se suma a esta).
 * Fuera quedan la suya, las que ya pidieron la cuenta y las unidas a una
 * cuenta (a esta o a otra). Se filtra aquí aunque la consulta ya vaya por
 * sucursal: unir una mesa de otra sucursal sería un error del API (422).
 */
function joinableTables(
  order: RestaurantOrderDetail,
  tables: RestaurantTable[],
): RestaurantTable[] {
  const unidas = new Set(order.joinedTables.map((table) => table.id));
  return tables.filter(
    (table) =>
      table.warehouseId === order.warehouseId &&
      table.id !== order.table.id &&
      !unidas.has(table.id) &&
      table.joinedTo === null &&
      (table.state === "free" || (table.state === "occupied" && table.order !== null)),
  );
}

/**
 * «Unir mesa»: se toca la mesa y se confirma, porque unir una ocupada cancela
 * su cuenta y pasa lo pedido a esta. Si otro mesero la abrió o pidió su cuenta
 * en ese instante, el API responde 409 o 422 y su mensaje se ve aquí.
 */
function JoinTableDialog({
  order,
  onClose,
  onJoined,
}: {
  order: RestaurantOrderDetail;
  onClose: () => void;
  onJoined: (tableName: string, mergedFolio: string | null) => void;
}) {
  const { t } = useTranslation();
  const join = useJoinRestaurantTable(order.id);
  const tables = useRestaurantTables({ warehouseId: order.warehouseId, active: true });
  const [elegida, setElegida] = useState<RestaurantTable | null>(null);
  const unibles = joinableTables(order, tables.data ?? []);
  const folioQueSeSuma = elegida?.state === "occupied" ? (elegida.order?.folio ?? null) : null;

  return (
    <Dialog open onClose={onClose} title={t("restaurant.order.join.title")}>
      <div className="flex flex-col gap-4">
        {elegida === null ? (
          <>
            <p className="text-sm">
              {t("restaurant.order.join.body", { name: orderTablesLabel(order) })}
            </p>
            {tables.isError ? (
              <p role="alert" className="text-destructive text-sm">
                {apiErrorMessage(t, tables.error, "restaurant.floor.loadFailed")}
              </p>
            ) : tables.isPending ? (
              <p role="status" className="text-muted-foreground text-sm">
                {t("common.form.loading")}
              </p>
            ) : unibles.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t("restaurant.order.join.none")}</p>
            ) : (
              <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {unibles.map((table) => (
                  <li key={table.id}>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-auto min-h-14 w-full flex-col items-start gap-0.5 whitespace-normal py-2 text-left"
                      onClick={() => {
                        join.reset();
                        setElegida(table);
                      }}
                    >
                      <span className="font-semibold">{table.name}</span>
                      {table.order === null ? (
                        <span className="text-muted-foreground text-xs">
                          {t("restaurant.order.join.free", { count: table.seats })}
                        </span>
                      ) : (
                        <>
                          <span className="text-muted-foreground text-xs">
                            {table.order.folio} ·{" "}
                            {t("restaurant.order.guests", { count: table.order.guests })}
                          </span>
                          <span className="text-xs">{t("restaurant.order.join.mergeHint")}</span>
                        </>
                      )}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                {t("common.form.cancel")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <p className="text-sm">
              {folioQueSeSuma === null
                ? t("restaurant.order.join.confirmFree", { name: elegida.name })
                : t("restaurant.order.join.confirmMerge", {
                    name: elegida.name,
                    folio: folioQueSeSuma,
                  })}
            </p>
            {join.isError && (
              <p
                role="alert"
                className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm"
              >
                {apiErrorMessage(t, join.error, "restaurant.order.join.failed")}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                disabled={join.isPending}
                onClick={() =>
                  join.mutate(
                    { tableId: elegida.id },
                    { onSuccess: () => onJoined(elegida.name, folioQueSeSuma) },
                  )
                }
              >
                {join.isPending ? t("common.form.submitting") : t("restaurant.order.join.confirm")}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={join.isPending}
                onClick={() => {
                  join.reset();
                  setElegida(null);
                }}
              >
                {t("restaurant.order.join.back")}
              </Button>
            </DialogFooter>
          </>
        )}
      </div>
    </Dialog>
  );
}

/** «Separar»: la mesa queda libre; lo que se pidió se queda en esta cuenta. */
function SeparateTableConfirm({
  order,
  table,
  onClose,
  onSeparated,
}: {
  order: RestaurantOrderDetail;
  table: { id: string; name: string };
  onClose: () => void;
  onSeparated: () => void;
}) {
  const { t } = useTranslation();
  const unjoin = useUnjoinRestaurantTable(order.id);
  return (
    <ConfirmDialog
      title={t("restaurant.order.join.separateTitle", { name: table.name })}
      body={t("restaurant.order.join.separateBody", { name: table.name })}
      confirmLabel={t("restaurant.order.join.separateConfirm")}
      cancelLabel={t("restaurant.order.join.separateKeep")}
      busy={unjoin.isPending}
      error={
        unjoin.isError
          ? apiErrorMessage(t, unjoin.error, "restaurant.order.join.separateFailed")
          : undefined
      }
      onConfirm={() => unjoin.mutate(table.id, { onSuccess: onSeparated })}
      onCancel={onClose}
    />
  );
}

/**
 * Cancelar la mesa: el motivo es obligatorio. Al cancelarse, la mesa queda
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
