import { Link, type LinkProps } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CartPanel } from "@/components/pos/cart-panel";
import { CartSearch } from "@/components/pos/cart-search";
import { CheckoutPanel, type ClosedSale } from "@/components/pos/checkout-panel";
import { PrintTicketButton } from "@/components/pos/print-ticket-button";
import type { QuoteLoadedHow } from "@/components/pos/quote-load-panel";
import { SessionBar } from "@/components/pos/session-bar";
import { Button } from "@/components/ui/button";
import type { CashboxSession } from "@/lib/pos/api";
import { useActiveSaleChannels } from "@/lib/pos/hooks";
import { needsQuantity, useCartStore, useClaimCart } from "@/stores/cart.store";

/**
 * F4-UI-01 — la pantalla de venta.
 *
 * ── Dos columnas, y cuál va a cada lado ─────────────────────────────────
 *
 * Esto se usa en una tablet, de pie, con una mano. A la IZQUIERDA lo que se
 * busca —el input, el escáner, los resultados—; a la DERECHA el carrito con su
 * total y el botón de cobrar. Es el orden en que ocurre la operación, y en una
 * pantalla ancha deja las dos cosas a la vista a la vez: el cajero no puede
 * perder el total de vista cada vez que agrega un artículo.
 *
 * En pantalla angosta se apilan en ese mismo orden. No hay pestañas: esconder
 * el carrito detrás de una pestaña es esconder el número que el cliente está
 * esperando oír.
 *
 * ── El cobro REEMPLAZA la búsqueda, no se superpone ─────────────────────
 *
 * Cuando el panel de cobro se abre, ocupa la columna izquierda y el carrito
 * sigue a la vista a la derecha. Un modal encima taparía justamente lo que hay
 * que verificar antes de cobrar. Y si el servidor rechaza una línea, el
 * renglón culpable ya está en pantalla — no hay que cerrar nada para verlo.
 *
 * ── El cobro directo y «Volver» (2026-11-28) ────────────────────────────
 *
 * Un enlace puede pedir que la cotización de su folio se cobre directo
 * (`charge`): volcada sola, el cobro se abre de inmediato. Y puede decir a
 * dónde regresar (`back`, `backLabel`): cobrada ESA cotización, el aviso
 * verde ofrece «Volver a Mesa 2». La caja no sabe qué es una mesa: pinta lo
 * que el enlace le pidió.
 *
 * ── La franja «Cobrando» (F10-RESTO-CUENTAS) ────────────────────────────
 *
 * Antes de cobrar, mientras el carrito lleve ESA cotización, una franja dice
 * qué se cobra con el texto del enlace («Cobrando: Mesa 1 · Cuenta 2 de 4»)
 * y ofrece «Volver a Mesa 1». Volver suelta la cotización del carrito: el
 * carrito se guarda entre visitas y la siguiente cuenta de la mesa no podría
 * cobrarse directo con esta adentro. Cobrada, la franja verde dice en grande
 * lo enfático y, en chico debajo, lo demás («Cuenta 2 de 4 · Cobradas: 2 de 4»).
 */

interface SaleScreenProps {
  session: CashboxSession;
  /** F9-RESTO-26 — el folio que llegó en la dirección: abre su confirmación. */
  folio?: string;
  /** Cobro directo: ese folio se vuelca solo y se abre el cobro. */
  charge?: boolean;
  /** La ruta interna a la que regresar después de cobrar ese folio. */
  back?: string;
  /** Cómo se nombra ese regreso. */
  backLabel?: string;
  /** Qué se cobra, además del nombre del regreso: «Cuenta 2 de 4». */
  backNote?: string;
  /** Se avisa al cerrar esa confirmación, para quitar el folio de la dirección. */
  onFolioClosed?: () => void;
}

/** A dónde regresa «Volver» y cómo se llama. */
interface ReturnTarget {
  to: string;
  label: string | null;
  /** Qué se cobra («Cuenta 2 de 4»): solo lo dice la franja de antes de cobrar. */
  note: string | null;
}

