import {
  formatQuantityWithDecimals,
  RESTAURANT_LINE_NOTE_MAX,
  RESTAURANT_REASON_MAX,
  type RestaurantOrderLine,
  type RestaurantOrderLineUpdate,
} from "@sellpoint/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Money } from "@/components/common/money";
import { SelectField } from "@/components/form/select-field";
import { TextAreaField } from "@/components/form/text-area-field";
import { TextField } from "@/components/form/text-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RowAction } from "@/components/ui/row-action";
import { apiErrorMessage } from "@/lib/api-error-message";
import { useUpdateRestaurantLine, useVoidRestaurantLine } from "@/lib/restaurant/hooks";
import { cn } from "@/lib/utils";
import { useOrderNotice } from "./order-notice";
import { cantidadValida, QuantityStepper } from "./order-round";

/** Hasta cuántos decimales se lee una cantidad: «2», «0.25». */
const DECIMALES_DE_CANTIDAD = 3;

/** El valor del selector de persona para «Para compartir». */
const COMPARTIR = "shared";

const BADGE_DEL_RENGLON = {
  billing: "warning",
  charged: "success",
  voided: "default",
} as const satisfies Record<
  Exclude<RestaurantOrderLine["state"], "pending">,
  "warning" | "success" | "default"
>;

interface OrderLineItemProps {
  orderId: string;
  line: RestaurantOrderLine;
  /** Cuántas personas tiene la cuenta: las que se ofrecen en «Para quién». */
  guests: number;
  /** La cuenta se lleva por persona: corregir pregunta a quién va. */
  bySeat: boolean;
  /** Quien mira puede cambiar la cuenta (abierta, `restaurant:attend`, plan con escritura). */
  editable: boolean;
}

/**
 * F9-RESTO-23/24 — un renglón de la cuenta: cuánto, qué, la nota para la
 * cocina, su estado y lo que suma al estimado. Uno PENDIENTE se corrige
 * («Corregir»: cantidad, persona y nota) o se anula con su motivo («Anular»).
 * Lo que ya va en una cuenta por cobrar, lo cobrado y lo anulado se ven y no
 * se tocan (invariante 5): para cambiar uno por cobrar se rehace su cuenta.
 */
export function OrderLineItem({ orderId, line, guests, bySeat, editable }: OrderLineItemProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<"view" | "edit" | "void">("view");
  const anulado = line.state === "voided";
  const tocable = editable && line.state === "pending";

  return (
    <li data-testid={`restaurant-line-${line.id}`} className="flex flex-col gap-2 px-3 py-2">
      {mode === "edit" && tocable ? (
        <LineEditForm
          orderId={orderId}
          line={line}
          guests={guests}
          bySeat={bySeat}
          onDone={() => setMode("view")}
        />
      ) : (
        <>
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
          {tocable && mode === "view" && (
            <div className="-ml-2.5 flex flex-wrap gap-1">
              <RowAction intent="edit" onClick={() => setMode("edit")}>
                {t("restaurant.order.line.edit")}
              </RowAction>
              <RowAction intent="delete" onClick={() => setMode("void")}>
                {t("restaurant.order.line.void")}
              </RowAction>
            </div>
          )}
          {tocable && mode === "void" && (
            <VoidLineConfirm orderId={orderId} line={line} onDone={() => setMode("view")} />
          )}
        </>
      )}
    </li>
  );
}

/**
 * Corregir un renglón pendiente. Manda SOLO lo que cambió (`PATCH`): la
 * cantidad, a quién va (`null` = para compartir) y la nota (vacía = `null`,
 * la quita). Sin cambios, solo se cierra. Un rechazo del API (el renglón ya
 * entró en una cuenta por cobrar, por ejemplo) se ve aquí con su mensaje.
 */
