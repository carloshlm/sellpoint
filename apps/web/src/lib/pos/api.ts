import type {
  PaymentMethod,
  SaleAnnotation,
  SaleChannel,
  SaleChannelBrief,
  SaleChannelInput,
  SaleChannelUpdate,
} from "@sellpoint/shared";
import { api } from "@/lib/api";
import { descargarBlob, imprimirPdf, nombreDeDescarga } from "@/lib/download";
import type { CashboxPayment } from "@/lib/expenses/cashbox-api";
import { getTicketWidthPreference, type TicketWidth } from "@/lib/ticket-width";

export interface CashboxSession {
  id: string;
  /** `TUR-000001`: lo toma al abrir (Carlos, 2026-11-16). */
  folio: string;
  warehouseId: string;
  status: "open" | "closed";
  openedAt: string;
  closedAt: string | null;
  /** F10-MANFIX-10: el fondo con que abrió el cajón («0» sin fondo). */
  openingCash: string;
  declaredCash: string | null;
  calculatedCash: string | null;
  cashDifference: string | null;
  closingNote: string | null;
  warehouse: { id: string; name: string };
}

/** Lo vendido por método en el turno. `total` es string decimal, como todo el dinero del API. */
export interface SessionTotal {
  method: PaymentMethod;
  total: string;
  count: number;
}

export async function getSession(): Promise<{ session: CashboxSession | null }> {
  const { data } = await api.get<{ session: CashboxSession | null }>("/pos/session");
  return data;
}

/**
 * Abrir turno. Los dos datos son opcionales: sin sucursal, el API usa la
 * asignada; sin fondo (F10-MANFIX-10), el turno abre en $0. Lo que no se
 * escribió no viaja.
 */
export interface OpenSessionInput {
  warehouseId?: string;
  openingCash?: number;
}

export async function openSession(input: OpenSessionInput = {}): Promise<CashboxSession> {
  const { data } = await api.post<CashboxSession>("/pos/session", input);
  return data;
}

/**
 * F10-MANFIX-08 — una sucursal donde se puede vender o cotizar. El API
 * devuelve la sucursal completa (la misma fila que `GET /warehouses?scoped=true`);
 * el punto de venta solo lee esto.
 */
export interface PosWarehouse {
  id: string;
  name: string;
}

/**
 * Las sucursales de la CAJA: las activas dentro del alcance del usuario, con
 * `pos:sell`. El cajero (rol Seller) no tiene `warehouses:read`, y la lista de
 * inventario le respondía 403.
 */
export async function listPosWarehouses(): Promise<PosWarehouse[]> {
  const { data } = await api.get<PosWarehouse[]>("/pos/warehouses");
  return data;
}

/**
 * Las mismas, para el armador de cotizaciones, con `pos:quote`: una recepción
 * puede cotizar sin cobrar, y la lista de la caja le respondería 403.
 */
export async function listQuoteWarehouses(): Promise<PosWarehouse[]> {
  const { data } = await api.get<PosWarehouse[]>("/pos/quotes/warehouses");
  return data;
}

/**
 * F9-EXP-09 — el arqueo del turno: lo vendido por método, los gastos en
 * EFECTIVO que salieron del cajón y el efectivo ESPERADO. `totals` sigue
 * siendo ventas: la cuenta es un renglón aparte.
 *
 * F10-MANFIX-10: el esperado es fondo inicial + ventas cash − gastos cash, y
 * lo calcula el API; la pantalla solo lo pinta, junto al renglón del fondo.
 */
/** Un gasto en efectivo que salió del cajón del turno. */
export interface SessionCashExpenseItem {
  id: string;
  folio: string;
  description: string;
  total: string;
  createdBy: { id: string; name: string };
  /**
   * F10-CASHREASON-07 — la categoría del gasto. Opcional: un API anterior no
   * la manda, y el cierre queda como antes.
   */
  category?: { id: string; name: string } | null;
}

