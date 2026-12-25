import { z } from "zod";
import { hasValidQuantityScale } from "./inventory";
import type { TaxMode } from "./tax";

/**
 * F9-RESTO-04 — los contratos del módulo Restaurante: mesas, cuentas abiertas
 * y cuentas separadas.
 *
 * La cuenta abierta de una mesa NO es una cotización: crece durante horas y se
 * paga en varios tickets. Vive en tablas del módulo, y cuando la mesa pide la
 * cuenta el módulo emite UNA cotización por cada cuenta a pagar, que la caja
 * cobra por su folio (ley 22). Por eso aquí no hay precios: el renglón dice
 * QUÉ se pidió; el precio y el impuesto definitivos son los de la caja al
 * cobrar (invariante 4).
 *
 * Las palabras «mesa», «cuenta» y «comensal» solo viven en los textos del
 * módulo (invariante 9); los identificadores van en inglés (`table`, `order`,
 * `check`, `seat`).
 */

/** El estado de la cuenta abierta de una mesa. El de cada cuenta a pagar se deriva de su cotización. */
export const RESTAURANT_ORDER_STATUSES = ["open", "closed", "canceled"] as const;
export type RestaurantOrderStatus = (typeof RESTAURANT_ORDER_STATUSES)[number];
export const restaurantOrderStatusSchema = z.enum(RESTAURANT_ORDER_STATUSES);

/** Cuántas mesas puede tener una sucursal. Doscientas sobran para un salón grande. */
export const RESTAURANT_TABLES_MAX = 200;
/** Cuántos comensales caben en una mesa (y el número más alto de comensal). */
export const RESTAURANT_SEATS_MAX = 30;
/** En cuántas cuentas a pagar se puede dividir una cuenta, en cualquier modo. */
export const RESTAURANT_CHECKS_MAX = 12;
/** El nombre de una mesa («Terraza 4»): de 1 a 40 caracteres. */
export const RESTAURANT_TABLE_NAME_MAX = 40;
/** El prefijo del alta en serie («Mesa»): cabe con el número dentro del nombre. */
export const RESTAURANT_TABLE_PREFIX_MAX = 30;
/** El número más alto con que empieza un alta en serie. */
export const RESTAURANT_BULK_START_MAX = 9999;
/** La nota de un renglón («sin cebolla»). */
export const RESTAURANT_LINE_NOTE_MAX = 140;
/** La etiqueta de una cuenta a pagar armada a mano («Ana»). */
export const RESTAURANT_CHECK_LABEL_MAX = 40;
/** Cuántos renglones caben en una ronda: lo que una mesa pide de un jalón. */
export const RESTAURANT_ROUND_LINES_MAX = 50;
/** El motivo de anular un renglón o de cancelar la cuenta. */
export const RESTAURANT_REASON_MAX = 200;

const nonEmpty = (value: object) => Object.keys(value).length > 0;

const tableName = z.string().trim().min(1).max(RESTAURANT_TABLE_NAME_MAX);
const seats = z.number().int().min(1).max(RESTAURANT_SEATS_MAX);
/** Un comensal de la mesa, de 1 en adelante («Persona 1»). */
const seatNumber = z.number().int().min(1).max(RESTAURANT_SEATS_MAX);

// ─────────────────────────────────────────────────────────────────────────
// Las mesas
// ─────────────────────────────────────────────────────────────────────────

/**
 * Dar de alta una mesa en una sucursal. Sin `sortOrder`, el API la pone al
 * final; sin `isActive`, nace activa. El nombre no se repite en la sucursal
 * (sin importar mayúsculas ni espacios), y sí puede repetirse en otra.
 */
export const restaurantTableInputSchema = z
  .object({
    warehouseId: z.uuid(),
    name: tableName,
    seats,
    sortOrder: z.number().int().min(0).max(1_000_000).optional(),
    isActive: z.boolean().optional(),
  })
  .strict();
