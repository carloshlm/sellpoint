/**
 * F10-SPLITPAY — la clave i18n del método de una venta: «Varios métodos» si se
 * pagó con más de uno; si no, el método de su único pago (o el de la columna,
 * con un API anterior que todavía no manda `payments`).
 */
export function paymentMethodKey(venta: {
  paymentMethod: string | null;
  payments?: readonly { method: string }[];
}): string {
  const pagos = venta.payments ?? [];
  if (pagos.length > 1) {
    return "pos.payment.multiple";
  }
  return `pos.payment.${pagos[0]?.method ?? venta.paymentMethod}`;
}
