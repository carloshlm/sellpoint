import { type Currency, captureHint, formatMoney, formatSoldQuantity } from "@sellpoint/shared";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Numpad } from "@/components/pos/numpad";
import { Button } from "@/components/ui/button";
import { useAuthStore } from "@/stores/auth.store";
import {
  type CartLine,
  excedeElStock,
  impuestosDelCarrito,
  needsQuantity,
  precioDeLinea,
  subtotalDelCarrito,
  totalDeLinea,
  totalDelCarrito,
  useCartStore,
} from "@/stores/cart.store";

/**
 * F4-CART-02/03 — el carrito en pantalla.
 *
 * Cada renglón trae **su selector de presentación inline**: cambiar de "Pieza"
 * a "Caja ×12" es una operación de mostrador, no un motivo para borrar la línea
 * y volver a buscar el producto.
 *
 * El numpad aparece sobre la línea SELECCIONADA y obedece a la presentación de
 * esa línea: en una entera, el punto no existe.
 *
 * F9-RESTO-40 — con una cotización que se cobra «tal cual», los renglones se
 * leen pero no se tocan: sin «×», sin teclado, sin cambio de presentación y
 * sin «Vaciar carrito» (lo hace «Soltar la cotización», en el aviso de la
 * izquierda).
 */
export function CartPanel({
  discountCents = 0,
}: {
  /**
   * El descuento válido del cobro abierto, en centavos. El total del carrito
   * lo resta para decir lo mismo que el cobro. Fuera del cobro es 0.
   */
  discountCents?: number;
} = {}) {
  const { t } = useTranslation();
  const lines = useCartStore((s) => s.lines);
  const [seleccionada, setSeleccionada] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [vaciando, setVaciando] = useState(false);
  const lastAdded = useCartStore((s) => s.lastAdded);
  const talCual = useCartStore((s) => s.chargeAsIs);

  // Con el teclado abierto, la selección pasa al producto que se acaba de
  // escanear o agregar (Carlos, 2026-11-01): quedarse en el anterior hacía que
  // el teclado le cambiara la cantidad al renglón equivocado. Con el teclado
  // cerrado no se abre solo: taparía media pantalla en cada escaneo.
  useEffect(() => {
    if (lastAdded === null) return;
    setSeleccionada((actual) => (actual === null ? null : lastAdded.key));
    setAviso(null);
  }, [lastAdded]);

  if (lines.length === 0) {
    return (
      <p className="text-muted-foreground text-sm" data-testid="cart-empty">
        {t("pos.cart.empty")}
      </p>
    );
  }

  const activa = talCual ? null : (lines.find((l) => l.key === seleccionada) ?? null);
  const missing = lines.find(needsQuantity);

  return (
    <section className="flex flex-col gap-3" data-testid="cart-panel">
      <ul className="flex flex-col gap-2">
        {lines.map((line) => (
          <CartLineRow
            key={line.key}
            line={line}
            selected={line.key === seleccionada}
            locked={talCual}
            onSelect={() => {
              setAviso(null);
              // Tocar la línea YA seleccionada cierra el teclado: es el gesto
              // que uno intenta primero, y sin esto la pantalla parece
              // trabada (Carlos, 2026-08-24). Tocar OTRA línea cambia de
              // línea sin cerrar — se sigue capturando.
              setSeleccionada((actual) => (actual === line.key ? null : line.key));
            }}
          />
        ))}
      </ul>

      {/* El carrito sobrevive a una recarga y dura el turno (Carlos,
          2026-11-01): limpiarlo completo es una acción explícita, con
          confirmación — veinte productos quitados por un clic de más se
          vuelven a escanear con el cliente enfrente. */}
      {!talCual && (
        <Button
          variant="ghost"
          size="sm"
          className="self-end text-muted-foreground"
          onClick={() => setVaciando(true)}
        >
          {t("pos.cart.clear")}
        </Button>
      )}
      {vaciando && (
        <ConfirmDialog
          title={t("pos.cart.clearTitle")}
          body={t("pos.cart.clearBody", { count: lines.length })}
          confirmLabel={t("pos.cart.clearConfirm")}
          cancelLabel={t("common.form.cancel")}
          onConfirm={() => {
            useCartStore.getState().clear();
            setSeleccionada(null);
            setAviso(null);
            setVaciando(false);
          }}
          onCancel={() => setVaciando(false)}
        />
      )}

      <Totals lines={lines} discountCents={discountCents} />

      {activa !== null && (
        <>
          {/* El teclado ocupa media pantalla y tapa el carrito: hace falta una
              salida EXPLÍCITA además del gesto de tocar la línea otra vez —
              un gesto que nadie descubre si no se lo cuentan. */}
          <Button
            variant="ghost"
            size="sm"
            className="self-end"
            onClick={() => setSeleccionada(null)}
          >
            {t("pos.cart.hideNumpad")}
          </Button>
          {/* Un teclado por renglón (`key`): lo tecleado en gramos es de SU
              renglón, y al pasar a otro se vuelve a leer la unidad recordada
              (F10-BULK-05). */}
          <Numpad
            key={activa.key}
            value={activa.quantity}
            allowFractional={admiteDecimales(activa)}
            baseUnit={activa.type === "product" ? activa.baseUnit : undefined}
            atBasePresentation={enPresentacionBase(activa)}
            hint={aviso}
            onHint={setAviso}
            onChange={(v) => useCartStore.getState().setQuantity(activa.key, v)}
          />
        </>
      )}

      {/* Por qué no se puede cobrar, junto al botón: en un carrito largo el
          renglón puede quedar fuera de la vista. Va debajo del teclado para
          que las teclas no se muevan al borrar una cantidad. */}
      {missing !== undefined && (
        <p role="status" className="break-words text-sm" data-testid="cart-missing-quantity">
          {t("pos.cart.missingQuantity", {
            name: missing.type === "concept" ? missing.description : missing.name,
          })}
        </p>
      )}
    </section>
  );
}

