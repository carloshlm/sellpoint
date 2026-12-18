import {
  type Currency,
  formatMoney,
  type Locale,
  type PaymentMethod,
  parseMoneyInput,
  tipCentsFor,
  tipPercentLabel,
  tipPercentsFor,
} from "@sellpoint/shared";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { MoneyField } from "@/components/form/money-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { moneyInputError } from "@/lib/money";

/**
 * F10-TIPS-REG — la propina del cobro. Antes (F10-TIPCALC) era solo una
 * calculadora de cambio; ahora la propina se registra: el panel la recibe por
 * `onChange` y viaja en el cobro como `tip: { amount, method }`.
 *
 * - Cuenta en efectivo: la propina se da en efectivo (`method: "cash"`) y de
 *   lo recibido se paga primero la cuenta y luego la propina.
 * - Tarjeta o transferencia: botones directo; con propina se pregunta «¿Cómo
 *   la da?» (por omisión con el mismo método de la cuenta, o en efectivo). En
 *   el mismo método se muestra el total que cobra la terminal.
 * - «Con cuánto paga la propina» es opcional y NO viaja: solo calcula el cambio.
 *
 * Cambiar `method` no borra la propina elegida: se queda y pasa al método
 * nuevo (con la cuenta en efectivo, en efectivo).
 *
 * F10-SPLITPAY — con varios métodos, `method` es el método con el que iría la
 * propina fuera del efectivo (tarjeta antes que transferencia), y las cuentas
 * se hacen sobre las partes: el total de la terminal es la parte con tarjeta
 * más la propina, y del efectivo recibido se paga primero la parte en
 * efectivo. Con un solo método las partes salen del total, como siempre.
 */

export interface TipChoice {
  /** Centavos enteros, siempre > 0. */
  cents: number;
  method: PaymentMethod;
}

/**
 * Lo que la calculadora le avisa al cobro: la propina elegida, `null` sin
 * propina, o `"invalid"` mientras el importe de «Otra» está mal escrito (el
 * cobro se bloquea, como con un descuento mal escrito: la propina tecleada no
 * se pierde en silencio).
 */
export type TipState = TipChoice | null | "invalid";

type Eleccion = { kind: "none" } | { kind: "percent"; percent: number } | { kind: "other" };