export type RestaurantTableInput = z.infer<typeof restaurantTableInputSchema>;

/**
 * Editar una mesa: los mismos campos menos la sucursal (una mesa no se muda:
 * su historial de cuentas es de esa sucursal), y al menos uno.
 */
export const restaurantTableUpdateSchema = restaurantTableInputSchema
  .omit({ warehouseId: true })
  .partial()
  .strict()
  .refine(nonEmpty, { message: "restaurant.empty_update" });
export type RestaurantTableUpdate = z.infer<typeof restaurantTableUpdateSchema>;

/**
 * El alta en serie: «Mesa 1» a «Mesa 12» de un golpe. El API salta los nombres
 * que ya existen en la sucursal y respeta el tope de mesas por sucursal. Un
 * prefijo vacío deja solo el número («1», «2»…).
 */
export const restaurantTablesBulkSchema = z
  .object({
    warehouseId: z.uuid(),
    count: z.number().int().min(1).max(RESTAURANT_TABLES_MAX),
    prefix: z.string().trim().max(RESTAURANT_TABLE_PREFIX_MAX),
    startAt: z.number().int().min(0).max(RESTAURANT_BULK_START_MAX),
    seats,
  })
  .strict();
export type RestaurantTablesBulkInput = z.infer<typeof restaurantTablesBulkSchema>;

/**
 * F9-RESTO-06 — el estado de una mesa en el salón: libre, ocupada (tiene su
 * cuenta abierta) o por cobrar (ya pidió la cuenta y espera la caja).
 */
export const RESTAURANT_TABLE_STATES = ["free", "occupied", "billing"] as const;
export type RestaurantTableState = (typeof RESTAURANT_TABLE_STATES)[number];

/** Lo que el salón muestra de la cuenta abierta de una mesa ocupada. */
export interface RestaurantTableOrderBrief {
  id: string;
  folio: string;
  guests: number;
  /** ISO: cuándo se abrió la cuenta (el salón pinta cuánto tiempo lleva). */
  openedAt: string;
  /** El total ESTIMADO con los precios de hoy (decimal en texto); lo cobrado lo dice la caja. */
  estimatedTotal: string;
}

/** Una mesa, como la devuelve `GET /restaurant/tables`. */
export interface RestaurantTable {
  id: string;
  warehouseId: string;
  name: string;
  seats: number;
  sortOrder: number;
  isActive: boolean;
  state: RestaurantTableState;
  /** La cuenta abierta; `null` si la mesa está libre. En una mesa unida, la cuenta principal. */
  order: RestaurantTableOrderBrief | null;
  /**
   * F9-RESTO-36 — la mesa está unida a la cuenta de OTRA mesa («Unida a Mesa 2»).
   * Se deriva: un puntero a una cuenta que ya no está abierta no ocupa nada.
   */
  joinedTo: { orderId: string; folio: string; tableName: string } | null;
}

/** Lo que responde el alta en serie: las mesas creadas y los nombres que ya existían. */
export interface RestaurantTablesBulkResult {
  created: RestaurantTable[];
  skipped: string[];
}

/**
 * Lo que responde borrar una mesa: sin cuentas se borra; con historial de
 * cuentas se desactiva (sus cuentas viejas la siguen nombrando).
 */
export type RestaurantTableRemoval =
  | { outcome: "deleted" }
  | { outcome: "deactivated"; table: RestaurantTable };

/** Los nombres que arma un alta en serie, en orden. Pura: el API y la pantalla dicen lo mismo. */
export function bulkTableNames(input: {
  prefix: string;
  startAt: number;
  count: number;
}): string[] {
  const prefix = input.prefix.trim();
  return Array.from({ length: input.count }, (_, i) => {
    const numero = String(input.startAt + i);
    return prefix === "" ? numero : `${prefix} ${numero}`;
  });
}

// ─────────────────────────────────────────────────────────────────────────
// Los renglones de la cuenta abierta
// ─────────────────────────────────────────────────────────────────────────

