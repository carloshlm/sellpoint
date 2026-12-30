import {
  type Currency,
  discountCapCents,
  formatMoney,
  isDiscountCode,
  multiplyMoney,
  PAYMENT_METHODS,
  type PaymentMethod,
  parseMoneyInput,
  SALE_CHANNEL_REF_MAX,
} from "@sellpoint/shared";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { MoneyField } from "@/components/form/money-field";
import { SelectField } from "@/components/form/select-field";
import { TextField } from "@/components/form/text-field";
import { TipCalculator, type TipState } from "@/components/pos/tip-calculator";
import { Button } from "@/components/ui/button";
import type { ApiError } from "@/lib/api";
import { moneyInputError } from "@/lib/money";
import type { CreateSaleInput, Sale } from "@/lib/pos/api";
import { useActiveSaleChannels, useCreateSale } from "@/lib/pos/hooks";
import { useAuthStore } from "@/stores/auth.store";
import {
  aLineasDeVenta,
  conteoDelCarrito,
  impuestosDelCarrito,
  needsQuantity,
  subtotalDelCarrito,
  totalDelCarrito,
  useCartStore,
} from "@/stores/cart.store";

/**
 * F4-UI-02 — el cobro.
 *
 * ── La clave de idempotencia vive con el carrito, no con el clic ────────
 *
 * Es la decisión entera de este componente. `Idempotency-Key` sale de
 * `checkoutKeyFor` (cart.store): la misma mientras el carrito sea el mismo,
 * aunque se cierre y se vuelva a abrir el cobro o se recargue la página
 * (F10-SEC2-14). Generarla en el clic sería lo natural de escribir y no serviría para nada:
 * cada toque traería una clave distinta y el servidor cobraría dos veces, que
 * es exactamente lo que la cabecera vino a evitar.
 *
 * Con la clave estable, un doble tap devuelve la MISMA venta (200) y el cliente
 * paga una sola vez. La protección la garantiza un UNIQUE parcial en la base,
 * no este archivo — acá solo se le da a esa garantía la clave que necesita.
 *
 * ── El error del server NUNCA se traga ──────────────────────────────────
 *
 * Lección del confirm mudo de F3. Un rechazo por stock trae el `sku` culpable
 * en el cuerpo, así que se pinta SOBRE su renglón: en un carrito de ocho
 * líneas, «no hay suficiente existencia» sin decir cuál obliga al cajero a
 * revisarlas una por una con el cliente enfrente.
 *
 * ── La cotización que se cobra tal cual (F9-RESTO-40) ───────────────────
 *
 * Se cobra como llegó: sin «Aplicar descuento» y con el canal de la
 * cotización, que se ve pero no se cambia. Si aun así el servidor la rechaza
 * (`pos.quote_charge_as_is`), su mensaje se pinta como cualquier rechazo.
 *
 * ── Pagar con varios métodos (F10-SPLITPAY) ─────────────────────────────
 *
 * Los tres botones de «Cómo paga» no cambian: así salen en los videos. Debajo,
 * «Pagar con varios métodos» abre un importe por método. Tarjeta y
 * transferencia van por su importe exacto y juntas no pasan del total; el
 * efectivo cubre el resto y es el único que da cambio (en «Efectivo» se teclea
 * lo que entrega el cliente). Tocar uno de los tres botones regresa al cobro
 * de un solo método, que viaja idéntico al de siempre.
 */

/** Centavos de un importe tecleado; null si está vacío o mal escrito. */
function centavosDe(raw: string): number | null {
  if (moneyInputError(raw) !== null || parseMoneyInput(raw) === null) return null;
  return Math.round(multiplyMoney("1.00", raw.trim()) * 100);
}

/** Un pago de «Pagar con varios métodos», como viaja en el cobro. */
type PagoDelCobro = NonNullable<CreateSaleInput["payments"]>[number];

/** Un importe vacío por método, para «Pagar con varios métodos». */
const SIN_IMPORTES = Object.fromEntries(PAYMENT_METHODS.map((m) => [m, ""])) as Record<
  PaymentMethod,
  string
>;

/**
 * La venta cerrada, como la necesita la franja verde: el `id` para imprimir
 * su ticket y las anotaciones de los módulos para decirlas en voz alta.
 */
