import type { PaymentMethod, SaleChannelKind } from "@sellpoint/shared";

/**
 * F10-CHANNEL-08 — los canales que la tarjeta «Canales de venta» sugiere al
 * dar de alta uno. Son DATO, no regla: el negocio puede escribir el nombre
 * que quiera, y esta lista solo ahorra teclear los de siempre.
 *
 * Los genéricos (mostrador, en mesa, para llevar, a domicilio) se nombran con
 * el texto del idioma de la pantalla (`pos.channels.suggested.<tipo>`). Las
 * aplicaciones de reparto cambian por país; un país sin lista propia sugiere
 * solo la que opera en casi todos.
 *
 * Una aplicación se sugiere con «Transferencia» como método de pago por
 * omisión: la plataforma deposita después, y así ese dinero no entra al
 * efectivo esperado de la caja.
 */
export const DELIVERY_APPS_BY_COUNTRY: Readonly<Record<string, readonly string[]>> = {
  MX: ["Uber Eats", "Rappi", "DiDi Food"],
  CA: ["Uber Eats", "DoorDash", "SkipTheDishes"],
};

const DELIVERY_APPS_DEFAULT: readonly string[] = ["Uber Eats"];

/** Los tipos genéricos que se sugieren, en este orden. */
const GENERIC_KINDS = [
  "counter",
  "dine_in",
  "takeout",
  "delivery",
] as const satisfies readonly SaleChannelKind[];

export interface SuggestedChannel {
  name: string;
  kind: SaleChannelKind;
  defaultPaymentMethod: PaymentMethod | null;
}

/**
 * Lo que se sugiere para un negocio de `country`, con los genéricos ya
 * traducidos por `t`. Quien la usa quita los que el negocio ya tiene.
 */
export function suggestedChannels(
  country: string | null,
  t: (key: string) => string,
): SuggestedChannel[] {
  const apps =
    (country === null ? undefined : DELIVERY_APPS_BY_COUNTRY[country]) ?? DELIVERY_APPS_DEFAULT;
  return [
    ...GENERIC_KINDS.map((kind) => ({
      name: t(`pos.channels.suggested.${kind}`),
      kind,
      defaultPaymentMethod: null,
    })),
    ...apps.map((name) => ({
      name,
      kind: "delivery_app" as const,
      defaultPaymentMethod: "transfer" as const,
    })),
  ];
}

const comparable = (name: string) => name.trim().toLocaleLowerCase();

/**
 * Las sugerencias que el negocio todavía no tiene (Carlos, 2026-11-28).
 *
 * Un GENÉRICO (mostrador, en mesa, para llevar, a domicilio) se oculta en
 * cuanto hay un canal de su TIPO, se llame como se llame: comparar por nombre
 * fallaba con la pantalla en otro idioma («Counter» con «Mostrador» ya dado
 * de alta). Una APLICACIÓN de reparto se oculta por su nombre: todas
 * comparten el tipo «Aplicación de reparto», y tener Uber Eats no quita
 * sugerir Rappi. Un canal con el mismo nombre también la oculta, sea del tipo
 * que sea.
 */
export function untakenSuggestions(
  suggestions: readonly SuggestedChannel[],
  existing: readonly { name: string; kind: SaleChannelKind }[],
): SuggestedChannel[] {
  const nombres = new Set(existing.map((channel) => comparable(channel.name)));
  const tipos = new Set(existing.map((channel) => channel.kind));
  return suggestions.filter(
    (suggestion) =>
      !nombres.has(comparable(suggestion.name)) &&
      (suggestion.kind === "delivery_app" || !tipos.has(suggestion.kind)),
  );
}
