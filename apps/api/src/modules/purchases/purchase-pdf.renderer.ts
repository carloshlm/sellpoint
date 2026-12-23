import {
  type Currency,
  countDocumentLines,
  currencyName,
  formatAmount,
  formatQuantityWithDecimals,
  type Locale,
  localeToBcp47,
  taxIdLabel,
  taxLineLabel,
  totalMismatch,
} from "@sellpoint/shared";
import {
  bloqueDeConteo,
  encabezadoNegocio,
  GRIS,
  type PdfTenant,
  type Translate,
} from "../../common/pdf/pdf-blocks";

/**
 * `lightHorizontalLines` de pdfmake, pero con 2.5 pt de relleno por lado en vez
 * de 8. Con lotes la tabla lleva 11 columnas y, con 8 pt, el puro relleno se
 * comía 160 de los 532 pt útiles de la hoja carta: la columna de caducidad se
 * salía del papel (Carlos, 2026-12-20).
 */
const TABLA_COMPACTA = {
  hLineWidth: (i: number, node: { table: { body: unknown[]; headerRows?: number } }) =>
    i === 0 || i === node.table.body.length ? 0 : i === node.table.headerRows ? 2 : 1,
  vLineWidth: () => 0,
  hLineColor: (i: number) => (i === 1 ? "black" : "#aaa"),
  paddingLeft: (i: number) => (i === 0 ? 0 : 2.5),
  paddingRight: (i: number, node: { table: { widths?: unknown[] } }) =>
    i === (node.table.widths?.length ?? 0) - 1 ? 0 : 2.5,
};

/**
 * Anchos FIJOS para todo menos el producto («*»): con «auto», cada columna toma
 * el ancho de su texto más largo y la suma podía pasarse de la hoja. Cada ancho
 * alcanza para la palabra más larga de su encabezado (en español y en inglés) y
 * para su dato típico: un código de barras de 13 dígitos, un importe de miles,
 * una fecha AAAA-MM-DD.
 */
const ANCHOS_SIN_LOTES = [12, 58, "*", 52, 40, 44, 44, 40, 50];
const ANCHOS_CON_LOTES = [12, 58, "*", 48, 36, 40, 40, 36, 44, 46, 46];

export interface PdfPurchaseLine {
  lineNo: number;
  sku: string;
  description: string;
  presentationName: string | null;
  /** Deciden si el renglón suma piezas o va a granel (`countDocumentLines`). */
  baseUnit: string;
  isPackage: boolean;
  quantity: string | null;
  /**
   * ¿La cantidad admite decimales? La decide la PRESENTACIÓN (y sin ella, la
   * unidad base): 10 «Caja ×12» se imprime «10», no «10.000» (Carlos, 2026-09-15).
   */
  fractional: boolean;
  unitCost: string | null;
  discount: string;
  taxAmount: string;
  lineTotal: string;
  lotCode: string | null;
  expiresAt: string | null;
  /** F9-PO-09: el costo ACORDADO en la orden, si la compra nació de una. */
  orderedUnitCost: string | null;
}

export interface PdfPurchaseCharge {
  description: string;
  amount: string;
  taxAmount: string;
  lineTotal: string;
}

export interface PdfPurchaseInput {
  tenant: PdfTenant & { country: string | null; currency: Currency };
  purchase: {
    folio: string;
    status: string;
    supplierName: string;
    supplierTaxId: string | null;
    warehouseName: string;
    purchaseDate: string;
    receivedDate: string | null;
    supplierInvoice: string | null;
    taxMode: string;
    subtotal: string;
    discount: string;
    taxTotal: string;
    extraChargesTotal: string;
    total: string;
    declaredTotal: string | null;
    notes: string | null;
    /** El folio de la entrada de inventario que nació de esta compra, si existe. */
    entryFolio: string | null;
    /** F9-PO-09: la orden de la que nació y las recepciones que factura. */
    orderFolio: string | null;
    receiptFolios: string[];
  };
  lines: PdfPurchaseLine[];
  charges: PdfPurchaseCharge[];
  taxes: { code: string; name: string; rate: string; base: string; amount: string }[];
  locale: Locale;
}

