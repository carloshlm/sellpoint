import {
  type Currency,
  countItems,
  formatMoney,
  formatSoldQuantity,
  type Locale,
  type PosLineKind,
  type TaxMode,
  type TicketSettings,
  taxIdLabel,
} from "@sellpoint/shared";
import type { TicketLogoRender } from "../tenants/ticket-settings.service";
import { ticketBarcodeSvg } from "./barcode-svg";
import { nombreLegalAparte, type TicketHeaderContact } from "./ticket-header";
import { ticketLogoNodes } from "./ticket-logo";
import type { TaxMark } from "./ticket-tax-marks";

/** Traduce una clave; lo inyecta el service con el locale del usuario. */
export type Translate = (key: string) => string;

/** Los dos anchos de papel térmico del mercado. */
export const TICKET_WIDTHS = { "58mm": 58, "80mm": 80 } as const;

/**
 * Lo que el cabezal REALMENTE imprime en cada papel (Carlos, 2026-10-31): una
 * térmica de 80 mm imprime 72 mm (576 puntos a 203 ppp) y una de 58, 48 mm
 * (384 puntos). La página medía el papel completo con 5 mm por lado: en 80 mm
 * pedía 70 mm de contenido desde los 5 mm, el cabezal arranca unos 4 mm
 * adentro y llega hasta los 76, y lo de la derecha se cortaba («$72.»).
 */
export const TICKET_PRINTABLE_MM = { "58mm": 48, "80mm": 72 } as const;
export type TicketWidth = keyof typeof TICKET_WIDTHS;

export interface TicketRow {
  /**
   * Producto, servicio o concepto. Lo usa el conteo del pie (2026-11-16):
   * solo los productos van en la bolsa.
   */
  kind: PosLineKind;
  /** Lo que se cotizó o vendió, en texto. */
  description: string;
  quantity: string;
  /** La unidad BASE del producto. `null` en un servicio: no sale del anaquel. */
  baseUnit: string | null;
  /** ¿Se vendió en un empaque y no en la unidad base? Decide cómo se nombra y se cuenta. */
  isPackage: boolean;
  /**
   * La PRESENTACIÓN vendida (nombre y factor), para imprimir «1 Bolsa 10Kg
   * (10.000 kilogramos)» y no «1.000 kilogramo» (Carlos, 2026-09-12). `null`
   * en la base, en un servicio o en una venta anterior a la columna.
   */
  presentation?: { name: string; factor: string } | null;
  unitPrice: string;
  /**
   * Lo que se IMPRIME en la fila: precio × cantidad, a precio de lista. NO
   * es lo pagado por la línea: un descuento de ticket se prorratea por
   * dentro (`sale_items.discount`) y en el papel sale UNA vez, en el pie.
   */
  lineTotal: string;
  /** El lote que FEFO eligió, si el producto los lleva. */
  lotCode: string | null;
  /** F4-TAXMARK — el grupo de impuesto de la línea (snapshot); la llave de su letra. */
  taxGroupCode: string | null;
}

/** `=== null` a secas trataría "" como texto imprimible: línea vacía en papel. */
function noVacio(value: string | null): value is string {
  return value !== null && value.trim() !== "";
}

/**
 * F9-RECEP-24 — lo que un módulo vertical le anotó a la venta (ley 31), ya
 * leído y validado por el service. `labelKey` se traduce aquí, con el mismo
 * traductor del resto del papel.
 */
export interface TicketAnnotation {
  labelKey: string;
  value: string;
  emphasis: boolean;
}

