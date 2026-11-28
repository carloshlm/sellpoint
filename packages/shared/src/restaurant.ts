import { z } from "zod";
import { hasValidQuantityScale } from "./inventory";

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
  /** La cuenta abierta; `null` si la mesa está libre. */
  order: RestaurantTableOrderBrief | null;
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