export interface SessionArqueo {
  totals: SessionTotal[];
  /** Con cada gasto del cajón y quién lo registró (Carlos, 2026-11-01). */
  cashExpenses: { total: string; count: number; items: SessionCashExpenseItem[] };
  openingCash: string;
  expectedCash: string;
  /**
   * F10-CASHMOV-03 — el efectivo que entró y el que salió del cajón sin una
   * venta, sumando solo los movimientos activos. El esperado ya los trae
   * contados. Opcionales a propósito: durante un deploy, este web puede
   * hablar con un API anterior que todavía no los manda.
   */
  cashIn?: string;
  cashOut?: string;
  /** F10-TIPS-REG — las propinas del turno por cómo se dieron; vacío sin propinas. */
  tips: { method: PaymentMethod; amount: string; count: number }[];
}

export async function getSessionTotals(): Promise<SessionArqueo> {
  const { data } = await api.get<SessionArqueo>("/pos/session/totals");
  return data;
}

export async function closeSession(input: {
  declaredCash: number;
  note?: string;
}): Promise<{ session: CashboxSession; totals: SessionTotal[] }> {
  const { data } = await api.post<{ session: CashboxSession; totals: SessionTotal[] }>(
    "/pos/session/close",
    input,
  );
  return data;
}

// ─────────────────────────────────────────────────────────────────────────
// F10-CASHMOV-04 — entradas y retiros de efectivo en el turno
// ─────────────────────────────────────────────────────────────────────────

/** `in` mete efectivo al cajón; `out` lo saca. Ninguno de los dos es una venta ni un gasto. */
export type CashMovementType = "in" | "out";

/**
 * `sale_refund` («Devolución de venta», 2026-12-17) no se elige en la caja: lo
 * escribe el API al cancelar una venta en efectivo de un turno ya cerrado.
 */
export type CashMovementReason =
  | "change_fund"
  | "safe"
  | "bank_deposit"
  | "owner"
  | "other"
  | "sale_refund";

/** Un movimiento del turno, como lo devuelve el API (contrato L5 de F10-CASHMOV). */
export interface CashMovement {
  id: string;
  type: CashMovementType;
  reason: CashMovementReason;
  amount: string;
  note: string | null;
  /** Si pasó por el código de autorización del negocio. */
  authorized: boolean;
  status: "active" | "canceled";
  createdAt: string;
  createdBy: { id: string; name: string };
  canceledAt: string | null;
  canceledBy: { id: string; name: string } | null;
  cancelReason: string | null;
  /**
   * F10-CASHREASON-05 y F10-CASHCAT — la categoría de GASTOS › Categorías con
   * que se registró el movimiento (clase entrada o retiro de efectivo); su
   * nombre se muestra en lugar de la etiqueta del motivo fijo. Opcional: un API
   * anterior no la manda.
   */
  category?: { id: string; name: string } | null;
}

/**
 * Lo que responde `GET /pos/session/movements`. Desde F10-CASHREASON-07 trae
 * además los pagos desde la caja del turno (gastos, no movimientos), del más
 * nuevo al más viejo. Opcionales: un API anterior no los manda.
 */
export interface CashMovementsList {
  movements: CashMovement[];
  payments?: CashboxPayment[];
}

/**
 * Registrar un movimiento. El importe viaja como número; la nota y el código,
 * solo si se escribieron (el código, además, solo si la pantalla lo pidió).
 */
export interface CreateCashMovementInput {
  type: CashMovementType;
  reason: CashMovementReason;
  amount: number;
  note?: string;
  code?: string;
}

/**
 * Los movimientos del turno abierto propio, del más nuevo al más viejo. Sin
 * turno, el API responde una lista vacía.
 */
export async function listCashMovements(): Promise<CashMovementsList> {
  const { data } = await api.get<CashMovementsList>("/pos/session/movements");
  return data;
}

export async function createCashMovement(input: CreateCashMovementInput): Promise<CashMovement> {
  const { data } = await api.post<CashMovement>("/pos/session/movements", input);
  return data;
}

/**
 * Anular. No borra: el movimiento queda en la lista, tachado y con su motivo,
 * y deja de contar en el esperado. Anular una entrada pide el código si el
 * negocio lo tiene, porque baja el esperado igual que un retiro.
 */
export async function cancelCashMovement(
  id: string,
  input: { reason: string; code?: string },
): Promise<CashMovement> {
  const { data } = await api.post<CashMovement>(`/pos/session/movements/${id}/cancel`, input);
  return data;
}

/**
 * El PDF carta del cierre del turno propio (Carlos, 2026-11-16): la caja lo
 * baja al cerrar, para control interno. Se descarga, no se imprime.
 */