export interface TicketInput {
  tenant: {
    /** F10-MANFIX-14: el nombre del negocio, el que encabeza el papel. */
    name: string;
    /** Va en el renglón del RFC, y solo si dice algo distinto de `name`. */
    legalName: string | null;
    taxId: string | null;
    /** F4-TAXMARK-04: decide cómo se llama el registro fiscal («RFC», «GST/HST No.»). */
    country: string | null;
  };
  /**
   * El contacto que se imprime bajo la razón social (2026-08-26): dirección
   * y teléfono del ALMACÉN con fallback al tenant, YA colapsados por el
   * service (ticketHeaderContact) — este renderer no decide, pinta.
   */
  header: TicketHeaderContact;
  /**
   * `sale` imprime el ticket que el cliente se lleva; `quote` el papel con el
   * que vuelve. Es lo único que decide qué se muestra y qué se advierte.
   */
  kind: "sale" | "quote";
  /**
   * F9-RESTO-17 — solo en la cotización: la clave de la marca que reemplaza a
   * `ticket.quoteMark` y la de la leyenda que reemplaza a
   * `ticket.quoteDisclaimer`. Un módulo imprime así su propio papel antes de
   * cobrar («*** CUENTA ***») sin un renderer aparte. Ausentes, el papel de
   * siempre byte a byte; en la venta no pintan nada.
   */
  titleKey?: string;
  disclaimerKey?: string;
  folio: string;
  createdAt: Date;
  /**
   * F10-MANFIX-07 — la zona del NEGOCIO (`tenants.timezone`): el papel se lee
   * ahí, no en la del servidor, que en producción corre en UTC.
   */
  timeZone: string;
  sellerName: string;
  warehouseName: string;
  rows: TicketRow[];
  subtotal: string;
  discount: string;
  total: string;
  /**
   * F4-TAX-12 — el modo del documento (snapshot) y su desglose. Con
   * componentes, el pie va Descuento → Subtotal (la base) → una fila por
   * componente → Total; sin componentes, el papel de siempre, byte a byte.
   * El nombre del componente ya trae la tasa («IVA 16%», «GST 5%»): viene
   * del catálogo del negocio, en su vocabulario fiscal.
   */
  taxMode: TaxMode;
  /** El neto tras descuento: `total − Σ taxes.amount`. */
  taxBase: string;
  taxes: { name: string; rate: string; amount: string }[];
  /**
   * F4-TAXMARK-03 — la letra por grupo y su leyenda. Vacío salvo que el
   * ticket mezcle dos o más grupos: entonces cada fila lleva su letra tras el
   * importe y el pie explica cada una (la CRA pide indicar el estatus fiscal
   * de cada línea). Sin marcas, el papel es idéntico al de siempre.
   */
  taxMarks: TaxMark[];
  /**
   * El código de barras diario del ticket (`202608240045`). Solo en ventas
   * nuevas: `null` en las anteriores a la migración y en cotizaciones — esos
   * papeles caen a las barras del folio.
   */
  barcode?: string | null;
  /** Solo en la venta, y solo cuando se pagó con UN método. */
  paymentMethod?: string | null;
  /**
   * F10-SPLITPAY — solo en una venta pagada con VARIOS métodos: un renglón por
   * método con su importe, en el orden del catálogo. Ausente o con un solo
   * pago, el papel es el de siempre («Pago: Efectivo»).
   */
  payments?: { method: string; amount: string }[] | null;
  /** Con cuánto pagó en efectivo y su cambio; con varios métodos, de la parte en efectivo. */
  received?: string | null;
  change?: string | null;
  /**
   * F10-TIPS-REG — la propina de la venta, leída de lo GUARDADO. Solo en la
   * venta y solo cuando la hubo; ausente o `null`, el papel es el de antes
   * byte a byte. `percent` es el porcentaje de la cuenta («15», «12.5») o
   * `null` si no hay cuenta que dividir; `grandTotal` es total + propina, lo
   * que marca la terminal o la transferencia.
   */
  tip?: { amount: string; percent: string | null; method: string; grandTotal: string } | null;
  /**
   * F9-RECEP-24 — solo en la venta, y solo cuando un módulo anotó algo
   * («Turno: 7»). Ausente o vacío, el papel es el de siempre.
   */
  annotations?: TicketAnnotation[];
  /**
   * F10-CHANNEL-06 — el canal de la venta y el número de pedido de la
   * aplicación, leídos de lo GUARDADO: el papel reimpreso dice lo mismo. Solo
   * en la venta; ausente o `null`, el papel es el de antes byte a byte.
   */
  channel?: { name: string; ref: string | null } | null;
  note?: string | null;
  currency: Currency;
  locale: Locale;
  width: TicketWidth;
  /**
   * F4-TICKETCFG-05 — qué del negocio se imprime y el pie. Los toggles solo
   * deciden si SALE lo que ya se resolvió arriba; el renderer no lee nada.
   */
  settings: TicketSettings;
  /** El logotipo ya resuelto por el service (SVG del preset o data URL). */
  logo: TicketLogoRender;
}

