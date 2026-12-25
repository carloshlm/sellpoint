/**
 * Espejo de los DTO de `apps/api/src/modules/inventory`. Se mantiene a mano y
 * no se genera: el front consume un subconjunto y verlo escrito es lo que
 * permite notar cuándo el API devuelve algo que la pantalla no usa.
 */
export type InventoryDocumentType = "entry" | "exit" | "physical_count";
export type DocumentStatus = "draft" | "confirmed" | "canceled";

export type MovementReason =
  | "invoice"
  | "adjustment"
  | "transfer"
  | "customer_return"
  | "sale"
  | "sale_return"
  | "loss"
  | "consumption"
  | "expired"
  | "physical_count"
  | "lot_assignment";

export interface DocumentSummary {
  id: string;
  folio: string;
  type: InventoryDocumentType;
  status: DocumentStatus;
  warehouse: { id: string; name: string };
  reasonCode: MovementReason | null;
  reference: string | null;
  lineCount: number;
  createdAt: string;
  createdBy: { id: string; firstName: string; lastName: string } | null;
  confirmedAt: string | null;
  canceledAt: string | null;
}

/** Un problema de una línea, en la forma que el formulario pinta sobre la fila. */
export interface DocumentRowError {
  field: string;
  code: string;
  args?: Record<string, unknown>;
}

/**
 * Una fila de la VISTA PREVIA. `stockBefore`/`stockAfter` son lo que el
 * usuario mira antes de confirmar: qué hay y en qué queda.
 */
export interface DocumentRow {
  /** El identificador que piden el PATCH y el DELETE de la línea. */
  id: string;
  lineNo: number;
  productId: string;
  sku: string;
  presentationId: string | null;
  quantityInput: string | null;
  quantityBase: string | null;
  unitCost: string | null;
  /** F9-COSTMODE-06: el costo SIN impuesto que entra al kardex; `null` en un borrador manual. */
  unitCostNet: string | null;
  lotCode: string | null;
  expiresAt: string | null;
  location: string | null;
  newLot: boolean;
  /**
   * `null` en documentos que ya no son borrador: «disponible» es una pregunta
   * de la previa, y el saldo antes/después solo se muestra cuando se puede
   * contar de los movimientos reales (un anulado nunca movió nada).
   */
  available: string | null;
  stockBefore: string | null;
  stockAfter: string | null;
  /**
   * De dónde saldría una línea SIN lote escrito: lo sin lote, o los borradores
   * de antes de «un renglón, un lote». Sale del mismo `allocateFefo` que usa el
   * confirm. `null` en entradas, en líneas con lote y en productos sin lotes.
   */
  lotPlan: LotPlanTake[] | null;
  /**
   * Lo que se pide de más y puede pasar al siguiente lote, en la presentación
   * del renglón. `null` si no falta nada o ya no hay otro lote; ausente fuera
   * del borrador de una salida.
   */
  excess?: { quantity: string; nextLotCode: string | null } | null;
  /** Solo en un conteo (`physical_count`). `null` en las líneas sin contar. */
  theoretical?: string;
  counted?: string | null;
  /**
   * F10-BULK-11: cómo se contó («Contar por presentaciones»), con el nombre de
   * cada presentación. `null` o ausente: el contado se escribió directo.
   */
  countBreakdown?: CountBreakdownView[] | null;
  difference?: string | null;
  errors: DocumentRowError[];
}

/**
 * Un renglón del desglose del conteo, como viaja al API: `presentationId:
 * null` son los sueltos, en unidad base. La cantidad es texto decimal, como
 * toda cantidad del API.
 */
export interface CountBreakdownEntry {
  presentationId: string | null;
  quantity: string;
}

/** El renglón del desglose que devuelve la previa, con el nombre de su presentación. */
export interface CountBreakdownView extends CountBreakdownEntry {
  presentationName: string | null;
}

/**
 * Una presentación del producto, con su factor a la unidad base. `factor` es
 * un string decimal como toda cantidad del API: mandarlo como number lo
 * redondearía en el JSON.
 */
export interface DocumentPresentation {
  id: string;
  name: string;
  factor: string;
  allowFractionalInput: boolean;
  isPurchasable: boolean;
  isSellable: boolean;
  /**
   * F10-BULK — la presentación BASE del producto: la de factor 1 que nació
   * con él. Solo ahí la cantidad lleva el botón «kg | g»; «Bolsa 1 Kg» también
   * vale 1, pero ahí la cantidad son bolsas. Opcional: un API anterior no lo
   * manda, y sin él no hay botón.
   */
  isBase?: boolean;
}

/**
 * El catálogo de lo que YA está en el documento. Viaja con el detalle y no se
 * pide por fila: un documento de 80 líneas haría 80 viajes desde el navegador
 * solo para pintar la equivalencia "3 Caja = 36 unidades".
 */
