import { type Currency, formatMoney, unitName } from "@sellpoint/shared";
import { forwardRef, useEffect, useImperativeHandle, useState } from "react";
import { useTranslation } from "react-i18next";
import { LineCounts } from "@/components/common/line-counts";
import { MoneyInput } from "@/components/form/money-input";
import { LotCells } from "@/components/inventory/lot-cells";
import {
  costoDeCatalogo,
  costoInicial,
  type LineasHandle,
} from "@/components/purchase-orders/purchase-order-lines-table";
import {
  CaptureQuantityField,
  costUnitName,
  isBasePresentation,
} from "@/components/purchases/capture-quantity-field";
import {
  LINE_COST_FIELD,
  LINE_COST_NOTE,
  LINE_DISCOUNT_FIELD,
  LINE_PRESENTATION_FIELD,
  LINE_SKU,
  LINE_TABLE,
} from "@/components/purchases/line-field-widths";
import {
  type ProductoElegido,
  ProductSearch,
  presentacionInicialDe,
} from "@/components/purchases/product-search";
import { Button } from "@/components/ui/button";
import { ROW_ACTIONS_CELL, RowActionsTh } from "@/components/ui/row-action";
import { ScrollableTable } from "@/components/ui/scrollable-table";
import { ITEM_NAME_CELL } from "@/components/ui/table";
import type { ApiError } from "@/lib/api";
import { describeLineIssues, type LineIssue, lineIssuesOf } from "@/lib/field-errors";
import { formatCalendarDate } from "@/lib/inventory/format-date";
import { moneyInitialValue } from "@/lib/money";
import { getProduct } from "@/lib/products/api";
import type { Purchase, PurchaseLineInput, PurchaseProduct } from "@/lib/purchases/api";
import { getLastCost, type LastCost } from "@/lib/purchases/api";
import { useReplacePurchaseLines } from "@/lib/purchases/hooks";
import { lineaAdmiteDecimales, quantityInputError } from "@/lib/quantity";
import { useAuthStore } from "@/stores/auth.store";

/** La línea EN EDICIÓN: todo texto, porque es lo que el usuario teclea. */
interface LineaEditable {
  productId: string;
  sku: string;
  /**
   * Identidad LOCAL de la fila, no del API: una línea nueva no tiene id hasta
   * guardarse, y con el índice como `key` quitar una del medio dejaba el input
   * de la de abajo con lo que se estaba tecleando.
   */
  uid: string;
  description: string;
  presentationId: string;
  /** En la unidad de la presentación: lo que viaja al API (F10-BULK-12). */
  quantity: string;
  /** Lo tecleado en gramos que no cabe en kilogramos («La cantidad mínima es 0.1 g.»). */
  captureError: string | null;
  unitCost: string;
  discount: string;
  lotCode: string;
  expiresAt: string;
  /** F9-PO-09: la línea de la orden que factura; se conserva al reguardar. */
  purchaseOrderLineId: string | null;
  /** El costo ACORDADO en la orden, para verlo junto al facturado. */
  orderedUnitCost: string | null;
  /** Carlos, 2026-09-12: lo último que se le pagó a ESTE proveedor por el producto. */
  lastCost: LastCost | null;
  /** Lo ya calculado por el API para esta línea (vacío mientras no se guarde). */
  taxAmount: string | null;
  lineTotal: string | null;
  unitCostNet: string | null;
}

const nuevoUid = () =>
  typeof crypto?.randomUUID === "function" ? crypto.randomUUID() : `l-${Math.random()}`;

/** La ficha del catálogo con lo que la fila necesita: presentaciones y si lleva lote. */
async function fichaDe(producto: {
  id: string;
  sku: string;
  name: string;
}): Promise<PurchaseProduct> {
  const detalle = await getProduct(producto.id);
  return {
    id: producto.id,
    sku: producto.sku,
    name: producto.name,
    baseUnit: detalle.baseUnit,
    tracksLots: detalle.tracksLots === true,
    presentations: detalle.presentations.map((p) => ({
      id: p.id,
      name: p.name,
      factor: p.factor,
      isPurchasable: p.isPurchasable,
      allowFractionalInput: p.allowFractionalInput,
      cost: p.cost ?? null,
      isBase: p.isBase,
    })),
  };
}