/**
 * ¿La línea admite decimales?
 *
 * Lo decide la PRESENTACIÓN, no el producto: un producto que se vende a granel
 * puede tener también una presentación "Bolsa ×1" que solo se lleva entera. El
 * server ya derivó `allowFractionalInput` de la categoría de la unidad; acá
 * solo se lee.
 *
 * ── Un servicio va en ENTEROS (Carlos, 2026-08-24) ──────────────────────
 *
 * Acá decía «un servicio admite decimales: media hora de consulta es media
 * hora», y suena razonable — pero un servicio en este modelo NO tiene unidad:
 * solo código, nombre y precio. Sin unidad no hay forma de distinguir «hora
 * de consulta» de «impresión», y Carlos vio 1.7 impresiones en el carrito.
 * Enteros es lo coherente con el modelo que existe; el día que un servicio se
 * cobre por fracción, la respuesta es un campo SUYO —como
 * `allowFractionalInput` en las presentaciones— y no un permiso general.
 */
function admiteDecimales(line: CartLine): boolean {
  if (line.type === "service" || line.type === "concept") {
    return false;
  }
  return (
    line.presentations.find((p) => p.id === line.presentationId)?.allowFractionalInput ?? false
  );
}

/**
 * F10-BULK-05 — ¿El renglón está en la presentación BASE del producto? Solo
 * ahí se escribe en gramos y se pinta «(250 g)»: en «Bolsa 10 Kg» la cantidad
 * son bolsas. Factor 1 no basta (Carlos, 2026-11-25): «Bolsa 1 Kg» también
 * vale 1 y lleva su propio código; con «g» recordado, escanearla y teclear
 * «2» vendía 2 g en vez de 2 bolsas. Lo dice el API con `isBase`. Un servicio
 * o un concepto no tienen unidad.
 */
function enPresentacionBase(line: CartLine): boolean {
  if (line.type !== "product") {
    return false;
  }
  return line.presentations.find((p) => p.id === line.presentationId)?.isBase === true;
}

