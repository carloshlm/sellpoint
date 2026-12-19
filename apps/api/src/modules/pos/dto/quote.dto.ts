import { conceptLineSchema, hasValidQuantityScale, SALE_LINES_MAX } from "@sellpoint/shared";
import { z } from "zod";

/**
 * La línea de una cotización: **el mismo shape que la de venta, a propósito.**
 *
 * Que se parezcan tanto no es duplicación por descuido: es lo que hace que
 * volcar una cotización al carrito sea un mapeo directo y no una traducción.
 * Lo que NO viaja, igual que en la venta, es el precio — lo pone el servidor
 * leyendo el catálogo. La excepción es el CONCEPTO (ver abajo).
 */
const quoteLineSchema = z
  .object({
    productId: z.string().uuid().optional(),
    serviceId: z.string().uuid().optional(),
    /**
     * F4-CONCEPT-03: la tercera forma. Lo que no está en ningún catálogo
     * —un flete, un anticipo, un estudio que emite un módulo— viaja con su
     * descripción y su precio, porque no hay catálogo que lo diga. Es la
     * ÚNICA línea que trae precio, y solo acá: la venta jamás lo acepta
     * (se cobra cargando la cotización por folio).
     */
    concept: conceptLineSchema.optional(),
    presentationId: z.string().uuid().optional(),
    /**
     * F10-SEC2-04: mayor que cero, con hasta cuatro decimales y hasta
     * `QUANTITY_MAX`, como el inventario y el restaurante. Sin escala, 0.00001
     * de algo se guardaba como 0.0000 y una cantidad cualquiera bajaba el
     * cobro sin pasar por el código del descuento.
     */
    quantity: z.coerce
      .number()
      .positive({ message: "pos.quantity_positive" })
      .refine(hasValidQuantityScale, { message: "pos.invalid_quantity" }),
  })
  .strict()
  .refine(
    (line) =>
      [line.productId, line.serviceId, line.concept].filter((v) => v !== undefined).length === 1,
    { message: "pos.line_kind_invalid" },
  )
  .refine((line) => line.presentationId === undefined || line.productId !== undefined, {
    message: "pos.presentation_only_for_products",
  });

export const createQuoteSchema = z
  .object({
    /**
     * Opcional: sin él se usa el almacén ASIGNADO del cotizador. A diferencia
     * de la venta —que hereda el almacén del TURNO— cotizar no exige caja, así
     * que el almacén hay que resolverlo por otro lado.
     */
    warehouseId: z.string().uuid().optional(),
    lines: z
      .array(quoteLineSchema)
      .min(1, { message: "pos.quote_needs_lines" })
      .max(SALE_LINES_MAX),
    note: z.string().trim().max(500).optional(),
    /**
     * F10-CHANNEL-05 — el canal de la cuenta («En mesa»). La venta lo hereda
     * si la caja no manda otro. Misma regla que en la venta: del negocio y
     * activo, o 422.
     */
    channelId: z.string().uuid().optional(),
  })
  .strict();

export type CreateQuoteDto = z.infer<typeof createQuoteSchema>;
export type QuoteLineDto = z.infer<typeof quoteLineSchema>;

export const cancelQuoteSchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export type CancelQuoteDto = z.infer<typeof cancelQuoteSchema>;

/**
 * F9-RESTO-29 — de dónde salió la cotización. La caja no conoce los módulos:
 * `direct` es la del mostrador (`source_module` vacío) y `module` la que
 * emitió cualquier módulo. `all`, todas.
 */
export const QUOTE_ORIGINS = ["direct", "module", "all"] as const;

export const listQuotesQuerySchema = z
  .object({
    /** Búsqueda por folio, parcial: el cliente dicta "cero cero uno" por teléfono. */
    folio: z.string().trim().max(32).optional(),
    /**
     * Sin él, todas (como antes del filtro). Con un folio escrito se ignora:
     * quien tiene el papel en la mano no sabe si lo emitió un módulo.
     */
    origin: z.enum(QUOTE_ORIGINS).default("all"),
    status: z.enum(["open", "loaded", "canceled"]).optional(),
    /**
     * Días del calendario del NEGOCIO (`YYYY-MM-DD`), no instantes.
     *
     * Antes esto exigía fecha-hora ISO con offset, así que armar el instante
     * quedaba del lado del front — y ahí nace el bug de «los de hoy no
     * salen», que Carlos reportó el 2026-08-24 en el kardex. La traducción a
     * UTC es del servidor, que es quien conoce la zona del tenant.
     */
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    page: z.coerce.number().int().positive().default(1),
    pageSize: z.coerce.number().int().positive().max(100).default(20),
  })
  .strict();

export type ListQuotesQuery = z.infer<typeof listQuotesQuerySchema>;