function aEditable(compra: Purchase): LineaEditable[] {
  return compra.lines.map((linea) => ({
    uid: linea.id,
    productId: linea.productId,
    sku: linea.productSku,
    description: linea.description,
    presentationId: linea.presentationId ?? "",
    quantity: linea.quantity ?? "",
    captureError: null,
    // Con sus dos decimales, como los deja el campo al salir: el API contesta
    // «15» y, al guardar, se perdían los ceros que la persona acababa de ver.
    unitCost: moneyInitialValue(linea.unitCost),
    discount: Number(linea.discount) > 0 ? moneyInitialValue(linea.discount) : "",
    lotCode: linea.lotCode ?? "",
    expiresAt: linea.expiresAt ?? "",
    purchaseOrderLineId: linea.purchaseOrderLineId ?? null,
    orderedUnitCost: linea.orderedUnitCost ?? null,
    lastCost: null,
    taxAmount: linea.taxAmount,
    lineTotal: linea.lineTotal,
    unitCostNet: linea.unitCostNet,
  }));
}

/**
 * F9-PURCH-11 — la captura de las líneas de la factura.
 *
 * Las líneas van en BLOQUE («Guardar líneas») y no con autoguardado por celda:
 * cada guardado recompone los impuestos de la compra entera, así que guardar
 * a mitad de una fila dejaría totales de un estado que el papel nunca tuvo.
 * La cabecera sí se autoguarda — ahí cada campo es independiente.
 *
 * El lote y la caducidad se capturan aunque el inventario los pida después:
 * la compra TRANSPORTA lo que dice el papel. Si el producto lleva lotes, se
 * avisa; no se bloquea.
 */
