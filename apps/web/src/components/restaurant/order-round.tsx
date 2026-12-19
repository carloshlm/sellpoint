import {
  hasValidQuantityScale,
  RESTAURANT_LINE_NOTE_MAX,
  RESTAURANT_ROUND_LINES_MAX,
  type RestaurantOrderDetail,
  type RestaurantOrderLineInput,
} from "@sellpoint/shared";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Money } from "@/components/common/money";
import { SelectField } from "@/components/form/select-field";
import { TextField } from "@/components/form/text-field";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SuccessNotice } from "@/components/ui/success-notice";
import { apiErrorMessage } from "@/lib/api-error-message";
import type { LookupPresentation, LookupProductItem, LookupServiceItem } from "@/lib/pos/api";
import { useAddRestaurantRound, useRestaurantLookup } from "@/lib/restaurant/hooks";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useOrderNotice } from "./order-notice";

/** Lo mismo que espera el buscador de la caja a que se deje de teclear. */
const ESPERA_BUSQUEDA_MS = 300;

/** Lo que el buscador de la caja ofrece aquí: la cuenta de una mesa pide productos y servicios. */
type Pedible = LookupProductItem | LookupServiceItem;

/** Un renglón de la ronda que todavía no se manda. */
interface Borrador {
  key: string;
  kind: "product" | "service";
  itemId: string;
  name: string;
  presentations: LookupPresentation[];
  presentationId: string | null;
  quantity: string;
  /** A quién va; `null` es «para compartir». Sin «por persona», no se manda. */
  seat: number | null;
  note: string;
}

/** El valor del selector de persona para «Para compartir». */
const COMPARTIR = "shared";

let siguienteClave = 0;

function borradorDe(item: Pedible, seat: number | null): Borrador {
  siguienteClave += 1;
  const presentacion =
    item.type === "product"
      ? (item.presentations.find((p) => p.isDefaultSale) ?? item.presentations[0])
      : undefined;
  return {
    key: `draft-${siguienteClave}`,
    kind: item.type,
    itemId: item.id,
    name: item.name,
    presentations: item.type === "product" ? item.presentations : [],
    presentationId: presentacion?.id ?? null,
    quantity: "1",
    seat,
    note: "",
  };
}

/** La cantidad tecleada como número, o `null` si no es mayor a cero con hasta cuatro decimales. */
export function cantidadValida(texto: string): number | null {
  const numero = Number(texto.replace(",", "."));
  return texto.trim() !== "" && numero > 0 && hasValidQuantityScale(numero) ? numero : null;
}

/**
 * Un servicio se pide en ENTEROS, como en la caja (Carlos, 2026-12-19): no
 * tiene media unidad. El API lo revisa igual; aquí se avisa antes de mandar.
 */
export function cantidadDeServicioValida(texto: string): number | null {
  const numero = cantidadValida(texto);
  return numero !== null && Number.isInteger(numero) ? numero : null;
}

/** La cantidad de un renglón de la ronda: entera si es un servicio. */
function cantidadDelBorrador(b: { kind: "product" | "service"; quantity: string }): number | null {
  return b.kind === "service" ? cantidadDeServicioValida(b.quantity) : cantidadValida(b.quantity);
}

/** Sube o baja de uno en uno; nunca por debajo de uno. */
function paso(texto: string, delta: number): string {
  const actual = cantidadValida(texto) ?? 0;
  return String(Math.max(1, Math.floor(actual) + delta));
}

/**
 * F9-RESTO-23 — «Pedir»: lo que la mesa pide, en una ronda.
 *
 * Busca con el buscador de la cuenta (`useRestaurantLookup`: el de la caja,
 * en la sucursal de la mesa, pero con `restaurant:attend` para que el Mesero,
 * que no cobra, también pida) y solo ofrece productos y servicios: un folio de cotización no se pide. Tocar
 * un resultado lo agrega a la ronda con cantidad 1, para la persona elegida
 * en «¿Para quién?»; cada renglón se corrige antes de mandarlo (cantidad,
 * presentación, a quién va y la nota para la cocina). «Agregar a la cuenta»
 * manda la ronda entera en UN `POST`: se guardan todos o ninguno, y si algo
 * ya no alcanza, el aviso del API nombra lo que falta y la ronda se queda
 * como estaba para corregirla.
 *
 * Con «Llevar la cuenta por persona» apagado no se pregunta a quién va nada.
 */