interface TipCalculatorProps {
  method: PaymentMethod;
  /** El total de la cuenta, en centavos: la cifra del ticket y la base del porcentaje. */
  totalCents: number;
  /**
   * F10-SPLITPAY — la parte de la cuenta en efectivo, en centavos. Por
   * omisión, el total si `method` es efectivo y 0 si no.
   */
  cashPartCents?: number;
  /**
   * F10-SPLITPAY — lo que cobra `method` sin la propina, en centavos. Por
   * omisión, el total (con un solo método, la terminal cobra la cuenta entera).
   */
  methodPartCents?: number;
  /** «Con cuánto paga» la cuenta en efectivo, en centavos; null si no hay un importe válido. */
  receivedCents: number | null;
  country: string | null;
  currency: Currency;
  locale: Locale;
  /** La propina elegida (null sin propina); se avisa en cada cambio. */
  onChange: (tip: TipState) => void;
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
  cashPartCents,
  methodPartCents,
  receivedCents,
  country,
  currency,
  locale,
  onChange,
}: TipCalculatorProps) {
  const { t } = useTranslation();
  const [enEfectivo, setEnEfectivo] = useState(false);
  const [eleccion, setEleccion] = useState<Eleccion>({ kind: "none" });
  const [otra, setOtra] = useState("");
  const [pagaPropina, setPagaPropina] = useState("");

  const cuentaEnEfectivo = method === "cash";
  const parteEfectivo = cashPartCents ?? (cuentaEnEfectivo ? totalCents : 0);
  const parteDelMetodo = methodPartCents ?? totalCents;
  // Hay efectivo de la cuenta en «Con cuánto paga»: lo recibido paga primero
  // esa parte y luego la propina.
  const conEfectivo = cuentaEnEfectivo || parteEfectivo > 0;
  const dinero = (cents: number) => formatMoney(cents / 100, currency, locale);

  const errorOtra = eleccion.kind === "other" ? moneyInputError(otra) : null;
  const propinaCents =
    eleccion.kind === "percent"
      ? tipCentsFor(totalCents, eleccion.percent)
      : eleccion.kind === "other"
        ? (centavos(otra) ?? 0)
        : 0;
  // Cómo se da: con la cuenta en efectivo, siempre en efectivo; con tarjeta o
  // transferencia, por omisión con el mismo método.
  const propinaEnEfectivo = cuentaEnEfectivo || enEfectivo;
  const metodoPropina: PaymentMethod = propinaEnEfectivo ? "cash" : method;
  useEffect(() => {
    onChange(
      errorOtra !== null
        ? "invalid"
        : propinaCents > 0
          ? { cents: propinaCents, method: metodoPropina }
          : null,
    );
  }, [errorOtra, propinaCents, metodoPropina, onChange]);
  const porcentaje =
    eleccion.kind === "percent"
      ? String(eleccion.percent)
      : tipPercentLabel(propinaCents, totalCents);

  // Lo que queda para devolver. Con la cuenta (o una parte) en efectivo, de lo
  // recibido se paga primero esa parte (la regla de «Cobrar» no cambia) y luego
  // la propina; mientras lo recibido no la cubra, eso ya lo dice «Faltan».
  // Sin efectivo en la cuenta, el efectivo que se da es solo para la propina.
  const errorPagaPropina = conEfectivo ? null : moneyInputError(pagaPropina);
  const pagado = conEfectivo ? receivedCents : centavos(pagaPropina);
  const contra = conEfectivo ? parteEfectivo + propinaCents : propinaCents;
  const restante =
    propinaCents > 0 &&
    propinaEnEfectivo &&
    pagado !== null &&
    (!conEfectivo || pagado >= parteEfectivo)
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
      {/* S10 (Carlos, 2026-12-01): «me gustaba más el checkbox de propina en
          efectivo». Sin marcar, la propina va con el mismo método que la cuenta. */}
      {propinaCents > 0 && !cuentaEnEfectivo && (
        <div className="flex items-center gap-2">
          <Checkbox
            id="tip-paid-in-cash"
            checked={enEfectivo}
            onCheckedChange={(checked) => setEnEfectivo(checked === true)}
          />
          <Label htmlFor="tip-paid-in-cash">{t("pos.tip.paidInCash")}</Label>
        </div>
      )}
      {propinaCents > 0 && !cuentaEnEfectivo && !enEfectivo && (
        <p className="flex justify-between font-semibold text-xl" data-testid="tip-terminal-total">
          <span>{method === "card" ? t("pos.tip.terminalTotal") : t("pos.tip.transferTotal")}</span>
          <span className="tabular-nums">{dinero(parteDelMetodo + propinaCents)}</span>
        </p>
      )}
      {propinaCents > 0 && propinaEnEfectivo && !conEfectivo && (
        <MoneyField
          label={t("pos.tip.tipReceived")}
          value={pagaPropina}
          onChange={setPagaPropina}
          error={errorPagaPropina ? t(errorPagaPropina) : undefined}
        />
      )}
      {restante !== null && restante >= 0 && (
        <p className="flex justify-between font-semibold text-xl" data-testid="tip-change">
          <span>{conEfectivo ? t("pos.tip.changeWithTip") : t("pos.tip.tipChange")}</span>
          <span className="tabular-nums">{dinero(restante)}</span>
        </p>
      )}
      {restante !== null && restante < 0 && (
        <p className="text-muted-foreground text-sm" data-testid="tip-short">
          {t("pos.tip.short", { amount: dinero(-restante) })}
        </p>
      )}
      {propinaCents > 0 && propinaEnEfectivo && (
        // Si la propina se queda en el cajón, el corte marca un sobrante: el
        // esperado solo cuenta la venta.
        <p className="rounded-md bg-muted px-3 py-2 text-sm" data-testid="tip-note">
          {conEfectivo
            ? t("pos.tip.drawerNote", { amount: dinero(parteEfectivo) })
            : t("pos.tip.outsideDrawer")}
        </p>
      )}
    </>
  );

  return (
    <fieldset className="flex flex-col gap-2" data-testid="tip-calculator">
      <legend className="mb-2 font-medium text-sm">{t("pos.tip.title")}</legend>
      {opciones}
      {cuentas}
    </fieldset>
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
