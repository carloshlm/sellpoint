/**
 * Los tipos de documento de inventario. Coinciden con el enum
 * `InventoryDocumentType` de Prisma — hay un test de contrato que lo fija.
 *
 * **Tres y nada más** (Carlos, 2026-08-18). Un traspaso NO es un tipo: es un
 * `exit` con `reason_code='transfer'`, y su recepción un `entry` con el mismo
 * motivo. El motivo viaja dentro del documento, nunca en el folio — dos
 * salidas por motivos distintos son el mismo tipo de papel.
 */
export const INVENTORY_DOCUMENT_TYPES = ["entry", "exit", "physical_count"] as const;

export type InventoryDocumentType = (typeof INVENTORY_DOCUMENT_TYPES)[number];

/**
 * El prefijo que se ve en el papel. Una serie por tipo y por tenant: cada
 * negocio arranca sus tres cuentas en 1.
 *
 * Los tres son de tres letras y no se repiten entre sí — si dos tipos
 * compartieran prefijo llegarían al mismo `ENT-000001` desde series distintas
 * y romperían la unicidad `(tenant, folio)`.
 */
export const FOLIO_PREFIXES: Record<InventoryDocumentType, string> = {
  entry: "ENT",
  exit: "SAL",
  physical_count: "INV",
};

/**
 * Las series del PUNTO DE VENTA (F4).
 *
 * Van aparte de `FOLIO_PREFIXES` y no dentro, porque aquella está tipada por
 * `InventoryDocumentType` y **una venta no es un documento de inventario**:
 * vive en `sales`, no en `inventory_documents`. Meterlas ahí obligaría a
 * ensanchar ese tipo con dos miembros que ninguna de sus funciones sabe
 * manejar.
 *
 * Lo que SÍ comparten es el mecanismo: `nextFolio(tx, tenantId, key, prefix)`
 * toma cualquier clave sobre `tenant_sequences`, así que una serie es un par
 * (clave, prefijo) y nada más.
 *
 * `COT` es la cotización, que **sí** tiene documento propio y toma su folio al
 * crearse. `VTA` es la venta, que lo toma dentro de la transacción del cobro:
 * el carrito vive en el cliente y un carrito abandonado no debe gastar un
 * número de la serie.
 */
export const POS_FOLIO_PREFIXES = {
  sale: "VTA",
  quote: "COT",
} as const satisfies Record<string, string>;

/**
 * F9-CLINIC-01 — las series del Consultorio Médico. `HCL` es la historia
 * clínica (un folio por VISITA; el paciente acumula folios). `ORM` es la
 * orden médica que NO se cobra en caja: cuando sí se cobra, la orden lleva
 * el folio `COT` de su cotización y no toma número de esta serie.
 */
export const MEDICAL_CLINIC_FOLIO_PREFIXES = {
  record: "HCL",
  order: "ORM",
} as const satisfies Record<string, string>;

/**
 * F9-EXP-01 / F9-PURCH-01 — las series de Gastos (`GAS`) y Compras (`COM`).
 * Un gasto toma su folio al crearse (nace completo, no hay borrador); la
 * compra lo toma al crear el borrador, como la cotización.
 */
export const EXPENSE_FOLIO_PREFIXES = {
  expense: "GAS",
} as const satisfies Record<string, string>;

export const PURCHASE_FOLIO_PREFIXES = {
  purchase: "COM",
  // F9-PO-01: la orden de compra (el compromiso) y la recepción (el andén).
  // `RCP` y no `REC`: la recepción de un TRASPASO no tiene serie propia (es
  // una entrada, y el test lo fija con «no contiene REC»); una serie llamada
  // REC se leería como si la tuviera.
  order: "OCO",
  receipt: "RCP",
} as const satisfies Record<string, string>;

/**
 * La serie de los TURNOS de caja (Carlos, 2026-11-16: «un folio de cierre de
 * turno para encontrarlo más fácilmente en los reportes»). El turno la toma al
 * ABRIR, así que un turno en curso ya tiene folio; su cierre se busca por él.
 */