/**
 * F4-TICKET-01 — el papel que el cliente se lleva.
 *
 * ── Por qué NO se reusa el renderer de documentos ───────────────────────
 *
 * El de F3 es una hoja carta con firmas, costos de compra y un cuadro de
 * autorización. Este es una tira de 58 u 80 mm con precios de venta y sin un
 * solo lugar donde firmar. Compartirlos habría significado un archivo lleno de
 * `if (esTicket)` en cada bloque — dos documentos distintos disfrazados de uno.
 *
 * **Lo que sí se comparte es lo que importa**: el patrón de función pura que
 * devuelve el `docDefinition` en vez de un binario —para poder testear QUÉ
 * dice el papel en lugar de comparar bytes—, el printer y el transporte.
 *
 * ── pdfmake sigue en 0.2.x A PROPÓSITO ──────────────────────────────────
 *
 * La 0.3 rompe la DI del módulo (`pdfmake_1.default is not a constructor`,
 * bitácora 2026-08-19) y por eso está excluida del grupo de Dependabot. Este
 * archivo no la actualiza ni la necesita.
 *
 * ── Una tira, no una página ─────────────────────────────────────────────
 *
 * `pageSize` con alto `auto`: un ticket de tres líneas no puede salir con
 * treinta centímetros de papel en blanco abajo, que es lo que pasa si se le da
 * un alto fijo. Los márgenes son mínimos porque el área imprimible de una
 * térmica de 58 mm son ~48.
 */
