import { RESTAURANT_SEATS_MAX } from "@sellpoint/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { NumberField } from "@/components/form/number-field";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";

/** Cuántos botones de «cuántos son» se ofrecen, a lo más, antes de teclear el número. */
export const QUICK_GUESTS_MAX = 8;

/**
 * «¿Cuántas personas son?»: el molde de abrir una mesa (F9-RESTO-22) y de
 * cambiar las personas de su cuenta (F9-RESTO-35). Botones para los números
 * más comunes, que se tocan con una mano y mandan de inmediato, y el número
 * tecleado, de 1 a 30, para cuando son más. Quien lo usa decide qué hacer con
 * el número (`onPick`) y cuenta su error (`error`, ya traducido).
 */
export function GuestsForm({
  label,
  quick,
  current,
  submitLabel,
  pending,
  error,
  onPick,
  onCancel,
}: {
  /** El nombre del formulario; el mismo título del diálogo. */
  label: string;
  /** Cuántos botones: del 1 a este número. */
  quick: number;
  /** Las personas de hoy, si ya hay cuenta: su botón se ve marcado. */
  current?: number;
  submitLabel: string;
  pending: boolean;
  error: string | null;
  onPick: (guests: number) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [guests, setGuests] = useState("");
  const [guestsError, setGuestsError] = useState<string | undefined>(undefined);
  const rapidos = Array.from({ length: Math.min(quick, QUICK_GUESTS_MAX) }, (_, i) => i + 1);

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cuantos = /^\d+$/.test(guests) ? Number(guests) : null;
    if (cuantos === null || cuantos < 1 || cuantos > RESTAURANT_SEATS_MAX) {
      setGuestsError(t("restaurant.floor.open.guestsInvalid", { max: RESTAURANT_SEATS_MAX }));
      return;
    }
    onPick(cuantos);
  };

  return (
    <form onSubmit={submit} noValidate aria-label={label} className="flex flex-col gap-4">
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-2 text-sm">{t("restaurant.floor.open.howMany")}</legend>
        <div className="flex flex-wrap gap-2">
          {rapidos.map((n) => (
            <Button
              key={n}
              type="button"
              variant={n === current ? "default" : "outline"}
              aria-pressed={current === undefined ? undefined : n === current}
              className="h-11 min-w-11 text-base"
              disabled={pending}
              onClick={() => onPick(n)}
            >
              {n}
            </Button>
          ))}
        </div>
      </fieldset>
      <NumberField
        label={t("restaurant.floor.open.guests")}
        hint={t("restaurant.floor.open.guestsHint", { max: RESTAURANT_SEATS_MAX })}
        value={guests}
        error={guestsError}
        disabled={pending}
        onChange={(valor) => {
          setGuests(valor);
          setGuestsError(undefined);
        }}
      />
      {error && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button type="submit" disabled={pending}>
          {pending ? t("common.form.submitting") : submitLabel}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel} disabled={pending}>
          {t("common.form.cancel")}
        </Button>
      </DialogFooter>
    </form>
  );
}