export async function downloadSessionPdf(id: string, folio: string): Promise<void> {
  const { data, headers } = await api.get<Blob>(`/pos/session/${id}/pdf`, {
    responseType: "blob",
  });
  await descargarBlob(data, nombreDeDescarga(headers, `${folio}.pdf`));
}

// ─────────────────────────────────────────────────────────────────────────
// F4-CART-01 — el buscador
// ─────────────────────────────────────────────────────────────────────────

/** `model`: la variante se eligió en la tabla de tallas y colores de un modelo (F10-VARIANT-12). */
export type LookupKind = "barcode" | "sku" | "text" | "service" | "quote" | "model";

/** Una presentación vendible. `factor` y `price` son strings decimales. */
export interface LookupPresentation {
  id: string;
  name: string;
  factor: string;
  price: string | null;
  barcode: string | null;
  isDefaultSale: boolean;
  /** Del server, derivado de la categoría de la unidad. El numpad lo obedece. */
  allowFractionalInput: boolean;
  /**
   * F10-BULK — la presentación BASE del producto: la de factor 1 que nació
   * con él. Solo ahí la cantidad lleva el botón «kg | g»; «Bolsa 1 Kg» también
   * vale 1, pero ahí la cantidad son bolsas. Opcional: un API anterior no lo
   * manda, ni un carrito guardado antes, y sin él no hay botón.
   */
  isBase?: boolean;
}

/**
 * F4-TAX-16 — el impuesto del ítem: el grupo VIGENTE en producto y servicio
 * (se relee al cobrar, como el precio), el CONGELADO en el concepto. Con esto
 * el carrito calcula con la misma aritmética entera que el servidor.
 */
export interface LookupItemTax {
  groupCode: string | null;
  components: { code: string; name: string; rate: string }[];
}

export interface LookupProductItem {
  tax?: LookupItemTax | null;
  /** El renglón de la cotización del que salió; solo llega desde `for-sale`. */
  quoteLineId?: string;
  type: "product";
  matchedBy: LookupKind;
  id: string;
  sku: string;
  name: string;
  baseUnit: string;
  isComposite: boolean;
  /** Vendible en el almacén del turno, en unidad BASE. */
  /**
   * F4-POSVIS: `null` cuando el negocio apagó «Mostrar existencias en el
   * punto de venta»: el API no manda el dato y la pantalla no lo inventa.
   */
  available: string | null;
  /** Lo que hay pero está vencido: sin este dato, "no hay" mentiría. */
  expired: string | null;
  presentations: LookupPresentation[];
  /** Cuál presentación llevaba el código escaneado. El carrito la preselecciona. */
  matchedPresentationId: string | null;
}

export interface LookupServiceItem {
  tax?: LookupItemTax | null;
  /** El renglón de la cotización del que salió; solo llega desde `for-sale`. */
  quoteLineId?: string;
  type: "service";
  matchedBy: LookupKind;
  id: string;
  code: string;
  name: string;
  price: string | null;
}

export interface LookupQuoteItem {
  type: "quote";
  matchedBy: LookupKind;
  id: string;
  folio: string;
  status: "open" | "loaded" | "canceled";
  total: string;
  lineCount: number;
}

/**
 * F4-CONCEPT-08 — la línea de concepto de una cotización. Solo la produce
 * `GET /pos/quotes/folio/:folio/for-sale`: un concepto no existe en el
 * catálogo, existe en el papel. `id` es el de la línea de la cotización, y
 * es lo que la venta manda como `quoteLineId`.
 */
export interface LookupConceptItem {
  tax?: LookupItemTax | null;
  type: "concept";
  matchedBy: "quote";
  id: string;
  description: string;
  unitPrice: string;
  sourceModule: string | null;
}

export type LookupItem =
  | LookupProductItem
  | LookupServiceItem
  | LookupQuoteItem
  | LookupConceptItem;

export interface LookupResult {
  warehouseId: string;
  /**
   * `true` cuando respondió una strategy exacta (código, SKU o folio). La
   * pantalla lo usa para mandar el acierto derecho al carrito en vez de abrir
   * una lista de un solo renglón.
   */
  exact: boolean;
  items: LookupItem[];
}