export const CASHBOX_FOLIO_PREFIXES = {
  session: "TUR",
} as const satisfies Record<string, string>;

/**
 * F9-RESTO-02 — la serie de la CUENTA ABIERTA de una mesa (Carlos,
 * 2026-11-27): `CTA` en español y `TAB` en inglés. La toma al abrirse la
 * cuenta. Cada cuenta A PAGAR en que se divide no toma número de aquí: usa el
 * folio `COT` de su cotización, que es lo que la caja busca (ley 22).
 */
export const RESTAURANT_FOLIO_PREFIXES = {
  order: "CTA",
} as const satisfies Record<string, string>;

/**
 * Todas las series del sistema, en el juego en ESPAÑOL (el de México y el de
 * siempre). Ninguna puede repetir prefijo con otra. El juego en inglés vive en
 * `FOLIO_PREFIX_SETS.en` y cumple la misma regla dentro de sí.
 */
export const ALL_FOLIO_PREFIXES = [
  ...Object.values(FOLIO_PREFIXES),
  ...Object.values(POS_FOLIO_PREFIXES),
  ...Object.values(MEDICAL_CLINIC_FOLIO_PREFIXES),
  ...Object.values(EXPENSE_FOLIO_PREFIXES),
  ...Object.values(PURCHASE_FOLIO_PREFIXES),
  ...Object.values(CASHBOX_FOLIO_PREFIXES),
  ...Object.values(RESTAURANT_FOLIO_PREFIXES),
] as const;

/**
 * Prefijos apartados para fases futuras.
 *
 * Quedó **vacío** el 2026-08-21: `VTA` era su único habitante y F4-DB-03 lo
 * puso en uso. La constante se conserva —con su test— porque la próxima fase
 * que necesite apartar una serie ya tiene dónde, y porque el test de
 * no-colisión la incluye: una serie reservada tampoco puede chocar con una
 * viva.
 */
export const RESERVED_FOLIO_PREFIXES = [] as const;

/**
 * Las series de folio por su llave en `tenant_sequences`. `nextFolio` recibe
 * una de estas y saca el prefijo del juego del negocio.
 */
export const FOLIO_SERIES = [
  "entry",
  "exit",
  "physical_count",
  "sale",
  "quote",
  "medical_record",
  "medical_order",
  "expense",
  "purchase",
  "purchase_order",
  "purchase_receipt",
  "cashbox_session",
  "restaurant_order",
] as const;

export type FolioSeries = (typeof FOLIO_SERIES)[number];

/** Los idiomas de los juegos de prefijos. */
export const FOLIO_LANGUAGES = ["es", "en"] as const;

export type FolioLanguage = (typeof FOLIO_LANGUAGES)[number];

export function isFolioLanguage(value: unknown): value is FolioLanguage {
  return typeof value === "string" && (FOLIO_LANGUAGES as readonly string[]).includes(value);
}

/**
 * El juego de prefijos según el idioma principal del país del negocio
 * (Carlos, 2026-11-16: «el folío no lo define el idioma del usuario sino el
 * idioma principal de un país» — `TUR-000019` en México, `SHF-000019` en
 * Canadá y Estados Unidos).
 *
 * Es un juego COMPLETO: un negocio con `SHF` en los turnos y `VTA` en las
 * ventas quedaría a medias. Dentro de cada juego ningún prefijo se repite
 * (romperían la unicidad `(tenant, folio)`); entre juegos sí puede (`ENT`),
 * porque un negocio usa uno solo.
 *
 * En inglés no hay `INV`: se leería como *invoice* (factura).
 */