/**
 * Lo que se pide: un producto (con su presentación, si no es la base) o un
 * servicio, la cantidad, a qué comensal va y una nota para la cocina. Sin
 * precio a propósito: el estimado se calcula con el catálogo vigente y lo
 * cobrado es lo que diga la caja. `seat` null (o ausente) es «para
 * compartir»; que no pase de los comensales de la cuenta lo revisa el API.
 */
export const restaurantOrderLineSchema = z
  .object({
    productId: z.uuid().optional(),
    serviceId: z.uuid().optional(),
    presentationId: z.uuid().optional(),
    quantity: z.coerce
      .number()
      .positive({ message: "pos.quantity_positive" })
      .refine(hasValidQuantityScale, { message: "restaurant.invalid_quantity" }),
    seat: seatNumber.nullable().optional(),
    note: z.string().trim().max(RESTAURANT_LINE_NOTE_MAX).optional(),
  })
  .strict()
  .refine((line) => (line.productId === undefined) !== (line.serviceId === undefined), {
    message: "restaurant.line_kind_invalid",
  })
  .refine((line) => line.presentationId === undefined || line.productId !== undefined, {
    message: "pos.presentation_only_for_products",
  });
export type RestaurantOrderLineInput = z.infer<typeof restaurantOrderLineSchema>;

// ─────────────────────────────────────────────────────────────────────────
// La cuenta abierta: abrirla, pedir y corregir (F9-RESTO-09 a 13)
// ─────────────────────────────────────────────────────────────────────────

/**
 * Abrir la cuenta de una mesa: cuántas personas se sientan. Pueden ser más
 * que los lugares de la mesa (se arrima una silla); el tope es el de
 * comensales. Una mesa ocupada responde 409 `restaurant.table_busy` con el
 * folio y el id de la cuenta que ya tiene (`folio`, `orderId` en el cuerpo).
 */
export const restaurantOrderOpenSchema = z
  .object({
    tableId: z.uuid(),
    guests: seats,
  })
  .strict();
export type RestaurantOrderOpenInput = z.infer<typeof restaurantOrderOpenSchema>;

/**
 * Una ronda: varios renglones que se guardan TODOS o ninguno. El API los
 * resuelve como la caja (producto activo, presentación vendible, existencias)
 * y revisa que no pidan lo comprometido en otras cuentas abiertas.
 */
export const restaurantOrderRoundSchema = z
  .object({
    lines: z
      .array(restaurantOrderLineSchema)
      .min(1, { message: "restaurant.round_needs_lines" })
      .max(RESTAURANT_ROUND_LINES_MAX),
  })
  .strict();
export type RestaurantOrderRoundInput = z.infer<typeof restaurantOrderRoundSchema>;

/**
 * Corregir un renglón que todavía no está en una cuenta a pagar: la
 * cantidad, a quién va (`null` = para compartir) o la nota (`null` o vacía
 * la quita). Al menos un campo.
 */
export const restaurantOrderLineUpdateSchema = z
  .object({
    quantity: z.coerce
      .number()
      .positive({ message: "pos.quantity_positive" })
      .refine(hasValidQuantityScale, { message: "restaurant.invalid_quantity" })
      .optional(),
    seat: seatNumber.nullable().optional(),
    note: z.string().trim().max(RESTAURANT_LINE_NOTE_MAX).nullable().optional(),
  })
  .strict()
  .refine(nonEmpty, { message: "restaurant.empty_update" });
export type RestaurantOrderLineUpdate = z.infer<typeof restaurantOrderLineUpdateSchema>;

/**
 * El motivo de anular un renglón o de cancelar la cuenta. Opcional en el
 * esquema a propósito: el motivo es una regla del negocio y el API la
 * responde con 422 (`restaurant.void_reason_required`,
 * `restaurant.cancel_reason_required`), no con el 400 de un cuerpo mal
 * formado.
 */
