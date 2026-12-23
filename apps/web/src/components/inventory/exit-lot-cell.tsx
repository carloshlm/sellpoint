import { formatQuantity } from "@sellpoint/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { resolveUiLocale } from "@/lib/accept-language";
import type { ApiError } from "@/lib/api";
import { updateDocumentLine } from "@/lib/inventory/api";
import { formatCalendarDate } from "@/lib/inventory/format-date";
import { DOCUMENTS_QUERY_KEY } from "@/lib/inventory/hooks";
import type { DocumentProduct, DocumentRow, ExitLotOption } from "@/lib/inventory/types";

/**
 * De qué lote sale una línea de SALIDA (Carlos, 2026-12-23): «que sí te
 * recomiende el próximo a vencer pero que puedas elegir el lote que pondrás en
 * la salida».
 *
 * La línea nace en el recomendado, que no es un lote fijo sino la regla de
 * siempre (primero lo que vence antes): si se pide más de lo que tiene el
 * primero, sigue con el siguiente. Debajo se lee de dónde va a salir. Elegir
 * un lote saca SOLO de ese, y si no alcanza la fila lo dice.
 */
export function ExitLotCell({
  documentId,
  row,
  product,
  editable,
}: {
  documentId: string;
  row: DocumentRow;
  product: DocumentProduct | undefined;
  editable: boolean;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const locale = resolveUiLocale(i18n);

  const save = useMutation({
    mutationFn: (lotCode: string | null) =>
      // La ubicación y la caducidad son del lote ANTERIOR (la salida por
      // caducado las trae puestas): con otro lote señalarían a donde no está.
      updateDocumentLine(documentId, row.id, { lotCode, location: null, expiresAt: null }),
    // Se espera la recarga: mientras tanto el selector enseña lo elegido, no
    // lo de antes.
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: [...DOCUMENTS_QUERY_KEY, documentId] }),
  });

  if (product?.tracksLots !== true) {
    return <LotText>—</LotText>;
  }
  if (!editable) {
    // Un borrador visto por quien solo consulta: de dónde VA a salir. Ya
    // confirmada no hay plan que enseñar.
    return row.lotCode === null && row.lotPlan !== null && row.lotPlan.length > 0 ? (
      <LotPlan row={row} />
    ) : (
      <LotText>{row.lotCode ?? t("inventory.document.lotAutomatic")}</LotText>
    );
  }

  // Sin lotes que elegir —todo lo que hay es «sin lote»— no hay selector.
  const lots = product.lots ?? [];
  if (lots.length === 0 && row.lotCode === null) {
    return row.lotPlan === null ? <LotText>—</LotText> : <LotPlan row={row} />;
  }

  const selected = save.isPending ? save.variables : row.lotCode;
  const describe = (lot: ExitLotOption) =>
    [
      lot.lotCode,
      ...(lot.expiresAt === null
        ? []
        : [
            t(lot.expired ? "inventory.document.lotExpired" : "inventory.document.lotExpires", {
              date: formatCalendarDate(lot.expiresAt, locale),
            }),
          ]),
      t("inventory.document.lotOnHand", {
        quantity: formatQuantity(lot.quantity, product.baseUnit),
      }),
    ].join(" · ");
  // Un lote elegido que se quedó sin existencias ya no viene en la lista, pero
  // la línea lo sigue teniendo: sin su opción, el selector diría otro.
  const options =
    selected === null || lots.some((lot) => lot.lotCode === selected)
      ? lots
      : [...lots, { lotCode: selected, expiresAt: null, quantity: "0", expired: false }];

  return (
    <>
      <label htmlFor={`line-${row.lineNo}-exit-lot`} className="sr-only">
        {t("inventory.document.lotCode")}
      </label>
      <select
        id={`line-${row.lineNo}-exit-lot`}
        value={selected ?? ""}
        onChange={(event) => save.mutate(event.target.value === "" ? null : event.target.value)}
        // El lector de códigos escribe como un teclado, y un selector con el
        // foco brinca a la opción que empieza con lo tecleado: escanear el
        // siguiente producto cambiaría este lote sin avisar. Las flechas, la
        // barra espaciadora y Tab siguen igual.
        onKeyDown={(event) => {
          if (event.key.length === 1 && event.key !== " ") {
            event.preventDefault();
          }
        }}
        className="max-w-full rounded-md border border-input bg-background px-2 py-1 text-sm"
      >
        <option value="">{t("inventory.document.lotRecommended")}</option>
        {options.map((lot) => (
          <option key={lot.lotCode} value={lot.lotCode}>
            {describe(lot)}
          </option>
        ))}
      </select>
      {selected === null && <LotPlan row={row} />}
      {save.error !== null && (
        <span role="alert" className="mt-1 block text-destructive text-xs">
          {(save.error as unknown as ApiError).message}
        </span>
      )}
    </>
  );
}

/** Texto a la altura de los campos de la fila, como las demás celdas. */
function LotText({ children }: { children: string }) {
  return <div className="flex min-h-[30px] items-center">{children}</div>;
}

/**
 * De qué lote va a salir la mercancía si nadie elige.
 *
 * Sale del MISMO `allocateFefo` que usa el confirm, así que esto no es una
 * estimación: es el reparto que se va a asentar. La CADUCIDAD se muestra
 * porque es el dato por el que alguien querría elegir otro lote — sin ella,
 * "saldrá de st10" no le dice nada a quien está mirando la caja.
 */
function LotPlan({ row }: { row: DocumentRow }) {
  const { t, i18n } = useTranslation();

  if (row.lotPlan === null || row.lotPlan.length === 0) {
    return null;
  }

  // `formatCalendarDate` y no un `DateTimeFormat` a secas: una caducidad es
  // una fecha de CALENDARIO, y el huso local la corría un día hacia atrás.
  const fecha = (iso: string | null) =>
    iso === null ? null : formatCalendarDate(iso, resolveUiLocale(i18n));

  return (
    <span className="mt-1 block text-muted-foreground text-xs">
      {t("inventory.document.lotPlan")}:{" "}
      {row.lotPlan.map((take, index) => {
        const vence = fecha(take.expiresAt);
        return (
          <span key={`${take.lotCode ?? "sin-lote"}-${take.location}`}>
            {index > 0 && " · "}
            {take.lotCode === null
              ? t("inventory.document.lotPlanTakeNoLot", { quantity: take.quantity })
              : t("inventory.document.lotPlanTake", {
                  quantity: take.quantity,
                  lotCode: take.lotCode,
                })}
            {vence !== null && ` (${t("inventory.document.lotExpires", { date: vence })})`}
          </span>
        );
      })}
    </span>
  );
}
