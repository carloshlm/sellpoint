import { formatQuantity } from "@sellpoint/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { resolveUiLocale } from "@/lib/accept-language";
import type { ApiError } from "@/lib/api";
import { updateDocumentLine } from "@/lib/inventory/api";
import { type ExitLotChoice, type LotLeft, takesByLot } from "@/lib/inventory/exit-lots";
import { formatCalendarDate } from "@/lib/inventory/format-date";
import { DOCUMENTS_QUERY_KEY } from "@/lib/inventory/hooks";
import type { DocumentProduct, DocumentRow, ExitLotOption } from "@/lib/inventory/types";

/**
 * De qué lote sale una línea de SALIDA (Carlos, 2026-12-23): «que sí te
 * recomiende el próximo a vencer pero que puedas elegir el lote que pondrás en
 * la salida».
 *
 * La línea abre ya en el próximo a vencer. Ese recomendado no es un lote fijo
 * sino la regla de siempre: si se pide más de lo que tiene, sigue con el que
 * vence después y debajo se lee cuánto sale de cada uno. Elegir otro lote saca
 * SOLO de ese, y si no alcanza la fila lo dice.
 */
export function ExitLotCell({
  documentId,
  row,
  product,
  choice,
  editable,
}: {
  documentId: string;
  row: DocumentRow;
  product: DocumentProduct | undefined;
  choice: ExitLotChoice | undefined;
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
  const recommended = choice?.recommended ?? null;
  const name = (lot: ExitLotOption | null) =>
    lot === null
      ? t("inventory.kardex.noLot")
      : [
          lot.lotCode,
          ...(lot.expiresAt === null
            ? []
            : [
                t(lot.expired ? "inventory.document.lotExpired" : "inventory.document.lotExpires", {
                  date: formatCalendarDate(lot.expiresAt, locale),
                }),
              ]),
        ].join(" · ");
  const describe = (lot: ExitLotOption | null, left: LotLeft) => {
    const quantity = formatQuantity(left.quantity, product.baseUnit);
    const amount = left.taken
      ? t("inventory.document.lotLeft", { quantity, count: Number(quantity) })
      : t("inventory.document.lotOnHand", { quantity });
    return `${name(lot)} · ${amount}`;
  };

  // Cuánto sale de cada lote, solo si hacen falta DOS: con uno ya se lee arriba.
  const takes = row.lotCode === null ? takesByLot(row.lotPlan ?? []) : [];
  const split =
    takes.length < 2
      ? null
      : new Intl.ListFormat(locale, { type: "conjunction" }).format(
          takes.map(({ lotCode, quantity: taken }) => {
            const quantity = formatQuantity(taken, product.baseUnit);
            return lotCode === null
              ? t("inventory.document.lotPlanTakeNoLot", { quantity })
              : t("inventory.document.lotPlanTake", { quantity, lotCode });
          }),
        );

  if (!editable) {
    // Un borrador visto por quien solo consulta dice de dónde VA a salir. Ya
    // confirmada no hay reparto que enseñar.
    return (
      <LotText>
        {row.lotCode ??
          split ??
          (recommended === null ? t("inventory.document.lotAutomatic") : name(recommended.lot))}
      </LotText>
    );
  }

  // Sin lotes que elegir no hay selector: o no hay existencias, o nada de lo
  // que hay tiene lote.
  const lots = product.lots ?? [];
  if (lots.length === 0 && row.lotCode === null) {
    return <LotText>{recommended === null ? "—" : name(recommended.lot)}</LotText>;
  }

  const selected = save.isPending ? save.variables : row.lotCode;
  // Un lote elegido que se quedó sin existencias ya no viene en la lista, pero
  // la línea lo sigue teniendo: sin su opción, el selector diría otro.
  const options =
    selected === null || lots.some((lot) => lot.lotCode === selected)
      ? lots
      : [...lots, { lotCode: selected, expiresAt: null, quantity: "0", expired: false }];
  // El recomendado no se ofrece dos veces, salvo que la línea lo tenga ELEGIDO
  // (así llega de «Próximos a vencer»): entonces sale solo de ese, y lo dice.
  const others = options.filter(
    (lot) => lot.lotCode !== recommended?.lot?.lotCode || lot.lotCode === selected,
  );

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
        {recommended !== null && (
          <optgroup label={t("inventory.document.lotRecommended")}>
            <option value="">{describe(recommended.lot, recommended)}</option>
          </optgroup>
        )}
        {others.length > 0 && (
          <optgroup label={t("inventory.document.lotOthers")}>
            {others.map((lot) => (
              <option key={lot.lotCode} value={lot.lotCode}>
                {describe(lot, choice?.leftFor(lot) ?? { quantity: lot.quantity, taken: false })}
                {lot.lotCode === recommended?.lot?.lotCode &&
                  ` · ${t("inventory.document.lotOnly")}`}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      {selected === null && split !== null && (
        <span className="mt-1 block text-muted-foreground text-xs">{split}</span>
      )}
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
