import {
  addQuantities,
  type Currency,
  documentRejectsPastExpiry,
  effectiveDocumentDate,
  formatMoney,
  formatQuantity,
  formatQuantityWithDecimals,
  formatQuantityWithUnit,
  type InventoryDocumentType,
  isMeasuredUnit,
  isPackagePresentation,
  LOT_EXPIRY_MAX_DATE,
  LOT_EXPIRY_MIN_DATE,
  localeToBcp47,
  normalizeLotCode,
  REASON_RULES,
  unitLabelFor,
  unitName,
} from "@sellpoint/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { LineCounts } from "@/components/common/line-counts";
import { Money } from "@/components/common/money";
import { WarehouseTag } from "@/components/common/warehouse-tag";
import { MoneyInput } from "@/components/form/money-input";
import {
  LINE_COST_FIELD,
  LINE_PRESENTATION_LIMIT,
  LINE_TABLE,
} from "@/components/purchases/line-field-widths";
import { Button } from "@/components/ui/button";
import { CaptureUnitToggle } from "@/components/ui/capture-unit-toggle";
import { ScrollableTable } from "@/components/ui/scrollable-table";
import { ITEM_NAME_CELL } from "@/components/ui/table";
import { resolveUiLocale } from "@/lib/accept-language";
import type { ApiError } from "@/lib/api";
import { usePermissions } from "@/lib/auth/permissions";
import { fieldErrorsOf } from "@/lib/field-errors";
import { removeDocumentLine, updateDocumentLine } from "@/lib/inventory/api";
import { headerErrors } from "@/lib/inventory/entry-schema";
import { type ExitLotChoice, exitLotChoices } from "@/lib/inventory/exit-lots";
import {
  businessLotExpiryToday,
  formatBusinessDate,
  formatCalendarDate,
} from "@/lib/inventory/format-date";
import {
  DOCUMENTS_QUERY_KEY,
  useCancelDocument,
  useConfirmDocument,
  useDocument,
} from "@/lib/inventory/hooks";
import { useProductLots } from "@/lib/inventory/kardex-hooks";
import type {
  CountBreakdownEntry,
  DocumentPresentation,
  DocumentProduct,
  DocumentRow,
} from "@/lib/inventory/types";
import { mismoImporte, moneyInitialValue, moneyInputError } from "@/lib/money";
import { useOpenScreen } from "@/lib/nav/open-screen";
import { useCaptureUnit } from "@/lib/use-capture-unit";
import { useHasMultipleWarehouses } from "@/lib/warehouses/branches";
import { useAuthStore } from "@/stores/auth.store";
import { AddLineForm } from "./add-line-form";
import {
  breakdownPresentations,
  CountBreakdownPanel,
  formatCountBreakdown,
} from "./count-breakdown";
import { CountPanel, CountSummary } from "./count-panel";
import { DocumentHeaderForm } from "./document-header-form";
import { ExitLotCell } from "./exit-lot-cell";
import { PrintDocumentButton } from "./print-document-button";

const DEBOUNCE_MS = 400;

interface DocumentDetailProps {
  documentId: string;
}

/**
 * F3-DOC-09 + F3-ENTRY-02 — la pantalla del documento.
 *
 * **Una sola pantalla con dos caras.** En `draft` es captura con autoguardado y
 * previa en vivo; en `confirmed` o `canceled` es solo lectura de lo que
 * realmente pasó. Separarlas obligaría a mantener dos veces la misma tabla y
 * las haría divergir — y para quien la usa es el mismo papel, antes y después
 * de firmarlo.
 *
 * El panel de previa no es un extra: es lo que evita confirmar a ciegas. Cada
 * fila dice qué hay HOY y en qué queda, y las que están mal se marcan antes de
 * que el stock se mueva.
 *
 * Lo que agrega F3-ENTRY-02: el MOTIVO, que decide qué campos pide la cabecera
 * y si las líneas llevan costo. Esa reactividad sale de `REASON_RULES` —la
 * misma tabla que valida el API—, así que el formulario no puede pedir algo
 * distinto de lo que el servidor exige.
 */
/**
 * De qué lista cuelga cada documento. Su detalle vive en
 * `/movements/documents/:id`, fuera de las rutas del menú, y sin esto uno se
 * perdía (Carlos, 2026-10-31).
 */
const LIST_BY_TYPE: Record<InventoryDocumentType, string> = {
  entry: "/movements/entries",
  exit: "/movements/exits",
  physical_count: "/movements/counts",
};