export const FOLIO_PREFIX_SETS = {
  es: {
    entry: FOLIO_PREFIXES.entry,
    exit: FOLIO_PREFIXES.exit,
    physical_count: FOLIO_PREFIXES.physical_count,
    sale: POS_FOLIO_PREFIXES.sale,
    quote: POS_FOLIO_PREFIXES.quote,
    medical_record: MEDICAL_CLINIC_FOLIO_PREFIXES.record,
    medical_order: MEDICAL_CLINIC_FOLIO_PREFIXES.order,
    expense: EXPENSE_FOLIO_PREFIXES.expense,
    purchase: PURCHASE_FOLIO_PREFIXES.purchase,
    purchase_order: PURCHASE_FOLIO_PREFIXES.order,
    purchase_receipt: PURCHASE_FOLIO_PREFIXES.receipt,
    cashbox_session: CASHBOX_FOLIO_PREFIXES.session,
    restaurant_order: RESTAURANT_FOLIO_PREFIXES.order,
  },
  en: {
    entry: "ENT",
    exit: "OUT",
    physical_count: "CNT",
    sale: "SLS",
    quote: "QTE",
    medical_record: "MRN",
    medical_order: "ORD",
    expense: "EXP",
    purchase: "PUR",
    purchase_order: "POR",
    purchase_receipt: "RCV",
    cashbox_session: "SHF",
    // La cuenta de la mesa: en Canadá y Estados Unidos, el «tab» del bar.
    restaurant_order: "TAB",
  },
} as const satisfies Record<FolioLanguage, Record<FolioSeries, string>>;

/**
 * Los prefijos de cotización de TODOS los juegos (`COT`, `QTE`). El buscador
 * de la caja reconoce cualquiera: la búsqueda ya va acotada al negocio, así
 * que un `QTE-…` tecleado en un negocio en español simplemente no encuentra
 * nada.
 */
export const QUOTE_FOLIO_PREFIXES = FOLIO_LANGUAGES.map(
  (idioma) => FOLIO_PREFIX_SETS[idioma].quote,
);

/**
 * Los países cuyo idioma principal es el inglés. Cualquier otro —con o sin
 * país— numera en español, como siempre: es el juego con el que nació
 * SellPointy y el más cercano para los países de lengua romance.
 */
const ENGLISH_FOLIO_COUNTRIES: ReadonlySet<string> = new Set([
  "US",
  "CA",
  "GB",
  "IE",
  "AU",
  "NZ",
  "BZ",
  "JM",
  "BS",
  "BB",
  "TT",
  "GY",
  "AG",
  "DM",
  "GD",
  "KN",
  "LC",
  "VC",
  "BM",
  "KY",
  "VG",
  "VI",
  "TC",
  "AI",
  "MS",
  "GU",
  "AS",
  "MP",
  "FK",
  "GI",
]);

/** El idioma de los folios que le toca a un país (ISO 3166-1 alfa-2). */
export function folioLanguageForCountry(country: string | null | undefined): FolioLanguage {
  return country && ENGLISH_FOLIO_COUNTRIES.has(country.toUpperCase()) ? "en" : "es";
}

/** El prefijo de una serie en un juego; sin juego, el español. */
export function folioPrefix(
  language: FolioLanguage | null | undefined,
  series: FolioSeries,
): string {
  return FOLIO_PREFIX_SETS[language ?? "es"][series];
}

// ─────────────────────────────────────────────────────────────────────────
// Motivos de movimiento — la fuente ÚNICA
// ─────────────────────────────────────────────────────────────────────────
//
// Esta tabla alimenta cuatro lugares que tienen que decir lo mismo: el enum
// `MovementReason` de Prisma, el CHECK dirección×motivo de la migración de
// F3-DB-01, el `superRefine` de los DTOs y los formularios del front. Un test
// de contrato en el API fija que no diverjan — el mismo molde que `UNITS`
// contra la tabla `units`.

export const MOVEMENT_DIRECTIONS = ["entry", "exit"] as const;
export type MovementDirection = (typeof MOVEMENT_DIRECTIONS)[number];