/**
 * `groupModels` (F10-VARIANT-14): la caja ya pinta arriba los modelos que
 * coinciden, con «Elegir», y le pide al API que la lista no repita sus
 * variantes. Solo lo manda quien pinta ese renglón.
 */
export async function lookup(
  q: string,
  warehouseId?: string,
  options: { groupModels?: boolean } = {},
): Promise<LookupResult> {
  const { data } = await api.get<LookupResult>("/pos/lookup", {
    params: {
      q,
      ...(warehouseId !== undefined && { warehouseId }),
      ...(options.groupModels === true && { groupModels: "true" }),
    },
  });
  return data;
}

/**
 * F10-VARIANT-12 — las variantes de un modelo que la caja puede vender desde
 * el almacén resuelto (el del turno, o el que se pide para cotizar). Cada una
 * es el MISMO producto que da el buscador, listo para el carrito; la que no
 * llega es la que la caja no vendería (agotada sin «Vender sin existencias»).
 */
export interface ModelVariantsLookup {
  warehouseId: string;
  items: LookupProductItem[];
}

/** `GET /pos/lookup/models/:id`. Pide el módulo `variants`: sin él, 402. */
export async function lookupModelVariants(
  modelId: string,
  warehouseId?: string,
): Promise<ModelVariantsLookup> {
  const { data } = await api.get<ModelVariantsLookup>(`/pos/lookup/models/${modelId}`, {
    params: warehouseId !== undefined ? { warehouseId } : {},
  });
  return data;
}

// ─────────────────────────────────────────────────────────────────────────
// F4-UI-02 — el cobro
// ─────────────────────────────────────────────────────────────────────────

export interface SaleItem {
  id: string;
  lineNo: number;
  productId: string | null;
  serviceId: string | null;
  presentationId: string | null;
  quantity: string;
  unitPrice: string;
  discount: string;
  lineTotal: string;
}

/** F10-SPLITPAY — un pago de la venta: método e importe; `received` solo en efectivo. */
export interface SalePayment {
  method: PaymentMethod;
  amount: string;
  received: string | null;
}

export interface Sale {
  id: string;
  folio: string;
  /**
   * El código del ticket: `YYYYMMDD` + consecutivo diario de 4 dígitos.
   * Nulo en las ventas anteriores al cambio (2026-08-24) — no se
   * backfillearon a propósito, así que la UI tiene que tolerar el hueco.
   */
  barcode: string | null;
  warehouseId: string;
  status: "completed" | "canceled";
  /** `null` cuando la venta se pagó con varios métodos (F10-SPLITPAY): ver `payments`. */
  paymentMethod: PaymentMethod | null;
  /**
   * F10-SPLITPAY — cómo se pagó, uno por método, en el orden del catálogo.
   * Toda venta trae al menos uno. Opcional en el tipo: un API anterior no lo
   * manda durante un deploy.
   */
  payments?: SalePayment[];
  /**
   * F10-MANFIX-15 — con cuánto pagó el cliente en efectivo. `null` en tarjeta,
   * transferencia y las ventas anteriores al cambio (2026-09-24).
   */
  cashReceived: string | null;
  /** F10-TIPS-REG — la propina y cómo se dio; ambos `null` sin propina. */
  tipAmount: string | null;
  tipMethod: PaymentMethod | null;
  subtotal: string;
  discount: string;
  total: string;
  createdAt: string;
  items: SaleItem[];
  /**
   * F9-RECEP-23 — lo que los módulos activos le pidieron a la caja anotar en
   * la venta (ley 31), p. ej. el turno del paciente. La caja no sabe qué
   * significan: traduce `labelKey` y muestra `value`. Vacío en todo negocio
   * cuyo módulo no anotó nada, y en las ventas anteriores al cambio.
   */
  annotations: SaleAnnotation[];
  /**
   * F10-CHANNEL-04 — por dónde llegó la venta (`null` = sin canal) y el número
   * de pedido de la aplicación. Opcionales en el tipo: una venta de antes de
   * los canales llega igual sin canal.
   */
  channel?: SaleChannelBrief | null;
  channelRef?: string | null;
}