export function buildTicketDefinition(input: TicketInput, t: Translate) {
  // 1 mm ≈ 2.83 pt. La página mide lo IMPRIMIBLE, no el papel, con 2 mm por
  // lado: así nada cae fuera de lo que el cabezal alcanza.
  const anchoPt = TICKET_PRINTABLE_MM[input.width] * 2.83;
  const margen = 2 * 2.83;
  const margenVertical = 5 * 2.83;

  const dinero = (valor: string | null | undefined): string =>
    formatMoney(Number(valor ?? 0), input.currency, input.locale);

  const esCotizacion = input.kind === "quote";

  // El renglón fiscal: «Ana Pérez · RFC: PEAA850315AB3».
  //
  // F4-TAXMARK-04: el número va con su nombre («RFC: …», «GST/HST No.: …»);
  // sin nombre universal, el genérico traducido. Un número sin nombre no le
  // sirve a nadie en ningún país.
  //
  // F10-MANFIX-14: el nombre legal VIAJA con el RFC, bajo la misma casilla.
  // Quien apaga el RFC no quiere su identidad fiscal en el papel, y para una
  // persona física el nombre legal es su nombre propio. Solo va si dice algo
  // que el nombre del negocio no dijo ya (`nombreLegalAparte`); sin RFC
  // capturado, sale solo en ese renglón.
  const registroFiscal = noVacio(input.tenant.taxId)
    ? `${taxIdLabel(input.tenant.country) ?? t("ticket.taxId")}: ${input.tenant.taxId}`
    : null;
  const lineaFiscal = [nombreLegalAparte(input.tenant.name, input.tenant.legalName), registroFiscal]
    .filter((parte): parte is string => parte !== null)
    .join(" · ");

  // F4-TAXMARK-03: la columna de la letra existe SOLO con marcas. Una columna
  // vacía en cada fila correría el importe en 48 mm de papel.
  const marcaPorGrupo = new Map(input.taxMarks.map((m) => [m.code, m.mark]));
  const columnaDeMarca = (row: TicketRow) =>
    input.taxMarks.length === 0
      ? []
      : [
          {
            width: 12,
            text: row.taxGroupCode === null ? "" : (marcaPorGrupo.get(row.taxGroupCode) ?? ""),
            alignment: "right",
            fontSize: 7,
          },
        ];

  return {
    pageSize: { width: anchoPt, height: "auto" },
    pageMargins: [margen, margenVertical, margen, margenVertical],
    defaultStyle: { font: "Helvetica", fontSize: 8, lineHeight: 1.1 },
    content: [
      // ── El logotipo, arriba de todo (F4-TICKETCFG-05) ─────────────────
      ...ticketLogoNodes(input.logo, anchoPt - margen * 2),

      // ── Quién cobra: cada línea solo con su toggle ────────────────────
      //
      // F10-MANFIX-14: arriba, el nombre del NEGOCIO, el que el cliente
      // conoce. Era `legalName ?? name`, y el ticket de «Abarrotes La
      // Esquina» decía «Ana Pérez».
      ...(input.settings.showBusinessName
        ? [{ text: input.tenant.name, bold: true, alignment: "center" }]
        : []),
      ...(input.settings.showTaxId && lineaFiscal !== ""
        ? [{ text: lineaFiscal, alignment: "center", fontSize: 7 }]
        : []),
      ...(input.settings.showAddress && noVacio(input.header.address)
        ? [{ text: input.header.address, alignment: "center", fontSize: 7 }]
        : []),
      ...(input.settings.showPhone && noVacio(input.header.phone)
        ? [
            {
              text: `${t("ticket.phone")}: ${input.header.phone}`,
              alignment: "center",
              fontSize: 7,
            },
          ]
        : []),

      // ── La MARCA de cotización ────────────────────────────────────────
      //
      // Decisión de Carlos: una cotización tiene que verse distinta de un
      // ticket de un vistazo. Sin esto, el cliente vuelve con un papel que
      // parece un comprobante de pago por algo que nunca pagó.
      ...(esCotizacion
        ? [
            {
              text: t(input.titleKey ?? "ticket.quoteMark"),
              bold: true,
              alignment: "center",
              margin: [0, 4, 0, 0],
            },
          ]
        : []),

      { text: input.folio, bold: true, alignment: "center", margin: [0, 4, 0, 2] },
      // F10-CHANNEL-06: por dónde llegó la venta, bajo el folio («Uber Eats ·
      // 4F2A»). El número de pedido es lo que el repartidor enseña: sirve
      // para entregar y para conciliar con la aplicación.
      ...(input.channel != null
        ? [
            {
              text: [input.channel.name, input.channel.ref]
                .filter((parte): parte is string => noVacio(parte))
                .join(" · "),
              alignment: "center",
              fontSize: 7,
            },
          ]
        : []),
      {
        // El almacén va en la línea de la fecha solo si el negocio lo quiere.
        text: input.settings.showWarehouse
          ? `${fechaCorta(input.createdAt, input.locale, input.timeZone)}  ·  ${input.warehouseName}`
          : fechaCorta(input.createdAt, input.locale, input.timeZone),
        alignment: "center",
        fontSize: 7,
      },
      { text: `${t("ticket.seller")}: ${input.sellerName}`, fontSize: 7, margin: [0, 0, 0, 4] },

      linea(anchoPt - margen * 2),

      // ── Las líneas ────────────────────────────────────────────────────
      //
      // Cada una en DOS renglones y no en una tabla de columnas: en 48 mm de
      // ancho, un nombre de producto real no entra al lado de tres números.
      // Partirlo deja el nombre completo arriba y la aritmética abajo.
      ...input.rows.flatMap((row) => [
        { text: row.description, margin: [0, 2, 0, 0] },
        {
          columns: [
            {
              // La unidad se NOMBRA y la cantidad se formatea según su
              // categoría — nunca el código crudo ni un `.0000` en piezas
              // (lecciones del 2026-08-20).
              text: `${cantidadLegible(row, input.locale)} × ${dinero(row.unitPrice)}`,
              fontSize: 7,
            },
            { text: dinero(row.lineTotal), alignment: "right", fontSize: 7 },
            ...columnaDeMarca(row),
          ],
        },
        ...(row.lotCode === null
          ? []
          : // En negro: una térmica no tiene gris y en gris el lote salía cortado.
            // A 6 puntos, para que no pese tanto como el detalle (Carlos, 2026-12-20).
            [{ text: `${t("ticket.lot")}: ${row.lotCode}`, fontSize: 6 }]),
      ]),

      linea(anchoPt - margen * 2),

      // ── Filas, unidades y servicios (Carlos, 2026-11-16) ──────────────
      //
      // Opcional y apagado por omisión. Va pegado a los renglones que cuenta
      // y antes del dinero; en 58 mm, si no cabe, se parte solo.
      ...(input.settings.showItemCounts ? [lineaDeConteo(input.rows, t)] : []),

      // ── Los totales ───────────────────────────────────────────────────
      //
      // F4-TAX-12: con impuestos, Subtotal = la BASE → una fila por
      // componente (CRA exige GST/HST separado del PST) → Total. Sin
      // impuestos, exactamente lo de siempre.
      //
      // Con descuento (Carlos, 2026-09-09) la base NO puede llamarse
      // «Subtotal»: las líneas de arriba van a precio de lista y el lector
      // espera verlas sumadas antes de la rebaja. Entonces el pie dice
      // Subtotal (Σ líneas) → Descuento → Base gravable → impuestos → Total,
      // y las dos restas cierran a la vista.
      ...(input.taxes.length > 0
        ? [
            ...(Number(input.discount) > 0
              ? [
                  fila(t("ticket.subtotal"), dinero(input.subtotal)),
                  fila(t("ticket.discount"), `-${dinero(input.discount)}`),
                  fila(t("ticket.taxableBase"), dinero(input.taxBase)),
                ]
              : [fila(t("ticket.taxBase"), dinero(input.taxBase))]),
            ...input.taxes.map((tax) => fila(tax.name, dinero(tax.amount))),
          ]
        : Number(input.discount) > 0
          ? [
              fila(t("ticket.subtotal"), dinero(input.subtotal)),
              fila(t("ticket.discount"), `-${dinero(input.discount)}`),
            ]
          : []),
      // El total se distingue de un vistazo (Carlos, 2026-10-31): «TOTAL» en
      // mayúsculas, un poco más grande que los demás importes —10 contra 8,
      // sin exagerar— y con un poco de aire arriba y abajo.
      {
        columns: [
          {
            text: t("ticket.total").toLocaleUpperCase(input.locale),
            bold: true,
            fontSize: 10,
          },
          { text: dinero(input.total), alignment: "right", bold: true, fontSize: 10 },
        ],
        margin: [0, 4, 0, 4],
      },

      // ── La leyenda de las letras (F4-TAXMARK-03) ──────────────────────
      //
      // Bajo el Total y antes del cobro: «A = GST 5% + PST 7%». Son datos del
      // negocio (el nombre del grupo ya trae la tasa), no copy: sin i18n. En
      // negro, porque en gris la térmica la imprimía tenue, y a 6 puntos, para
      // que no sature el ticket (Carlos, 2026-12-20).
      ...input.taxMarks.map((m) => ({
        text: `${m.mark} = ${m.label}`,
        fontSize: 6,
      })),

      // ── El cobro, solo en la venta ────────────────────────────────────
      ...(esCotizacion
        ? []
        : [
            ...lineasDePago(input, t, dinero),
            ...(input.received == null ? [] : [fila(t("ticket.received"), dinero(input.received))]),
            ...(input.tip == null ? [] : lineasDePropina(input, t, dinero)),
            ...(input.change == null ? [] : [fila(t("ticket.change"), dinero(input.change))]),
          ]),

      // ── Lo que anotó un módulo (F9-RECEP-24, ley 31) ──────────────────
      //
      // La enfática, en grande y centrada: es el número que el paciente
      // tiene que leer de un vistazo («TURNO 7»). Las demás, como un renglón
      // más. El renderer no sabe qué es un turno: traduce la clave y pinta.
      ...(input.annotations ?? []).map((a) =>
        a.emphasis
          ? {
              text: `${t(a.labelKey)} ${a.value}`.toLocaleUpperCase(input.locale),
              bold: true,
              fontSize: 16,
              alignment: "center",
              margin: [0, 6, 0, 2],
            }
          : fila(t(a.labelKey), a.value),
      ),

      ...(input.note == null || input.note === ""
        ? []
        : [{ text: input.note, fontSize: 7, margin: [0, 4, 0, 0] }]),

      // ── El pie ────────────────────────────────────────────────────────
      //
      // La leyenda de la cotización es una DECISIÓN de negocio, no cortesía:
      // los precios no se congelan (F4-QUOTE-02), así que el papel tiene que
      // decir que el final se calcula en caja. Sin eso, el cliente vuelve en un
      // mes reclamando un número que el sistema ya no reconoce.
      //
      // El mensaje propio del negocio (F4-TICKETCFG-05) reemplaza al de
      // fábrica en la venta; en la cotización se SUMA a la leyenda, que no se
      // apaga con nada.
      ...(esCotizacion
        ? [
            {
              text: t(input.disclaimerKey ?? "ticket.quoteDisclaimer"),
              alignment: "center",
              fontSize: 7,
              margin: [0, 6, 0, 0],
            },
            ...(input.settings.footerMessage === null
              ? []
              : [
                  {
                    text: input.settings.footerMessage,
                    alignment: "center",
                    fontSize: 7,
                    margin: [0, 2, 0, 0],
                  },
                ]),
          ]
        : [
            {
              text: input.settings.footerMessage ?? t("ticket.thanks"),
              alignment: "center",
              fontSize: 7,
              margin: [0, 6, 0, 0],
            },
          ]),

      // ── El código de barras del papel (Carlos, 2026-08-24) ────────────
      // La venta nueva trae su código DIARIO de 12 dígitos y lo pinta con el
      // número VISIBLE debajo (nodo de texto, no `includetext`: una sola
      // tipografía en el papel). La venta vieja y la cotización caen a las
      // barras del FOLIO — escanear una cotización en el carrito la carga a
      // la venta, y un folio se resuelve en el buscador del historial. El
      // ancho se DERIVA del papel: nada de anchos fijos en 58 mm.
      {
        svg: ticketBarcodeSvg(input.barcode ?? input.folio),
        width: anchoPt - margen * 2,
        alignment: "center",
        margin: [0, 8, 0, 0],
      },
      ...(input.barcode == null
        ? []
        : [
            {
              text: input.barcode,
              alignment: "center",
              fontSize: 7,
              margin: [0, 2, 0, 0],
            },
          ]),
    ],
  };
}

