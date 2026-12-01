import {
  findCustomSplitProblem,
  formatQuantityWithDecimals,
  RESTAURANT_CHECK_LABEL_MAX,
  RESTAURANT_CHECKS_MAX,
  type RestaurantOrderDetail,
  type RestaurantOrderLine,
  type RestaurantSplitInput,
} from "@sellpoint/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SelectField } from "@/components/form/select-field";
import { TextField } from "@/components/form/text-field";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { apiErrorMessage } from "@/lib/api-error-message";
import { useSplitRestaurantOrder } from "@/lib/restaurant/hooks";

type Modo = RestaurantSplitInput["mode"];

/** Una cuenta que se arma a mano: su clave en la pantalla y, si se quiere, a nombre de quién. */
interface CuentaArmada {
  key: string;
  label: string;
}

let siguienteClave = 0;
const cuentaNueva = (): CuentaArmada => {
  siguienteClave += 1;
  return { key: `check-${siguienteClave}`, label: "" };
};

/**
 * F9-RESTO-25 — «Pedir la cuenta»: cómo se cobra lo pendiente.
 *
 * - **Una sola cuenta**: todo lo pendiente en una.
 * - **Una por persona**: una cuenta por cada persona con algo pendiente; lo
 *   de compartir se cobra a quien diga «Lo compartido se cobra a…». Sin nada
 *   pendiente a nombre de una persona, no se ofrece.
 * - **Armar las cuentas**: cada renglón se mueve a una cuenta («Va en») y
 *   cada cuenta se nombra si se quiere. No deja confirmar mientras quede un
 *   renglón sin cuenta (`findCustomSplitProblem`, la misma regla del API);
 *   una cuenta sin renglones no se pide.
 *
 * El API emite una cotización `COT-` por cada cuenta, y al terminar se avisa
 * con qué folios se cobran en la caja. Un rechazo (algo que se agotó, por
 * ejemplo) se ve aquí con su mensaje.
 */
