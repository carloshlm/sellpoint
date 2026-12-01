import {
  type Currency,
  formatMoney,
  type Locale,
  type PaymentMethod,
  parseMoneyInput,
} from "@sellpoint/shared";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { MoneyField } from "@/components/form/money-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { moneyInputError } from "@/lib/money";
import { tipCentsFor, tipPercentLabel, tipPercentsFor } from "@/lib/pos/tip";

/**
 * F10-TIPCALC (Carlos, 2026-12-01) — la calculadora de propina del cobro.
 *
 * «el sistema no debería registrar propinas […] sólo para que sepa cuanto debe
 * dar de cambio pero sólo debería ser informativo». Por eso nada de lo que se
 * elige aquí sale de la pantalla: el cobro que viaja al API, el ticket y el
 * corte son los mismos con y sin propina.
 *
 * Solo aparece cuando la propina se da en EFECTIVO:
 * - la cuenta en efectivo: sale directo, porque de ella depende el cambio;
 * - la cuenta con tarjeta o transferencia: solo si se marca «La propina la da
 *   en efectivo». Sin marcar, la propina va en la terminal y aquí no hay nada.
 *
 * El panel la monta con `key={method}`: cambiar el método de pago borra la
 * propina elegida y desmarca la casilla.
 */

type Eleccion = { kind: "none" } | { kind: "percent"; percent: number } | { kind: "other" };

interface TipCalculatorProps {
  method: PaymentMethod;
  /** El total de la cuenta, en centavos: la cifra del ticket. */
  totalCents: number;
  /** «Con cuánto paga» la cuenta en efectivo, en centavos; null si no hay un importe válido. */
  receivedCents: number | null;
  country: string | null;
  currency: Currency;
  locale: Locale;
}

/** Centavos de un importe tecleado; null si está vacío o mal escrito. */
function centavos(raw: string): number | null {
  if (moneyInputError(raw) !== null) return null;
  const importe = parseMoneyInput(raw);
  return importe === null ? null : Math.round(importe * 100);
}

