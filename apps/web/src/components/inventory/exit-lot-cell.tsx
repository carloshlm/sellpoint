import { addQuantities, formatQuantity } from "@sellpoint/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { resolveUiLocale } from "@/lib/accept-language";
import type { ApiError } from "@/lib/api";
import { updateDocumentLine } from "@/lib/inventory/api";
import { formatCalendarDate } from "@/lib/inventory/format-date";
import { DOCUMENTS_QUERY_KEY } from "@/lib/inventory/hooks";
import type { DocumentProduct, DocumentRow, ExitLotOption } from "@/lib/inventory/types";

/** Lo apartado de cada lote de un producto, por código y en unidad base. */
type TakenByLot = ReadonlyMap<string, string>;

/**
 * Lo que los renglones de ARRIBA ya apartaron de cada lote, por renglón. Va en
 * el orden del documento, como «Disponible» y «Stock», y como cuenta el API.
 *
 * Solo cuentan los que ELIGIERON lote: uno en automático cede el suyo si otro
 * lo elige (`allocateFefo`), así que no se lo quita a nadie.
 */
export function lotsTakenAbove(rows: readonly DocumentRow[]): Map<string, TakenByLot> {
  const byProduct = new Map<string, TakenByLot>();
  const byRow = new Map<string, TakenByLot>();
  for (const row of rows) {
    const taken = byProduct.get(row.productId) ?? new Map<string, string>();
    byRow.set(row.id, taken);
    if (row.lotCode !== null) {
      const total = addQuantities(taken.get(row.lotCode) ?? "0", row.quantityBase ?? "0");
      byProduct.set(row.productId, new Map(taken).set(row.lotCode, total));
    }
  }
  return byRow;
}

/**
 * De qué lote sale una línea de SALIDA (Carlos, 2026-12-23): «que sí te
 * recomiende el próximo a vencer pero que puedas elegir el lote que pondrás en
 * la salida».
 *
 * La línea nace en el recomendado, que no es un lote fijo sino la regla de
 * siempre (primero lo que vence antes): si se pide más de lo que tiene el
 * primero, sigue con el siguiente. Debajo se lee de dónde va a salir. Elegir
 * un lote saca SOLO de ese, y si no alcanza la fila lo dice.
 *
 * Cada lote dice lo que queda para ESTE renglón: lo que hay menos lo que ya
 * apartaron los de arriba (`takenAbove`). Es el mismo número del aviso.
 */
export function ExitLotCell({
  documentId,
  row,
  product,
  takenAbove,
  editable,
}: {
  documentId: string;
  row: DocumentRow;
  product: DocumentProduct | undefined;
  takenAbove: TakenByLot | undefined;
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
  const describe = (lot: ExitLotOption) => {
    const taken = takenAbove?.get(lot.lotCode) ?? "0";
    const left = addQuantities(lot.quantity, `-${taken}`);
    // Si los de arriba piden de más, el lote se acaba: no queda en negativo.
    const quantity = formatQuantity(left.startsWith("-") ? "0" : left, product.baseUnit);
    return [
      lot.lotCode,
      ...(lot.expiresAt === null
        ? []
        : [
            t(lot.expired ? "inventory.document.lotExpired" : "inventory.document.lotExpires", {
              date: formatCalendarDate(lot.expiresAt, locale),
            }),
          ]),
      taken === "0"
        ? t("inventory.document.lotOnHand", { quantity })
        : t("inventory.document.lotLeft", { quantity, count: Number(quantity) }),
    ].join(" · ");
  };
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