export type ClosedSale = Pick<Sale, "id" | "folio" | "annotations">;

interface CheckoutPanelProps {
  onDone: (venta: ClosedSale) => void;
  onCancel: () => void;
  /**
   * El descuento válido, en centavos, cada vez que cambia: el carrito de la
   * derecha lo resta para que los dos digan el mismo total.
   */
  onDiscountChange?: (cents: number) => void;
}

export function CheckoutPanel({ onDone, onCancel, onDiscountChange }: CheckoutPanelProps) {
  const { t } = useTranslation();
  const locale = useAuthStore((s) => s.user?.locale ?? "es");
  const currency = (useAuthStore((s) => s.user?.tenant.currency) ?? "MXN") as Currency;
  // F10-TIPCALC: la calculadora de propina, solo si el negocio la encendió.
  const conCalculadora = useAuthStore((s) => s.user?.tenant.showsTipCalculator ?? false);
  const country = useAuthStore((s) => s.user?.tenant.country ?? null);

  const lines = useCartStore((s) => s.lines);
  const conteo = conteoDelCarrito(lines);
  // Sin la parte que da cero, como el ticket.
  const lineaDeConteo = [
    `${t("pos.checkout.countLines")}: ${conteo.lines}`,
    ...(conteo.units === "0" ? [] : [`${t("pos.checkout.countUnits")}: ${conteo.units}`]),
    ...(conteo.services === "0" ? [] : [`${t("pos.checkout.countServices")}: ${conteo.services}`]),
  ].join(" · ");
  const quoteId = useCartStore((s) => s.quoteId);
  const talCual = useCartStore((s) => s.chargeAsIs);
  const clear = useCartStore((s) => s.clear);
  const marcarCulpable = useCartStore((s) => s.setErrorSku);

  const [method, setMethod] = useState<PaymentMethod>("cash");
  // F10-SPLITPAY: «Pagar con varios métodos» abierto, y lo tecleado por método.
  const [varios, setVarios] = useState(false);
  const [importes, setImportes] = useState<Record<PaymentMethod, string>>(SIN_IMPORTES);
  // F10-TIPS-REG: la propina elegida en la calculadora (null = sin propina).
  const [propina, setPropina] = useState<TipState>(null);
  const tipEfectiva = conCalculadora && propina !== "invalid" ? propina : null;
  // Un importe mal escrito en «Otra» bloquea «Cobrar» hasta corregirlo.
  const propinaInvalida = conCalculadora && propina === "invalid";

  // ── F10-CHANNEL-09: el canal de la venta ──────────────────────────────
  //
  // SOLO si el negocio tiene al menos un canal activo: sin canales, el cobro
  // es exactamente el de antes (ni un nodo más, ni un campo más en el POST).
  // El elegido vive en el carrito; al abrir el cobro, si no hay uno (o el
  // que hay ya no está activo), se propone el por omisión. Elegir un canal con
  // método de pago por omisión lo preselecciona: una aplicación que deposita
  // después va como Transferencia y no entra al efectivo de la caja.
  const { data: canales } = useActiveSaleChannels();
  const channelId = useCartStore((s) => s.channelId);
  const channelRef = useCartStore((s) => s.channelRef);
  const setChannel = useCartStore((s) => s.setChannel);
  const setChannelRef = useCartStore((s) => s.setChannelRef);
  const conCanales = canales !== undefined && canales.length > 0;
  const canal = canales?.find((c) => c.id === channelId) ?? null;
  const porOmision = canales?.find((c) => c.isDefault) ?? null;
  const propuesto = useRef(false);
  useEffect(() => {
    if (propuesto.current || canales === undefined) return;
    propuesto.current = true;
    const inicial = canales.find((c) => c.id === channelId) ?? porOmision;
    setChannel(inicial?.id ?? null);
    if (inicial?.defaultPaymentMethod) setMethod(inicial.defaultPaymentMethod);
  }, [canales, channelId, porOmision, setChannel]);
  const elegirCanal = (id: string) => {
    const nuevo = canales?.find((c) => c.id === id) ?? null;
    setChannel(nuevo?.id ?? null);
    if (nuevo?.defaultPaymentMethod) setMethod(nuevo.defaultPaymentMethod);
    setError(null);
  };
  const pideReferencia = canal?.kind === "delivery_app";
  const [recibido, setRecibido] = useState("");
  const [error, setError] = useState<string | null>(null);
  // F4-DISC: el descuento del ticket. Solo existe si el Admin configuró el
  // PIN; se captura como los demás importes y lo autoriza el servidor.
  const pinConfigurado = useAuthStore((s) => s.user?.tenant.discountCodeSetAt != null);
  // Una cotización tal cual no lleva descuento: el servidor la rechazaría.
  const ofreceDescuento = pinConfigurado && !talCual;
  const topePorcentaje = useAuthStore((s) => s.user?.tenant.discountMaxPercent ?? null);
  const [conDescuento, setConDescuento] = useState(false);
  const [descuento, setDescuento] = useState("");
  const [codigo, setCodigo] = useState("");
  const [motivo, setMotivo] = useState("");

  const cobrar = useCreateSale();

  // F10-SEC2-14: la llave del cobro vive con el carrito, no con este panel.
  const checkoutKeyFor = useCartStore((s) => s.checkoutKeyFor);
  const forgetCheckoutKey = useCartStore((s) => s.forgetCheckoutKey);

  // F4-TAX-17: se cobra el total CON impuesto (en `included` es el mismo
  // subtotal); el vuelto sale de ahí.
  const mode = useAuthStore((s) => s.user?.tenant.taxMode ?? "included");
  const subtotal = subtotalDelCarrito(lines);
  const subtotalCents = Math.round(subtotal * 100);
  const errorImporteDescuento = conDescuento ? moneyInputError(descuento) : null;
  const descuentoCents =
    conDescuento && errorImporteDescuento === null
      ? Math.round((parseMoneyInput(descuento) ?? 0) * 100)
      : 0;
  const tope = discountCapCents(
    subtotalCents,
    topePorcentaje === null ? null : Number(topePorcentaje),
  );
  const errorDescuento =
    errorImporteDescuento !== null
      ? t(errorImporteDescuento)
      : descuentoCents > subtotalCents
        ? t("pos.discount.exceedsSubtotal")
        : tope !== null && descuentoCents > tope
          ? t("pos.discount.exceedsLimit", { max: Number(topePorcentaje) })
          : undefined;
  const errorCodigo =
    conDescuento && descuentoCents > 0 && !isDiscountCode(codigo)
      ? t("pos.discount.codeInvalid")
      : undefined;
  // Lo que se resta del ticket: solo un descuento válido. El servidor lo
  // prorratea entre las líneas con la misma función que el carrito.
  const descuentoAplicado = conDescuento && errorDescuento === undefined ? descuentoCents : 0;
  // El carrito de la derecha calcula su propio total: sin este aviso seguía
  // en $500.00 mientras el cobro decía $450.00 (tutorial de descuentos,
  // 2026-12-16).
  useEffect(() => {
    onDiscountChange?.(descuentoAplicado);
  }, [descuentoAplicado, onDiscountChange]);
  // Un importe mal tecleado («5,5», más que el subtotal) o sin código NO se
  // descarta en silencio: bloquea Cobrar hasta que se corrija o se quite.
  const bloqueaDescuento =
    conDescuento && (errorDescuento !== undefined || errorCodigo !== undefined);
  const impuestos = impuestosDelCarrito(lines, mode, descuentoAplicado);
  const total = totalDelCarrito(lines, mode, descuentoAplicado);
  // «Con cuánto paga» se captura como los demás importes (Carlos, 2026-09-09):
  // símbolo y código de la moneda dentro del campo, dos decimales al salir y
  // la coma o las letras marcadas como error, no descartadas en silencio.
  const errorRecibido = moneyInputError(recibido);
  // El cambio se calcula con la misma aritmética entera que los totales: un
  // vuelto con `0.30000000000000004` es dinero que alguien tiene que contar.
  const recibidoNum =
    errorRecibido === null && parseMoneyInput(recibido) !== null
      ? multiplyMoney("1.00", recibido.trim())
      : 0;
  const vuelto = recibidoNum - total;

  // ── F10-SPLITPAY: las cuentas de «Pagar con varios métodos», en centavos ──
  const totalCents = Math.round(total * 100);
  const centsDe = (m: PaymentMethod) => (varios ? (centavosDe(importes[m]) ?? 0) : 0);
  const importeMalEscrito =
    varios && PAYMENT_METHODS.some((m) => moneyInputError(importes[m]) !== null);
  // Tarjeta y transferencia van por su importe exacto; el efectivo cubre el resto.
  const fueraDelEfectivo = PAYMENT_METHODS.filter((m) => m !== "cash").reduce(
    (suma, m) => suma + centsDe(m),
    0,
  );
  const pasaDelTotal = varios ? fueraDelEfectivo - totalCents : 0;
  const parteEfectivo = Math.max(0, totalCents - fueraDelEfectivo);
  const recibidoVarios = varios ? centavosDe(importes.cash) : null;
  const faltaVarios =
    varios && parteEfectivo > 0 ? Math.max(0, parteEfectivo - (recibidoVarios ?? 0)) : 0;
  // Los pagos en el orden del catálogo; un método en cero no viaja.
  const pagosVarios = PAYMENT_METHODS.flatMap((m): PagoDelCobro[] => {
    if (m === "cash") {
      return parteEfectivo > 0
        ? [
            {
              method: m,
              amount: parteEfectivo / 100,
              ...(recibidoVarios !== null && { received: recibidoVarios / 100 }),
            },
          ]
        : [];
    }
    const cents = centsDe(m);
    return cents > 0 ? [{ method: m, amount: cents / 100 }] : [];
  });
  // Con varios métodos, la propina que no va en efectivo va con el primero
  // que se usó fuera del efectivo (tarjeta antes que transferencia).
  const metodoDeLaPropina: PaymentMethod = varios
    ? (PAYMENT_METHODS.find((m) => m !== "cash" && centsDe(m) > 0) ?? "cash")
    : method;
  const bloqueaVarios =
    varios &&
    (importeMalEscrito || pasaDelTotal > 0 || faltaVarios > 0 || pagosVarios.length === 0);

  // El efectivo es el único método que exige cubrir el total: tarjeta y
  // transferencia se autorizan por su monto exacto fuera del sistema. Un
  // importe mal tecleado tampoco cubre nada.
  const faltaEfectivo =
    !varios && method === "cash" && (errorRecibido !== null || recibidoNum + 0.0001 < total);
  // Cuenta y propina en efectivo: lo recibido tiene que cubrir las dos (el API
  // lo rechaza si no). El «Faltan … para la propina» lo dice la calculadora.
  // F10-SPLITPAY: con varios métodos, lo recibido cubre la parte en efectivo
  // y la propina.
  const faltaPropina = varios
    ? tipEfectiva?.method === "cash" &&
      parteEfectivo > 0 &&
      (recibidoVarios ?? 0) < parteEfectivo + tipEfectiva.cents
    : method === "cash" &&
      tipEfectiva?.method === "cash" &&
      recibidoNum + 0.0001 < total + tipEfectiva.cents / 100;

  const ejecutar = () => {
    setError(null);
    marcarCulpable(null);
    const lineas = aLineasDeVenta(lines);
    // La misma llave mientras el carrito sea el mismo: un doble tap, o cerrar
    // y reabrir el cobro tras perder la señal, devuelve la venta que ya quedó.
    const idempotencyKey = checkoutKeyFor(JSON.stringify({ lineas, quoteId }));
    cobrar.mutate(
      {
        input: {
          // F10-SPLITPAY: con varios métodos viaja la lista de pagos; con uno,
          // el cobro de siempre.
          ...(varios ? { payments: pagosVarios } : { paymentMethod: method }),
          // F10-MANFIX-15: en efectivo viaja con cuánto pagó el cliente, para
          // que el ticket imprima Recibido y Cambio también al reimprimirse.
          // Lo escrito antes de cambiar a tarjeta no viaja: ahí no se recibe
          // nada que contar. El cambio no se manda: lo deriva el API.
          ...(!varios &&
            method === "cash" &&
            parseMoneyInput(recibido) !== null && { cashReceived: recibidoNum }),
          // F10-TIPS-REG: la propina solo viaja cuando la hay. Sin propina, el
          // cobro es idéntico al de antes. «Con cuánto paga la propina» no viaja.
          ...(tipEfectiva !== null && {
            tip: { amount: tipEfectiva.cents / 100, method: tipEfectiva.method },
          }),
          lines: lineas,
          ...(quoteId !== null && { quoteId }),
          // F10-CHANNEL-09: el canal solo viaja si el negocio tiene canales y
          // hay uno elegido; el número de pedido, solo con una aplicación.
          // B6-FIX-2: con una cotización tal cual no viaja ninguno: el servidor
          // hereda el de la cotización, aunque ya esté desactivado, y rechazaría
          // otro (el por omisión que la pantalla propone en ese caso).
          ...(!talCual && canal !== null && { channelId: canal.id }),
          ...(!talCual &&
            pideReferencia &&
            channelRef.trim() !== "" && { channelRef: channelRef.trim() }),
          ...(descuentoAplicado > 0 && {
            discount: {
              amount: descuentoAplicado / 100,
              code: codigo,
              ...(motivo.trim() !== "" && { reason: motivo.trim() }),
            },
          }),
        },
        idempotencyKey,
      },
      {
        onSuccess: (venta) => {
          // F10-SEC2-14: si se perdió la respuesta, el cajero revisó el
          // historial y anuló esa venta, el servidor devuelve la ANULADA para
          // la misma llave. No es un cobro: se olvida la llave y el siguiente
          // «Cobrar» registra una venta nueva.
          if (venta.status === "canceled") {
            forgetCheckoutKey();
            setError(t("pos.checkout.previousSaleCanceled"));
            return;
          }
          clear();
          onDone({ id: venta.id, folio: venta.folio, annotations: venta.annotations });
        },
        onError: (e: ApiError) => {
          // F10-SEC2-14: sin respuesta no se sabe si la venta quedó. En vez
          // de «Network Error», qué revisar y que reintentar no la duplica.
          setError(
            e.statusCode === 0
              ? t("pos.checkout.connectionLost")
              : e.message || t("pos.checkout.failed"),
          );
          // El renglón culpable. El server lo manda como DATO (`sku`) junto al
          // mensaje traducido, así que el carrito puede señalarlo sin parsear
          // texto — ver `stock-ledger.service.ts`.
          marcarCulpable((e as ApiError & { sku?: string }).sku ?? null);
        },
      },
    );
  };

  return (
    <section
      role="dialog"
      aria-label={t("pos.checkout.title")}
      data-testid="checkout-panel"
      className="flex flex-col gap-4 rounded-md border border-border bg-muted/40 p-4"
    >
      <h2 className="font-semibold text-lg">{t("pos.checkout.title")}</h2>
      {/* Filas, unidades y servicios (Carlos, 2026-11-16): discreto, arriba de
          los totales; la misma cuenta que el ticket puede imprimir. */}
      <p className="-mt-3 text-muted-foreground text-xs" data-testid="checkout-counts">
        {lineaDeConteo}
      </p>

      {mode === "excluded" && impuestos.byComponent.length > 0 && (
        <div className="flex flex-col gap-1 text-sm">
          <p className="flex justify-between">
            <span>{t("pos.cart.subtotal")}</span>
            <span className="tabular-nums">{formatMoney(impuestos.base, currency, locale)}</span>
          </p>
          {impuestos.byComponent.map((c) => (
            <p
              key={`${c.code}|${c.rate}`}
              className="flex justify-between"
              data-testid="checkout-tax"
            >
              <span>{c.name}</span>
              <span className="tabular-nums">{formatMoney(c.amount, currency, locale)}</span>
            </p>
          ))}
        </div>
      )}
      {descuentoAplicado > 0 && (
        <div className="flex flex-col gap-1 text-sm" data-testid="checkout-discount-lines">
          {mode !== "excluded" && (
            <p className="flex justify-between">
              <span>{t("pos.cart.subtotal")}</span>
              <span className="tabular-nums">{formatMoney(subtotal, currency, locale)}</span>
            </p>
          )}
          <p className="flex justify-between">
            <span>{t("pos.discount.line")}</span>
            <span className="tabular-nums">
              −{formatMoney(descuentoAplicado / 100, currency, locale)}
            </span>
          </p>
        </div>
      )}
      <p className="flex justify-between font-semibold text-xl">
        <span>{t("pos.checkout.total")}</span>
        <span className="tabular-nums" data-testid="checkout-total">
          {formatMoney(total, currency, locale)}
        </span>
      </p>
      {mode === "included" &&
        impuestos.byComponent
          .filter((c) => c.amount > 0)
          .map((c) => (
            <p
              key={`${c.code}|${c.rate}`}
              className="-mt-3 flex justify-between text-muted-foreground text-xs"
              data-testid="checkout-tax-included"
            >
              <span>{t("pos.cart.taxIncluded", { name: c.name })}</span>
              <span className="tabular-nums">{formatMoney(c.amount, currency, locale)}</span>
            </p>
          ))}

      {ofreceDescuento && (
        <div className="flex flex-col gap-3" data-testid="checkout-discount">
          {!conDescuento ? (
            <Button
              type="button"
              variant="outline"
              className="w-fit"
              onClick={() => setConDescuento(true)}
            >
              {t("pos.discount.apply")}
            </Button>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <MoneyField
                  label={t("pos.discount.amount")}
                  value={descuento}
                  onChange={setDescuento}
                  error={errorDescuento}
                  hint={
                    tope !== null
                      ? t("pos.discount.limitHint", { max: Number(topePorcentaje) })
                      : undefined
                  }
                  autoFocus
                />
                <TextField
                  label={t("pos.discount.code")}
                  type="password"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={8}
                  value={codigo}
                  onChange={(e) => {
                    setCodigo(e.target.value.replace(/\D/g, ""));
                    // El aviso es del intento que falló (p. ej. el código
                    // equivocado): corregir el código lo quita, como cambiar
                    // de método.
                    setError(null);
                  }}
                  error={errorCodigo}
                  hint={t("pos.discount.codeHint")}
                />
              </div>
              <TextField
                label={t("pos.discount.reason")}
                value={motivo}
                onChange={(e) => setMotivo(e.target.value)}
                maxLength={200}
              />
              <Button
                type="button"
                variant="ghost"
                className="w-fit text-destructive"
                onClick={() => {
                  setConDescuento(false);
                  setDescuento("");
                  setCodigo("");
                  setMotivo("");
                }}
              >
                {t("pos.discount.remove")}
              </Button>
            </>
          )}
        </div>
      )}

      {conCanales && (
        <div className="grid gap-3 sm:grid-cols-2" data-testid="checkout-channel">
          <SelectField
            label={t("pos.checkout.channel")}
            value={canal?.id ?? ""}
            // El de la cotización tal cual: se lee, no se cambia.
            disabled={talCual}
            onChange={(e) => elegirCanal(e.target.value)}
            options={[
              // «Sin canal» solo cuando no hay uno por omisión: con él, una
              // venta sin canal elegido toma el por omisión en el servidor.
              ...(porOmision === null ? [{ value: "", label: t("pos.checkout.channelNone") }] : []),
              ...canales.map((c) => ({ value: c.id, label: c.name })),
            ]}
          />
          {pideReferencia && (
            <TextField
              label={t("pos.checkout.channelRef")}
              hint={t("pos.checkout.channelRefHint")}
              value={channelRef}
              maxLength={SALE_CHANNEL_REF_MAX}
              onChange={(e) => setChannelRef(e.target.value)}
            />
          )}
        </div>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="font-medium text-sm">{t("pos.checkout.method")}</legend>
        <div className="flex flex-wrap gap-2">
          {PAYMENT_METHODS.map((m) => (
            <Button
              key={m}
              type="button"
              variant={!varios && m === method ? "default" : "outline"}
              aria-pressed={!varios && m === method}
              className="h-12 flex-1"
              onClick={() => {
                setMethod(m);
                // F10-SPLITPAY: un método regresa al cobro de un solo método.
                setVarios(false);
                setImportes(SIN_IMPORTES);
                setError(null);
              }}
            >
              {t(`pos.payment.${m}`)}
            </Button>
          ))}
        </div>
        {!varios && (
          <Button
            type="button"
            variant="link"
            className="h-auto w-fit p-0"
            data-testid="checkout-split-link"
            onClick={() => {
              setVarios(true);
              setError(null);
            }}
          >
            {t("pos.checkout.split")}
          </Button>
        )}
      </fieldset>

      {varios && (
        <div className="flex flex-col gap-2" data-testid="checkout-split">
          {PAYMENT_METHODS.map((m, i) => {
            const errorImporte = moneyInputError(importes[m]);
            return (
              <MoneyField
                key={m}
                label={t(`pos.payment.${m}`)}
                value={importes[m]}
                onChange={(valor) => setImportes((antes) => ({ ...antes, [m]: valor }))}
                error={errorImporte ? t(errorImporte) : undefined}
                hint={m === "cash" ? t("pos.checkout.splitCashHint") : undefined}
                autoFocus={i === 0}
              />
            );
          })}
          {pasaDelTotal > 0 ? (
            <p className="text-destructive text-sm" data-testid="checkout-split-over">
              {t("pos.checkout.splitOver", {
                amount: formatMoney(pasaDelTotal / 100, currency, locale),
              })}
            </p>
          ) : (
            parteEfectivo > 0 && (
              <>
                <p className="flex justify-between text-lg">
                  <span>{t("pos.checkout.change")}</span>
                  <span className="tabular-nums" data-testid="checkout-change">
                    {formatMoney(
                      Math.max(0, (recibidoVarios ?? 0) - parteEfectivo) / 100,
                      currency,
                      locale,
                    )}
                  </span>
                </p>
                {faltaVarios > 0 && (
                  <p className="text-muted-foreground text-sm" data-testid="checkout-missing">
                    {t("pos.checkout.missing", {
                      amount: formatMoney(faltaVarios / 100, currency, locale),
                    })}
                  </p>
                )}
              </>
            )
          )}
        </div>
      )}

      {!varios && method === "cash" && (
        <div className="flex flex-col gap-2">
          <MoneyField
            label={t("pos.checkout.received")}
            value={recibido}
            onChange={setRecibido}
            error={errorRecibido ? t(errorRecibido) : undefined}
            autoFocus
          />
          <p className="flex justify-between text-lg">
            <span>{t("pos.checkout.change")}</span>
            <span className="tabular-nums" data-testid="checkout-change">
              {/* Un vuelto negativo no se muestra como deuda: mientras no
                  alcance, lo que hay que ver es cuánto falta. */}
              {formatMoney(Math.max(0, vuelto), currency, locale)}
            </span>
          </p>
          {faltaEfectivo && (
            <p className="text-muted-foreground text-sm" data-testid="checkout-missing">
              {t("pos.checkout.missing", {
                amount: formatMoney(total - recibidoNum, currency, locale),
              })}
            </p>
          )}
        </div>
      )}

      {/* F10-TIPS-REG: la propina viaja en el cobro. Sin `key`: cambiar el
          método de pago, o abrir y cerrar «varios métodos», no la borra; la
          propina elegida se queda y pasa al método nuevo (con la cuenta en
          efectivo, en efectivo). Antes se borraba, y el cajero que elegía la
          propina antes que el método la perdía sin darse cuenta. */}
      {conCalculadora && (
        <TipCalculator
          method={metodoDeLaPropina}
          totalCents={totalCents}
          {...(varios && {
            cashPartCents: parteEfectivo,
            methodPartCents: metodoDeLaPropina === "cash" ? 0 : centsDe(metodoDeLaPropina),
          })}
          receivedCents={
            varios
              ? recibidoVarios
              : errorRecibido === null && parseMoneyInput(recibido) !== null
                ? Math.round(recibidoNum * 100)
                : null
          }
          country={country}
          currency={currency}
          locale={locale}
          onChange={setPropina}
        />
      )}

      {error !== null && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm">
          {error}
        </p>
      )}

      <div className="flex gap-2">
        <Button
          type="button"
          // El mismo «Cobrar» de la caja: el tema de la marca lo pinta de amarillo.
          data-skin="charge"
          className="h-12 flex-1"
          // `isPending` bloquea el segundo clic. Es la primera red, no la
          // única: la que de verdad impide el doble cobro es la clave de
          // idempotencia, porque un botón deshabilitado no sobrevive a un
          // recargar-y-reintentar.
          disabled={
            cobrar.isPending ||
            lines.length === 0 ||
            lines.some(needsQuantity) ||
            faltaEfectivo ||
            faltaPropina ||
            propinaInvalida ||
            bloqueaDescuento ||
            bloqueaVarios
          }
          onClick={ejecutar}
        >
          {cobrar.isPending ? t("common.form.submitting") : t("pos.checkout.charge")}
        </Button>
        <Button type="button" variant="outline" className="h-12" onClick={onCancel}>
          {t("common.form.cancel")}
        </Button>
      </div>
    </section>
  );
}