export function TipCalculator({
  method,
  totalCents,
  receivedCents,
  country,
  currency,
  locale,
}: TipCalculatorProps) {
  const { t } = useTranslation();
  const [propinaEnEfectivo, setPropinaEnEfectivo] = useState(false);
  const [eleccion, setEleccion] = useState<Eleccion>({ kind: "none" });
  const [otra, setOtra] = useState("");
  const [pagaPropina, setPagaPropina] = useState("");

  const cuentaEnEfectivo = method === "cash";
  const dinero = (cents: number) => formatMoney(cents / 100, currency, locale);

  const errorOtra = eleccion.kind === "other" ? moneyInputError(otra) : null;
  const propinaCents =
    eleccion.kind === "percent"
      ? tipCentsFor(totalCents, eleccion.percent)
      : eleccion.kind === "other"
        ? (centavos(otra) ?? 0)
        : 0;
  const porcentaje =
    eleccion.kind === "percent"
      ? String(eleccion.percent)
      : tipPercentLabel(propinaCents, totalCents);

  // Lo que queda para devolver. Con la cuenta en efectivo, de lo recibido se
  // paga primero la cuenta (la regla de «Cobrar» no cambia) y luego la
  // propina; mientras lo recibido no cubra la cuenta, eso ya lo dice «Faltan».
  // Con tarjeta, el efectivo que se da es solo para la propina.
  const errorPagaPropina = cuentaEnEfectivo ? null : moneyInputError(pagaPropina);
  const pagado = cuentaEnEfectivo ? receivedCents : centavos(pagaPropina);
  const contra = cuentaEnEfectivo ? totalCents + propinaCents : propinaCents;
  const restante =
    propinaCents > 0 && pagado !== null && (!cuentaEnEfectivo || pagado >= totalCents)
      ? pagado - contra
      : null;

  const elegir = (nueva: Eleccion) => {
    setEleccion(nueva);
    if (nueva.kind !== "other") setOtra("");
  };

  const opciones = (
    <fieldset aria-label={t("pos.tip.group")}>
      <div className="flex flex-wrap gap-2">
        <Opcion activa={eleccion.kind === "none"} onClick={() => elegir({ kind: "none" })}>
          {t("pos.tip.none")}
        </Opcion>
        {tipPercentsFor(country).map((percent) => (
          <Opcion
            key={percent}
            activa={eleccion.kind === "percent" && eleccion.percent === percent}
            onClick={() => elegir({ kind: "percent", percent })}
          >
            {t("pos.tip.percent", { percent })}
          </Opcion>
        ))}
        <Opcion activa={eleccion.kind === "other"} onClick={() => elegir({ kind: "other" })}>
          {t("pos.tip.other")}
        </Opcion>
      </div>
    </fieldset>
  );

  const cuentas = (
    <>
      {eleccion.kind === "other" && (
        <MoneyField
          label={t("pos.tip.otherAmount")}
          value={otra}
          onChange={setOtra}
          error={errorOtra ? t(errorOtra) : undefined}
          autoFocus
        />
      )}
      {propinaCents > 0 && (
        <p className="flex justify-between text-sm" data-testid="tip-amount">
          <span>
            {porcentaje === null
              ? t("pos.tip.amountPlain")
              : t("pos.tip.amount", { percent: porcentaje })}
          </span>
          <span className="tabular-nums">{dinero(propinaCents)}</span>
        </p>
      )}
      {propinaCents > 0 && !cuentaEnEfectivo && (
        <MoneyField
          label={t("pos.tip.tipReceived")}
          value={pagaPropina}
          onChange={setPagaPropina}
          error={errorPagaPropina ? t(errorPagaPropina) : undefined}
        />
      )}
      {restante !== null && restante >= 0 && (
        <p className="flex justify-between font-semibold text-xl" data-testid="tip-change">
          <span>{cuentaEnEfectivo ? t("pos.tip.changeWithTip") : t("pos.tip.tipChange")}</span>
          <span className="tabular-nums">{dinero(restante)}</span>
        </p>
      )}
      {restante !== null && restante < 0 && (
        <p className="text-muted-foreground text-sm" data-testid="tip-short">
          {t("pos.tip.short", { amount: dinero(-restante) })}
        </p>
      )}
      {propinaCents > 0 && (
        // Si la propina se queda en el cajón, el corte marca un sobrante: el
        // esperado solo cuenta la venta.
        <p className="rounded-md bg-muted px-3 py-2 text-sm" data-testid="tip-note">
          {cuentaEnEfectivo
            ? t("pos.tip.drawerNote", { amount: dinero(totalCents) })
            : t("pos.tip.outsideDrawer")}
        </p>
      )}
    </>
  );

  if (cuentaEnEfectivo) {
    return (
      <fieldset className="flex flex-col gap-2" data-testid="tip-calculator">
        <legend className="mb-2 font-medium text-sm">{t("pos.tip.title")}</legend>
        {opciones}
        {cuentas}
      </fieldset>
    );
  }

  return (
    <div className="flex flex-col gap-2" data-testid="tip-calculator">
      <div className="flex items-center gap-2">
        <Checkbox
          id="tip-paid-in-cash"
          checked={propinaEnEfectivo}
          onCheckedChange={(checked) => setPropinaEnEfectivo(checked === true)}
        />
        <Label htmlFor="tip-paid-in-cash">{t("pos.tip.paidInCash")}</Label>
      </div>
      {propinaEnEfectivo && (
        <>
          {opciones}
          {cuentas}
        </>
      )}
    </div>
  );
}

function Opcion({
  activa,
  onClick,
  children,
}: {
  activa: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant={activa ? "default" : "outline"}
      aria-pressed={activa}
      className="h-10 flex-1"
      onClick={onClick}
    >
      {children}
    </Button>
  );
}