/**
 * Una regla de punto a punto: un `canvas` pesa menos que una fila de guiones.
 * Va en negro porque una impresora térmica no tiene gris: un gris claro sale
 * tenue o no sale (2026-12-20).
 */
function linea(ancho: number) {
  return {
    canvas: [
      { type: "line", x1: 0, y1: 2, x2: ancho, y2: 2, lineWidth: 0.5, lineColor: "#000000" },
    ],
    margin: [0, 2, 0, 2],
  };
}

/** «Filas: 5 · Unidades: 9 · Servicios: 1»; sin la parte que quede en cero. */
function lineaDeConteo(rows: readonly TicketRow[], t: Translate) {
  const { lines, units, services } = countItems(rows);
  const partes = [
    `${t("ticket.countLines")}: ${lines}`,
    ...(units === "0" ? [] : [`${t("ticket.countUnits")}: ${units}`]),
    ...(services === "0" ? [] : [`${t("ticket.countServices")}: ${services}`]),
  ];
  return { text: partes.join(" · "), fontSize: 7, margin: [0, 0, 0, 2] };
}

/**
 * Cómo se pagó. Con un método, «Pago: Efectivo», como siempre. F10-SPLITPAY:
 * con varios, un renglón por método con su importe («Efectivo $300.00»,
 * «Tarjeta $200.00»); el Recibido y el Cambio que siguen son de la parte en
 * efectivo.
 */