function LineEditForm({
  orderId,
  line,
  guests,
  bySeat,
  onDone,
}: {
  orderId: string;
  line: RestaurantOrderLine;
  guests: number;
  bySeat: boolean;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const update = useUpdateRestaurantLine(orderId);
  const { clear } = useOrderNotice();
  const [quantity, setQuantity] = useState(
    formatQuantityWithDecimals(line.quantity, DECIMALES_DE_CANTIDAD),
  );
  const [seat, setSeat] = useState<number | null>(line.seat);
  const [note, setNote] = useState(line.note ?? "");
  const [cantidadMala, setCantidadMala] = useState(false);
  const personas = Array.from({ length: Math.max(guests, line.seat ?? 0) }, (_, i) => i + 1);

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cantidad = cantidadValida(quantity);
    // Un servicio se corrige en enteros (Carlos, 2026-12-19), pero solo se
    // revisa la cantidad que CAMBIA: uno que quedó pedido con decimales antes
    // de la regla conserva la suya al cambiar la nota o la persona.
    const cambiaCantidad = cantidad !== Number(line.quantity);
    if (
      cantidad === null ||
      (line.kind === "service" && cambiaCantidad && !Number.isInteger(cantidad))
    ) {
      setCantidadMala(true);
      return;
    }
    const nota = note.trim();
    const input: RestaurantOrderLineUpdate = {
      ...(cambiaCantidad && { quantity: cantidad }),
      ...(bySeat && seat !== line.seat && { seat }),
      ...(nota !== (line.note ?? "") && { note: nota === "" ? null : nota }),
    };
    if (Object.keys(input).length === 0) {
      onDone();
      return;
    }
    update.mutate(
      { lineId: line.id, input },
      {
        onSuccess: () => {
          clear();
          onDone();
        },
      },
    );
  };

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-label={t("restaurant.order.line.editTitle", { description: line.description })}
      className="flex flex-col gap-3"
    >
      <span className="break-words font-medium">{line.description}</span>
      <div className="grid gap-3 sm:grid-cols-2">
        <QuantityStepper
          value={quantity}
          wholeOnly={line.kind === "service"}
          invalid={cantidadMala}
          onChange={(valor) => {
            setQuantity(valor);
            setCantidadMala(false);
          }}
        />
        {bySeat && (
          <SelectField
            label={t("restaurant.order.round.seatLabel")}
            name="seat"
            value={seat === null ? COMPARTIR : String(seat)}
            options={[...personas, null].map((n) => ({
              value: n === null ? COMPARTIR : String(n),
              label:
                n === null ? t("restaurant.order.shared") : t("restaurant.order.seat", { seat: n }),
            }))}
            onChange={(event) =>
              setSeat(event.target.value === COMPARTIR ? null : Number(event.target.value))
            }
          />
        )}
      </div>
      <TextField
        label={t("restaurant.order.round.note")}
        name="note"
        maxLength={RESTAURANT_LINE_NOTE_MAX}
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      {update.isError && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm">
          {apiErrorMessage(t, update.error, "restaurant.order.line.editFailed")}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={update.isPending}>
          {update.isPending ? t("common.form.submitting") : t("common.form.save")}
        </Button>
        <Button type="button" variant="outline" onClick={onDone} disabled={update.isPending}>
          {t("common.form.cancel")}
        </Button>
      </div>
    </form>
  );
}

/** Anular un renglón: el motivo es obligatorio (el API responde 422 sin él). */
function VoidLineConfirm({
  orderId,
  line,
  onDone,
}: {
  orderId: string;
  line: RestaurantOrderLine;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const voidLine = useVoidRestaurantLine(orderId);
  const { clear } = useOrderNotice();
  const [reason, setReason] = useState("");
  return (
    <ConfirmDialog
      title={t("restaurant.order.line.voidTitle", { description: line.description })}
      body={t("restaurant.order.line.voidBody")}
      confirmLabel={t("restaurant.order.line.voidConfirm")}
      cancelLabel={t("common.form.cancel")}
      busy={voidLine.isPending}
      confirmDisabled={reason.trim() === ""}
      error={
        voidLine.isError
          ? apiErrorMessage(t, voidLine.error, "restaurant.order.line.voidFailed")
          : undefined
      }
      onConfirm={() =>
        voidLine.mutate(
          { lineId: line.id, input: { reason: reason.trim() } },
          {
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