export const restaurantReasonSchema = z
  .object({
    reason: z.string().trim().max(RESTAURANT_REASON_MAX).optional(),
  })
  .strict();
export type RestaurantReasonInput = z.infer<typeof restaurantReasonSchema>;

/** Cambiar la cuenta de mesa: la otra debe estar libre, activa y en la misma sucursal. */
export const restaurantOrderMoveSchema = z
  .object({
    tableId: z.uuid(),
  })
  .strict();
export type RestaurantOrderMoveInput = z.infer<typeof restaurantOrderMoveSchema>;

/**
 * F9-RESTO-35 — cambiar las personas de una cuenta abierta (arriman una silla).
 * Los lugares de la mesa son referencia: la cuenta acepta de 1 a 30.
 */
export const restaurantOrderGuestsSchema = z
  .object({
    guests: z.int().min(1).max(RESTAURANT_SEATS_MAX),
  })
  .strict();
export type RestaurantOrderGuestsInput = z.infer<typeof restaurantOrderGuestsSchema>;

/**
 * F9-RESTO-36 — unir otra mesa a esta cuenta. Si la otra mesa tiene su propia
 * cuenta abierta (sin cuentas a pagar), se suma a esta.
 */
export const restaurantOrderJoinSchema = z
  .object({
    tableId: z.uuid(),
  })
  .strict();
export type RestaurantOrderJoinInput = z.infer<typeof restaurantOrderJoinSchema>;

/**
 * Dónde está un renglón en el cobro. `pending`: todavía no va en ninguna
 * cuenta a pagar (o la suya se canceló); `billing`: va en una cuenta a pagar
 * que espera la caja; `charged`: su cuenta a pagar ya se cobró; `voided`:
 * anulado. Se DERIVA de la cotización de su cuenta a pagar, nunca se guarda.
 */
export const RESTAURANT_LINE_STATES = ["pending", "billing", "charged", "voided"] as const;
export type RestaurantLineState = (typeof RESTAURANT_LINE_STATES)[number];

/** El estado de una cuenta a pagar, derivado de su cotización: `open`, `loaded`, `canceled`. */
export const RESTAURANT_CHECK_STATUSES = ["pending", "charged", "canceled"] as const;
export type RestaurantCheckStatus = (typeof RESTAURANT_CHECK_STATUSES)[number];

/** Quién anuló un renglón, cuándo y por qué. */
export interface RestaurantLineVoid {
  /** ISO. */
  at: string;
  byName: string;
  reason: string;
}

/** Un renglón de la cuenta abierta, como lo devuelve `GET /restaurant/orders/:id`. */
export interface RestaurantOrderLine {
  id: string;
  lineNo: number;
  kind: "product" | "service";
  productId: string | null;
  serviceId: string | null;
  presentationId: string | null;
  /** Lo que se pidió, como lo decía el catálogo al pedirlo («Tacos — Orden»). */
  description: string;
  /** Decimal en texto, en la presentación pedida. */
  quantity: string;
  /** A qué persona va; `null` es «para compartir». */
  seat: number | null;
  note: string | null;
  state: RestaurantLineState;
  /** La cuenta a pagar en la que va (`billing` o `charged`); `null` si está pendiente o anulado. */
  checkId: string | null;
  /**
   * El precio de HOY por unidad (decimal en texto) y lo que el renglón suma
   * al estimado, con el impuesto si el negocio lo cobra aparte. `null` si el
   * renglón está anulado, ya se cobró o el catálogo ya no lo vende.
   */
  unitPrice: string | null;
  estimatedTotal: string | null;
  /**
   * Lo que se COBRÓ de este renglón (decimal en texto), tomado del renglón de
   * la cotización de su cuenta a pagar cobrada, con el impuesto según
   * `taxMode`, igual que `estimatedTotal` (aparte: con el impuesto; incluido:
   * ya lo trae). `null` si el renglón no está cobrado. No es
   * `estimatedTotal`, que es lo que FALTA cobrar con los precios de hoy.
   * Opcional para los datos de prueba del web; el API siempre lo manda.
   */
  chargedTotal?: string | null;
  /**
   * F9-RESTO-11: con lo que hay hoy en la sucursal y lo comprometido en las
   * cuentas abiertas (en el orden en que se pidió), este renglón ya no
   * alcanzaría. Siempre `false` si el negocio vende sin existencias.
   */
  stockShort: boolean;
  /** ISO: cuándo se pidió, y quién. */
  orderedAt: string;
  orderedByName: string;
  voided: RestaurantLineVoid | null;
}