function lineasDePago(
  input: TicketInput,
  t: Translate,
  dinero: (valor: string | null | undefined) => string,
): unknown[] {
  if (input.payments != null && input.payments.length > 1) {
    return input.payments.map((p) => fila(t(`ticket.method.${p.method}`), dinero(p.amount)));
  }
  return input.paymentMethod == null
    ? []
    : [fila(t("ticket.payment"), t(`ticket.method.${input.paymentMethod}`))];
}

/**
 * F10-TIPS-REG — las líneas de la propina bajo el cobro. «Propina 15 %» y,
 * según cómo se dio: en la terminal o la transferencia, el total que marca; en
 * efectivo sobre una venta sin parte en efectivo, la nota «(en efectivo)» sin
 * importe. Si se pagó algo en efectivo, la propina en efectivo no necesita
 * más: el Cambio ya la descuenta.
 *
 * F10-SPLITPAY: el total de la terminal o de la transferencia es el del
 * método de la PROPINA (`grandTotal`, que arma el servicio: lo pagado con ese
 * método más la propina), no el de la venta, que con varios métodos no existe.
 */
function lineasDePropina(
  input: TicketInput,
  t: Translate,
  dinero: (valor: string | null | undefined) => string,
): unknown[] {
  const propina = input.tip;
  if (propina == null) {
    return [];
  }
  const etiqueta =
    propina.percent === null
      ? t("ticket.tipPlain")
      : t("ticket.tip").replace("{percent}", propina.percent);
  const lineas: unknown[] = [fila(etiqueta, dinero(propina.amount))];
  if (propina.method === "cash") {
    const huboEfectivo =
      input.paymentMethod === "cash" || (input.payments ?? []).some((p) => p.method === "cash");
    if (!huboEfectivo) {
      lineas.push({ text: t("ticket.tipInCash"), alignment: "right", fontSize: 7 });
    }
    return lineas;
  }
  const clave = propina.method === "card" ? "ticket.terminalTotal" : "ticket.transferTotal";
  lineas.push(fila(t(clave), dinero(propina.grandTotal)));
  return lineas;
}