export function DocumentDetail({ documentId }: DocumentDetailProps) {
  const { t, i18n } = useTranslation();
  const variasSucursales = useHasMultipleWarehouses();
  const { has } = usePermissions();
  // Las fechas de la cabecera se leen en la zona del NEGOCIO, como el listado.
  const timeZone = useAuthStore((state) => state.user?.tenant?.timezone);
  const localeTag = localeToBcp47(resolveUiLocale(i18n));
  // El interruptor de ubicaciones del NEGOCIO. Hook: va arriba del return
  // temprano de carga, o React ve distinta cantidad entre renders.
  const usaUbicaciones = useAuthStore((state) => state.user?.tenant?.usesLocations === true);
  // F9-COSTMODE-07: en qué base captura el negocio su costo (sin/con impuesto).
  const costTaxMode = useAuthStore((state) => state.user?.tenant?.costTaxMode ?? "excluded");
  const { data: document, isPending } = useDocument(documentId);
  // Las dos mitades de un traspaso se abren desde Traspasos, y ahí regresan.
  const isTransfer = document?.reasonCode === "transfer" || document?.transferId != null;
  useOpenScreen(
    document
      ? {
          name: document.folio,
          under: isTransfer ? "/movements/transfers" : LIST_BY_TYPE[document.type],
        }
      : null,
  );
  const [dialog, setDialog] = useState<"confirm" | "cancel" | null>(null);
  // La línea recién agregada desde el buscador: su CANTIDAD recibe el foco.
  // A qué renglón va el cursor. Cuenta las veces: agregar otra vez un producto
  // que ya está regresa a SU renglón, aunque el cursor ya hubiera estado ahí.
  const [focusLine, setFocusLine] = useState<{ id: string | null; times: number }>({
    id: null,
    times: 0,
  });
  const focusQuantityOf = (id: string | null) =>
    setFocusLine(({ times }) => ({ id, times: times + 1 }));
  const [confirmado, setConfirmado] = useState(false);
  // El aviso de "asentado": se trae a la vista al confirmar.
  const avisoRef = useRef<HTMLDivElement>(null);

  /**
   * Al asentar, el aviso de "movimiento confirmado" se trae a la vista.
   *
   * Vive ARRIBA del documento y un conteo de 300 líneas deja al usuario a
   * media página: sin esto confirma, no ve cambiar nada donde está mirando y
   * no sabe si funcionó (Carlos, 2026-08-31).
   *
   * Va como EFECTO y no dentro del `onSuccess`: así React lo limpia con el
   * desmontaje en vez de dispararse fuera del ciclo de vida. Y
   * `scrollIntoView` se llama con `?.` porque jsdom no lo implementa — en un
   * test no debe reventar por un adorno visual.
   */
  useEffect(() => {
    if (confirmado) {
      avisoRef.current?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    }
  }, [confirmado]);
  // El error del confirm/anular. Sin esto el fallo era SILENCIOSO: el diálogo
  // se cerraba y el usuario veía "no pasa nada" — indebuggeable hasta para
  // quien lo reporta. El filtro del API ya manda el mensaje traducido.
  const [actionError, setActionError] = useState<string | null>(null);
  // F10-MANFIX-01: cuando el confirmar falla por CAMPO (hoy, solo la nota del
  // traspaso con faltante), el error se pinta bajo su input y no como banner
  // suelto — mismo criterio que `supplier-form.tsx`.
  const [confirmFieldErrors, setConfirmFieldErrors] = useState<Map<string, string>>(new Map());
  const [drifted, setDrifted] = useState(0);
  const [soloDiscrepancias, setSoloDiscrepancias] = useState(false);

  /**
   * Los campos de todas las líneas, con cómo devolverle a cada uno su valor.
   *
   * Cuando la pistola dispara con el cursor parado en una cantidad, un lote o
   * una ubicación, esos dígitos aterrizan ahí: para saber que era un escaneo
   * hacen falta varias teclas, y para entonces las primeras ya entraron.
   * Deshacerlo es posible; adivinarlo antes de tiempo, no.
   */
  const camposDeLineas = useRef(new Map<HTMLInputElement, (valor: string) => void>());
  const registrarCampo =
    (restaurar: (valor: string) => void) => (campo: HTMLInputElement | null) => {
      if (campo === null) {
        return;
      }
      const mapa = camposDeLineas.current;
      mapa.set(campo, restaurar);
      // React 19 llama a esta limpieza al desmontar: sin ella el mapa
      // guardaría para siempre los campos de cada línea borrada.
      return () => mapa.delete(campo);
    };

  const confirmDocument = useConfirmDocument(documentId);
  const cancelDocument = useCancelDocument(documentId);

  if (isPending || document === undefined) {
    return <p className="text-muted-foreground text-sm">{t("common.form.loading")}</p>;
  }

  const esConteo = document.type === "physical_count";
  const editable = document.status === "draft" && has("inventory:movement");
  // Aprobar un conteo puede reescribir el saldo de todo un almacén: es el
  // único tipo que exige `inventory:manage`. Sin él el borrador se captura
  // igual y queda esperando a quien pueda firmarlo.
  const puedeConfirmar = editable && (!esConteo || has("inventory:manage"));
  const conErrores = document.summary.errors > 0;
  const conColumnaFinal = editable || conErrores;
  // Carlos (2026-10-31): un conteo ya confirmado (o anulado) no tiene saldo
  // que mostrar por línea —solo «—»— y la columna confundía. En el borrador se
  // queda: ahí es la previa de cómo va a quedar el saldo.
  const conStock = !esConteo || document.status === "draft";
  const sinLineas = document.rows.length === 0;
  // El calendario de la caducidad ofrece lo que el API acepta (Carlos,
  // 2026-11-02): en una entrada de mercancía, de hoy en adelante; en las
  // demás, cualquier día de 2000 a 2099. El API es la garantía.
  const minCaducidad = documentRejectsPastExpiry(document)
    ? businessLotExpiryToday(timeZone)
    : LOT_EXPIRY_MIN_DATE;

  // La cabecera se valida ANTES de mandar: descubrir que faltaba la nota por
  // un 400 sería enterarse de un requisito que la pantalla nunca mostró.
  // Un CONTEO no tiene motivo que elegir: se lo pone la aprobación
  // (`physical_count` no está en `SELECTABLE_*_REASONS`). Exigírselo dejaría el
  // confirmar trabado para siempre.
  const faltaCabecera =
    !esConteo &&
    (document.reasonCode === null || headerErrors(document.reasonCode, document).size > 0);

  const rules = document.reasonCode === null ? null : REASON_RULES[document.reasonCode];
  const conCosto = rules?.requiresUnitCost ?? false;
  // Columnas de lote solo si el documento es una entrada Y algún producto los
  // controla — en los demás documentos serían ancho muerto.
  /**
   * El CONTEO también captura lote, caducidad y ubicación.
   *
   * Antes solo la entrada mostraba estas columnas, y el resultado era una
   * trampa: al subir la plantilla, una línea sin lote fallaba con
   * `inventory.lot_required` —"falta indicar cuál"— y la pantalla no ofrecía
   * NINGÚN lugar donde indicarlo. El usuario quedaba pidiéndole al Excel algo
   * que ya había fallado (Carlos, 2026-08-30).
   *
   * La SALIDA tiene su propia columna (`conLoteDeSalida`): ahí el lote no se
   * escribe, se elige de los que hay.
   */
  const conLote =
    (document.type === "entry" || document.type === "physical_count") &&
    document.products.some((p) => p.tracksLots === true);

  /**
   * En una salida el lote se ELIGE y viene recomendado el que vence primero
   * (Carlos, 2026-12-23). En el borrador también lo lee quien solo consulta.
   * Ya confirmada, la columna solo existe si alguien eligió uno: de dónde
   * salió lo automático lo dicen el PDF y el kardex.
   */
  const conLoteDeSalida =
    document.type === "exit" &&
    document.products.some((p) => p.tracksLots === true) &&
    (document.status === "draft" || document.rows.some((row) => row.lotCode !== null));

  /**
   * La UBICACIÓN no depende de los lotes: la decide el NEGOCIO.
   *
   * Carlos (2026-08-31): «hay productos sin lote ni caducidad que sí deberían
   * poder tener ubicación». Tiene razón — atarla a `tracksLots` dejaba sin
   * dónde escribirla justo a los productos más comunes.
   *
   * Para los que llevan lote, la ubicación es parte de la identidad del saldo
   * (`stock_lots` es lote+almacén+ubicación). Para los que no, se guarda como
   * la ubicación de REFERENCIA del producto al confirmar: el conteo es el
   * momento en que se descubre dónde está de verdad cada cosa.
   */
  const conUbicacion =
    usaUbicaciones && (document.type === "entry" || document.type === "physical_count");
  const productosPorId = new Map(document.products.map((p) => [p.id, p]));
  // Qué lote se recomienda en cada renglón y cuánto queda de los demás.
  const lotChoices = conLoteDeSalida ? exitLotChoices(document.rows, document.products) : undefined;
  // F10-BULK-08: el total de cada producto con varios renglones. Es de
  // entradas, salidas y traspasos: el conteo tiene su propio resumen.
  const summaries = esConteo
    ? new Map<string, ProductSummary>()
    : summarizeByProduct(document.rows);
  // La fila del resumen ocupa la tabla entera: las mismas columnas que el encabezado.
  const columnCount =
    2 +
    (esConteo ? 3 : 2) +
    (conCosto ? 1 : 0) +
    (conLote ? 2 : 0) +
    (conLoteDeSalida ? 1 : 0) +
    (conUbicacion ? 1 : 0) +
    (conStock ? 1 : 0) +
    (conColumnaFinal ? 1 : 0);

  return (
    <section className="flex flex-col gap-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="font-mono font-semibold text-2xl">{document.folio}</h1>
            <WarehouseTag warehouse={document.warehouse} />
          </div>
          <p className="text-muted-foreground text-sm">
            {[
              t(`inventory.documentType.${document.type}`),
              // Con varias sucursales ya la dice la etiqueta (F10-BRANCHTAG).
              ...(variasSucursales ? [] : [document.warehouse.name]),
              t(`inventory.status.${document.status}`),
            ].join(" · ")}
          </p>
          {/* Cuándo se abrió y cuándo se asentó o canceló, con hora, en la zona
              del negocio (Carlos, 2026-09-02). */}
          <p className="text-muted-foreground text-sm">
            {t("inventory.document.openedAt", {
              date: formatBusinessDate(document.createdAt, localeTag, timeZone, true),
            })}
            {document.status !== "draft" &&
              ` · ${t(
                document.status === "canceled"
                  ? "inventory.document.canceledAt"
                  : "inventory.document.postedAt",
                {
                  date: formatBusinessDate(
                    effectiveDocumentDate(document),
                    localeTag,
                    timeZone,
                    true,
                  ),
                },
              )}`}
          </p>
          {!editable && document.reasonCode !== null && (
            <p className="text-muted-foreground text-sm">
              {t(`inventory.reason.${document.reasonCode}`)}
              {document.reference !== null && ` · ${document.reference}`}
            </p>
          )}
          {!editable && document.reasonNote !== null && (
            <p className="text-muted-foreground text-sm italic">{document.reasonNote}</p>
          )}
        </div>

        <div className="flex items-start gap-2">
          {/* Un borrador no tiene PDF (Carlos, 2026-09-02): el botón ni aparece. */}
          {document.status !== "draft" && (
            <PrintDocumentButton documentId={documentId} folio={document.folio} />
          )}
          {puedeConfirmar && (
            <>
              <Button variant="outline" type="button" onClick={() => setDialog("cancel")}>
                {t("inventory.document.cancel")}
              </Button>
              {/* En un conteo (Carlos, 2026-11-01) el botón dice «Confirmar
                  inventario» y se queda arriba junto a «Anular», pero apagado
                  hasta que se sube la plantilla: las líneas de un conteo solo
                  entran así, y sin líneas no hay nada que aprobar. */}
              <Button
                type="button"
                onClick={() => setDialog("confirm")}
                disabled={conErrores || sinLineas || faltaCabecera || confirmDocument.isPending}
                title={
                  esConteo && sinLineas
                    ? t("inventory.document.confirmCountNeedsUpload")
                    : undefined
                }
              >
                {esConteo ? t("inventory.document.confirmCount") : t("inventory.document.confirm")}
              </Button>
            </>
          )}
        </div>
      </header>

      {confirmado && (
        <div
          ref={avisoRef}
          role="status"
          // Verde y no el morado de la marca: `bg-primary/10` decía "aquí hay
          // algo" pero no "salió bien", y este aviso aparece justo después de
          // mover stock — el momento donde más importa distinguir el éxito de
          // un simple mensaje (Carlos, 2026-08-30). El token `success` ya
          // existía en el tema, con su par para el modo oscuro; nadie lo
          // estaba usando.
          className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-success-soft px-4 py-3 text-sm"
        >
          <div className="flex flex-col">
            <span className="font-medium">{t("inventory.document.confirmedTitle")}</span>
            <span className="text-muted-foreground">
              {t("inventory.document.confirmedBody", { folio: document.folio })}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {document.reasonCode === "transfer" && (
              <Button asChild variant="outline">
                <Link to="/movements/transfers">{t("inventory.document.goToTransfers")}</Link>
              </Button>
            )}
            {/* El botón de imprimir vive UNA vez, en la cabecera (Carlos,
                2026-09-15): repetirlo acá daba dos botones iguales a un palmo
                de distancia y ninguno decía por qué eran dos. */}
          </div>
        </div>
      )}

      {actionError !== null && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm">
          {actionError}
        </p>
      )}

      {editable && esConteo && <CountPanel document={document} />}
      {esConteo && <CountSummary document={document} />}
      {editable && !esConteo && (
        <DocumentHeaderForm document={document} confirmErrors={confirmFieldErrors} />
      )}

      {!editable && document.status !== "draft" && (
        <p className="rounded-md bg-muted px-3 py-2 text-muted-foreground text-sm">
          {t("inventory.document.readOnly")}
        </p>
      )}

      {esConteo && editable && !puedeConfirmar && (
        <p className="rounded-md bg-muted px-3 py-2 text-muted-foreground text-sm">
          {t("inventory.count.needsManage")}
        </p>
      )}

      {drifted > 0 && (
        <p className="rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">
          {t("inventory.count.drifted", { count: drifted })}
        </p>
      )}

      {conErrores && (
        <p className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm">
          {t("inventory.document.hasErrors")}
        </p>
      )}

      {editable && !esConteo && (
        <AddLineForm
          documentId={documentId}
          onAdded={focusQuantityOf}
          camposDeLineas={camposDeLineas}
          escaneoActivo={editable}
        />
      )}

      {esConteo && !sinLineas && (
        <label className="flex w-fit items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="onlyDiscrepancies"
            checked={soloDiscrepancias}
            onChange={(event) => setSoloDiscrepancias(event.target.checked)}
          />
          {t("inventory.count.onlyDiscrepancies")}
        </label>
      )}

      {sinLineas ? (
        <p className="text-muted-foreground text-sm">{t("inventory.document.emptyLines")}</p>
      ) : (
        <ScrollableTable>
          <table className={LINE_TABLE}>
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="px-2 py-2 font-medium">#</th>
                <th className="px-2 py-2 font-medium">{t("inventory.document.product")}</th>
                {/*
                  En un CONTEO no se elige presentación ni se captura una
                  "cantidad a mover": se cuenta lo que hay, en unidad base
                  (Carlos, 2026-08-31 — el SKU ya trae su presentación del
                  catálogo, y dejarla editable acá invita a cambiar el
                  significado de lo contado). Sus columnas son otras.
                */}
                {esConteo ? (
                  <>
                    <th className="px-2 py-2 font-medium">{t("inventory.count.theoretical")}</th>
                    <th className="px-2 py-2 font-medium">{t("inventory.count.counted")}</th>
                    <th className="px-2 py-2 font-medium">{t("inventory.count.difference")}</th>
                  </>
                ) : (
                  <>
                    <th className="px-2 py-2 font-medium">
                      {t("inventory.document.presentation")}
                    </th>
                    <th className="px-2 py-2 font-medium">{t("inventory.document.quantity")}</th>
                  </>
                )}
                {conCosto && (
                  <th className="px-2 py-2 font-medium">
                    {t("inventory.document.unitCost")}
                    {editable && (
                      <span className="block font-normal text-muted-foreground text-xs">
                        {t(
                          costTaxMode === "included"
                            ? "inventory.document.unitCostHintIncluded"
                            : "inventory.document.unitCostHintExcluded",
                        )}
                      </span>
                    )}
                  </th>
                )}
                {conLote && (
                  <>
                    <th className="px-2 py-2 font-medium">{t("inventory.document.lotCode")}</th>
                    <th className="px-2 py-2 font-medium">
                      {t("inventory.document.lotExpiresAt")}
                    </th>
                  </>
                )}
                {conLoteDeSalida && (
                  <th className="px-2 py-2 font-medium">{t("inventory.document.lotCode")}</th>
                )}
                {conUbicacion && (
                  <th className="px-2 py-2 font-medium">{t("inventory.document.location")}</th>
                )}
                {conStock && (
                  <th className="px-2 py-2 font-medium">{t("inventory.document.stockChange")}</th>
                )}
                {/* La última columna: «Quitar línea» y el aviso de una línea con
                    error. Existe si el documento se puede editar o trae errores,
                    y ENTONCES la tiene cada fila: con una celda de más solo en las
                    filas con error, la tabla quedaba chueca (Carlos, 2026-10-22). */}
                {conColumnaFinal && <th className="px-2 py-2" />}
              </tr>
            </thead>
            <tbody>
              {document.rows
                .filter(
                  (row) =>
                    !esConteo ||
                    !soloDiscrepancias ||
                    (row.difference !== null &&
                      row.difference !== undefined &&
                      row.difference !== "0"),
                )
                .map((row) => {
                  const summary = summaries.get(row.productId);
                  const product = productosPorId.get(row.productId);
                  return (
                    // Por `id` y no por `lineNo` (Carlos, 2026-09-01): al volver a
                    // subir el conteo, las líneas nuevas traen los mismos números y
                    // React reutilizaba el componente con su contado viejo en el
                    // useState — cajita vacía con la diferencia ya calculada.
                    <Fragment key={row.id}>
                      <LineRow
                        documentId={documentId}
                        row={row}
                        focusQuantity={row.id === focusLine.id ? focusLine.times : 0}
                        product={product}
                        editable={editable}
                        conCosto={conCosto}
                        conLote={conLote}
                        conLoteDeSalida={conLoteDeSalida}
                        lotChoice={lotChoices?.get(row.id)}
                        onExcessMoved={focusQuantityOf}
                        conUbicacion={conUbicacion}
                        esSalida={document.type === "exit"}
                        esConteo={esConteo}
                        conStock={conStock}
                        conColumnaFinal={conColumnaFinal}
                        columnCount={columnCount}
                        minCaducidad={minCaducidad}
                        registrarCampo={registrarCampo}
                      />
                      {summary?.lastRowId === row.id && product !== undefined && (
                        <ProductSummaryRow
                          summary={summary}
                          product={product}
                          isExit={document.type === "exit"}
                          columnCount={columnCount}
                        />
                      )}
                    </Fragment>
                  );
                })}
            </tbody>
          </table>
        </ScrollableTable>
      )}

      {/* El documento ENTERO, aunque «solo discrepancias» esconda filas. En un
          inventario físico las piezas son las contadas. */}
      {!sinLineas && (
        <LineCounts
          lines={document.rows.map((row) => ({
            quantity: esConteo ? (row.counted ?? null) : row.quantityInput,
            presentationId: esConteo ? null : row.presentationId,
            product: productosPorId.get(row.productId),
          }))}
        />
      )}

      {dialog === "confirm" && (
        <ConfirmDialog
          title={t("inventory.document.confirmTitle", {
            type: t(`inventory.documentType.${document.type}`),
          })}
          body={t(
            variasSucursales
              ? "inventory.document.confirmStockOf"
              : "inventory.document.confirmBody",
            { count: document.rows.length },
          )}
          confirmLabel={`${t("inventory.document.confirm")} ${t(
            `inventory.documentType.${document.type}`,
          ).toLowerCase()}`}
          cancelLabel={t("common.form.cancel")}
          busy={confirmDocument.isPending}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            setActionError(null);
            setConfirmFieldErrors(new Map());
            confirmDocument.mutate(undefined, {
              onSuccess: (res) => {
                setConfirmado(true);
                setDrifted((res as { drifted?: number }).drifted ?? 0);
              },
              onError: (apiError: ApiError) => {
                // Un error POR CAMPO (hoy, la nota del traspaso) se pinta bajo
                // su input; sin eso, el mensaje general de siempre.
                const byField = fieldErrorsOf(apiError);
                setConfirmFieldErrors(byField);
                if (byField.size === 0) {
                  setActionError(apiError.message);
                }
              },
              onSettled: () => setDialog(null),
            });
          }}
        >
          {variasSucursales && (
            <>
              <WarehouseTag warehouse={document.warehouse} />
              <p className="text-sm">{t("inventory.document.confirmFinal")}</p>
            </>
          )}
        </ConfirmDialog>
      )}

      {dialog === "cancel" && (
        <ConfirmDialog
          title={t("inventory.document.cancelTitle", { folio: document.folio })}
          body={t("inventory.document.cancelBody", { folio: document.folio })}
          // Carlos (2026-09-15): «Cancelar» junto a «Cancelar» obligaba a adivinar
          // cuál anula el folio y cuál cierra el diálogo. Los botones nombran lo
          // que pasa: anular ESE folio, o conservar el borrador.
          confirmLabel={t("inventory.document.cancelConfirm", { folio: document.folio })}
          cancelLabel={t("inventory.document.keepDraft")}
          busy={cancelDocument.isPending}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            setActionError(null);
            cancelDocument.mutate(undefined, {
              onError: (apiError: ApiError) => setActionError(apiError.message),
              onSettled: () => setDialog(null),
            });
          }}
        />
      )}
    </section>
  );
}