/** Los renglones de una persona («Persona 2») o los de compartir (`seat` null), con su estimado. */
export interface RestaurantSeatGroup {
  seat: number | null;
  lines: RestaurantOrderLine[];
  /** Lo que falta cobrar de esta persona, con los precios de hoy (decimal en texto). */
  estimatedTotal: string;
}

/** Una cuenta a pagar: su cotización y su estado de cobro. */
export interface RestaurantCheck {
  id: string;
  /** «Cuenta 2 de 3». */
  checkNo: number;
  label: string | null;
  quoteId: string;
  /** El folio de su cotización: con él la caja la cobra (`COT-…`). */
  folio: string;
  status: RestaurantCheckStatus;
  /** El total de la cotización al pedir la cuenta; la caja relee los precios al cobrar. */
  total: string;
  /** La venta que la cobró, si ya se cobró. */
  saleId: string | null;
  /**
   * F10-RESTO-CUENTAS — el folio de esa venta (`VTA-…`), para decir cuál se
   * anula con «Anular cobro»; null si no se ha cobrado.
   */
  saleFolio: string | null;
  /**
   * F10-RESTO-CUENTAS — el estado de esa venta: `canceled` si ya se anuló en el
   * historial (entonces el botón dice «Volver a cobrar» y solo re-emite la
   * cuenta); null si no se ha cobrado.
   */
  saleStatus: "completed" | "canceled" | null;
  /** ISO. */
  createdAt: string;
}

/** La cuenta abierta de una mesa, como la devuelve `GET /restaurant/orders/:id` (y cada acción sobre ella). */
export interface RestaurantOrderDetail {
  id: string;
  folio: string;
  status: RestaurantOrderStatus;
  warehouseId: string;
  /** F10-BRANCHTAG — para nombrar en la cuenta en qué sucursal se está atendiendo. */
  warehouseName: string;
  table: { id: string; name: string };
  /**
   * F9-RESTO-36 — las otras mesas unidas a esta cuenta. F9-RESTO-42: en el orden del
   * salón (`sortOrder` y después nombre); el web las pinta en el orden en que llegan.
   */
  joinedTables: { id: string; name: string }[];
  guests: number;
  /** ISO. */
  openedAt: string;
  openedByName: string;
  closedAt: string | null;
  canceledAt: string | null;
  cancelReason: string | null;
  /** `included`: el precio ya trae el impuesto; `excluded`: se suma aparte (Canadá). */
  taxMode: TaxMode;
  /** Por persona, de la 1 en adelante, y al final lo de compartir. Solo las que tienen renglones. */
  seats: RestaurantSeatGroup[];
  /** Las cuentas a pagar, también las canceladas, por número. */
  checks: RestaurantCheck[];
  /**
   * El total ESTIMADO de lo que falta cobrar (ni anulado ni cobrado), con los
   * precios de hoy y el mismo cálculo que la caja (decimal en texto). Lo
   * cobrado lo dice la venta.
   */
  estimatedTotal: string;
  estimatedTaxTotal: string;
}

