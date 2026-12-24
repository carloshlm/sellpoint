import {
  formatQuantity,
  formatQuantityWithUnit,
  isMeasuredUnit,
  isPackagePresentation,
} from "@sellpoint/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { resolveUiLocale } from "@/lib/accept-language";
import type { ApiError } from "@/lib/api";
import { moveExcessToNextLot, updateDocumentLine } from "@/lib/inventory/api";
import type { ExitLotChoice } from "@/lib/inventory/exit-lots";
import { formatCalendarDate } from "@/lib/inventory/format-date";
import { DOCUMENTS_QUERY_KEY } from "@/lib/inventory/hooks";
import type { DocumentProduct, DocumentRow } from "@/lib/inventory/types";

/** Lo que no tiene lote, como valor de un `<option>`. */
const NO_LOT = "";

/**
 * De qué lote sale una línea de SALIDA (Carlos, 2026-12-23): «que sí te
 * recomiende el próximo a vencer pero que puedas elegir el lote que pondrás en
 * la salida».
 *
 * Un renglón, un lote: el que se ve elegido es el único del que sale. Si se
 * pide más de lo que tiene, la fila lo dice y aquí se pasa lo que falta al
 * siguiente lote, en otro renglón.
 */
export function ExitLotCell({
  documentId,
  row,
  product,
  choice,
  editable,
  quantityUnsaved,
  onExcessMoved,
}: {
  documentId: string;
  row: DocumentRow;
  product: DocumentProduct | undefined;
  choice: ExitLotChoice | undefined;
  editable: boolean;
  /** Lo que falta se calculó con la cantidad guardada, no con la que se está escribiendo. */
  quantityUnsaved: boolean;
  /** El renglón que recibió lo que faltaba. */
  onExcessMoved: (lineId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const locale = resolveUiLocale(i18n);
  const reload = () =>
    queryClient.invalidateQueries({ queryKey: [...DOCUMENTS_QUERY_KEY, documentId] });

  const save = useMutation({
    mutationFn: (lotCode: string | null) =>
      // La ubicación y la caducidad son del lote ANTERIOR (la salida por
      // caducado las trae puestas): con otro lote señalarían a donde no está.
      updateDocumentLine(documentId, row.id, { lotCode, location: null, expiresAt: null }),
    // Se espera la recarga: mientras tanto el selector enseña lo elegido, no
    // lo de antes.
    onSuccess: reload,
  });

  const moveExcess = useMutation({
    mutationFn: () => moveExcessToNextLot(documentId, row.id),
    onSuccess: async (line) => {
      await reload();
      onExcessMoved(line.id);
    },
    // Lo más probable es que alguien haya vendido mientras tanto.
    onError: reload,
  });

  if (product?.tracksLots !== true) {
    return <LotText>—</LotText>;
  }
  const lots = product.lots ?? [];
  const name = (lotCode: string | null) => {
    if (lotCode === null) {
      return t("inventory.kardex.noLot");
    }
    const lot = lots.find((one) => one.lotCode === lotCode);
    return lot === undefined || lot.expiresAt === null
      ? lotCode
      : `${lotCode} · ${t(
          lot.expired ? "inventory.document.lotExpired" : "inventory.document.lotExpires",
          { date: formatCalendarDate(lot.expiresAt, locale) },
        )}`;
  };

  const source = choice === undefined ? (row.lotCode ?? undefined) : choice.source;
  // Sin lotes que elegir no hay selector: o no hay existencias, o nada de lo
  // que hay tiene lote. En una salida ya confirmada tampoco.
  if (!editable || choice === undefined || (lots.length === 0 && row.lotCode === null)) {
    return <LotText>{source === undefined ? "—" : name(source)}</LotText>;
  }

  const describe = (lotCode: string | null) => {
    const line = choice.lineWith(lotCode);
    if (line !== undefined) {
      return `${name(lotCode)} · ${t("inventory.document.lotOnLine", { line })}`;
    }
    const left = choice.leftFor(lotCode);
    const quantity = formatQuantity(left.quantity, product.baseUnit);
    const amount = left.taken
      ? t("inventory.document.lotLeft", { quantity, count: Number(quantity) })
      : t("inventory.document.lotOnHand", { quantity });
    return `${name(lotCode)} · ${amount}`;
  };
  const option = (lotCode: string | null) => (
    <option
      key={lotCode}
      value={lotCode ?? NO_LOT}
      // Se ve, con su motivo, en vez de desaparecer: si faltara, parecería que
      // el lote ya no tiene existencias.
      disabled={choice.lineWith(lotCode) !== undefined}
    >
      {describe(lotCode)}
    </option>
  );

  const selected = save.isPending ? save.variables : source;
  const inStock = [
    ...((product.unlotted ?? "0") === "0" ? [] : [null]),
    ...lots.map((lot) => lot.lotCode),
  ];
  // Un lote elegido que se quedó sin existencias ya no viene en la lista, pero
  // la línea lo sigue teniendo: sin su opción, el selector diría otro.
  const options =
    selected === undefined || inStock.includes(selected) ? inStock : [...inStock, selected];
  const { recommended } = choice;
  const others = options.filter((lotCode) => lotCode !== recommended);

  const { excess } = row;
  // El de pasar lo que falta se quita cuando ya no falta nada.
  const error = save.error ?? (row.errors.length > 0 ? moveExcess.error : null);
  const packaged = isPackagePresentation(
    product.presentations.find((presentation) => presentation.id === row.presentationId),
  );

  return (
    <>
      <label htmlFor={`line-${row.lineNo}-exit-lot`} className="sr-only">
        {t("inventory.document.lotCode")}
      </label>
      <select
        id={`line-${row.lineNo}-exit-lot`}
        value={selected ?? NO_LOT}
        onChange={(event) => save.mutate(event.target.value === NO_LOT ? null : event.target.value)}
        // El lector de códigos escribe como un teclado, y un selector con el
        // foco brinca a la opción que empieza con lo tecleado: escanear el
        // siguiente producto cambiaría este lote sin avisar. Las flechas, la
        // barra espaciadora y Tab siguen igual.
        onKeyDown={(event) => {
          if (event.key.length === 1 && event.key !== " ") {
            event.preventDefault();
          }
        }}
        // `field-sizing`: mide lo que el lote elegido, no la opción más larga. «Ya
        // está en el renglón 1» ensanchaba solo a unos renglones y quedaban
        // disparejos.
        className="field-sizing-content max-w-full rounded-md border border-input bg-background px-2 py-1 text-sm"
      >
        {recommended === undefined ? (
          options.map(option)
        ) : (
          <>
            <optgroup label={t("inventory.document.lotRecommended")}>
              {option(recommended)}
            </optgroup>
            {others.length > 0 && (
              <optgroup label={t("inventory.document.lotOthers")}>{others.map(option)}</optgroup>
            )}
          </>
        )}
      </select>
      {excess != null && (
        <button
          type="button"
          // A cuál va, para quien quiera saberlo antes de presionarlo.
          title={name(excess.nextLotCode)}
          disabled={quantityUnsaved || save.isPending || moveExcess.isPending}
          onClick={() => moveExcess.mutate()}
          className="mt-1.5 block rounded-md border border-input bg-background px-2 py-1 text-left font-medium text-xs outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
        >
          {t("inventory.document.moveExcess", {
            quantity:
              packaged || !isMeasuredUnit(product.baseUnit)
                ? excess.quantity
                : formatQuantityWithUnit(excess.quantity, product.baseUnit, locale),
          })}
        </button>
      )}
      {error !== null && (
        <span role="alert" className="mt-1 block text-destructive text-xs">
          {(error as unknown as ApiError).message}
        </span>
      )}
    </>
  );
}

/** Texto a la altura de los campos de la fila, como las demás celdas. */
function LotText({ children }: { children: string }) {
  return <div className="flex min-h-[30px] items-center">{children}</div>;
}