/**
 * Una fila del borrador, con AUTOGUARDADO: cada cambio se manda con debounce.
 *
 * El debounce no es cosmético — sin él, escribir "1500" haría cuatro requests y
 * la previa parpadearía con saldos intermedios que nunca existieron.
 */
function LineRow({
  documentId,
  row,
  product,
  editable,
  conCosto,
  conLote,
  conLoteDeSalida,
  lotChoice,
  onExcessMoved,
  conUbicacion,
  esSalida,
  esConteo,
  conStock,
  conColumnaFinal,
  columnCount,
  minCaducidad,
  focusQuantity,
  registrarCampo,
}: {
  documentId: string;
  row: DocumentRow;
  product: DocumentProduct | undefined;
  editable: boolean;
  conCosto: boolean;
  conLote: boolean;
  conLoteDeSalida: boolean;
  /** El lote recomendado y lo que queda de cada uno; solo en una salida. */
  lotChoice: ExitLotChoice | undefined;
  /** Lo que faltaba en este renglón ya pasó a este otro. */
  onExcessMoved: (lineId: string) => void;
  conUbicacion: boolean;
  esSalida: boolean;
  esConteo: boolean;
  /** La columna «Stock» va o no va en toda la tabla: encabezado y celdas juntos. */
  conStock: boolean;
  /** La tabla tiene su última columna (quitar y avisos): la fila también, aunque vacía. */
  conColumnaFinal: boolean;
  /** Las columnas de la tabla: el desglose del conteo ocupa una fila entera. */
  columnCount: number;
  /** El `min` del calendario de la caducidad: hoy en una entrada de mercancía. */
  minCaducidad: string;
  /** Cambia cada vez que el cursor debe ir a la cantidad de esta línea; 0, nunca. */
  focusQuantity: number;
  /** Deja este campo en el mapa del padre, con cómo devolverle su valor. */
  registrarCampo: (restaurar: (valor: string) => void) => (campo: HTMLInputElement | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const currency = (useAuthStore((s) => s.user?.tenant.currency) ?? "MXN") as Currency;
  const presentacion = product?.presentations.find((p) => p.id === row.presentationId);
  // Sin presentación la línea va en unidad base (p. ej. la recepción de un
  // traspaso): se llama como el producto, «Pieza», y no «Unidad base». Solo con
  // el producto desconocido queda el texto genérico.
  const nombreBase =
    product === undefined
      ? t("inventory.document.presentationBase")
      : unitName(product.baseUnit, resolveUiLocale(i18n));
  const baseUnit = product?.baseUnit ?? "";
  /**
   * F10-BULK-06 — los 600 g sueltos del queso se escriben como 600, no como
   * 0.600. El botón de unidad va en el renglón que está en la presentación
   * BASE del producto (`isBase` del API, o la «Unidad base» de una línea sin
   * presentación): en un empaque la cantidad son empaques, y «Bolsa 1 Kg»
   * también es un empaque aunque valga 1. El conteo no lo lleva: ahí se cuenta
   * en unidad base y su desglose es F10-BULK-10.
   *
   * El campo guarda lo TECLEADO, en la unidad elegida; el autoguardado manda
   * `capture.toBase(quantity)`, así que el API sigue recibiendo la cantidad en
   * la unidad de la presentación y no cambia.
   */
  const atBasePresentation =
    editable &&
    !esConteo &&
    product !== undefined &&
    (presentacion === undefined ? row.presentationId === null : presentacion.isBase === true);
  const capture = useCaptureUnit(baseUnit, atBasePresentation);
  const shownQuantity = (saved: string | null) =>
    saved === null ? "" : (capture.fromBase(saved) ?? saved);
  const [quantity, setQuantity] = useState(() => shownQuantity(row.quantityInput));
  /**
   * La cantidad guardada, en gris, cuando el botón eligió una unidad en la que
   * no se puede escribir (7 in en pies): el campo queda vacío y NO se guarda
   * nada hasta que alguien teclee (`changeCaptureUnit`).
   */
  const [quantityPlaceholder, setQuantityPlaceholder] = useState<string | null>(null);
  const typeQuantity = (text: string) => {
    setQuantity(text);
    setQuantityPlaceholder(null);
  };
  /**
   * Al cambiar la presentación, el API conserva el número y cambia lo que
   * significa: «2» bolsas pasan a ser 2 kilogramos. El campo se vuelve a
   * escribir en la unidad que toca AHORA (2000 si el botón está en «g»), en el
   * mismo render: si no, el autoguardado leería «2» como 2 g y lo guardaría.
   */
  const [quantityPresentationId, setQuantityPresentationId] = useState(row.presentationId);
  if (quantityPresentationId !== row.presentationId) {
    setQuantityPresentationId(row.presentationId);
    setQuantity(shownQuantity(row.quantityInput));
    setQuantityPlaceholder(null);
  }
  const quantityInBase = capture.toBase(quantity);
  const quantityToSave = quantityInBase.quantity;
  /**
   * La cantidad también cambia sin que nadie la teclee AQUÍ: al pasar lo que
   * falta a otro lote cambian dos renglones. El campo toma la nueva si no hay
   * nada escrito sin guardar; si no, seguiría diciendo 160 y el autoguardado
   * lo regresaría. La recarga de lo que este mismo campo mandó (`sentQuantities`)
   * no cuenta: mientras llegaba, la persona pudo seguir escribiendo.
   */
  const [sentQuantities, setSentQuantities] = useState<readonly string[]>([]);
  const [savedQuantity, setSavedQuantity] = useState(row.quantityInput);
  if (savedQuantity !== row.quantityInput) {
    setSavedQuantity(row.quantityInput);
    const echo = sentQuantities.findIndex((sent) => sameQuantity(sent, row.quantityInput));
    if (echo >= 0) {
      setSentQuantities(sentQuantities.slice(echo + 1));
    } else if (
      quantityPlaceholder !== null ||
      (quantityToSave !== null && sameQuantity(quantityToSave, savedQuantity))
    ) {
      setQuantity(shownQuantity(row.quantityInput));
      setQuantityPlaceholder(null);
    }
  }
  // Lo CONTADO: el dato que un inventario físico viene a capturar.
  const [counted, setCounted] = useState(row.counted ?? "");
  /**
   * F10-BULK-10 — «Contar por presentaciones». El total del desglose lo
   * calcula el API y llega en la respuesta: se escribe en «Contado» y se
   * recuerda aquí para que el autoguardado de «Contado» no lo vuelva a mandar
   * como contado tecleado, que borraría el desglose. Teclear lo olvida.
   */
  const [breakdownOpen, setBreakdownOpen] = useState(false);
  const breakdownTrigger = useRef<HTMLButtonElement | null>(null);
  const breakdownCounted = useRef<string | null>(null);
  const conDesglose =
    esConteo && product !== undefined && breakdownPresentations(product).length > 0;
  const closeBreakdown = () => {
    setBreakdownOpen(false);
    breakdownTrigger.current?.focus();
  };
  // A dos decimales desde que abre: el API devuelve «6», no «6.00».
  const [unitCost, setUnitCost] = useState(moneyInitialValue(row.unitCost));
  const [lotCode, setLotCode] = useState(row.lotCode ?? "");
  const [expiresAt, setExpiresAt] = useState(row.expiresAt?.slice(0, 10) ?? "");
  // La ubicación (pasillo, estante, rack). La línea NACE con la de la FICHA
  // del producto (Carlos, 2026-09-01): la ficha dice dónde suele estar, y
  // quien recibe solo corrige si esta vez quedó en otro lado. Al confirmar,
  // lo capturado vuelve a la ficha — el ciclo se cierra solo.
  const [location, setLocation] = useState(row.location ?? product?.location ?? "");
  const primeraCarga = useRef(true);
  const primeraCargaCosto = useRef(true);
  const costoInvalido = moneyInputError(unitCost) !== null;
  const primeraCargaLote = useRef(true);
  const primeraCargaCaducidad = useRef(true);
  const primeraCargaUbicacion = useRef(true);
  const primeraCargaContado = useRef(true);
  const quantityRef = useRef<HTMLInputElement | null>(null);
  /**
   * El campo de la cantidad lleva DOS refs: el del foco —que aterriza ahí al
   * agregar la línea— y el del registro, que es lo que permite devolverle su
   * valor cuando la pistola dispara con el cursor parado encima.
   */
  const refDeCantidad =
    (restaurar: (valor: string) => void) => (campo: HTMLInputElement | null) => {
      quantityRef.current = campo;
      return registrarCampo(restaurar)(campo);
    };
  /**
   * El stock del producto se consulta PEREZOSO: recién cuando el usuario
   * enfoca el campo de lote. Un documento de 80 líneas no tiene por qué
   * disparar 80 consultas de stock al abrirse — y quien no toca el lote no
   * paga nada.
   */
  const [lotTocado, setLotTocado] = useState(false);
  // El REGISTRO de lotes y no el stock: un lote agotado sigue teniendo su
  // fecha, y el API rebota otra distinta (Carlos, 2026-09-11).
  const { data: lotesProducto } = useProductLots(conLote && lotTocado ? row.productId : undefined);

  const invalidar = () => {
    // Recargar el documento es lo que refresca la PREVIA: el stock resultante
    // lo calcula el servidor, no la pantalla.
    void queryClient.invalidateQueries({ queryKey: [...DOCUMENTS_QUERY_KEY, documentId] });
  };

  const guardar = useMutation({
    mutationFn: (value: number | null) =>
      updateDocumentLine(documentId, row.id, { quantity: value }),
    onSuccess: invalidar,
  });

  const guardarCosto = useMutation({
    mutationFn: (value: number | null) =>
      updateDocumentLine(documentId, row.id, { unitCost: value }),
    onSuccess: invalidar,
  });

  const quitar = useMutation({
    mutationFn: () => removeDocumentLine(documentId, row.id),
    onSuccess: invalidar,
  });

  const guardarLote = useMutation({
    mutationFn: (value: string | null) =>
      updateDocumentLine(documentId, row.id, { lotCode: value }),
    onSuccess: invalidar,
  });

  const guardarContado = useMutation({
    mutationFn: (value: number | null) =>
      updateDocumentLine(documentId, row.id, { counted: value }),
    onSuccess: invalidar,
  });

  const guardarDesglose = useMutation({
    mutationFn: (countBreakdown: CountBreakdownEntry[]) =>
      updateDocumentLine(documentId, row.id, { countBreakdown }) as Promise<{
        counted: string | null;
      }>,
    onSuccess: (line) => {
      const total = line?.counted ?? "";
      breakdownCounted.current = total;
      setCounted(total);
      closeBreakdown();
      invalidar();
    },
  });

  const guardarUbicacion = useMutation({
    mutationFn: (value: string | null) =>
      updateDocumentLine(documentId, row.id, { location: value }),
    onSuccess: invalidar,
  });

  const guardarCaducidad = useMutation({
    mutationFn: (value: string | null) =>
      updateDocumentLine(documentId, row.id, { expiresAt: value }),
    onSuccess: invalidar,
  });

  const guardarPresentacion = useMutation({
    mutationFn: (presentationId: string | null) =>
      updateDocumentLine(documentId, row.id, { presentationId }),
    onSuccess: invalidar,
  });

  useEffect(() => {
    // No dispara en el primer render: montar la fila no es editarla.
    if (primeraCarga.current) {
      primeraCarga.current = false;
      return;
    }
    // Lo que no cabe en la base («0.05 g») no se guarda: se queda en pantalla
    // con su error, como un costo mal tecleado. El campo vacío que dejó el
    // botón de unidad tampoco: vaciarlo no fue de quien captura.
    if (
      quantityToSave === null ||
      quantityPlaceholder !== null ||
      sameQuantity(quantityToSave, row.quantityInput)
    ) {
      return;
    }
    const timer = setTimeout(() => {
      const parsed = quantityToSave === "" ? null : Number(quantityToSave);
      setSentQuantities((sent) => [...sent, quantityToSave]);
      guardar.mutate(Number.isFinite(parsed) ? parsed : null);
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [quantityToSave, quantityPlaceholder, row.quantityInput, guardar.mutate]);

  useEffect(() => {
    if (primeraCargaCosto.current) {
      primeraCargaCosto.current = false;
      return;
    }
    // Un texto que no es un importe NO se guarda: mandar `null` borraría el
    // costo por una tecla mal puesta, y en silencio. Se queda en pantalla,
    // marcado, hasta que se corrija. (Con `type="number"` esto era imposible;
    // desde que el campo es texto con teclado decimal, sí puede pasar.)
    if (costoInvalido) {
      return;
    }
    // Por IMPORTE y no por texto: formatear no es editar. «6» y «6.00» son el
    // mismo costo, y compararlos como cadenas guardaría al abrir el documento
    // y otra vez tras cada respuesta del API —que devuelve «6»—, sin parar.
    if (mismoImporte(unitCost, row.unitCost)) {
      return;
    }
    const timer = setTimeout(() => {
      guardarCosto.mutate(unitCost.trim() === "" ? null : Number(unitCost));
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [unitCost, row.unitCost, guardarCosto.mutate, costoInvalido]);

  // El lote, la caducidad y la ubicación se TECLEAN en una entrada y en un
  // conteo. En una salida el lote se elige (`ExitLotCell` lo guarda) y los
  // otros dos son suyos: aquí se quedaría lo de antes, y el autoguardado lo
  // regresaría medio segundo después de elegir otro.
  useEffect(() => {
    if (primeraCargaLote.current) {
      primeraCargaLote.current = false;
      return;
    }
    if (esSalida || lotCode === (row.lotCode ?? "")) {
      return;
    }
    const timer = setTimeout(() => {
      guardarLote.mutate(lotCode.trim() === "" ? null : lotCode.trim());
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [esSalida, lotCode, row.lotCode, guardarLote.mutate]);

  useEffect(() => {
    if (primeraCargaContado.current) {
      primeraCargaContado.current = false;
      return;
    }
    if (counted === (row.counted ?? "") || counted === breakdownCounted.current) {
      return;
    }
    const timer = setTimeout(() => {
      // Vacío se guarda como null: el resumen lo cuenta como omitido y la
      // previa lo marca — sin contado no se asienta (Carlos, 2026-09-01).
      const parsed = counted.trim() === "" ? null : Number(counted);
      guardarContado.mutate(parsed !== null && Number.isFinite(parsed) ? parsed : null);
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [counted, row.counted, guardarContado.mutate]);

  useEffect(() => {
    if (primeraCargaUbicacion.current) {
      primeraCargaUbicacion.current = false;
      return;
    }
    if (esSalida || location === (row.location ?? "")) {
      return;
    }
    const timer = setTimeout(() => {
      guardarUbicacion.mutate(location.trim() === "" ? null : location.trim());
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [esSalida, location, row.location, guardarUbicacion.mutate]);

  useEffect(() => {
    if (primeraCargaCaducidad.current) {
      primeraCargaCaducidad.current = false;
      return;
    }
    if (esSalida || expiresAt === (row.expiresAt?.slice(0, 10) ?? "")) {
      return;
    }
    const timer = setTimeout(() => {
      guardarCaducidad.mutate(expiresAt === "" ? null : expiresAt);
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [esSalida, expiresAt, row.expiresAt, guardarCaducidad.mutate]);

  // El foco aterriza una vez por cada petición, no en cada render.
  useEffect(() => {
    if (focusQuantity > 0) {
      quantityRef.current?.focus();
    }
  }, [focusQuantity]);

  /**
   * ── La caducidad SIGUE al lote (Carlos, 2026-08-24 y 2026-09-01) ─────
   *
   * Si el lote tecleado YA existe, su caducidad es un dato conocido y se
   * pone SIEMPRE — la primera versión solo llenaba vacíos, y al cambiar de
   * lote la fecha del anterior se quedaba pegada (el bug exacto del
   * pantallazo: «ST2 ya existe con otra fecha»). Un lote desconocido LIMPIA
   * la fecha: es del lote, no de la línea. El ref evita re-procesar el mismo
   * código — así la fecha que el usuario corrija a mano no se le pelea.
   */
  const ultimoLoteProcesado = useRef((row.lotCode ?? "").trim());
  useEffect(() => {
    const codigo = lotCode.trim();
    if (codigo === "" || lotesProducto === undefined || ultimoLoteProcesado.current === codigo) {
      return;
    }
    ultimoLoteProcesado.current = codigo;
    const conocido = lotesProducto.find((lot) => lot.lotCode === codigo);
    setExpiresAt(conocido?.expiresAt != null ? conocido.expiresAt.slice(0, 10) : "");
  }, [lotCode, lotesProducto]);

  // La altura del input (py-1 + text-sm + borde): las celdas de texto centran
  // su primera línea a esta altura para alinear con los inputs de la fila.
  const LINE_CELL = "flex min-h-[30px] items-center";

  // El error del costo es LOCAL —lo que hay tecleado todavía no llegó al
  // servidor— y se muestra junto a los suyos, en la misma celda de la fila:
  // un aviso arriba no señala a ninguna línea en un documento de cuarenta.
  const errorCosto = costoInvalido ? t("products.invalid_amount") : null;
  // El rechazo de la caducidad al GUARDAR (Carlos, 2026-11-02): un año fuera
  // de 2000–2099, o una fecha ya pasada en una entrada. El mensaje ya viene
  // traducido del API y va con los demás de la fila; sin esto el autoguardado
  // fallaba en silencio y la fecha tecleada se quedaba en pantalla como buena.
  const errorCaducidad =
    guardarCaducidad.error === null
      ? null
      : (guardarCaducidad.error as unknown as ApiError).message;
  const quantityError = quantityInBase.error;
  const conError =
    row.errors.length > 0 ||
    errorCosto !== null ||
    errorCaducidad !== null ||
    quantityError !== null;

  /**
   * Cambiar de unidad NUNCA cambia la cantidad (la regla única, Carlos,
   * 2026-11-25): el campo vuelve a escribir la que se queda, y el autoguardado
   * no tiene nada nuevo que mandar. 600 g pasan a 0.6 kg.
   *
   * Se queda lo tecleado si es una cantidad (va a guardarse igual). Si el
   * campo está vacío por el botón, o con un texto que no se puede guardar
   * («0.05» en gramos), se queda lo GUARDADO: un texto con error no se vuelve
   * a leer en la otra unidad. Lo que no se puede escribir en la unidad nueva
   * (7 in en pies) deja el campo vacío con la cantidad en gris.
   */
  const changeCaptureUnit = (next: string) => {
    const kept =
      quantityPlaceholder === null && quantityInBase.quantity !== null
        ? quantityInBase.quantity
        : (row.quantityInput ?? "");
    const switched = capture.switchUnit(next, kept);
    setQuantity(switched.text);
    setQuantityPlaceholder(switched.placeholder);
  };

  return (
    // `align-top` + `LINE_CELL` (Carlos, 2026-08-26): la celda de cantidad
    // crece con sus ayudas (equivalencia, disponible, lotes) y con el
    // centrado por defecto el input quedaba a otra altura que el resto de la
    // fila. Ahora todo alinea al tope y cada celda de texto centra su
    // contenido a la altura del input — las ayudas caen debajo.
    <>
      <tr className={`border-b align-top last:border-0 ${conError ? "bg-destructive/5" : ""}`}>
        <td className="px-2 py-2">
          <div className={LINE_CELL}>{row.lineNo}</div>
        </td>
        <td className={`px-2 py-2 ${ITEM_NAME_CELL}`}>
          <div className={`${LINE_CELL} flex-wrap gap-x-2`}>
            <span className="font-mono">{row.sku}</span>
            {product !== undefined && <span className="text-muted-foreground">{product.name}</span>}
          </div>
        </td>
        {esConteo ? (
          <>
            {/* Teórico: lo que el sistema creía tener al capturar la línea. */}
            <td className="px-2 py-2">
              <div className={LINE_CELL}>{row.theoretical ?? "—"}</div>
            </td>
            {/*
            CONTADO — el único campo editable de un conteo, y el que se
            asienta. Antes este input mandaba `quantity`, que en una línea de
            conteo guarda el TEÓRICO: corregir acá no corregía el conteo,
            pisaba la referencia y al aprobar se aplicaba lo del archivo
            (Carlos, 2026-08-31).
          */}
            <td className="px-2 py-2">
              {editable ? (
                <>
                  <label htmlFor={`line-${row.lineNo}-counted`} className="sr-only">
                    {t("inventory.count.counted")}
                  </label>
                  <input
                    id={`line-${row.lineNo}-counted`}
                    ref={refDeCantidad(setCounted)}
                    type="number"
                    min={0}
                    step="0.0001"
                    value={counted}
                    onChange={(event) => {
                      breakdownCounted.current = null;
                      setCounted(event.target.value);
                    }}
                    className="w-24 rounded-md border border-input bg-background px-2 py-1 text-sm"
                  />
                  {(guardarContado.isPending || guardarDesglose.isPending) && (
                    <span className="ml-2 text-muted-foreground text-xs">
                      {t("inventory.document.saving")}
                    </span>
                  )}
                </>
              ) : (
                (row.counted ?? "—")
              )}
              {/* Cómo se contó: «2 × Bolsa 1 Kg + 1 × Bolsa 10 Kg + 600 g». */}
              {esConteo && row.countBreakdown != null && row.countBreakdown.length > 0 && (
                <span className="block text-muted-foreground text-xs">
                  {formatCountBreakdown(row.countBreakdown, product, resolveUiLocale(i18n))}
                </span>
              )}
              {editable && conDesglose && (
                <button
                  ref={breakdownTrigger}
                  type="button"
                  aria-expanded={breakdownOpen}
                  aria-controls={`line-${row.lineNo}-breakdown`}
                  onClick={() => setBreakdownOpen((open) => !open)}
                  className="block text-primary text-xs underline-offset-2 hover:underline"
                >
                  {t("inventory.count.byPresentation")}
                </button>
              )}
              {row.newLot && (
                <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-xs">
                  {t("inventory.count.newLot")}
                </span>
              )}
            </td>
            <td
              className={`px-2 py-2 ${
                row.difference !== null && row.difference !== undefined && row.difference !== "0"
                  ? "font-medium text-destructive"
                  : ""
              }`}
            >
              {row.difference ?? "—"}
            </td>
          </>
        ) : (
          <>
            <td className="px-2 py-2">
              {editable && product !== undefined ? (
                <>
                  <label htmlFor={`line-${row.lineNo}-presentation`} className="sr-only">
                    {t("inventory.document.presentation")}
                  </label>
                  <select
                    id={`line-${row.lineNo}-presentation`}
                    value={row.presentationId ?? ""}
                    onChange={(event) => guardarPresentacion.mutate(event.target.value || null)}
                    className={`rounded-md border border-input bg-background px-2 py-1 text-sm ${LINE_PRESENTATION_LIMIT}`}
                  >
                    {/*
                La opción sintética "Unidad base" solo existe si ninguna
                presentación ya la representa (factor 1) — dos nombres para lo
                mismo confunden, y peor: la sintética no pasa por
                `allowFractionalInput`, así que era un bypass de "solo
                enteros". Se conserva únicamente mientras la línea siga
                guardada sin presentación, para no mentir sobre su estado.
              */}
                    {(!product.presentations.some((p) => Number(p.factor) === 1) ||
                      row.presentationId === null) && <option value="">{nombreBase}</option>}
                    {product.presentations.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </>
              ) : (
                (presentacion?.name ?? nombreBase)
              )}
            </td>
            <td className="px-2 py-2">
              {editable ? (
                <>
                  <label htmlFor={`line-${row.lineNo}-quantity`} className="sr-only">
                    {t("inventory.document.quantity")}
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5 min-[1700px]:flex-nowrap">
                    <input
                      id={`line-${row.lineNo}-quantity`}
                      ref={refDeCantidad(setQuantity)}
                      type="number"
                      step="0.0001"
                      value={quantity}
                      placeholder={quantityPlaceholder ?? undefined}
                      aria-invalid={quantityError !== null ? true : undefined}
                      onChange={(event) => typeQuantity(event.target.value)}
                      className="w-24 rounded-md border border-input bg-background px-2 py-1 text-sm max-2xl:w-21 max-2xl:px-1.5"
                    />
                    <CaptureUnitToggle
                      baseUnit={baseUnit}
                      atBasePresentation={atBasePresentation}
                      value={capture.unit}
                      onChange={changeCaptureUnit}
                    />
                    {guardar.isPending && (
                      <span className="ml-0.5 text-muted-foreground text-xs">
                        {t("inventory.document.saving")}
                      </span>
                    )}
                  </div>
                </>
              ) : (
                (row.quantityInput ?? "—")
              )}
              <QuantityHint
                row={row}
                product={product}
                captureUnit={capture.unit}
                isExit={esSalida}
                locale={resolveUiLocale(i18n)}
              />
              {esSalida && product?.isComposite === true && <Compuesto product={product} />}
            </td>
          </>
        )}
        {conCosto && (
          <td className="px-2 py-2">
            {editable ? (
              <>
                <label htmlFor={`line-${row.lineNo}-unit-cost`} className="sr-only">
                  {t("inventory.document.unitCost")}
                </label>
                <MoneyInput
                  id={`line-${row.lineNo}-unit-cost`}
                  ref={registrarCampo(setUnitCost)}
                  className={`${LINE_COST_FIELD} ml-0`}
                  aria-invalid={costoInvalido ? true : undefined}
                  value={unitCost}
                  onChange={setUnitCost}
                />
              </>
            ) : (
              // Confirmado: se LEE, y se lee como se capturó — en la moneda del
              // negocio y a dos decimales, no el decimal crudo del API. Si el
              // neto que entró al kardex es otro (F9-COSTMODE-07), se dice.
              <>
                <Money value={row.unitCost} />
                {row.unitCostNet !== null && row.unitCostNet !== row.unitCost && (
                  <span className="block text-muted-foreground text-xs">
                    {t("inventory.document.netCost", {
                      cost: formatMoney(Number(row.unitCostNet), currency, resolveUiLocale(i18n)),
                    })}
                  </span>
                )}
              </>
            )}
          </td>
        )}
        {/*
        F3-LOTS: la captura del lote vive en la ENTRADA — en la salida se
        elige de una lista (ExitLotCell) y en el conteo viene por la planilla. Sin
        estos inputs, `inventory.lot_required` pedía algo que la pantalla no
        dejaba dar. Encabezado en la columna, label sr-only en el input.
      */}
        {conLote && (
          <>
            <td className="px-2 py-2">
              {product?.tracksLots === true ? (
                editable ? (
                  <>
                    <label htmlFor={`line-${row.lineNo}-lot`} className="sr-only">
                      {t("inventory.document.lotCode")}
                    </label>
                    <input
                      id={`line-${row.lineNo}-lot`}
                      ref={registrarCampo(setLotCode)}
                      type="text"
                      value={lotCode}
                      onFocus={() => setLotTocado(true)}
                      onChange={(event) =>
                        // Se normaliza AL TECLEAR y no solo al guardar: el API
                        // también lo hace —esa es la garantía de los datos— pero
                        // si la pantalla no, el cajero escribe `stm01`, guarda, y
                        // al recargar ve `STM01`. Lo que se escribe tiene que ser
                        // lo que se guarda.
                        setLotCode(normalizeLotCode(event.target.value))
                      }
                      className="w-28 rounded-md border border-input bg-background px-2 py-1 text-sm max-2xl:w-26"
                    />
                  </>
                ) : (
                  (row.lotCode ?? "—")
                )
              ) : (
                "—"
              )}
            </td>
            <td className="px-2 py-2">
              {product?.tracksLots === true ? (
                editable ? (
                  <>
                    <label htmlFor={`line-${row.lineNo}-expires`} className="sr-only">
                      {t("inventory.document.lotExpiresAt")}
                    </label>
                    <input
                      id={`line-${row.lineNo}-expires`}
                      ref={registrarCampo(setExpiresAt)}
                      type="date"
                      value={expiresAt}
                      min={minCaducidad}
                      max={LOT_EXPIRY_MAX_DATE}
                      aria-invalid={errorCaducidad !== null ? true : undefined}
                      onChange={(event) => setExpiresAt(event.target.value)}
                      className="rounded-md border border-input bg-background px-2 py-1 text-sm max-2xl:px-1"
                    />
                  </>
                ) : row.expiresAt === null ? (
                  "—"
                ) : (
                  formatCalendarDate(row.expiresAt, resolveUiLocale(i18n))
                )
              ) : (
                "—"
              )}
            </td>
          </>
        )}
        {conLoteDeSalida && (
          <td className="px-2 py-2">
            <ExitLotCell
              documentId={documentId}
              row={row}
              product={product}
              choice={lotChoice}
              editable={editable}
              quantityUnsaved={
                quantityPlaceholder === null &&
                (quantityToSave === null || !sameQuantity(quantityToSave, row.quantityInput))
              }
              onExcessMoved={onExcessMoved}
            />
          </td>
        )}
        {/*
        La UBICACIÓN no se pregunta por el LOTE, se pregunta por el NEGOCIO.
        Para un producto con lote es parte de la identidad del saldo
        (`stock_lots` es lote+almacén+ubicación: contar el estante A-1 no dice
        nada del B-2). Para uno sin lote es su ubicación de REFERENCIA, que se
        actualiza al confirmar el conteo. En ambos casos se captura igual, y
        atarla a `tracksLots` dejaba sin dónde escribirla justo a los productos
        más comunes (Carlos, 2026-08-31).
      */}
        {conUbicacion && (
          <td className="px-2 py-2">
            {editable ? (
              <>
                <label htmlFor={`line-${row.lineNo}-location`} className="sr-only">
                  {t("inventory.document.location")}
                </label>
                <input
                  id={`line-${row.lineNo}-location`}
                  ref={registrarCampo(setLocation)}
                  type="text"
                  value={location}
                  onChange={(event) => setLocation(event.target.value)}
                  placeholder={t("inventory.document.locationPlaceholder")}
                  className="w-24 rounded-md border border-input bg-background px-2 py-1 text-sm max-2xl:px-1 2xl:w-28"
                />
              </>
            ) : (
              (row.location ?? "—")
            )}
          </td>
        )}
        {conStock && (
          <td className="px-2 py-2">
            <div className={`${LINE_CELL} flex-wrap gap-x-2`}>
              <span className="whitespace-nowrap">
                {/* Sin saldo que contar (anulados): «—» antes que un número
                  reconstruido a medias. El exacto vive en el kardex. */}
                {row.stockBefore === null || row.stockAfter === null
                  ? "—"
                  : `${formatQuantity(row.stockBefore, product?.baseUnit ?? "")} → ${formatQuantity(row.stockAfter, product?.baseUnit ?? "")}`}
              </span>
              {!esConteo && row.newLot && (
                <span className="rounded-full bg-muted px-2 py-0.5 text-xs">
                  {t("inventory.document.newLot")}
                </span>
              )}
            </div>
          </td>
        )}
        {/*
        Quitar una línea del BORRADOR no toca el ledger: la línea todavía no
        movió nada. Por eso no hay diálogo de confirmación — pedirla acá
        entrenaría a aceptar sin leer (mismo criterio que LotEditor).
      */}
        {conColumnaFinal && (
          <td className="px-2 py-2 text-right">
            <div className={`${LINE_CELL} flex-wrap justify-end gap-x-4 gap-y-1`}>
              {conError && (
                <span className="text-left text-destructive text-xs">
                  {[
                    ...row.errors.map((error) =>
                      rowErrorText(error, row, product?.tracksLots === true, t),
                    ),
                    ...(quantityError === null ? [] : [quantityError]),
                    ...(errorCosto === null ? [] : [errorCosto]),
                    ...(errorCaducidad === null ? [] : [errorCaducidad]),
                  ].join(" · ")}
                </span>
              )}
              {editable && !esConteo && (
                <button
                  type="button"
                  onClick={() => quitar.mutate()}
                  disabled={quitar.isPending}
                  className="text-muted-foreground text-xs underline-offset-2 hover:text-destructive hover:underline"
                >
                  {t("inventory.document.removeLine")}
                </button>
              )}
            </div>
          </td>
        )}
      </tr>
      {/*
      F10-BULK-10: el desglose va en su propia fila de una sola celda, bajo el
      renglón que cuenta (con lotes, su lote y su ubicación).
    */}
      {editable && conDesglose && breakdownOpen && product !== undefined && (
        <tr className="border-b">
          <td colSpan={columnCount} className="px-2 pt-1 pb-3">
            <CountBreakdownPanel
              id={`line-${row.lineNo}-breakdown`}
              row={row}
              product={product}
              saving={guardarDesglose.isPending}
              error={
                guardarDesglose.error === null
                  ? null
                  : (guardarDesglose.error as unknown as ApiError).message
              }
              onApply={(entries) => guardarDesglose.mutate(entries)}
              onClose={closeBreakdown}
            />
          </td>
        </tr>
      )}
    </>
  );
}

/**
 * Un compuesto no tiene saldo propio: se arma al consumirlo. Lo que se
 * descuenta son sus COMPONENTES, y el techo son las unidades armables con lo
 * que hay EN ESTE almacén — no en todos, que es lo que diría la ficha del
 * producto y sería mentira acá.
 */
function Compuesto({ product }: { product: DocumentProduct }) {
  const { t } = useTranslation();

  return (
    <span className="mt-1 block text-muted-foreground text-xs">
      {t("inventory.document.compositeHint")}
      {product.availableUnits !== null &&
        ` ${t("inventory.document.compositeCeiling", { units: product.availableUnits })}`}
    </span>
  );
}

/**
 * Bajo la cantidad, solo lo que la fila NO dice ya: «= 36 piezas · alcanza para
 * 14» (Carlos, 2026-12-23: «10 Pieza = 10 piezas» y «Disponible: 180 piezas =
 * 180 Pieza» repetían la cantidad y la columna Stock).
 *
 *  · Cuánto es en la unidad base, si la cantidad está en otra cosa: un empaque
 *    o la unidad hermana del botón (600 g).
 *  · En una salida, para cuántos empaques alcanza: quien saca en cajas no
 *    tiene por qué hacer la división sobre el mostrador.
 */
function QuantityHint({
  row,
  product,
  captureUnit,
  isExit,
  locale,
}: {
  row: DocumentRow;
  product: DocumentProduct | undefined;
  /** La unidad del botón (F10-BULK-06): la base, o su hermana («g»). */
  captureUnit: string;
  isExit: boolean;
  locale: Parameters<typeof unitName>[1];
}) {
  const { t } = useTranslation();
  if (product === undefined) {
    return null;
  }
  const presentation = product.presentations.find((p) => p.id === row.presentationId);
  const hints = [
    equivalentInBase(row, product, presentation, captureUnit, locale, t),
    isExit ? enoughFor(row, presentation, t) : null,
  ].filter((hint) => hint !== null);

  return hints.length === 0 ? null : (
    <span className="mt-1 block text-muted-foreground text-xs">{hints.join(" · ")}</span>
  );
}

function equivalentInBase(
  row: DocumentRow,
  product: DocumentProduct,
  presentation: DocumentPresentation | undefined,
  captureUnit: string,
  locale: Parameters<typeof unitName>[1],
  t: TFunction,
): string | null {
  // Una línea que no se resolvió (p. ej. su lote no existe) llega con base 0:
  // «= 0 piezas» sería mentira, y el error ya explica qué pasa.
  if (
    row.quantityBase === null ||
    row.quantityInput === null ||
    row.errors.length > 0 ||
    (Number(row.quantityBase) === 0 && Number(row.quantityInput) > 0)
  ) {
    return null;
  }
  // Un empaque que vale 1 se dice si se pesa o se mide («Bolsa 1 Kg»); si vale
  // una pieza, no: el mismo criterio que el ticket (`formatSoldQuantity`).
  const converts =
    captureUnit !== product.baseUnit ||
    (presentation !== undefined &&
      (Number(presentation.factor) !== 1 ||
        (isPackagePresentation(presentation) && isMeasuredUnit(product.baseUnit))));
  if (!converts) {
    return null;
  }
  // Sale de lo GUARDADO, como el resto de la previa: el campo puede ir una
  // tecla adelante.
  return t("inventory.document.equivalence", {
    base: formatQuantity(row.quantityBase, product.baseUnit),
    unit: unitLabelFor(row.quantityBase, product.baseUnit, locale),
  });
}

/**
 * `row.available` viene ENCADENADO por el servidor: la segunda línea de un
 * producto parte del saldo que dejó la primera. Se REDONDEA HACIA ABAJO si la
 * presentación no admite fracciones: de 125 piezas salen 10 cajas, no 10.4167.
 */
function enoughFor(
  row: DocumentRow,
  presentation: DocumentPresentation | undefined,
  t: TFunction,
): string | null {
  // Sin `available` el documento ya no es un borrador (Carlos, 2026-09-01).
  // Y si la presentación vale 1, ese número ya está en Stock.
  if (presentation === undefined || row.available === null || Number(presentation.factor) === 1) {
    return null;
  }
  // Los renglones de arriba pueden haber pedido de más: alcanza para cero.
  const packages = Math.max(0, Number(row.available) / Number(presentation.factor));
  return t("inventory.document.enoughFor", {
    quantity: presentation.allowFractionalInput
      ? formatQuantityWithDecimals(packages.toFixed(4), 3)
      : String(Math.floor(packages)),
  });
}

/**
 * El aviso de un renglón. El de existencias no repite el código, que está en
 * la misma fila, salvo que lo que falte sea un COMPONENTE del compuesto.
 */
function rowErrorText(
  error: DocumentRow["errors"][number],
  row: DocumentRow,
  tracksLots: boolean,
  t: TFunction,
) {
  if (error.code === "inventory.insufficient_stock" && error.args?.sku === row.sku) {
    const available = Math.max(0, Number(error.args.available));
    const { requested } = error.args;
    // Con lotes, la fila ya dice cuánto hay en el suyo: este número es de todos.
    return tracksLots
      ? t("inventory.document.notEnoughInTotal", { available, requested, count: available })
      : t("inventory.document.notEnough", { available, requested });
  }
  return t(error.code, error.args);
}

/**
 * F10-BULK-08 — un producto que aparece en más de un renglón: cuántos son,
 * cuánto mueven juntos y el saldo de antes y después. Todo sale de la previa
 * del servidor: la suma de `quantityBase`, el `stockBefore` del PRIMER
 * renglón y el `stockAfter` del ÚLTIMO (la previa ya los encadena).
 */
interface ProductSummary {
  /** El renglón bajo el que va el resumen: el último del producto. */
  lastRowId: string;
  count: number;
  /** La suma exacta de `quantityBase`, sin signo. */
  quantity: string;
  stockBefore: string | null;
  stockAfter: string | null;
}

/** Solo los productos con dos renglones o más; en el orden de las filas. */
function summarizeByProduct(rows: DocumentRow[]): Map<string, ProductSummary> {
  const byProduct = new Map<string, ProductSummary>();
  for (const row of rows) {
    const previous = byProduct.get(row.productId);
    byProduct.set(row.productId, {
      lastRowId: row.id,
      count: (previous?.count ?? 0) + 1,
      // `addQuantities` y no `Number`: 0.1 + 0.2 tiene que dar 0.3.
      quantity: addQuantities(previous?.quantity ?? "0", row.quantityBase ?? "0"),
      stockBefore: previous === undefined ? row.stockBefore : previous.stockBefore,
      stockAfter: row.stockAfter,
    });
  }
  for (const [productId, summary] of byProduct) {
    if (summary.count < 2) {
      byProduct.delete(productId);
    }
  }
  return byProduct;
}

/**
 * «Queso Oaxaca · 3 renglones · +12.600 kilogramos · existencias 2.500 →
 * 15.100 kilogramos», bajo el último renglón del queso. Una fila de una sola
 * celda: la tabla la deja a la vista aunque se deslice en un celular
 * (`TABLE_PIN_FULL_WIDTH_ROW`). Sin saldo que contar (un anulado) no se pinta.
 */
function ProductSummaryRow({
  summary,
  product,
  isExit,
  columnCount,
}: {
  summary: ProductSummary;
  product: DocumentProduct;
  isExit: boolean;
  columnCount: number;
}) {
  const { t, i18n } = useTranslation();
  const locale = resolveUiLocale(i18n);

  if (summary.stockBefore === null || summary.stockAfter === null) {
    return null;
  }

  return (
    <tr className="border-b last:border-0">
      <td colSpan={columnCount} className="px-2 pt-1 pb-3">
        <p className="font-medium text-muted-foreground text-xs">
          {t("inventory.document.productSummary", {
            product: product.name,
            count: summary.count,
            // El mismo signo que el kardex: «+» lo que entra, «−» lo que sale.
            delta: `${isExit ? "−" : "+"}${formatQuantityWithUnit(summary.quantity, product.baseUnit, locale)}`,
            before: formatQuantity(summary.stockBefore, product.baseUnit),
            after: formatQuantityWithUnit(summary.stockAfter, product.baseUnit, locale),
          })}
        </p>
      </td>
    </tr>
  );
}

/** ¿Lo que está en el campo ya es lo guardado? «0.6» y «0.6000» son lo mismo. */
function sameQuantity(typed: string, saved: string | null): boolean {
  if (typed === (saved ?? "")) {
    return true;
  }
  return typed !== "" && saved !== null && Number(typed) === Number(saved);
}