export const MOVEMENT_REASONS = [
  "invoice",
  "adjustment",
  "transfer",
  "customer_return",
  "sale",
  "sale_return",
  "loss",
  "consumption",
  "expired",
  "physical_count",
  "lot_assignment",
] as const;
export type MovementReason = (typeof MOVEMENT_REASONS)[number];

/**
 * Qué motivo vale en qué dirección. La mitad de las 20 combinaciones posibles
 * son imposibles en el negocio: una "entrada por merma" o una "salida por
 * factura de compra" son errores de programación, no estados del inventario.
 *
 * `transfer` y `physical_count` van en las DOS: el traspaso sale del origen y
 * entra al destino; el conteo saca el teórico y mete lo contado.
 *
 * `lot_assignment` también: ponerle lote a lo que quedó «Sin lote» saca esas
 * piezas del saldo sin lote y las mete al lote, con el total igual.
 */
export const REASONS_BY_DIRECTION: Record<MovementDirection, readonly MovementReason[]> = {
  entry: [
    "invoice",
    "adjustment",
    "transfer",
    "customer_return",
    "sale_return",
    "physical_count",
    "lot_assignment",
  ],
  exit: [
    "adjustment",
    "transfer",
    "sale",
    "loss",
    "consumption",
    "expired",
    "physical_count",
    "lot_assignment",
  ],
};

/**
 * Los motivos que un usuario puede ELEGIR en un formulario. Subconjunto
 * estricto de los válidos: `sale`/`sale_return` los emite solo el POS de F4,
 * `physical_count` solo la aprobación del conteo, y `transfer` en ENTRADA solo
 * la recepción de un traspaso (que se llega desde la vista de tránsito, no
 * eligiendo el motivo).
 *
 * Ofrecer cualquiera de esos en un desplegable dejaría al usuario armar un
 * movimiento que el API rechaza con 422 — el formulario mentiría.
 */
export const SELECTABLE_ENTRY_REASONS = ["invoice", "adjustment", "customer_return"] as const;
export const SELECTABLE_EXIT_REASONS = [
  "adjustment",
  "transfer",
  "loss",
  "consumption",
  "expired",
] as const;

/**
 * Los motivos que NO pueden mover un lote **vencido**.
 *
 * "No puedes vender un producto vencido" (Carlos, 2026-08-20). La lista es
 * corta a propósito, y lo que NO está en ella importa tanto como lo que está:
 *
 *  · `expired` existe justamente para desechar lo caducado — bloquearlo dejaría
 *    la mercancía vencida encerrada en el sistema para siempre;
 *  · `adjustment` y `physical_count` tienen que poder tocar cualquier lote, o
 *    un conteo físico no podría cuadrar nunca contra lo que hay en el anaquel;
 *  · `loss` es la merma, que es a dónde va lo caducado cuando no se usó el
 *    motivo específico;
 *  · `transfer` queda FUERA por decisión de Carlos: concentrar lo vencido en el
 *    CEDIS para devolverlo al proveedor o destruirlo es un flujo legítimo.
 *
 * La COTIZACIÓN de F4 también tiene que respetar esta regla, pero no entra acá:
 * una cotización no genera movimiento de inventario, así que su bloqueo va en
 * el lookup de disponibilidad (`F4-QUOTE`), no en un motivo.
 */
export const REASONS_REJECTING_EXPIRED_LOTS = ["sale"] as const;

/** ¿Este motivo tiene prohibido tocar un lote vencido? */
export function rejectsExpiredLots(reason: MovementReason | null | undefined): boolean {
  return (
    reason !== null &&
    reason !== undefined &&
    (REASONS_REJECTING_EXPIRED_LOTS as readonly string[]).includes(reason)
  );
}

export interface ReasonRules {
  /** Nº de documento, orden, área o concepto — según el motivo. */
  requiresReference: boolean;
  /** Explicación en texto libre: por qué se ajustó, qué se perdió. */
  requiresNote: boolean;
  /** Costo unitario por línea (solo la compra lo tiene). */
  requiresUnitCost: boolean;
  /** El OTRO almacén del traspaso. */
  requiresLinkedWarehouse: boolean;
}