/**
 * F9-RESTO-18 — una venta que cobró parte de la cuenta, de la vista
 * `restaurant_sold_items`. `amount` es lo que esa venta cobró de ESTA cuenta
 * (sus renglones con origen en ella), con impuesto: la caja pudo sumar otras
 * cosas al mismo ticket. Una venta anulada sigue aquí, con `status: "canceled"`.
 */
export interface RestaurantOrderSale {
  id: string;
  folio: string;
  status: "completed" | "canceled";
  /** Decimal en texto. */
  amount: string;
  /** ISO. */
  soldAt: string;
}

/** Una cuenta en la lista de `GET /restaurant/orders`. */
export interface RestaurantOrderSummary {
  id: string;
  folio: string;
  status: RestaurantOrderStatus;
  warehouseId: string;
  table: { id: string; name: string };
  guests: number;
  /** ISO. */
  openedAt: string;
  closedAt: string | null;
  canceledAt: string | null;
  /** Lo que falta cobrar, estimado con los precios de hoy; `null` en las cerradas y canceladas. */
  estimatedTotal: string | null;
  /** F9-RESTO-18: las ventas que cobraron esta cuenta, de la más vieja a la más nueva. */
  sales: RestaurantOrderSale[];
  /** Lo cobrado en ventas vigentes (decimal en texto): una venta anulada no cuenta. */
  chargedTotal: string;
  /** Lo que se cobró en ventas que después se anularon (decimal en texto); «0.00» si ninguna. */
  canceledTotal: string;
}

/**
 * F9-RESTO-18 — el filtro de estado de `GET /restaurant/orders`: uno de los
 * estados o `all` (el historial). Sin él, las abiertas: es lo que mira el salón.
 */
export const RESTAURANT_ORDER_LIST_STATUSES = [...RESTAURANT_ORDER_STATUSES, "all"] as const;
export type RestaurantOrderListStatus = (typeof RESTAURANT_ORDER_LIST_STATUSES)[number];

/** Una página de cuentas, de la más reciente a la más vieja. `nextCursor` pide la siguiente. */
export interface RestaurantOrderList {
  items: RestaurantOrderSummary[];
  nextCursor: string | null;
}

// ─────────────────────────────────────────────────────────────────────────
// La división: pedir la cuenta
// ─────────────────────────────────────────────────────────────────────────

/** Una sola cuenta, una por comensal, o armadas a mano. «En partes iguales» queda pospuesto. */
export const RESTAURANT_SPLIT_MODES = ["single", "by_seat", "custom"] as const;
export type RestaurantSplitMode = (typeof RESTAURANT_SPLIT_MODES)[number];

/** Una cuenta armada a mano: qué renglones lleva y, si se quiere, a nombre de quién. */
const customCheckSchema = z
  .object({
    label: z.string().trim().min(1).max(RESTAURANT_CHECK_LABEL_MAX).optional(),
    lineIds: z.array(z.uuid()).min(1),
  })
  .strict();

/**
 * Pedir la cuenta. `by_seat`: una cuenta por comensal, y lo compartido
 * (`seat` null) va a la de `sharedToSeat`; sin él, el API rechaza la división
 * si hay algo compartido. `custom`: cada renglón en UNA cuenta — repetirlo en
 * dos se rechaza aquí; dejarlo fuera lo revisa `findCustomSplitProblem` contra
 * los renglones pendientes. Ningún modo pasa de `RESTAURANT_CHECKS_MAX`
 * cuentas (en `by_seat` lo cuenta el API).
 */
export const restaurantSplitSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("single") }).strict(),
  z.object({ mode: z.literal("by_seat"), sharedToSeat: seatNumber.optional() }).strict(),
  z
    .object({
      mode: z.literal("custom"),
      checks: z.array(customCheckSchema).min(1).max(RESTAURANT_CHECKS_MAX),
    })
    .strict()
    .superRefine((split, ctx) => {
      const repetidos = renglonesRepetidos(split.checks);
      if (repetidos.length > 0) {
        ctx.addIssue({
          code: "custom",
          message: "restaurant.line_in_two_checks",
          path: ["checks"],
          params: { lineIds: repetidos },
        });
      }
    }),
]);
export type RestaurantSplitInput = z.infer<typeof restaurantSplitSchema>;