function fila(label: string, valor: string) {
  return { columns: [{ text: label }, { text: valor, alignment: "right" }] };
}

/**
 * `2 piezas`, `0.500 kilogramos`, o solo `2` en un servicio.
 *
 * Un servicio no tiene unidad base porque no sale del anaquel: imprimirle
 * «piezas» sería inventar una medida que nadie definió.
 */
function cantidadLegible(row: TicketRow, locale: Locale): string {
  if (row.baseUnit === null) {
    return row.quantity;
  }
  const presentacion =
    row.presentation == null ? null : { ...row.presentation, isBase: !row.isPackage };
  return formatSoldQuantity(row.quantity, row.baseUnit, presentacion, locale);
}

/**
 * Fecha corta y hora en la zona del NEGOCIO: un ticket se lee el mismo día,
 * ahí.
 *
 * F10-MANFIX-19 — la HORA usa el locale PLANO («es»/«en», sin región): con
 * `es-MX`/`en-US` completos, `dateStyle` Y `timeStyle` salían en el mismo
 * locale y la hora se imprimía «8:45 a.m.», el formato de 12 horas que la 16
 * ya había sacado de la barra del turno y el panel del vendedor. La FECHA
 * sigue en el locale con región: sin ella, `dateStyle: "short"` pierde el
 * cero a la izquierda del mes («24/9/26» en vez de «24/09/26»). Exportada
 * porque `turn-ticket.renderer.ts` la reusa — antes tenía su propia copia
 * (`fechaYHora`) y los dos papeles del mostrador podían desalinearse.
 *
 * Una zona mal cargada no puede dejar la caja sin ticket: cae a UTC, como los
 * PDF de inventario, y no a la zona del proceso, que cambia de máquina a
 * máquina.
 */
export function fechaCorta(value: Date, locale: Locale, timeZone: string): string {
  const bcp47 = locale === "en" ? "en-US" : "es-MX";
  try {
    const fecha = new Intl.DateTimeFormat(bcp47, { dateStyle: "short", timeZone }).format(value);
    const hora = new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone }).format(value);
    return `${fecha}, ${hora}`;
  } catch {
    const fecha = new Intl.DateTimeFormat(bcp47, {
      dateStyle: "short",
      timeZone: "UTC",
    }).format(value);
    const hora = new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: "UTC" }).format(
      value,
    );
    return `${fecha}, ${hora}`;
  }
}