const NADA: ReasonRules = {
  requiresReference: false,
  requiresNote: false,
  requiresUnitCost: false,
  requiresLinkedWarehouse: false,
};

/**
 * Qué campos exige cada motivo. Es lo que hace reactivo al formulario y lo que
 * valida el DTO: una sola definición para los dos lados.
 *
 * Los motivos que emite el SISTEMA (`sale`, `sale_return`, `physical_count`)
 * no piden nada porque no hay una persona llenando un formulario detrás.
 */
export const REASON_RULES: Record<MovementReason, ReasonRules> = {
  // La compra: el número de factura y el costo son el dato que F5 va a
  // necesitar para el promedio ponderado.
  invoice: { ...NADA, requiresReference: true, requiresUnitCost: true },
  // Ajustar el saldo sin comprobante exige explicar por qué.
  adjustment: { ...NADA, requiresNote: true },
  transfer: { ...NADA, requiresLinkedWarehouse: true },
  customer_return: { ...NADA, requiresNote: true },
  loss: { ...NADA, requiresNote: true },
  // El área o el concepto al que se consumió: "limpieza", "producción".
  consumption: { ...NADA, requiresReference: true },
  expired: { ...NADA, requiresNote: true },
  sale: NADA,
  sale_return: NADA,
  physical_count: NADA,
  // Lo emite «Asignar lote» en «Stock por sucursal»: nadie lo elige en un
  // formulario de entrada o salida.
  lot_assignment: NADA,
};

export const TRANSFER_STATUSES = ["in_transit", "completed", "canceled"] as const;
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];

/**
 * Cuántos lotes caducados caben en una misma alta de salidas (F10-EXPIRED). La
 * pantalla lo dice antes de mandar y el API lo exige.
 */
export const MAX_EXPIRED_EXIT_LOTS = 500;

/** Un traspaso que lleva más de una semana en tránsito se marca en el listado. */
export const TRANSFER_STALE_DAYS = 7;

// ─────────────────────────────────────────────────────────────────────────
// Cantidades
// ─────────────────────────────────────────────────────────────────────────

export const QUANTITY_DECIMALS = 4;
/** Lo que entra en `DECIMAL(14,4)`: 10 enteros + 4 decimales. */
export const QUANTITY_MAX = 9_999_999_999.9999;

/**
 * Misma forma que `hasValidMoneyScale`: se compara contra el `toFixed` en vez
 * de multiplicar por 10^4, porque `1.15 * 100` da `114.99999999999999` y una
 * cantidad legítima quedaría rechazada.
 *
 * Se valida acá y no solo en la base porque un quinto decimal no explota: la
 * columna lo REDONDEA en silencio, y el usuario vería un saldo que no es el
 * que escribió.
 */
export function hasValidQuantityScale(quantity: number): boolean {
  if (!Number.isFinite(quantity)) {
    return false;
  }
  if (Math.abs(quantity) > QUANTITY_MAX) {
    return false;
  }
  return Number(quantity.toFixed(QUANTITY_DECIMALS)) === quantity;
}

// ─────────────────────────────────────────────────────────────────────────
// Punto de venta (Fase 4)
// ─────────────────────────────────────────────────────────────────────────

/**
 * Cómo se paga. Coincide con el enum `PaymentMethod` de Prisma — mismo molde
 * de contrato que `MOVEMENT_REASONS` contra su enum.
 *
 * Tres y nada más por ahora: el cierre de caja cuadra el EFECTIVO contra lo
 * contado, y los otros dos son referencia. Cuando entre un medio nuevo
 * (vales, monedero, crédito) va a exigir decidir si se arquea o no — por eso
 * no se agregan "por si acaso".
 */
export const PAYMENT_METHODS = ["cash", "card", "transfer"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