/** Lo que está mal en una división armada a mano, con los renglones que lo causan. */
export interface CustomSplitProblem {
  problem: "line_in_two_checks" | "unknown_line" | "unassigned_lines";
  lineIds: string[];
}

/**
 * Revisa una división `custom` contra los renglones PENDIENTES de la cuenta
 * (los que no están anulados ni en otra cuenta a pagar). Cada pendiente va en
 * exactamente una cuenta: repetido, ajeno o fuera, se rechaza. Devuelve el
 * primer problema, en ese orden, o `null` si la división es buena.
 */
export function findCustomSplitProblem(
  checks: readonly { lineIds: readonly string[] }[],
  pendingLineIds: readonly string[],
): CustomSplitProblem | null {
  const repetidos = renglonesRepetidos(checks);
  if (repetidos.length > 0) {
    return { problem: "line_in_two_checks", lineIds: repetidos };
  }
  const pendientes = new Set(pendingLineIds);
  const elegidos = checks.flatMap((check) => check.lineIds);
  const ajenos = elegidos.filter((id) => !pendientes.has(id));
  if (ajenos.length > 0) {
    return { problem: "unknown_line", lineIds: ajenos };
  }
  const asignados = new Set(elegidos);
  const fuera = pendingLineIds.filter((id) => !asignados.has(id));
  if (fuera.length > 0) {
    return { problem: "unassigned_lines", lineIds: fuera };
  }
  return null;
}

function renglonesRepetidos(checks: readonly { lineIds: readonly string[] }[]): string[] {
  const vistos = new Set<string>();
  const repetidos = new Set<string>();
  for (const id of checks.flatMap((check) => check.lineIds)) {
    if (vistos.has(id)) repetidos.add(id);
    vistos.add(id);
  }
  return [...repetidos];
}

// ─────────────────────────────────────────────────────────────────────────
// La configuración del módulo
// ─────────────────────────────────────────────────────────────────────────

/**
 * La configuración del restaurante, una por negocio. `useSeats`: la cuenta se
 * lleva por persona («Persona 1», «Para compartir»); apagado, no se pregunta
 * a quién va cada renglón. `dineInChannelId`: el canal de venta con que la
 * caja registra lo que se cobra en mesa (F10-CHANNEL); `null`, sin canal.
 */
export interface RestaurantSettings {
  useSeats: boolean;
  dineInChannelId: string | null;
}

/**
 * F9-RESTO-34 — lo que responde `GET /restaurant/settings`: la configuración y
 * `offered`, si Mi perfil le ofrece la tarjeta «Restaurante» a este negocio:
 * su tipo atiende en mesa (`tableService`), o las mesas están encendidas, o ya
 * tiene mesas dadas de alta. Así la ferretería que las apaga no pierde la
 * tarjeta. Tipo aparte a propósito: `RestaurantSettings` es también lo que
 * responde el `PUT` y lo de fábrica, y ahí `offered` no existe.
 */
export type RestaurantSettingsView = RestaurantSettings & { offered: boolean };

/** Sin fila, lo de fábrica: por persona y sin canal. El mismo default que la base. */
export const DEFAULT_RESTAURANT_SETTINGS: RestaurantSettings = {
  useSeats: true,
  dineInChannelId: null,
};

/** Cambiar la configuración: cualquiera de los dos campos, y al menos uno. */
export const restaurantSettingsUpdateSchema = z
  .object({
    useSeats: z.boolean().optional(),
    dineInChannelId: z.uuid().nullable().optional(),
  })
  .strict()
  .refine(nonEmpty, { message: "restaurant.empty_update" });
export type RestaurantSettingsUpdate = z.infer<typeof restaurantSettingsUpdateSchema>;
