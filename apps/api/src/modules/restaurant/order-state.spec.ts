import { checkStatus } from "./order-state";

/**
 * El estado de una cuenta a pagar, derivado de su cotización (ley 28).
 *
 * F10-RESTO-CUENTAS: «Anular cobro» deja la cuenta vieja CANCELADA con su
 * cotización `loaded` (una cotización solo tiene una venta, aunque esté
 * anulada: `sales.quote_id` es UNIQUE). Esa cuenta ya no cobra nada: la
 * cancelación se mira ANTES que la cotización cargada.
 */
describe("checkStatus (F10-RESTO-CUENTAS)", () => {
  const ahora = new Date();

  it("viva y con la cotización abierta: pendiente", () => {
    expect(checkStatus({ canceledAt: null, quote: { status: "open" } })).toBe("pending");
  });

  it("viva y con la cotización cargada: cobrada", () => {
    expect(checkStatus({ canceledAt: null, quote: { status: "loaded" } })).toBe("charged");
  });

  it("con la cotización cancelada, o la cuenta cancelada: cancelada", () => {
    expect(checkStatus({ canceledAt: null, quote: { status: "canceled" } })).toBe("canceled");
    expect(checkStatus({ canceledAt: ahora, quote: { status: "canceled" } })).toBe("canceled");
    expect(checkStatus({ canceledAt: ahora, quote: { status: "open" } })).toBe("canceled");
  });

  it("cancelada aunque su cotización siga cargada (su cobro se anuló): cancelada, no cobrada", () => {
    expect(checkStatus({ canceledAt: ahora, quote: { status: "loaded" } })).toBe("canceled");
  });
});