/**
 * F9-PURCH-09 — el PAPEL de la compra: lo que el negocio archiva junto a la
 * factura del proveedor.
 *
 * Los importes van SIN símbolo de moneda y con una línea «Moneda: …» al pie,
 * como el resto de los papeles del sistema: un «$» significa cosas distintas
 * en México y en Canadá, y el papel se archiva y se manda por correo.
 *
 * El DESCUADRE contra el total declarado se imprime cuando existe. No es una
 * advertencia decorativa: quien archiva el papel tiene que poder ver, meses
 * después, que lo capturado no coincidía con lo que decía la factura — y
 * cuánto. Nunca se ajustaron las líneas para taparlo.
 */
export function buildPurchaseDefinition(input: PdfPurchaseInput, t: Translate) {
  const { tenant, purchase, lines, charges, taxes, locale } = input;
  const bcp47 = localeToBcp47(locale);
  const dinero = (valor: string) => formatAmount(Number(valor), locale);
  const anulada = purchase.status === "canceled";
  const { mismatch, difference } = totalMismatch(purchase.declaredTotal, purchase.total);
  const etiquetaFiscal = taxIdLabel(tenant.country) ?? t("pdf.purchase.taxId");
  const conLotes = lines.some((l) => l.lotCode !== null);
  // Las líneas facturadas a OTRO costo que el acordado: se imprimen, no se esconden.
  const conVariacion = lines.filter(
    (l) => l.orderedUnitCost !== null && l.unitCost !== null && l.orderedUnitCost !== l.unitCost,
  );

  const encabezadoTabla = [
    "#",
    t("pdf.sku"),
    t("pdf.product"),
    t("pdf.presentation"),
    t("pdf.quantity"),
    t("pdf.purchase.unitCost"),
    t("pdf.purchase.discount"),
    t("pdf.purchase.tax"),
    t("pdf.purchase.amount"),
    ...(conLotes ? [t("pdf.lot"), t("pdf.purchase.expiresAt")] : []),
  ];

  const cuerpo = lines.map((line) => [
    String(line.lineNo),
    line.sku,
    line.description,
    line.presentationName ?? "",
    line.quantity === null
      ? ""
      : formatQuantityWithDecimals(line.quantity, line.fractional ? 3 : 0),
    line.unitCost === null ? "" : dinero(line.unitCost),
    Number(line.discount) > 0 ? `-${dinero(line.discount)}` : "",
    dinero(line.taxAmount),
    dinero(line.lineTotal),
    ...(conLotes ? [line.lotCode ?? "", line.expiresAt ?? ""] : []),
  ]);

  const totales: [string, string][] = [
    [t("pdf.purchase.subtotal"), dinero(purchase.subtotal)],
    ...(Number(purchase.discount) > 0
      ? ([[t("pdf.purchase.discount"), `-${dinero(purchase.discount)}`]] as [string, string][])
      : []),
    ...taxes.map(
      (tax) => [taxLineLabel(tax.name, tax.rate), dinero(tax.amount)] as [string, string],
    ),
    ...(Number(purchase.extraChargesTotal) > 0
      ? ([[t("pdf.purchase.charges"), dinero(purchase.extraChargesTotal)]] as [string, string][])
      : []),
    [t("pdf.purchase.total"), dinero(purchase.total)],
    ...(purchase.declaredTotal !== null
      ? ([[t("pdf.purchase.declaredTotal"), dinero(purchase.declaredTotal)]] as [string, string][])
      : []),
  ];

  return {
    pageSize: "LETTER",
    pageMargins: [40, 40, 40, 60],
    ...(anulada && {
      watermark: { text: t("pdf.purchase.canceled"), color: "red", opacity: 0.2, bold: true },
    }),
    content: [
      encabezadoNegocio(tenant, t),
      {
        text: `${t("pdf.purchase.title")} ${purchase.folio}`,
        style: "titulo",
        margin: [0, 10, 0, 6],
      },
      {
        columns: [
          {
            width: "50%",
            stack: [
              { text: t("pdf.purchase.supplier"), style: "etiqueta" },
              { text: purchase.supplierName },
              ...(purchase.supplierTaxId !== null
                ? [{ text: `${etiquetaFiscal}: ${purchase.supplierTaxId}`, style: "gris" }]
                : []),
            ],
          },
          {
            width: "50%",
            stack: [
              { text: `${t("pdf.purchase.date")}: ${purchase.purchaseDate}` },
              ...(purchase.receivedDate !== null
                ? [{ text: `${t("pdf.purchase.receivedDate")}: ${purchase.receivedDate}` }]
                : []),
              ...(purchase.supplierInvoice !== null
                ? [{ text: `${t("pdf.purchase.invoice")}: ${purchase.supplierInvoice}` }]
                : []),
              { text: `${t("pdf.purchase.warehouse")}: ${purchase.warehouseName}` },
              ...(purchase.orderFolio !== null
                ? [
                    {
                      text: `${t("pdf.purchase.order")}: ${purchase.orderFolio}${
                        purchase.receiptFolios.length > 0
                          ? ` · ${t("pdf.purchase.receipts")}: ${purchase.receiptFolios.join(", ")}`
                          : ""
                      }`,
                    },
                  ]
                : []),
            ],
          },
        ],
        margin: [0, 0, 0, 10],
      },
      {
        table: {
          headerRows: 1,
          widths: conLotes ? ANCHOS_CON_LOTES : ANCHOS_SIN_LOTES,
          body: [encabezadoTabla, ...cuerpo],
        },
        layout: TABLA_COMPACTA,
        fontSize: 8,
      },
      bloqueDeConteo(countDocumentLines(lines), t, locale),
      ...(charges.length > 0
        ? [
            {
              text: t("pdf.purchase.chargesTitle"),
              style: "etiqueta",
              margin: [0, 10, 0, 4] as [number, number, number, number],
            },
            {
              table: {
                headerRows: 1,
                widths: ["*", "auto", "auto", "auto"],
                body: [
                  [
                    t("pdf.purchase.chargeDescription"),
                    t("pdf.purchase.amount"),
                    t("pdf.purchase.tax"),
                    t("pdf.purchase.total"),
                  ],
                  ...charges.map((charge) => [
                    charge.description,
                    dinero(charge.amount),
                    dinero(charge.taxAmount),
                    dinero(charge.lineTotal),
                  ]),
                ],
              },
              layout: "lightHorizontalLines",
              fontSize: 8,
            },
          ]
        : []),
      {
        table: {
          widths: ["*", "auto"],
          body: totales.map(([etiqueta, valor]) => [
            { text: etiqueta, alignment: "right" },
            { text: valor, alignment: "right" },
          ]),
        },
        layout: "noBorders",
        margin: [0, 10, 0, 0],
        fontSize: 9,
      },
      ...(mismatch
        ? [
            {
              text: `${t("pdf.purchase.mismatch")} ${dinero(difference ?? "0")}`,
              color: "red",
              margin: [0, 6, 0, 0] as [number, number, number, number],
              fontSize: 9,
            },
          ]
        : []),
      ...conVariacion.map((l) => ({
        text: `${t("pdf.purchase.priceVariance")} #${l.lineNo}: ${dinero(l.orderedUnitCost as string)} → ${dinero(l.unitCost as string)}`,
        color: "#b45309",
        margin: [0, 4, 0, 0] as [number, number, number, number],
        fontSize: 9,
      })),
      ...(purchase.notes !== null
        ? [
            {
              text: `${t("pdf.purchase.notes")}: ${purchase.notes}`,
              margin: [0, 10, 0, 0] as [number, number, number, number],
              fontSize: 9,
            },
          ]
        : []),
      ...(purchase.entryFolio !== null
        ? [
            {
              text: `${t("pdf.purchase.entry")}: ${purchase.entryFolio}`,
              style: "gris",
              margin: [0, 6, 0, 0] as [number, number, number, number],
            },
          ]
        : []),
      {
        text: `${t("pdf.currency")}: ${currencyName(tenant.currency, locale)} (${tenant.currency})`,
        style: "gris",
        margin: [0, 10, 0, 0],
      },
      {
        text: t(
          purchase.taxMode === "included" ? "pdf.purchase.taxIncluded" : "pdf.purchase.taxExcluded",
        ),
        style: "gris",
      },
    ],
    styles: {
      titulo: { fontSize: 14, bold: true },
      etiqueta: { fontSize: 9, bold: true },
      gris: { fontSize: 8, color: GRIS },
    },
    defaultStyle: { fontSize: 10 },
    // El idioma de quien pidió el papel decide cómo se leen las cifras.
    language: bcp47,
  };
}