export const PurchaseLinesTable = forwardRef<LineasHandle, { purchase: Purchase }>(
  function PurchaseLinesTable({ purchase }, ref) {
    const { t, i18n } = useTranslation();
    const locale = useAuthStore((s) => s.user?.locale ?? "es");
    const currency = (useAuthStore((s) => s.user?.tenant.currency) ?? "MXN") as Currency;
    const costTaxMode = useAuthStore((s) => s.user?.tenant.costTaxMode ?? "excluded");
    const editable = purchase.status === "draft";
    // F9-COSTMODE-05: el catálogo está en la base del negocio; en la otra, no se precarga.
    const mismaBase = purchase.taxMode === costTaxMode;

    const [lineas, setLineas] = useState<LineaEditable[]>(() => aEditable(purchase));
    const [catalogo, setCatalogo] = useState<PurchaseProduct[]>(purchase.products);
    const [error, setError] = useState<string | null>(null);
    // Hasta el primer intento de confirmar, lo vacío no se marca bajo el campo:
    // el borrador se captura por partes.
    const [intentado, setIntentado] = useState(false);
    const guardar = useReplacePurchaseLines();

    // La compra vuelve del API con sus totales ya hechos: la tabla se rehace
    // desde ella, que es la única fuente de verdad de lo guardado.
    // …y también al cambiar el ESTADO: confirmada, una línea local sin guardar no puede quedar como fantasma.
    const firmaDeLineas = JSON.stringify([purchase.status, purchase.lines]);
    // Se resincroniza SOLO cuando las LÍNEAS del servidor cambian (por su
    // firma), no cada vez que llega el objeto entero: el autoguardado de la
    // cabecera devuelve el documento completo y, con `[documento]` como
    // dependencia, pisaba lo que el usuario estaba tecleando en la tabla antes
    // de guardar (lo cazó el navegador el 2026-09-11: 6 tecleados, 10 guardados).
    // biome-ignore lint/correctness/useExhaustiveDependencies: la dependencia real es la firma de las líneas
    useEffect(() => {
      setLineas(aEditable(purchase));
      setCatalogo((previo) => {
        const porId = new Map(previo.map((p) => [p.id, p]));
        for (const producto of purchase.products) porId.set(producto.id, producto);
        return [...porId.values()];
      });
    }, [firmaDeLineas]);

    const dinero = (valor: string) => formatMoney(Number(valor), currency, locale);
    const productoDe = (id: string) => catalogo.find((p) => p.id === id);

    const cambiarCampos = (index: number, campos: Partial<LineaEditable>) => {
      // El aviso de arriba describe lo que se intentó: al corregir, ya no aplica.
      setError(null);
      setLineas((previas) =>
        previas.map((linea, i) => (i === index ? { ...linea, ...campos } : linea)),
      );
    };
    const cambiar = (index: number, campo: keyof LineaEditable, valor: string) =>
      cambiarCampos(index, { [campo]: valor });

    async function agregar(producto: ProductoElegido) {
      // La ficha se resuelve ANTES de armar la línea, en una variable local:
      // leerla de `catalogo` después del `setCatalogo` devolvía el estado VIEJO
      // (React no lo actualiza a mitad de la función) y la presentación nacía
      // vacía. Y es la ficha ENTERA, no solo las presentaciones: `tracksLots`
      // decide si la fila ofrece lote y caducidad, y un `false` puesto a mano
      // (como estaba) le pedía lote a productos que no lo controlan — la
      // entrada después lo rechazaba (Carlos, 2026-09-11).
      const yaEstaba = productoDe(producto.id);
      const ficha: PurchaseProduct = yaEstaba ?? (await fichaDe(producto));
      const presentaciones = ficha.presentations;
      if (yaEstaba === undefined) {
        setCatalogo((previo) => [...previo, ficha]);
      }
      const presentacionInicial = presentacionInicialDe(presentaciones, producto);
      // El último costo con ESTE proveedor gana al del catálogo (misma
      // presentación y misma base); si no, solo se muestra (Carlos, 2026-09-12).
      const ultimo = await getLastCost({ supplierId: purchase.supplierId, productId: producto.id })
        .then((r) => r)
        .catch(() => null);
      setLineas((previas) => [
        ...previas,
        {
          uid: nuevoUid(),
          productId: producto.id,
          sku: producto.sku,
          description: producto.name,
          // La comprable es la que se usa al comprar; si no hay ninguna marcada,
          // la primera (el API cae a la unidad base si llega vacía).
          presentationId: presentacionInicial,
          quantity: "",
          captureError: null,
          // El último costo con el proveedor, o el del catálogo (Carlos, 2026-09-11/12).
          unitCost: costoInicial(
            ultimo,
            presentacionInicial,
            purchase.taxMode,
            costoDeCatalogo(ficha, presentacionInicial, purchase.taxMode, costTaxMode),
          ),
          discount: "",
          lotCode: "",
          expiresAt: "",
          purchaseOrderLineId: null,
          orderedUnitCost: null,
          lastCost: ultimo,
          taxAmount: null,
          lineTotal: null,
          unitCostNet: null,
        },
      ]);
    }

    const armarPayload = (): PurchaseLineInput[] =>
      lineas.map((linea) => ({
        productId: linea.productId,
        presentationId: linea.presentationId === "" ? null : linea.presentationId,
        quantity: linea.quantity.trim() === "" ? null : Number(linea.quantity),
        unitCost: linea.unitCost.trim() === "" ? null : Number(linea.unitCost),
        discount: linea.discount.trim() === "" ? 0 : Number(linea.discount),
        lotCode: linea.lotCode.trim() === "" ? null : linea.lotCode.trim(),
        expiresAt: linea.expiresAt === "" ? null : linea.expiresAt,
        purchaseOrderLineId: linea.purchaseOrderLineId,
      }));
    const sucia = JSON.stringify(lineas) !== JSON.stringify(aEditable(purchase));
    useImperativeHandle(ref, () => ({
      validarParaConfirmar: () => {
        if (!editable) return true;
        setIntentado(true);
        const problemas = problemasParaConfirmar();
        if (problemas.length === 0) return true;
        setError(describeLineIssues(problemas, t, etiquetas));
        return false;
      },
      guardarSiHayCambios: async () => {
        if (!editable || !sucia) return;
        // Frenar Y avisar con la línea (Carlos, 2026-09-15): antes volvía en
        // silencio y «Confirmar compra» seguía con una cantidad inválida.
        if (!validar()) throw Object.assign(new Error(""), { handled: true });
        await guardar
          .mutateAsync({ id: purchase.id, lines: armarPayload() })
          .catch((apiError: ApiError) => {
            const mensaje = mensajeDelApi(apiError);
            setError(mensaje);
            throw Object.assign(new Error(mensaje), { handled: true });
          });
      },
    }));

    /** Las MISMAS etiquetas de las columnas: el aviso nombra el campo como lo ve la persona. */
    const etiquetas: Record<string, string> = {
      productId: t("purchases.lines.product"),
      presentationId: t("purchases.lines.presentation"),
      quantity: t("purchases.lines.quantity"),
      unitCost: t("purchases.lines.unitCost"),
      discount: t("purchases.lines.discount"),
      lotCode: t("purchases.lines.lot"),
      expiresAt: t("purchases.lines.expiresAt"),
    };
    /** Las cantidades que no caben en su presentación, con su línea (vacía se permite en el borrador). */
    const problemasLocales = (): LineIssue[] =>
      lineas.flatMap((linea, i) => {
        if (linea.captureError !== null) {
          return [{ line: i + 1, field: "quantity", message: linea.captureError }];
        }
        const producto = productoDe(linea.productId);
        const clave = quantityInputError(linea.quantity, {
          allowsDecimals: lineaAdmiteDecimales(producto, linea.presentationId),
        });
        const presentacion = producto?.presentations.find((p) => p.id === linea.presentationId);
        return clave === null
          ? []
          : [
              {
                line: i + 1,
                field: "quantity",
                message: t(clave, {
                  presentation:
                    presentacion?.name ??
                    (producto?.baseUnit ? unitName(producto.baseUnit, locale) : ""),
                }),
              },
            ];
      });
    const validar = (): boolean => {
      const problemas = problemasLocales();
      if (problemas.length === 0) return true;
      setError(describeLineIssues(problemas, t, etiquetas));
      return false;
    };
    /**
     * Lo que CONFIRMAR exige, por línea (Carlos, 2026-09-15): cantidad y costo,
     * y lote y caducidad si el producto se controla por lote. El API vuelve a
     * cerrar la misma puerta; esto la dice antes, con la línea y la columna.
     */
    const problemasParaConfirmar = (): LineIssue[] =>
      lineas.flatMap((linea, i) => {
        const producto = productoDe(linea.productId);
        const presentacion = producto?.presentations.find((p) => p.id === linea.presentationId);
        const line = i + 1;
        const problemas: LineIssue[] = [];
        const claveCantidad =
          linea.quantity.trim() === "" || Number(linea.quantity) === 0
            ? "purchaseOrders.lines.errors.quantityRequired"
            : quantityInputError(linea.quantity, {
                allowsDecimals: lineaAdmiteDecimales(producto, linea.presentationId),
              });
        if (linea.captureError !== null) {
          problemas.push({ line, field: "quantity", message: linea.captureError });
        } else if (claveCantidad !== null) {
          problemas.push({
            line,
            field: "quantity",
            message: t(claveCantidad, {
              presentation:
                presentacion?.name ??
                (producto?.baseUnit ? unitName(producto.baseUnit, locale) : ""),
            }),
          });
        }
        if (linea.unitCost.trim() === "") {
          problemas.push({ line, field: "unitCost", message: t("purchases.lines.costMissing") });
        }
        if (producto?.tracksLots === true && linea.lotCode.trim() === "") {
          problemas.push({ line, field: "lotCode", message: t("purchases.lines.lotMissing") });
        }
        if (producto?.tracksLots === true && linea.expiresAt === "") {
          problemas.push({
            line,
            field: "expiresAt",
            message: t("purchases.lines.expiresMissing"),
          });
        }
        return problemas;
      });
    /** Un 400 del API trae la RUTA de cada campo: se lee por línea antes que el mensaje general. */
    const mensajeDelApi = (apiError: ApiError): string =>
      describeLineIssues(lineIssuesOf(apiError), t, etiquetas) ?? apiError.message;

    const guardarLineas = () => {
      setError(null);
      if (!validar()) return;
      const payload: PurchaseLineInput[] = lineas.map((linea) => ({
        productId: linea.productId,
        presentationId: linea.presentationId === "" ? null : linea.presentationId,
        quantity: linea.quantity.trim() === "" ? null : Number(linea.quantity),
        unitCost: linea.unitCost.trim() === "" ? null : Number(linea.unitCost),
        discount: linea.discount.trim() === "" ? 0 : Number(linea.discount),
        lotCode: linea.lotCode.trim() === "" ? null : linea.lotCode.trim(),
        expiresAt: linea.expiresAt === "" ? null : linea.expiresAt,
        purchaseOrderLineId: linea.purchaseOrderLineId,
      }));
      guardar.mutate(
        { id: purchase.id, lines: payload },
        { onError: (apiError) => setError(mensajeDelApi(apiError)) },
      );
    };

    return (
      <section className="flex flex-col gap-3" data-testid="purchase-lines">
        <h2 className="font-medium">{t("purchases.lines.title")}</h2>

        {editable && (
          <ProductSearch
            id="purchase-line-search"
            label={t("purchases.lines.search")}
            placeholder={t("purchases.lines.searchPlaceholder")}
            onPick={(producto) => {
              setError(null);
              agregar(producto).catch((e: { message?: string }) => setError(e.message ?? "error"));
            }}
          />
        )}
        {editable && !mismaBase && (
          <p className="text-muted-foreground text-xs">
            {t("purchases.lines.catalogCostOtherBase")}
          </p>
        )}

        {error !== null && (
          <p
            role="alert"
            className="whitespace-pre-line rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm"
          >
            {error}
          </p>
        )}

        {lineas.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("purchases.lines.empty")}</p>
        ) : (
          <ScrollableTable>
            <table className={LINE_TABLE}>
              <thead>
                <tr className="border-b bg-muted/40 text-left hover:bg-transparent">
                  <th className="px-1.5 py-2">{t("purchases.lines.product")}</th>
                  <th className="px-1.5 py-2">{t("purchases.lines.presentation")}</th>
                  <th className="px-1.5 py-2 text-right">{t("purchases.lines.quantity")}</th>
                  <th className="px-1.5 py-2 text-right">{t("purchases.lines.unitCost")}</th>
                  <th className="px-1.5 py-2 text-right">{t("purchases.lines.discount")}</th>
                  <th className="px-1.5 py-2">{t("purchases.lines.lot")}</th>
                  <th className="px-1.5 py-2">{t("purchases.lines.expiresAt")}</th>
                  <th className="px-1.5 py-2 text-right">{t("purchases.lines.amount")}</th>
                  {editable && <RowActionsTh className="px-1.5 py-2" />}
                </tr>
              </thead>
              <tbody>
                {lineas.map((linea, index) => {
                  const producto = productoDe(linea.productId);
                  const presentacion = producto?.presentations.find(
                    (p) => p.id === linea.presentationId,
                  );
                  const errorCantidad =
                    intentado && (linea.quantity.trim() === "" || Number(linea.quantity) === 0)
                      ? "purchaseOrders.lines.errors.quantityRequired"
                      : quantityInputError(linea.quantity, {
                          allowsDecimals: lineaAdmiteDecimales(producto, linea.presentationId),
                        });
                  const mensajeCantidad =
                    linea.captureError ??
                    (errorCantidad === null
                      ? null
                      : t(errorCantidad, {
                          presentation:
                            presentacion?.name ??
                            (producto?.baseUnit ? unitName(producto.baseUnit, locale) : ""),
                        }));
                  const unidadDelCosto = costUnitName(producto, linea.presentationId, locale);
                  const idUnidadDelCosto = `purchase-line-${index}-cost-unit`;
                  return (
                    <tr
                      key={linea.uid}
                      data-testid={`purchase-line-${index}`}
                      className="border-b last:border-0 hover:bg-muted/50 [&>td]:align-top"
                    >
                      {/* Aquí los importes piden más lugar: en un monitor de 1280 el
                          nombre cede un poco para que la tabla quepa. */}
                      <td className={`px-1.5 py-2 ${ITEM_NAME_CELL} xl:max-2xl:min-w-28`}>
                        <span className="block font-medium">{linea.description}</span>
                        <span className={LINE_SKU}>{linea.sku}</span>
                        {!editable &&
                          producto?.tracksLots === true &&
                          linea.lotCode.trim() === "" && (
                            <span className="block text-warning text-xs">
                              {t("purchases.lines.lotHint")}
                            </span>
                          )}
                      </td>
                      <td className="px-1.5 py-2">
                        {editable ? (
                          <select
                            aria-label={t("purchases.lines.presentation")}
                            name={`lines.${index}.presentationId`}
                            className={LINE_PRESENTATION_FIELD}
                            value={linea.presentationId}
                            onChange={(event) => {
                              // Lo tecleado en gramos ya se guardó convertido: el
                              // error de la unidad hermana no aplica a la nueva.
                              cambiarCampos(index, {
                                presentationId: event.target.value,
                                captureError: null,
                              });
                              if (linea.unitCost.trim() === "" && producto !== undefined) {
                                cambiar(
                                  index,
                                  "unitCost",
                                  costoDeCatalogo(
                                    producto,
                                    event.target.value,
                                    purchase.taxMode,
                                    costTaxMode,
                                  ),
                                );
                              }
                            }}
                          >
                            <option value="">
                              {producto?.baseUnit ? unitName(producto.baseUnit, locale) : "—"}
                            </option>
                            {(producto?.presentations ?? []).map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        ) : (
                          (presentacion?.name ??
                          (producto?.baseUnit ? unitName(producto.baseUnit, locale) : "—"))
                        )}
                        {presentacion !== undefined && !presentacion.isPurchasable && (
                          <span className="block text-muted-foreground text-xs">
                            {t("purchases.lines.notPurchasable")}
                          </span>
                        )}
                      </td>
                      <td className="px-1.5 py-2 text-right">
                        <CaptureQuantityField
                          aria-label={t("purchases.lines.quantity")}
                          name={`lines.${index}.quantity`}
                          baseUnit={producto?.baseUnit}
                          atBasePresentation={isBasePresentation(producto, linea.presentationId)}
                          allowsDecimals={lineaAdmiteDecimales(producto, linea.presentationId)}
                          invalid={mensajeCantidad !== null}
                          quantity={linea.quantity}
                          disabled={!editable}
                          onChange={(capturada) => cambiarCampos(index, capturada)}
                        />
                        {mensajeCantidad !== null && (
                          <span
                            role="alert"
                            className="mt-1 block text-destructive text-xs"
                            data-testid={`quantity-error-${index}`}
                          >
                            {mensajeCantidad}
                          </span>
                        )}
                      </td>
                      <td className="px-1.5 py-2 text-right">
                        <MoneyInput
                          className={LINE_COST_FIELD}
                          aria-label={t("purchases.lines.unitCost")}
                          aria-describedby={unidadDelCosto === null ? undefined : idUnidadDelCosto}
                          name={`lines.${index}.unitCost`}
                          value={linea.unitCost}
                          disabled={!editable}
                          onChange={(valor) => cambiar(index, "unitCost", valor)}
                        />
                        {/* F10-BULK-12: 600 g con un costo por kilo no se confunden. */}
                        {unidadDelCosto !== null && (
                          <span
                            id={idUnidadDelCosto}
                            className="block text-muted-foreground text-xs"
                            data-testid={`cost-unit-${index}`}
                          >
                            {t("purchases.lines.costPer", { unit: unidadDelCosto })}
                          </span>
                        )}
                        {linea.unitCostNet !== null && (
                          <span className="block text-muted-foreground text-xs">
                            {t("purchases.lines.netCost", { cost: dinero(linea.unitCostNet) })}
                          </span>
                        )}
                        {linea.lastCost !== null && (
                          <span className={LINE_COST_NOTE} data-testid={`last-cost-${index}`}>
                            {t("purchases.lines.lastCost", {
                              cost: dinero(linea.lastCost.unitCost),
                              presentation: linea.lastCost.presentationName ?? "—",
                              folio: linea.lastCost.folio,
                              date: formatCalendarDate(linea.lastCost.purchaseDate, i18n.language),
                            })}
                          </span>
                        )}
                        {linea.orderedUnitCost !== null && (
                          <AcordadoYVariacion
                            acordado={linea.orderedUnitCost}
                            facturado={linea.unitCost}
                            dinero={dinero}
                            testId={`agreed-cost-${index}`}
                          />
                        )}
                      </td>
                      <td className="px-1.5 py-2 text-right">
                        <MoneyInput
                          className={LINE_DISCOUNT_FIELD}
                          aria-label={t("purchases.lines.discount")}
                          name={`lines.${index}.discount`}
                          value={linea.discount}
                          disabled={!editable}
                          onChange={(valor) => cambiar(index, "discount", valor)}
                        />
                      </td>
                      <LotCells
                        productId={linea.productId}
                        controlaLote={producto?.tracksLots === true}
                        lotCode={linea.lotCode}
                        expiresAt={linea.expiresAt}
                        editable={editable}
                        onLotCode={(valor) => cambiar(index, "lotCode", valor)}
                        onExpiresAt={(valor) => cambiar(index, "expiresAt", valor)}
                        lotLabel={t("purchases.lines.lot")}
                        expiresLabel={t("purchases.lines.expiresAt")}
                        // Mismo trato que la recepción: en el borrador, lo que
                        // confirmar va a exigir se dice desde que la línea nace.
                        lotError={
                          editable && producto?.tracksLots === true && linea.lotCode.trim() === ""
                            ? t("purchases.lines.lotRequired")
                            : undefined
                        }
                        expiresError={
                          editable && producto?.tracksLots === true && linea.expiresAt === ""
                            ? t("purchases.lines.expiresRequired")
                            : undefined
                        }
                      />
                      <td className="px-1.5 py-2 text-right tabular-nums">
                        {linea.lineTotal === null ? "—" : dinero(linea.lineTotal)}
                      </td>
                      {editable && (
                        <td className={`px-1.5 py-2 ${ROW_ACTIONS_CELL}`}>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              setLineas((previas) => previas.filter((_, i) => i !== index))
                            }
                          >
                            {t("purchases.lines.remove")}
                          </Button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </ScrollableTable>
        )}

        <div className="flex flex-wrap items-start justify-between gap-3">
          {editable && (
            <Button type="button" onClick={guardarLineas} disabled={guardar.isPending}>
              {guardar.isPending ? t("common.form.submitting") : t("purchases.lines.save")}
            </Button>
          )}
          {lineas.length > 0 && (
            <LineCounts lines={lineas.map((l) => ({ ...l, product: productoDe(l.productId) }))} />
          )}
        </div>
      </section>
    );
  },
);

/**
 * F9-PO-13 — el costo ACORDADO junto al facturado, y la diferencia en ámbar
 * cuando no coinciden. Se ve, no bloquea: la factura dice lo que dice.
 */
function AcordadoYVariacion({
  acordado,
  facturado,
  dinero,
  testId,
}: {
  acordado: string;
  facturado: string;
  dinero: (valor: string) => string;
  testId: string;
}) {
  const { t } = useTranslation();
  const hayFacturado = facturado.trim() !== "";
  const diferencia = hayFacturado ? Number(facturado) - Number(acordado) : 0;
  const distinto = hayFacturado && diferencia !== 0;
  return (
    <span
      className={`block text-xs ${distinto ? "text-warning" : "text-muted-foreground"}`}
      data-testid={testId}
    >
      {t("purchases.lines.agreedCost", { cost: dinero(acordado) })}
      {distinto && ` · ${diferencia > 0 ? "+" : "−"}${dinero(String(Math.abs(diferencia)))}`}
    </span>
  );
}