export function SplitDialog({
  order,
  onClose,
  onSplit,
}: {
  order: RestaurantOrderDetail;
  onClose: () => void;
  /** Los folios de las cuentas por cobrar que se acaban de pedir. */
  onSplit: (folios: string[]) => void;
}) {
  const { t } = useTranslation();
  const split = useSplitRestaurantOrder(order.id);
  const pendientes = order.seats.flatMap((group) =>
    group.lines.filter((line) => line.state === "pending"),
  );
  const personas = [
    ...new Set(pendientes.flatMap((line) => (line.seat === null ? [] : [line.seat]))),
  ].sort((a, b) => a - b);
  const hayCompartido = pendientes.some((line) => line.seat === null);

  const [modo, setModo] = useState<Modo>("single");
  const [compartidoA, setCompartidoA] = useState<number | undefined>(personas[0]);
  const [cuentas, setCuentas] = useState<CuentaArmada[]>(() => [cuentaNueva(), cuentaNueva()]);
  const [vaEn, setVaEn] = useState<Record<string, string>>({});

  const nombreDeCuenta = (indice: number, label: string) => {
    const numero = t("restaurant.order.split.checkName", { n: indice + 1 });
    return label.trim() === "" ? numero : `${numero} · ${label.trim()}`;
  };

  const armadas = cuentas
    .map((cuenta) => ({
      label: cuenta.label.trim(),
      lineIds: pendientes.filter((line) => vaEn[line.id] === cuenta.key).map((line) => line.id),
    }))
    .filter((cuenta) => cuenta.lineIds.length > 0);
  const problema =
    modo === "custom"
      ? findCustomSplitProblem(
          armadas,
          pendientes.map((line) => line.id),
        )
      : null;

  const cuerpo = (): RestaurantSplitInput => {
    if (modo === "by_seat") {
      return {
        mode: "by_seat",
        ...(hayCompartido && compartidoA !== undefined && { sharedToSeat: compartidoA }),
      };
    }
    if (modo === "custom") {
      return {
        mode: "custom",
        checks: armadas.map((cuenta) => ({
          ...(cuenta.label !== "" && { label: cuenta.label }),
          lineIds: cuenta.lineIds,
        })),
      };
    }
    return { mode: "single" };
  };

  const confirmar = () => {
    const antes = new Set(order.checks.map((check) => check.id));
    split.mutate(cuerpo(), {
      onSuccess: (detail) =>
        onSplit(
          detail.checks
            .filter((check) => check.status === "pending" && !antes.has(check.id))
            .map((check) => check.folio),
        ),
    });
  };

  const quitarCuenta = (key: string) => {
    setCuentas((previas) => previas.filter((cuenta) => cuenta.key !== key));
    setVaEn((previo) =>
      Object.fromEntries(Object.entries(previo).filter(([, destino]) => destino !== key)),
    );
  };

  const modos: Modo[] =
    personas.length > 0 ? ["single", "by_seat", "custom"] : ["single", "custom"];

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("restaurant.order.split.title")}
      // Un formulario: un clic fuera o un Escape perderían lo armado (F10-RESTO-CUENTAS).
      closeOnOutside={false}
    >
      <div className="flex flex-col gap-4">
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-2 text-sm">{t("restaurant.order.split.how")}</legend>
          <div className="flex flex-wrap gap-2">
            {modos.map((m) => (
              <Button
                key={m}
                type="button"
                variant={modo === m ? "default" : "outline"}
                aria-pressed={modo === m}
                className="h-10"
                onClick={() => {
                  setModo(m);
                  split.reset();
                }}
              >
                {t(`restaurant.order.split.mode.${m}`)}
              </Button>
            ))}
          </div>
        </fieldset>

        {modo === "single" && (
          <p className="text-muted-foreground text-sm">{t("restaurant.order.split.singleHint")}</p>
        )}

        {modo === "by_seat" && (
          <div className="flex flex-col gap-3">
            <p className="text-muted-foreground text-sm">
              {t("restaurant.order.split.bySeatHint", { count: personas.length })}
            </p>
            {hayCompartido && (
              <SelectField
                label={t("restaurant.order.split.sharedTo")}
                name="sharedToSeat"
                className="sm:max-w-xs"
                value={String(compartidoA ?? "")}
                options={personas.map((seat) => ({
                  value: String(seat),
                  label: t("restaurant.order.seat", { seat }),
                }))}
                onChange={(event) => setCompartidoA(Number(event.target.value))}
              />
            )}
          </div>
        )}

        {modo === "custom" && (
          <div className="flex flex-col gap-4">
            <p className="text-muted-foreground text-sm">
              {t("restaurant.order.split.customHint")}
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              {cuentas.map((cuenta, indice) => (
                <div key={cuenta.key} className="flex items-end gap-2">
                  <TextField
                    label={t("restaurant.order.split.checkLabel", { n: indice + 1 })}
                    name="checkLabel"
                    className="min-w-0 flex-1"
                    placeholder={t("restaurant.order.split.checkLabelPlaceholder")}
                    maxLength={RESTAURANT_CHECK_LABEL_MAX}
                    value={cuenta.label}
                    onChange={(event) =>
                      setCuentas((previas) =>
                        previas.map((c) =>
                          c.key === cuenta.key ? { ...c, label: event.target.value } : c,
                        ),
                      )
                    }
                  />
                  {cuentas.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="mb-1 text-destructive hover:text-destructive"
                      aria-label={t("restaurant.order.split.removeCheck", { n: indice + 1 })}
                      onClick={() => quitarCuenta(cuenta.key)}
                    >
                      {t("restaurant.order.round.remove")}
                    </Button>
                  )}
                </div>
              ))}
            </div>
            {cuentas.length < RESTAURANT_CHECKS_MAX && (
              <Button
                type="button"
                variant="outline"
                className="self-start"
                onClick={() => setCuentas((previas) => [...previas, cuentaNueva()])}
              >
                {t("restaurant.order.split.addCheck")}
              </Button>
            )}
            <ul className="flex flex-col divide-y rounded-lg border">
              {pendientes.map((line) => (
                <SplitLine
                  key={line.id}
                  line={line}
                  value={vaEn[line.id] ?? ""}
                  options={cuentas.map((cuenta, indice) => ({
                    value: cuenta.key,
                    label: nombreDeCuenta(indice, cuenta.label),
                  }))}
                  onChange={(destino) => setVaEn((previo) => ({ ...previo, [line.id]: destino }))}
                />
              ))}
            </ul>
            {problema?.problem === "unassigned_lines" && (
              <p className="text-destructive text-sm">
                {t("restaurant.order.split.unassigned", { count: problema.lineIds.length })}
              </p>
            )}
          </div>
        )}

        {split.isError && (
          <p
            role="alert"
            className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm"
          >
            {apiErrorMessage(t, split.error, "restaurant.order.split.failed")}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            className="h-11"
            disabled={split.isPending || problema !== null}
            onClick={confirmar}
          >
            {split.isPending ? t("common.form.submitting") : t("restaurant.order.split.submit")}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-11"
            onClick={onClose}
            disabled={split.isPending}
          >
            {t("common.form.cancel")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** Un renglón pendiente y la cuenta en la que va («Sin cuenta» mientras no se elige). */
function SplitLine({
  line,
  value,
  options,
  onChange,
}: {
  line: RestaurantOrderLine;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <li
      data-testid={`restaurant-split-line-${line.id}`}
      className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-end sm:justify-between"
    >
      <span className="flex min-w-0 flex-col">
        <span className="break-words">
          <span className="font-semibold tabular-nums">
            {formatQuantityWithDecimals(line.quantity, 3)}
          </span>{" "}
          × {line.description}
        </span>
        <span className="text-muted-foreground text-xs">
          {line.seat === null
            ? t("restaurant.order.shared")
            : t("restaurant.order.seat", { seat: line.seat })}
        </span>
      </span>
      <SelectField
        label={t("restaurant.order.split.goesIn")}
        name="goesIn"
        className="sm:w-56"
        value={value}
        options={[{ value: "", label: t("restaurant.order.split.noCheck") }, ...options]}
        onChange={(event) => onChange(event.target.value)}
      />
    </li>
  );
}
