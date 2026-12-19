import {
  hasValidMoneyScale,
  hasValidQuantityScale,
  isDiscountCode,
  MONEY_MAX,
  PAYMENT_METHODS,
  SALE_LINES_MAX,
  saleChannelRefSchema,
} from "@sellpoint/shared";
import { z } from "zod";

/**
 * La línea que manda el carrito: **ids y cantidades, NUNCA precios.**
 *
 * El precio lo pone el servidor leyendo el catálogo. Si viajara en el POST,
 * alterarlo sería cambiar lo que se cobra — y no habría forma de distinguir un
 * descuento legítimo de una manipulación.
 *
 * Tampoco viaja un descuento por renglón (F10-SEC2-04, 2026-12-19): el único
 * descuento de una venta es el del ticket, que pasa por el código y el tope
 * del negocio y se prorratea en el servidor. El del renglón se restaba
 * directo, sin código ni tope, y la pantalla nunca lo usó: con `.strict()`,
 * mandarlo es un 400.
 */
const saleLineSchema = z
  .object({
    productId: z.string().uuid().optional(),
    serviceId: z.string().uuid().optional(),
    presentationId: z.string().uuid().optional(),
    /**
     * La línea de la cotización de la que salió este renglón.
     *
     * F4-CONCEPT-06: en un CONCEPTO es la identidad — sin catálogo que releer,
     * el servidor copia de ahí descripción y precio, y sin cotización no hay
     * concepto que cobrar.
     *
     * F4-CONCEPT-10: en un producto o un servicio es el RASTRO — acompaña al
     * id del catálogo para que la venta recuerde qué módulo emitió la línea
     * (una receta, una orden de trabajo). El precio lo sigue poniendo el
     * catálogo: el rastro no decide cuánto se cobra.
     */
    quoteLineId: z.string().uuid().optional(),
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
    (line) => {
      const delCatalogo = [line.productId, line.serviceId].filter((v) => v !== undefined).length;
      // Producto o servicio: exactamente uno, con el rastro como opcional.
      // Concepto: ninguno de los dos y su línea de cotización como identidad.
      return delCatalogo === 1 || (delCatalogo === 0 && line.quoteLineId !== undefined);
    },
    { message: "pos.line_kind_invalid" },
  )
  .refine((line) => line.presentationId === undefined || line.productId !== undefined, {
    message: "pos.presentation_only_for_products",
  });

/**
 * F10-MANFIX-15 — con cuánto pagó el cliente. Un importe como los demás: dos
 * decimales, el tope de la columna, un número y no texto.
 */
const RECIBIDO_INVALIDO = { message: "pos.cash_received_invalid" } as const;

/**
 * F10-TIPS-REG — la propina de la venta: importe (mayor que cero, mismo tope y
 * escala de dinero que `cashReceived`) y cómo se dio. Si el método es válido
 * para ESTA venta lo decide el refine de abajo, que conoce `paymentMethod`.
 */
const PROPINA_INVALIDA = { message: "pos.tip_invalid" } as const;

const tipSchema = z
  .object({
    amount: z
      .number(PROPINA_INVALIDA)
      .gt(0, PROPINA_INVALIDA)
      .max(MONEY_MAX, PROPINA_INVALIDA)
      .refine(hasValidMoneyScale, PROPINA_INVALIDA),
    method: z.enum(PAYMENT_METHODS, { message: "pos.tip_method_invalid" }),
  })
  .strict();

/**
 * F10-SPLITPAY — un pago de una venta de varios métodos: el método y su
 * importe, y en el de efectivo, con cuánto pagó el cliente (para el Cambio).
 * Importe mayor que cero: un método en cero no se usó. Que los importes sumen
 * el total y que lo recibido cubra el efectivo lo decide el servicio.
 */
const PAGO_INVALIDO = { message: "pos.payment_amount_invalid" } as const;

const paymentSchema = z
  .object({
    method: z.enum(PAYMENT_METHODS, { message: "pos.payment_method_invalid" }),
    amount: z
      .number(PAGO_INVALIDO)
      .gt(0, PAGO_INVALIDO)
      .max(MONEY_MAX, PAGO_INVALIDO)
      .refine(hasValidMoneyScale, PAGO_INVALIDO),
    received: z
      .number(RECIBIDO_INVALIDO)
      .min(0, RECIBIDO_INVALIDO)
      .max(MONEY_MAX, RECIBIDO_INVALIDO)
      .refine(hasValidMoneyScale, RECIBIDO_INVALIDO)
      .optional(),
  })
  .strict();

export const createSaleSchema = z
  .object({
    /**
     * Cómo se pagó, de UNA de dos formas: `paymentMethod` (un solo método, la
     * forma de siempre) o `payments` (F10-SPLITPAY: varios métodos). Nunca
     * las dos ni ninguna: lo dice el refine de abajo.
     */
    paymentMethod: z.enum(PAYMENT_METHODS, { message: "pos.payment_method_invalid" }).optional(),
    payments: z
      .array(paymentSchema)
      .min(1, { message: "pos.payment_method_invalid" })
      // Más renglones que métodos solo cabe repitiendo uno.
      .max(PAYMENT_METHODS.length, { message: "pos.payment_method_repeated" })
      .optional(),
    /**
     * F10-MANFIX-15 — lo recibido en EFECTIVO, para que el ticket imprima
     * Recibido y Cambio también al reimprimirse. Opcional: una venta sin él
     * se cobra como siempre y su papel omite esas dos líneas. Que alcance
     * para el total lo decide el servicio, que es quien conoce el total.
     */
    cashReceived: z
      .number(RECIBIDO_INVALIDO)
      .min(0, RECIBIDO_INVALIDO)
      .max(MONEY_MAX, RECIBIDO_INVALIDO)
      .refine(hasValidMoneyScale, RECIBIDO_INVALIDO)
      .optional(),
    /**
     * F10-TIPS-REG — la propina, APARTE de la venta: no suma al total ni lleva
     * impuestos. Opcional: sin propina el cliente NO manda el campo. Que el
     * negocio la registre y que no pase de la cuenta lo decide el servicio.
     */
    tip: tipSchema.optional(),
    // F10-SEC2: hasta 500 renglones, como la cotización que se cobra con ella.
    lines: z.array(saleLineSchema).min(1, { message: "pos.sale_needs_lines" }).max(SALE_LINES_MAX),
    /** La cotización que se cargó, si el carrito vino de una (F4-QUOTE-02). */
    quoteId: z.string().uuid().optional(),
    /**
     * F10-CHANNEL-04 — por dónde llegó la venta. Opcional: sin él, la venta
     * toma el canal de su cotización, después el canal por omisión del negocio
     * y, si no hay ninguno, queda sin canal. Que sea del negocio y esté activo
     * lo decide el servicio.
     */
    channelId: z.string().uuid().optional(),
    /** F10-CHANNEL-04 — el número de pedido de la aplicación; solo con canal. */
    channelRef: saleChannelRefSchema.optional(),
    /**
     * F4-DISC: el descuento del ticket, UN monto autorizado con el PIN del
     * negocio. El servidor lo verifica contra el hash guardado, lo compara
     * con el subtotal y el tope, y lo prorratea entre las líneas: el cliente
     * nunca decide cuánto se descuenta de cada renglón.
     */
    discount: z
      .object({
        amount: z
          .number()
          .positive()
          .max(MONEY_MAX)
          .refine(hasValidMoneyScale, { message: "pos.discount_invalid_amount" }),
        code: z.string().refine(isDiscountCode, { message: "pos.discount_code_invalid" }),
        reason: z.string().trim().max(200).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((venta) => (venta.paymentMethod === undefined) !== (venta.payments === undefined), {
    message: "pos.payment_method_invalid",
    path: ["paymentMethod"],
  })
  // F10-SPLITPAY: un renglón por método; dos tarjetas se registran sumadas.
  .refine(
    (venta) =>
      venta.payments === undefined ||
      new Set(venta.payments.map((p) => p.method)).size === venta.payments.length,
    { message: "pos.payment_method_repeated", path: ["payments"] },
  )
  // Lo recibido solo existe en el pago en efectivo, por la misma razón que abajo.
  .refine(
    (venta) =>
      venta.payments === undefined ||
      venta.payments.every((p) => p.received === undefined || p.method === "cash"),
    { message: "pos.cash_received_only_cash", path: ["payments"] },
  )
  // Tarjeta y transferencia se cobran por el monto exacto fuera del sistema:
  // un «recibido» ahí sería un dato inventado, y se denuncia en vez de
  // guardarse en silencio (el CHECK de la base tampoco lo aceptaría).
  .refine((venta) => venta.cashReceived === undefined || venta.paymentMethod === "cash", {
    message: "pos.cash_received_only_cash",
    path: ["cashReceived"],
  })
  // La propina se da en efectivo o con un método de la venta (F10-SPLITPAY:
  // con varios métodos, con uno de los que se usaron).
  .refine(
    (venta) =>
      venta.tip === undefined ||
      venta.tip.method === "cash" ||
      venta.tip.method === venta.paymentMethod ||
      (venta.payments ?? []).some((p) => p.method === venta.tip?.method),
    {
      message: "pos.tip_method_invalid",
      path: ["tip", "method"],
    },
  );

/**
 * F10-SEC2-14 — la cabecera `Idempotency-Key` del cobro. La caja manda un uuid
 * que vive con el carrito; aquí se acepta cualquier llave de letras, números y
 * `_ . : -` para no romper a quien ya manda otra, pero nunca una más larga que
 * su columna (120): esa llegaba a la base y respondía un 500.
 */
export const saleIdempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_.:-]{1,120}$/, { message: "pos.idempotency_key_invalid" });

export type CreateSaleDto = z.infer<typeof createSaleSchema>;
export type SaleLineDto = z.infer<typeof saleLineSchema>;
export type SalePaymentDto = z.infer<typeof paymentSchema>;