/** De qué lote saldría una línea, y cuánto de cada uno (F3-EXIT-02). */
export interface LotPlanTake {
  /**
   * `null` es lo que no tiene lote, que sale PRIMERO (Carlos, 2026-10-31):
   * el saldo que ya había cuando se encendió el control por lote.
   */
  lotCode: string | null;
  expiresAt: string | null;
  location: string;
  quantity: string;
}

/** Un lote que una salida puede elegir (Carlos, 2026-12-23). */
export interface ExitLotOption {
  lotCode: string;
  expiresAt: string | null;
  /** Lo que hay en la sucursal del documento, en unidad base. */
  quantity: string;
  expired: boolean;
}

export interface DocumentProduct {
  id: string;
  sku: string;
  name: string;
  /** Código de unidad (`unit`, `g`, `ml`…), no su nombre: lo traduce `unitName`. */
  baseUnit: string;
  isComposite: boolean;
  tracksLots: boolean;
  /** La ubicación de REFERENCIA de la ficha: valor inicial de la línea. */
  location: string | null;
  /**
   * Unidades ARMABLES de un compuesto, con los componentes DE ESTE ALMACÉN.
   * `null` en los productos simples: su saldo ya lo dice.
   */
  availableUnits: number | null;
  presentations: DocumentPresentation[];
  /**
   * Los lotes con existencias para elegir, en el orden en que saldrían. Solo
   * en el borrador de una salida.
   */
  lots?: ExitLotOption[];
  /**
   * Lo que hay SIN lote y saldría antes que cualquier lote, en unidad base.
   * Solo si hay; una salida por caducado no lo trae, porque no lo toma.
   */
  unlotted?: string;
}

export interface DocumentDetail extends DocumentSummary {
  reasonNote: string | null;
  authorizedBy: string | null;
  linkedWarehouseId: string | null;
  /**
   * El traspaso que ORIGINÓ este documento, si lo hay.
   *
   * No es un adorno: mientras no sea `null`, la cabecera **no es del usuario**.
   * El motivo, el otro almacén y las líneas los dicta el traspaso, y la
   * pantalla los muestra en vez de ofrecerlos. Una recepción nace con él; un
   * despacho en borrador todavía no lo tiene (se sella al confirmar), así que
   * ahí la cabecera sí se edita.
   */
  transferId: string | null;
  /**
   * El MÓDULO que originó este documento, si lo hay (hoy solo `purchases`).
   *
   * Es un par opaco a propósito: el core no conoce las tablas de los módulos,
   * así que `ref` es un id que acá no se resuelve. Alcanza para lo que la
   * pantalla necesita: saber que el motivo y el almacén los fijó el origen y
   * que ofrecerlos sería ofrecer lo que el API niega.
   */
  source: { module: string; ref: string } | null;
  rows: DocumentRow[];
  products: DocumentProduct[];
  /** Solo en un conteo: el resumen de la reconciliación. */
  countSummary?: {
    counted: number;
    matches: number;
    discrepancies: number;
    skipped: number;
    newLots: number;
  };
  summary: { lines: number; products: number; newLots: number; errors: number };
}

export interface DocumentPage {
  rows: DocumentSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ListDocumentsParams {
  type: InventoryDocumentType;
  status?: DocumentStatus;
  warehouseId?: string;
  folio?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export interface UpsertLineInput {
  productId: string;
  presentationId?: string | null;
  quantity?: number | null;
  unitCost?: number | null;
  lotCode?: string | null;
  expiresAt?: string | null;
  location?: string | null;
  counted?: number | null;
  /** F10-BULK-11: con desglose, el API calcula `counted` desde él. `null` lo borra. */
  countBreakdown?: CountBreakdownEntry[] | null;
}

/**
 * Una línea de "próximos a vencer". `daysLeft` es negativo en lo YA vencido, y
 * eso aparece igual: sigue en el estante y hay que sacarlo.
 */
/** Un renglón elegido de «Próximos a vencer» (F10-EXPIRED). */
export interface ExpiredLotSelection {
  lotId: string;
  warehouseId: string;
  location: string;
}

/** Una de las salidas en borrador que se crearon: una por sucursal. */
export interface ExpiredExit {
  id: string;
  folio: string;
  warehouse: { id: string; name: string };
  lineCount: number;
}

export interface ExpiringRow {
  productId: string;
  sku: string;
  name: string;
  lot: { id: string; lotCode: string; expiresAt: string };
  warehouse: { id: string; name: string };
  location: string;
  quantity: string;
  daysLeft: number;
  expired: boolean;
  /**
   * F10-EXPIRED — la salida sin confirmar que ya lleva este lote. OPCIONAL:
   * durante un deploy, un API anterior no lo manda.
   */
  draft?: { id: string; folio: string } | null;
  /**
   * F10-KPI-09 — el costo promedio por unidad y lo que vale la fila (cantidad
   * × ese costo), como texto con dos decimales. Solo viajan con
   * `reports:read`; `null` si el producto nunca se compró con costo. Son
   * OPCIONALES: durante un deploy, un API anterior no los manda.
   */
  unitCost?: string | null;
  value?: string | null;
}