export function OrderRound({
  order,
  useSeats,
}: {
  order: RestaurantOrderDetail;
  useSeats: boolean;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const addRound = useAddRestaurantRound(order.id);
  const [texto, setTexto] = useState("");
  const [paraQuien, setParaQuien] = useState<number | null>(useSeats ? 1 : null);
  const [borradores, setBorradores] = useState<Borrador[]>([]);
  const [invalidos, setInvalidos] = useState<Set<string>>(new Set());
  const { notice, show, clear } = useOrderNotice();
  const agregados = notice?.kind === "round" ? notice.count : null;

  const busqueda = useDebouncedValue(texto, ESPERA_BUSQUEDA_MS);
  const termino = texto.trim() === "" ? "" : busqueda;
  const resultados = useRestaurantLookup(order.id, termino, true);
  const pedibles = (resultados.data?.items ?? []).filter(
    (item): item is Pedible => item.type === "product" || item.type === "service",
  );
  const personas = Array.from({ length: order.guests }, (_, i) => i + 1);
  const lleno = borradores.length >= RESTAURANT_ROUND_LINES_MAX;

  const agregar = (item: Pedible) => {
    if (lleno) return;
    setBorradores((previos) => [...previos, borradorDe(item, paraQuien)]);
    setTexto("");
    clear("round");
    addRound.reset();
  };

  const cambiar = (key: string, cambio: Partial<Borrador>) => {
    setBorradores((previos) => previos.map((b) => (b.key === key ? { ...b, ...cambio } : b)));
    setInvalidos((previos) => {
      if (!previos.has(key)) return previos;
      const siguientes = new Set(previos);
      siguientes.delete(key);
      return siguientes;
    });
  };

  const enviar = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const malos = new Set(
      borradores.filter((b) => cantidadDelBorrador(b) === null).map((b) => b.key),
    );
    setInvalidos(malos);
    if (borradores.length === 0 || malos.size > 0) return;

    const lines = borradores.map((b): RestaurantOrderLineInput => {
      const quantity = cantidadDelBorrador(b) as number;
      const nota = b.note.trim();
      return {
        ...(b.kind === "service"
          ? { serviceId: b.itemId }
          : {
              productId: b.itemId,
              ...(b.presentationId !== null && { presentationId: b.presentationId }),
            }),
        quantity,
        ...(useSeats && { seat: b.seat }),
        ...(nota !== "" && { note: nota }),
      };
    });
    addRound.mutate(
      { lines },
      {
        onSuccess: () => {
          show({ kind: "round", count: lines.length });
          setBorradores([]);
        },
      },
    );
  };

  const nombrePersona = (seat: number | null) =>
    seat === null ? t("restaurant.order.shared") : t("restaurant.order.seat", { seat });

  return (
    <section aria-labelledby={titleId}>
      <Card className="gap-4">
        <CardHeader>
          <CardTitle>
            <h2 id={titleId}>{t("restaurant.order.round.title")}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {agregados !== null && (
            <SuccessNotice>{t("restaurant.order.round.done", { count: agregados })}</SuccessNotice>
          )}

          {useSeats && (
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="mb-2 text-sm">{t("restaurant.order.round.forWhom")}</legend>
              <div className="flex flex-wrap gap-2">
                {[...personas, null].map((seat) => (
                  <Button
                    key={seat ?? COMPARTIR}
                    type="button"
                    variant={paraQuien === seat ? "default" : "outline"}
                    aria-pressed={paraQuien === seat}
                    className="h-10"
                    onClick={() => setParaQuien(seat)}
                  >
                    {nombrePersona(seat)}
                  </Button>
                ))}
              </div>
            </fieldset>
          )}

          <TextField
            label={t("restaurant.order.round.search")}
            name="restaurant-order-search"
            autoComplete="off"
            placeholder={t("restaurant.order.round.searchPlaceholder")}
            value={texto}
            disabled={lleno}
            onChange={(event) => setTexto(event.target.value)}
          />

          {resultados.isError ? (
            <p role="alert" className="text-destructive text-sm">
              {apiErrorMessage(t, resultados.error, "restaurant.order.round.searchFailed")}
            </p>
          ) : resultados.isFetching ? (
            <p role="status" className="text-muted-foreground text-sm">
              {t("common.form.loading")}
            </p>
          ) : (
            termino !== "" &&
            busqueda === texto &&
            pedibles.length === 0 && (
              <p className="text-muted-foreground text-sm">
                {t("restaurant.order.round.noResults")}
              </p>
            )
          )}

          {termino !== "" && pedibles.length > 0 && (
            <ul className="flex flex-col gap-1">
              {pedibles.map((item) => (
                <li key={`${item.type}:${item.id}`}>
                  <Button
                    type="button"
                    variant="outline"
                    className="h-auto min-h-11 w-full justify-between gap-3 whitespace-normal py-2 text-left"
                    onClick={() => agregar(item)}
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="break-words font-medium">{item.name}</span>
                      <span className="break-words text-muted-foreground text-xs">
                        {item.type === "product" ? item.sku : item.code}
                      </span>
                    </span>
                    <span className="shrink-0 tabular-nums">
                      <Money value={precioDe(item)} />
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          )}

          <form onSubmit={enviar} noValidate className="flex flex-col gap-3">
            {borradores.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {t("restaurant.order.round.emptyDraft")}
              </p>
            ) : (
              <ul className="flex flex-col gap-3">
                {borradores.map((b) => (
                  <li
                    key={b.key}
                    data-testid="restaurant-draft-line"
                    className="flex flex-col gap-3 rounded-md border p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="break-words font-medium">{b.name}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:text-destructive"
                        onClick={() =>
                          setBorradores((previos) => previos.filter((x) => x.key !== b.key))
                        }
                      >
                        {t("restaurant.order.round.remove")}
                      </Button>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <QuantityStepper
                        value={b.quantity}
                        wholeOnly={b.kind === "service"}
                        invalid={invalidos.has(b.key)}
                        onChange={(quantity) => cambiar(b.key, { quantity })}
                      />
                      {b.presentations.length > 1 && (
                        <SelectField
                          label={t("restaurant.order.round.presentation")}
                          name="presentation"
                          value={b.presentationId ?? ""}
                          options={b.presentations.map((p) => ({ value: p.id, label: p.name }))}
                          onChange={(event) =>
                            cambiar(b.key, { presentationId: event.target.value })
                          }
                        />
                      )}
                      {useSeats && (
                        <SelectField
                          label={t("restaurant.order.round.seatLabel")}
                          name="seat"
                          value={b.seat === null ? COMPARTIR : String(b.seat)}
                          options={[...personas, null].map((seat) => ({
                            value: seat === null ? COMPARTIR : String(seat),
                            label: nombrePersona(seat),
                          }))}
                          onChange={(event) =>
                            cambiar(b.key, {
                              seat:
                                event.target.value === COMPARTIR
                                  ? null
                                  : Number(event.target.value),
                            })
                          }
                        />
                      )}
                    </div>
                    <TextField
                      label={t("restaurant.order.round.note")}
                      name="note"
                      hint={t("restaurant.order.round.noteHint", { max: RESTAURANT_LINE_NOTE_MAX })}
                      maxLength={RESTAURANT_LINE_NOTE_MAX}
                      value={b.note}
                      onChange={(event) => cambiar(b.key, { note: event.target.value })}
                    />
                  </li>
                ))}
              </ul>
            )}

            {lleno && (
              <p className="text-muted-foreground text-sm">
                {t("restaurant.order.round.full", { max: RESTAURANT_ROUND_LINES_MAX })}
              </p>
            )}
            {addRound.isError && (
              <p
                role="alert"
                className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm"
              >
                {apiErrorMessage(t, addRound.error, "restaurant.order.round.failed")}
              </p>
            )}
            <Button
              type="submit"
              className="h-11 self-stretch sm:self-start"
              disabled={borradores.length === 0 || addRound.isPending}
            >
              {addRound.isPending
                ? t("common.form.submitting")
                : t("restaurant.order.round.submit")}
            </Button>
          </form>
        </CardContent>
      </Card>
    </section>
  );
}

/** El precio de un resultado: el de su presentación predeterminada, o el del servicio. */
function precioDe(item: Pedible): string | null {
  if (item.type === "service") return item.price;
  return (item.presentations.find((p) => p.isDefaultSale) ?? item.presentations[0])?.price ?? null;
}

/** La cantidad con «−» y «+» a un lado, para pedir con una mano. También corrige un renglón. */
export function QuantityStepper({
  value,
  wholeOnly = false,
  invalid,
  onChange,
}: {
  value: string;
  /** Un servicio: sin punto en el teclado y con su propio aviso. */
  wholeOnly?: boolean;
  invalid: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{t("restaurant.order.round.quantity")}</Label>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          className="h-10 min-w-10 text-lg"
          aria-label={t("restaurant.order.round.less")}
          onClick={() => onChange(paso(value, -1))}
        >
          −
        </Button>
        <Input
          id={id}
          name="quantity"
          inputMode={wholeOnly ? "numeric" : "decimal"}
          autoComplete="off"
          className="h-10 w-20 text-center tabular-nums"
          value={value}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={invalid ? errorId : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
        <Button
          type="button"
          variant="outline"
          className="h-10 min-w-10 text-lg"
          aria-label={t("restaurant.order.round.more")}
          onClick={() => onChange(paso(value, 1))}
        >
          +
        </Button>
      </div>
      {invalid && (
        <p id={errorId} role="alert" className="text-destructive text-xs">
          {wholeOnly && cantidadValida(value) !== null
            ? t("restaurant.order.round.quantityWhole")
            : t("restaurant.order.round.quantityInvalid")}
        </p>
      )}
    </div>
  );
}