function CartLineRow({
  line,
  selected,
  locked,
  onSelect,
}: {
  line: CartLine;
  selected: boolean;
  /** F9-RESTO-40: el renglón de una cotización tal cual se lee, no se toca. */
  locked: boolean;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  const locale = useAuthStore((s) => s.user?.locale ?? "es");
  const currency = (useAuthStore((s) => s.user?.tenant.currency) ?? "MXN") as Currency;
  const setPresentation = useCartStore((s) => s.setPresentation);
  const remove = useCartStore((s) => s.remove);
  const errorSku = useCartStore((s) => s.errorSku);

  /**
   * El DESTELLO (2026-08-23): con el escaneo continuo, pasar el mismo
   * producto sube la cantidad «pero no es muy claro el cambio» (Carlos). La
   * vibración dice que el escáner LEYÓ; esto dice QUÉ cambió — la línea nueva
   * o la que incrementó. El efecto depende de la cantidad: se dispara al
   * montar (línea nueva) y en cada incremento, y se apaga solo — un resaltado
   * que se queda deja de señalar.
   */
  const [destello, setDestello] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: la cantidad es el GATILLO, no una lectura — el efecto se dispara con cada cambio de `line.quantity` aunque el cuerpo no la use
  useEffect(() => {
    setDestello(true);
    const temporizador = setTimeout(() => setDestello(false), 800);
    return () => clearTimeout(temporizador);
  }, [line.quantity]);

  const falta = excedeElStock(line);
  // El rechazo del servidor cae SOBRE su renglón (F4-UI-02). En un carrito de
  // ocho líneas, un «no hay suficiente existencia» que no señala cuál obliga a
  // revisarlas una por una con el cliente enfrente.
  // Un concepto no tiene SKU ni código: el servidor no lo rechaza por renglón.
  const codigoDeLinea =
    line.type === "product" ? line.sku : line.type === "service" ? line.code : null;
  const rechazada = errorSku !== null && errorSku === codigoDeLinea;
  // F10-NOPRICE-02: un producto sin precio no se cobra (el API lo rechaza);
  // pintar «$0.00» lo haría pasar por un precio. Solo productos: un servicio
  // sin precio se sigue cobrando en cero.
  const sinPrecio = line.type === "product" && precioDeLinea(line) === null;
  // Sin cantidad no se cobra. Mientras se escribe no se marca: para cambiar 1
  // por 3 primero se borra el 1, y el rojo parpadearía en cada cambio.
  const missingQuantity = !selected && needsQuantity(line);
  // F10-BULK-05: «0.250 kilogramos (250 g)». La cantidad sigue en kilos; la
  // pista dice los gramos que se pesaron. Solo en la presentación base.
  const pista =
    line.type === "product" && enPresentacionBase(line)
      ? captureHint(line.quantity, line.baseUnit, locale)
      : null;

  return (
    <li
      // `transition-colors` hace el apagado: el fondo del destello no
      // desaparece de golpe, se desvanece. El rechazo del servidor GANA — un
      // destello encima de un error taparía justo lo que hay que ver.
      className={`flex flex-col gap-1 rounded-md border p-2 transition-colors duration-700 ${
        rechazada || missingQuantity
          ? "border-destructive bg-destructive/5"
          : selected
            ? "border-primary"
            : ""
      } ${destello && !rechazada && !missingQuantity ? "bg-primary/15" : ""}`}
      data-testid={`cart-line-${line.key}`}
      {...(rechazada && { "data-rejected": "true" })}
      {...(missingQuantity && { "data-missing-quantity": "true" })}
      {...(destello && { "data-flash": "true" })}
    >
      <div className="flex items-center justify-between gap-2">
        {/* Un nombre largo sin espacios («Ampicilina/metamizol/…») se parte:
            entero, empujaba el importe y el «×» fuera de la pantalla y el
            producto no se podía quitar (un cliente, 2026-12-29). El mínimo
            evita que una presentación larga lo deje en una letra por renglón. */}
        <button
          type="button"
          className="min-w-24 flex-1 break-words text-left"
          disabled={locked}
          onClick={onSelect}
        >
          <span className="font-medium">
            {line.type === "concept" ? line.description : line.name}
          </span>
          <span className="block text-muted-foreground text-xs">
            {codigoDeLinea !== null && `${codigoDeLinea} · `}
            {sinPrecio ? (
              <span className="text-destructive">{t("pos.cart.noPrice")}</span>
            ) : (
              formatMoney(Number(precioDeLinea(line) ?? 0), currency, locale)
            )}
          </span>
        </button>

        {/* Cantidad e importe también ABREN el teclado: la cantidad es
            justamente lo que se va a cambiar, así que es el lugar más natural
            para tocar, y el importe está pegado a ella (Carlos, 2026-08-24).
            Son `button` y no `span` con onClick: así llegan por teclado y un
            lector de pantalla los anuncia como lo que son. */}
        <button
          type="button"
          className="min-w-0 break-words tabular-nums"
          data-testid={`cart-qty-${line.key}`}
          disabled={locked}
          onClick={onSelect}
        >
          {/* La cantidad se pinta en la PRESENTACIÓN vendida («1 Bolsa 10Kg
              (10.000 kilogramos)»); la base, según su unidad: piezas sin
              decimales, kilos con tres. La regla vive en shared, no aquí. */}
          {line.type === "product"
            ? formatSoldQuantity(
                line.quantity,
                line.baseUnit,
                line.presentations.find((p) => p.id === line.presentationId) ?? null,
                locale,
              )
            : line.quantity}
          {pista !== null && (
            <>
              {" "}
              <span className="text-muted-foreground">{pista}</span>
            </>
          )}
        </button>

        {/* `basis-24` y no `w-24`: en un celular cede lo que le sobra, y un
            importe largo se ve entero en vez de montarse en la cantidad. */}
        <button
          type="button"
          className={`basis-24 text-right tabular-nums ${sinPrecio ? "text-destructive" : ""}`}
          data-testid={`cart-total-${line.key}`}
          disabled={locked}
          onClick={onSelect}
        >
          {sinPrecio ? t("pos.cart.noPrice") : formatMoney(totalDeLinea(line), currency, locale)}
        </button>

        {!locked && (
          <Button
            variant="ghost"
            aria-label={t("pos.cart.remove")}
            onClick={() => remove(line.key)}
          >
            ×
          </Button>
        )}
      </div>

      {line.type === "product" && line.presentations.length > 1 && (
        <select
          name="presentationId"
          className="h-9 rounded-md border bg-background px-2 text-sm"
          aria-label={t("pos.cart.presentation")}
          value={line.presentationId}
          disabled={locked}
          onChange={(e) => setPresentation(line.key, e.target.value)}
        >
          {line.presentations.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      )}

      {rechazada && (
        <p role="alert" className="font-medium text-destructive text-xs">
          {t("pos.cart.rejectedLine")}
        </p>
      )}

      {missingQuantity && (
        <p role="alert" className="font-medium text-destructive text-xs">
          {t("pos.cart.quantityNeeded")}
        </p>
      )}

      {falta && !rechazada && (
        // Se MARCA, no se bloquea: quien decide es el API al cobrar, que tiene
        // el saldo del instante y no el de cuando se armó el carrito. Cuando el
        // servidor YA rechazó, ese aviso preventivo sobra: el hecho consumado
        // manda sobre la advertencia.
        <p role="alert" className="text-destructive text-xs">
          {t("pos.cart.outOfStock")}
        </p>
      )}
    </li>
  );
}

/**
 * F4-TAX-17 — dos disposiciones, la misma del ticket. `included`: el número
 * que se cobra en grande y, debajo, cuánto va incluido (un «Subtotal» de
 * 0.86× lo que suman los renglones confundiría en el mostrador). `excluded`:
 * Subtotal, una fila por componente y el TOTAL con el impuesto sumado.
 */
function Totals({ lines, discountCents }: { lines: CartLine[]; discountCents: number }) {
  const { t } = useTranslation();
  const locale = useAuthStore((s) => s.user?.locale ?? "es");
  const currency = (useAuthStore((s) => s.user?.tenant.currency) ?? "MXN") as Currency;
  const mode = useAuthStore((s) => s.user?.tenant.taxMode ?? "included");
  // Las mismas funciones y el mismo descuento que el cobro: los dos totales
  // salen de la misma cuenta, no de dos que se parecen.
  const impuestos = impuestosDelCarrito(lines, mode, discountCents);
  const total = totalDelCarrito(lines, mode, discountCents);
  const lineaDescuento =
    discountCents > 0 ? (
      <p className="flex justify-between text-sm" data-testid="cart-discount">
        <span>{t("pos.discount.line")}</span>
        <span className="tabular-nums">−{formatMoney(discountCents / 100, currency, locale)}</span>
      </p>
    ) : null;

  if (mode === "excluded") {
    return (
      <div className="flex flex-col gap-1 border-t pt-2">
        <p className="flex justify-between text-sm">
          <span>{t("pos.cart.subtotal")}</span>
          <span className="tabular-nums" data-testid="cart-subtotal">
            {formatMoney(subtotalDelCarrito(lines), currency, locale)}
          </span>
        </p>
        {lineaDescuento}
        {impuestos.byComponent.map((c) => (
          <p
            key={`${c.code}|${c.rate}`}
            className="flex justify-between text-sm"
            data-testid="cart-tax"
          >
            <span>{c.name}</span>
            <span className="tabular-nums">{formatMoney(c.amount, currency, locale)}</span>
          </p>
        ))}
        <p className="flex justify-between font-semibold text-lg">
          <span>{t("pos.cart.total")}</span>
          <span className="tabular-nums" data-testid="cart-total">
            {formatMoney(total, currency, locale)}
          </span>
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1 border-t pt-2">
      {/* Con descuento, el subtotal arriba para que se vea de dónde se resta,
          igual que en el cobro. Sin descuento sobra: sería el mismo total. */}
      {lineaDescuento && (
        <p className="flex justify-between text-sm">
          <span>{t("pos.cart.subtotal")}</span>
          <span className="tabular-nums" data-testid="cart-subtotal">
            {formatMoney(subtotalDelCarrito(lines), currency, locale)}
          </span>
        </p>
      )}
      {lineaDescuento}
      <p className="flex justify-between font-semibold text-lg">
        <span>{t("pos.cart.total")}</span>
        <span className="tabular-nums" data-testid="cart-total">
          {formatMoney(total, currency, locale)}
        </span>
      </p>
      {impuestos.byComponent
        .filter((c) => c.amount > 0)
        .map((c) => (
          <p
            key={`${c.code}|${c.rate}`}
            className="flex justify-between text-muted-foreground text-xs"
            data-testid="cart-tax-included"
          >
            <span>{t("pos.cart.taxIncluded", { name: c.name })}</span>
            <span className="tabular-nums">{formatMoney(c.amount, currency, locale)}</span>
          </p>
        ))}
    </div>
  );
}