export interface CreateSaleInput {
  /** Un solo método. Con varios va `payments` en su lugar (F10-SPLITPAY), nunca los dos. */
  paymentMethod?: PaymentMethod;
  /**
   * F10-SPLITPAY — con varios métodos: un importe por método que suman el
   * total; `received` solo en efectivo (con cuánto pagó el cliente).
   */
  payments?: { method: PaymentMethod; amount: number; received?: number }[];
  /**
   * F10-MANFIX-15 — solo en efectivo: con cuánto pagó el cliente. El API
   * rechaza que sea menos que el total y deriva el cambio para el ticket.
   */
  cashReceived?: number;
  /** F10-TIPS-REG — solo con propina: importe y cómo se da (efectivo o el método de la venta). */
  tip?: { amount: number; method: PaymentMethod };
  lines: {
    productId?: string;
    serviceId?: string;
    presentationId?: string;
    /** F4-CONCEPT-08: el concepto se cobra por la línea de su cotización. */
    quoteLineId?: string;
    quantity: number;
  }[];
  /**
   * F4-DISC: el descuento del ticket, autorizado con el PIN del negocio. Va en
   * la venta, no en la línea: el API rechaza un descuento por renglón (F10-SEC2-04).
   */
  discount?: { amount: number; code: string; reason?: string };
  quoteId?: string;
  /** F10-CHANNEL-09 — el canal elegido en el cobro; sin él, el API usa el por omisión. */
  channelId?: string;
  /** F10-CHANNEL-09 — el número de pedido de la aplicación; solo con canal. */
  channelRef?: string;
}

/**
 * El cobro.
 *
 * `idempotencyKey` se genera al ABRIR el modal, no al hacer clic: es lo que
 * convierte dos toques del mismo botón en la MISMA venta. Si se generara en el
 * clic, cada toque traería una clave distinta y el servidor cobraría dos veces
 * — que es exactamente el problema que la cabecera vino a resolver.
 */
export async function createSale(input: CreateSaleInput, idempotencyKey: string): Promise<Sale> {
  const { data } = await api.post<Sale>("/pos/sales", input, {
    headers: { "Idempotency-Key": idempotencyKey },
  });
  return data;
}

// ─────────────────────────────────────────────────────────────────────────
// F4-UI-03 — el historial
// ─────────────────────────────────────────────────────────────────────────

/** Una venta del listado: trae su almacén y quién la hizo, ya resuelto. */
export interface SaleRow extends Sale {
  warehouse: { id: string; name: string };
  seller: { id: string; name: string };
  canceledAt: string | null;
  cancelReason: string | null;
}