export function SaleScreen({
  session,
  folio,
  charge,
  back,
  backLabel,
  backNote,
  onFolioClosed,
}: SaleScreenProps) {
  const { t } = useTranslation();
  // El carrito guardado es de este turno: el de otro turno o de otra cuenta
  // se descarta al entrar (Carlos, 2026-11-01).
  useClaimCart(session.id);
  const lines = useCartStore((s) => s.lines);
  const escaneosPendientes = useCartStore((s) => s.pendingScans);
  const cotizacionDelCarrito = useCartStore((s) => s.quoteId);
  const [cobrando, setCobrando] = useState(false);
  // El descuento del cobro, para que el carrito de la derecha diga el mismo
  // total. Vive aquí porque el cobro y el carrito son hermanos.
  const [descuentoCobro, setDescuentoCobro] = useState(0);
  const [ultima, setUltima] = useState<ClosedSale | null>(null);
  /**
   * El regreso que pidió el enlace, atado a la cotización que se volcó: solo
   * se ofrece si la venta cobra ESA cotización, no otra que se arme después.
   */
  const [regreso, setRegreso] = useState<{ target: ReturnTarget; quoteId: string } | null>(null);
  /** El «Volver» de la venta recién cobrada. Se limpia al empezar otra venta. */
  const [volver, setVolver] = useState<ReturnTarget | null>(null);
  /** La cotización que lleva el carrito al abrir el cobro. */
  const cotizacionAlCobrar = useRef<string | null>(null);
  // F10-CHANNEL-09: los canales se piden al abrir la caja, no al cobrar: así
  // el selector ya está listo cuando se abre el cobro, sin saltos.
  useActiveSaleChannels();
  const enfaticas = ultima?.annotations.filter((a) => a.emphasis) ?? [];
  const chicas = ultima?.annotations.filter((a) => !a.emphasis) ?? [];
  /**
   * El regreso que se está cobrando: solo antes de cobrar y mientras el
   * carrito lleve esa cotización. Vaciado o con otra cosa, ya no se cobra eso.
   */
  const cobrandoRegreso =
    regreso !== null && ultima === null && cotizacionDelCarrito === regreso.quoteId
      ? regreso
      : null;

  // Agregar algo al carrito es empezar otra venta: el regreso era de la anterior.
  useEffect(() => {
    if (lines.length > 0) {
      setVolver(null);
    }
  }, [lines.length]);

  const abrirCobro = () => {
    cotizacionAlCobrar.current = useCartStore.getState().quoteId;
    setUltima(null);
    setVolver(null);
    setCobrando(true);
  };

  const alCargarFolio = (quote: { id: string }, how: QuoteLoadedHow) => {
    setRegreso(
      back === undefined
        ? null
        : {
            target: { to: back, label: backLabel ?? null, note: backNote ?? null },
            quoteId: quote.id,
          },
    );
    if (how === "direct") {
      abrirCobro();
    }
  };

  /** Volver antes de cobrar: la cotización del enlace sale del carrito. */
  const soltarRegreso = () => {
    if (regreso !== null && useCartStore.getState().quoteId === regreso.quoteId) {
      useCartStore.getState().clear();
    }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="sale-screen">
      <SessionBar session={session} />

      {cobrandoRegreso !== null && (
        <ReturningBar target={cobrandoRegreso.target} onLeave={soltarRegreso} />
      )}

      {ultima !== null && (
        <div
          // VERDE y no el azul de información (Carlos, 2026-08-24): un cobro
          // exitoso es la confirmación que el cajero busca de reojo con el
          // cliente enfrente, y el verde se reconoce sin leer. Token
          // `--success`, no un color crudo: la barrera de theming lo exige.
          className="flex flex-wrap items-center gap-3 rounded-md bg-success-soft px-3 py-2 text-success"
          data-testid="sale-done"
        >
          <p role="status" className="font-medium text-sm">
            {t("pos.checkout.done", { folio: ultima.folio })}
          </p>
          {/* F9-RECEP-29 — lo que un módulo activo pidió decir EN GRANDE (ley
              31): el turno del paciente, para dictárselo sin esperar el papel.
              La caja no sabe qué es; traduce la clave que el módulo mandó.
              Juntas en su propia columna: en un teléfono bajan las dos, no una
              arriba y otra abajo. */}
          {(enfaticas.length > 0 || chicas.length > 0) && (
            <div className="flex flex-col">
              {enfaticas.length > 0 && (
                <div className="flex flex-wrap gap-x-3">
                  {enfaticas.map((a) => (
                    <p
                      key={`${a.sourceModule}-${a.labelKey}-${a.value}`}
                      data-testid="sale-annotation"
                      className="font-bold text-2xl tabular-nums"
                    >
                      {`${t(a.labelKey)} ${a.value}`}
                    </p>
                  ))}
                </div>
              )}
              {/* F10-RESTO-CUENTAS — lo NO enfático también se dice, en chico
                  debajo de lo grande, en el orden en que llegó y cada dato en su
                  renglón (Carlos, 2026-12-01: «tal vez cada item en una línea»).
                  Nunca en grande: lo grande es lo que se dicta. Incluye lo que
                  no se imprime (`printed: false`, control interno). */}
              {chicas.length > 0 && (
                <ul data-testid="sale-annotations-minor" className="text-sm leading-snug">
                  {chicas.map((a) => (
                    <li key={`${a.labelKey}-${a.value}`}>{`${t(a.labelKey)} ${a.value}`}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {/* El ticket SALE SOLO acá, con la venta recién cerrada, porque es el
              momento en que el cliente lo está esperando (Carlos, 2026-09-02);
              el botón queda para repetirlo. `key` por venta: cada cobro es un
              papel nuevo. Y si falla, no se pierde nada: se reimprime del
              historial. */}
          <PrintTicketButton
            key={ultima.id}
            kind="sale"
            id={ultima.id}
            folio={ultima.folio}
            autoPrint
          />
          {/* Cobro directo: el regreso que pidió el enlace («Volver a Mesa 2»). */}
          {volver !== null && (
            <Button asChild variant="outline">
              <Link to={volver.to as LinkProps["to"]}>
                {volver.label === null
                  ? t("pos.sale.back")
                  : t("pos.sale.backTo", { label: volver.label })}
              </Link>
            </Button>
          )}
        </div>
      )}

      {/* `grid-cols-1` y `min-w-0`: una columna de grid crece hasta lo que mide
          su contenido, y un renglón largo del buscador sacaba la venta entera
          de la pantalla del celular (Carlos, 2026-11-01). */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
          {cobrando ? (
            <CheckoutPanel
              onDiscountChange={setDescuentoCobro}
              onDone={(venta) => {
                setUltima(venta);
                setCobrando(false);
                setDescuentoCobro(0);
                if (regreso !== null && regreso.quoteId === cotizacionAlCobrar.current) {
                  setVolver(regreso.target);
                  setRegreso(null);
                }
              }}
              onCancel={() => {
                setCobrando(false);
                setDescuentoCobro(0);
              }}
            />
          ) : (
            <CartSearch
              {...(folio !== undefined && { folio })}
              {...(charge === true && { charge })}
              onFolioLoaded={alCargarFolio}
              {...(onFolioClosed !== undefined && { onFolioClosed })}
            />
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <CartPanel discountCents={cobrando ? descuentoCobro : 0} />

          {!cobrando && (
            <Button
              // `data-skin="charge"`: el tema de la marca pinta «Cobrar» de
              // amarillo (F10-THEME-05). En los demás es un primario más.
              data-skin="charge"
              className="h-14 text-lg"
              // Sin líneas no hay nada que cobrar. Es lo único que bloquea el
              // botón acá: el resto de las condiciones —cuánto se recibió, qué
              // método— viven en el panel de cobro, que es donde se deciden.
              // Y mientras un escaneo siga agregándose (2026-11-16): el cobro
              // desmonta el buscador y la venta saldría sin ese producto.
              // Ni con un renglón sin cantidad: el carrito dice cuál falta.
              disabled={lines.length === 0 || escaneosPendientes > 0 || lines.some(needsQuantity)}
              onClick={abrirCobro}
            >
              {t("pos.checkout.charge")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * F10-RESTO-CUENTAS — la franja de antes de cobrar: «Cobrando: Mesa 1 ·
 * Cuenta 2 de 4» y «Volver a Mesa 1». Azul de información, no el verde del
 * cobro: todavía no se cobra nada.
 */
function ReturningBar({ target, onLeave }: { target: ReturnTarget; onLeave: () => void }) {
  const { t } = useTranslation();
  const que = [target.label, target.note].filter((parte) => parte !== null).join(" · ");
  return (
    <div
      className="flex flex-wrap items-center gap-3 rounded-md bg-primary/10 px-3 py-2"
      data-testid="sale-returning"
    >
      {que !== "" && <p className="font-medium text-sm">{t("pos.sale.charging", { what: que })}</p>}
      <Button asChild size="sm" variant="outline">
        <Link to={target.to as LinkProps["to"]} onClick={onLeave}>
          {target.label === null
            ? t("pos.sale.back")
            : t("pos.sale.backTo", { label: target.label })}
        </Link>
      </Button>
    </div>
  );
}