export interface ListSalesQuery {
  status?: "completed" | "canceled";
  /** F10-CHANNEL-10 — un canal por su id, o `none` para las ventas sin canal. */
  channelId?: string;
  /** Parcial e insensible: nace con el código de barras del ticket. */
  folio?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export interface SalesPage {
  rows: SaleRow[];
  total: number;
  page: number;
  pageSize: number;
}

export async function listSales(query: ListSalesQuery = {}): Promise<SalesPage> {
  const { data } = await api.get<SalesPage>("/pos/sales", { params: query });
  return data;
}

/**
 * Anular. **No borra: revierte** — el API asienta el movimiento contrario con
 * motivo `sale_return`, así que el kardex muestra la salida y su reverso.
 *
 * El motivo es obligatorio (mínimo 3 caracteres) y no es burocracia: una venta
 * deshecha sin explicación es un descuadre que nadie puede auditar después.
 */
export async function cancelSale(id: string, reason: string): Promise<Sale> {
  const { data } = await api.post<Sale>(`/pos/sales/${id}/cancel`, { reason });
  return data;
}

// ─────────────────────────────────────────────────────────────────────────
// F4-QUOTE — la cotización
// ─────────────────────────────────────────────────────────────────────────

export type QuoteStatus = "open" | "loaded" | "canceled";

export interface QuoteLine {
  id: string;
  lineNo: number;
  productId: string | null;
  serviceId: string | null;
  presentationId: string | null;
  /** Lo que se cotizó, en texto: sobrevive a que el producto cambie de nombre. */
  description: string;
  quantity: string;
  unitPrice: string;
  lineTotal: string;
}

export interface Quote {
  id: string;
  folio: string;
  warehouseId: string;
  status: QuoteStatus;
  total: string;
  note: string | null;
  createdAt: string;
  lines: QuoteLine[];
  /** F9-CLINIC-16: el módulo que la emitió, si vino de uno. Clave opaca. */
  sourceModule: string | null;
  /** F10-CHANNEL-05 — el canal de la cuenta; la venta lo hereda. */
  channelId?: string | null;
}

export interface QuoteRow extends Quote {
  warehouse: { id: string; name: string };
  author: { id: string; name: string };
}

export interface CreateQuoteInput {
  warehouseId?: string;
  lines: { productId?: string; serviceId?: string; presentationId?: string; quantity: number }[];
  note?: string;
  /** F10-CHANNEL-05 — el canal de la cuenta («En mesa»); la venta lo hereda. */
  channelId?: string;
}

/**
 * F9-RESTO-29 — de dónde vino la cotización: `direct`, la hizo alguien en
 * «Nueva cotización»; `module`, la emitió un módulo (`sourceModule` no nulo);
 * `all`, las dos. Sin el parámetro el API responde `all`. Con un folio en la
 * búsqueda el API lo ignora y busca en todas.
 */
export type QuoteOrigin = "direct" | "module" | "all";

export interface ListQuotesQuery {
  folio?: string;
  status?: QuoteStatus;
  origin?: QuoteOrigin;
  /** Días del calendario del negocio (`YYYY-MM-DD`), no instantes. */
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export interface QuotesPage {
  rows: QuoteRow[];
  total: number;
  page: number;
  pageSize: number;
}

/** Una línea de la cotización, ya resuelta contra el almacén del TURNO. */
export interface QuoteForSaleLine {
  lineNo: number;
  productId: string | null;
  serviceId: string | null;
  presentationId: string | null;
  description: string;
  quantity: string;
  /** Lo que decía el PAPEL. Se muestra para poder explicar la diferencia. */
  quotedUnitPrice: string;
  /** Lo que cuesta HOY. Es lo que se va a cobrar. `null` si ya no se vende. */
  unitPrice: string | null;
  unavailable: boolean;
  /** Cuánto falta, en unidad base. `null` si alcanza. */
  shortfall: string | null;
  /**
   * Lo que el carrito necesita para armar la línea, en SU propio contrato — el
   * mismo `LookupItem` que devuelve el buscador. `null` cuando el ítem ya no se
   * puede vender desde este almacén.
   */
  item: LookupItem | null;
}

export interface QuoteForSale {
  id: string;
  folio: string;
  status: QuoteStatus;
  warehouseId: string;
  note: string | null;
  quotedTotal: string;
  lines: QuoteForSaleLine[];
  /**
   * F10-CHANNEL-05 — el canal de la cuenta: la caja lo deja elegido al cargar
   * la cotización. Opcional en el tipo: `null` o ausente = sin canal.
   */
  channel?: SaleChannelBrief | null;
  /**
   * F9-RESTO-37 — la cotización se cobra «tal cual»: la pone el módulo que la
   * emitió. La caja no deja cambiarla (F9-RESTO-40) y el API rechaza una
   * venta que no traiga exactamente sus renglones. Opcional en el tipo:
   * ausente = `false`.
   */
  chargeAsIs?: boolean;
}

export async function createQuote(input: CreateQuoteInput): Promise<Quote> {
  const { data } = await api.post<Quote>("/pos/quotes", input);
  return data;
}

export async function listQuotes(query: ListQuotesQuery = {}): Promise<QuotesPage> {
  const { data } = await api.get<QuotesPage>("/pos/quotes", { params: query });
  return data;
}

export async function cancelQuote(id: string, reason?: string): Promise<Quote> {
  const { data } = await api.post<Quote>(
    `/pos/quotes/${id}/cancel`,
    reason === undefined ? {} : { reason },
  );
  return data;
}

/**
 * F4-QUOTE-02 — la cotización lista para cobrar.
 *
 * Exige turno abierto: la disponibilidad se resuelve contra el almacén de ESE
 * turno, que puede no ser el de la cotización — se cotiza en la sucursal y se
 * cobra en la central.
 */
export async function getQuoteForSale(folio: string): Promise<QuoteForSale> {
  const { data } = await api.get<QuoteForSale>(
    `/pos/quotes/folio/${encodeURIComponent(folio)}/for-sale`,
  );
  return data;
}

// ─────────────────────────────────────────────────────────────────────────
// F10-CHANNEL-08 — los canales de venta
// ─────────────────────────────────────────────────────────────────────────

/**
 * El catálogo de canales del negocio. Lo leen la caja (`active: true`), el
 * historial, los reportes y la tarjeta de Mi perfil; lo cambia solo quien
 * tiene `tenants:manage`. El contrato vive en shared.
 */
export async function listSaleChannels(query: { active?: boolean } = {}): Promise<SaleChannel[]> {
  const { data } = await api.get<SaleChannel[]>("/pos/sale-channels", {
    params: query.active === undefined ? {} : { active: String(query.active) },
  });
  return data;
}

export async function createSaleChannel(input: SaleChannelInput): Promise<SaleChannel> {
  const { data } = await api.post<SaleChannel>("/pos/sale-channels", input);
  return data;
}

export async function updateSaleChannel(
  id: string,
  input: SaleChannelUpdate,
): Promise<SaleChannel> {
  const { data } = await api.patch<SaleChannel>(`/pos/sale-channels/${id}`, input);
  return data;
}

/** Un canal en uso responde 409 `pos.channel_in_use`: se desactiva en vez de borrarse. */
export async function deleteSaleChannel(id: string): Promise<void> {
  await api.delete(`/pos/sale-channels/${id}`);
}

// ─────────────────────────────────────────────────────────────────────────
// F4-TICKET-02 — el papel
// ─────────────────────────────────────────────────────────────────────────

/**
 * Los dos anchos de papel térmico del mercado. El tipo vive en
 * `lib/ticket-width.ts` —junto con la preferencia por computadora,
 * F10-MANFIX-03— y se re-exporta acá para no romper a quien ya lo importaba
 * de `lib/pos/api`.
 */
/** F10-CHANNEL-08 — los tipos del canal, re-exportados para quien ya importa de aquí. */
export type { SaleChannel, SaleChannelBrief, SaleChannelInput, SaleChannelUpdate, TicketWidth };

/**
 * Baja el ticket y lo abre para imprimir.
 *
 * ── Por qué no es un `<a href>` ─────────────────────────────────────────
 *
 * El endpoint exige el Bearer y un link plano iría sin token, devolviendo un
 * 401 sin explicación. Va por axios con `responseType: 'blob'`, igual que el
 * PDF de documentos de F3.
 *
 * ── `window.open` y no `window.print` sobre la página ───────────────────
 *
 * El tablero decía `window.print` + CSS `@page`, que imprime lo que está en
 * pantalla. Pero el ticket ya viene del servidor como PDF con su tamaño de
 * papel correcto: reimprimirlo desde el DOM significaría mantener DOS
 * plantillas —una en pdfmake y otra en CSS— que un día dirían cosas distintas.
 * Se abre el PDF, que es el mismo papel que se archiva.
 *
 * ── Fallar no pierde nada ───────────────────────────────────────────────
 *
 * Si el navegador bloquea la ventana o la descarga falla, la venta YA está
 * cobrada y el ticket se puede volver a sacar del historial. Por eso esto
 * lanza y quien llama solo avisa: no hay nada que deshacer.
 */
export async function printTicket(
  kind: "sale" | "quote",
  id: string,
  folio: string,
  // F10-MANFIX-03: sin ancho explícito, el de ESTA computadora — se relee en
  // cada llamada (default de parámetro, no una constante) por si cambió
  // desde la última impresión.
  width: TicketWidth = getTicketWidthPreference(),
): Promise<void> {
  const { data } = await api.get<Blob>(
    `/pos/${kind === "sale" ? "sales" : "quotes"}/${id}/ticket`,
    {
      responseType: "blob",
      params: { width },
    },
  );

  // Venta o cotización, el papel sale AL VUELO: directo al cuadro de
  // impresión, como el del turno. La cotización se abría en pestaña porque se
  // pensó como documento que se mira y se manda (2026-09-02), pero en el
  // mostrador el cliente está enfrente esperándola igual que un ticket, y la
  // pestaña le cuesta un clic más (Carlos, 2026-09-04). `imprimirPdf` cae
  // sola a la pestaña si el navegador no deja imprimir el iframe.
  imprimirPdf(data, `${folio}.pdf`);
}
