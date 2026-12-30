import type { SaleChannel } from "@sellpoint/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import * as posApi from "@/lib/pos/api";
import { createQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth.store";
import { useCartStore } from "@/stores/cart.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { CheckoutPanel } from "./checkout-panel";
import { QuoteLoadPanel } from "./quote-load-panel";

vi.mock("@/lib/pos/api", () => ({
  listSaleChannels: vi.fn(),
  createSale: vi.fn(),
  getQuoteForSale: vi.fn(),
}));
const mocked = vi.mocked(posApi);

/**
 * F10-CHANNEL-09 — el cobro elige el canal. Sin canales, el cobro es el de
 * siempre: ni un nodo más ni un campo más en el POST. Con canales, el por
 * omisión ya viene elegido, el canal preselecciona su método de pago, una
 * aplicación pide su número de pedido y todo se limpia al cobrar. Una
 * cotización cargada trae su canal.
 */
const AGUA: posApi.LookupProductItem = {
  type: "product",
  matchedBy: "text",
  id: "prod-agua",
  sku: "AGUA",
  name: "Agua mineral",
  baseUnit: "unit",
  isComposite: false,
  available: "50",
  expired: "0",
  presentations: [
    {
      id: "pres-pieza",
      name: "Pieza",
      factor: "1",
      price: "12.50",
      barcode: null,
      isDefaultSale: true,
      allowFractionalInput: false,
      isBase: true,
    },
  ],
  matchedPresentationId: null,
};

const canal = (extra: Partial<SaleChannel>): SaleChannel => ({
  id: "c-mostrador",
  name: "Mostrador",
  kind: "counter",
  defaultPaymentMethod: null,
  isDefault: true,
  isActive: true,
  sortOrder: 10,
  ...extra,
});

const CANALES: SaleChannel[] = [
  canal({}),
  canal({
    id: "c-uber",
    name: "Uber Eats",
    kind: "delivery_app",
    defaultPaymentMethod: "transfer",
    isDefault: false,
    sortOrder: 20,
  }),
];

const venta = (): posApi.Sale => ({
  id: "sale-1",
  folio: "VTA-000007",
  barcode: null,
  warehouseId: "w1",
  status: "completed",
  paymentMethod: "transfer",
  cashReceived: null,
  tipAmount: null,
  tipMethod: null,
  subtotal: "25.00",
  discount: "0.00",
  total: "25.00",
  createdAt: "2026-11-28T16:00:00.000Z",
  items: [],
  annotations: [],
});

function renderCobro(onDone = vi.fn()) {
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <CheckoutPanel onDone={onDone} onCancel={vi.fn()} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return screen.findByTestId("checkout-panel");
}

const enviado = () => mocked.createSale.mock.calls[0]?.[0];

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore
    .getState()
    .setAuth(
      "jwt",
      buildAuthUser({ permissions: ["pos:sell"], tenant: buildTenantBlock({ id: "t1" }) }),
    );
  useCartStore.getState().clear();
  useCartStore.getState().add(AGUA, { quantity: "2" }); // 2 × 12.50 = 25.00
  mocked.createSale.mockResolvedValue(venta());
});

describe("un renglón sin cantidad en el cobro", () => {
  it("no deja cobrar hasta escribirla: el API lo rechaza sin decir cuál es", async () => {
    mocked.listSaleChannels.mockResolvedValue([]);
    const panel = await renderCobro();
    await userEvent.click(within(panel).getByRole("button", { name: "Tarjeta" }));
    const charge = within(panel).getByRole("button", { name: "Cobrar" });
    expect(charge).toBeEnabled();

    const key = useCartStore.getState().lines[0]?.key ?? "";
    act(() => useCartStore.getState().setQuantity(key, ""));
    expect(charge).toBeDisabled();

    act(() => useCartStore.getState().setQuantity(key, "3"));
    expect(charge).toBeEnabled();
  });
});

describe("el canal en el cobro (F10-CHANNEL-09)", () => {
  it("sin canales no hay selector y el POST es el de siempre", async () => {
    mocked.listSaleChannels.mockResolvedValue([]);
    const panel = await renderCobro();
    await waitFor(() => expect(mocked.listSaleChannels).toHaveBeenCalled());

    expect(within(panel).queryByLabelText("Canal de venta")).toBeNull();
    expect(within(panel).queryByTestId("checkout-channel")).toBeNull();
    await userEvent.click(within(panel).getByRole("button", { name: "Tarjeta" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Cobrar" }));

    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()).toEqual({
      paymentMethod: "card",
      lines: [{ productId: "prod-agua", presentationId: "pres-pieza", quantity: 2 }],
    });
  });

  it("con canales, el por omisión viene elegido y viaja en el POST", async () => {
    mocked.listSaleChannels.mockResolvedValue(CANALES);
    const panel = await renderCobro();

    const selector = await within(panel).findByLabelText("Canal de venta");
    expect(selector).toHaveValue("c-mostrador");
    // Con un canal por omisión no se ofrece «Sin canal»: el servidor lo pondría igual.
    expect(within(selector).queryByRole("option", { name: "Sin canal" })).toBeNull();
    await userEvent.click(within(panel).getByRole("button", { name: "Tarjeta" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Cobrar" }));

    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()).toMatchObject({ paymentMethod: "card", channelId: "c-mostrador" });
    expect(enviado()).not.toHaveProperty("channelRef");
  });

  it("elegir un canal con método de pago por omisión lo preselecciona", async () => {
    mocked.listSaleChannels.mockResolvedValue(CANALES);
    const panel = await renderCobro();
    expect(within(panel).getByRole("button", { name: "Efectivo" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await userEvent.selectOptions(await within(panel).findByLabelText("Canal de venta"), "c-uber");

    expect(within(panel).getByRole("button", { name: "Transferencia" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("con una aplicación aparece «Número de pedido» y viaja en el POST", async () => {
    mocked.listSaleChannels.mockResolvedValue(CANALES);
    const panel = await renderCobro();
    expect(within(panel).queryByLabelText("Número de pedido")).toBeNull();

    await userEvent.selectOptions(await within(panel).findByLabelText("Canal de venta"), "c-uber");
    await userEvent.type(within(panel).getByLabelText("Número de pedido"), " 4F2A ");
    await userEvent.click(within(panel).getByRole("button", { name: "Cobrar" }));

    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()).toEqual({
      paymentMethod: "transfer",
      lines: [{ productId: "prod-agua", presentationId: "pres-pieza", quantity: 2 }],
      channelId: "c-uber",
      channelRef: "4F2A",
    });
  });

  it("sin canal por omisión se puede cobrar «Sin canal»: no viaja ningún canal", async () => {
    mocked.listSaleChannels.mockResolvedValue([canal({ isDefault: false })]);
    const panel = await renderCobro();

    const selector = await within(panel).findByLabelText("Canal de venta");
    expect(selector).toHaveValue("");
    await userEvent.click(within(panel).getByRole("button", { name: "Tarjeta" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Cobrar" }));

    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()).not.toHaveProperty("channelId");
  });

  it("al terminar, el canal y el número de pedido se limpian con el carrito", async () => {
    mocked.listSaleChannels.mockResolvedValue(CANALES);
    const onDone = vi.fn();
    const panel = await renderCobro(onDone);
    await userEvent.selectOptions(await within(panel).findByLabelText("Canal de venta"), "c-uber");
    await userEvent.type(within(panel).getByLabelText("Número de pedido"), "4F2A");
    expect(useCartStore.getState()).toMatchObject({ channelId: "c-uber", channelRef: "4F2A" });

    await userEvent.click(within(panel).getByRole("button", { name: "Cobrar" }));

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(useCartStore.getState()).toMatchObject({ channelId: null, channelRef: "", lines: [] });
  });
});

describe("una cotización cargada trae su canal (F10-CHANNEL-09)", () => {
  it("al cargarla, el carrito toma el canal de la cotización", async () => {
    useCartStore.getState().clear();
    mocked.getQuoteForSale.mockResolvedValue({
      id: "q-1",
      folio: "COT-000003",
      status: "open",
      warehouseId: "w1",
      note: null,
      quotedTotal: "25.00",
      channel: { id: "c-mesa", name: "En mesa", kind: "dine_in" },
      lines: [
        {
          lineNo: 1,
          productId: "prod-agua",
          serviceId: null,
          presentationId: "pres-pieza",
          description: "Agua mineral",
          quantity: "2",
          quotedUnitPrice: "12.50",
          unitPrice: "12.50",
          unavailable: false,
          shortfall: null,
          item: AGUA,
        },
      ],
    });
    render(
      <I18nextProvider i18n={createI18n()}>
        <QueryClientProvider client={createQueryClient()}>
          <QuoteLoadPanel folio="COT-000003" onClose={vi.fn()} />
        </QueryClientProvider>
      </I18nextProvider>,
    );

    await userEvent.click(await screen.findByRole("button", { name: "Cargar al carrito" }));

    expect(useCartStore.getState()).toMatchObject({ quoteId: "q-1", channelId: "c-mesa" });
  });
});

/**
 * F10-TIPS-REG: la propina se registra. Viaja en el cobro como
 * `tip: { amount, method }` solo cuando la hay. Con la cuenta en efectivo la
 * propina es en efectivo; con tarjeta o transferencia se pregunta «¿Cómo la
 * da?». «Con cuánto paga la propina» es solo para el cambio y no viaja.
 */
describe("la propina en el cobro (F10-TIPS-REG)", () => {
  const LINEAS_DE_100 = [{ productId: "prod-agua", presentationId: "pres-pieza", quantity: 8 }];

  function conCalculadora(country = "MX") {
    useAuthStore.getState().setAuth(
      "jwt",
      buildAuthUser({
        permissions: ["pos:sell"],
        tenant: buildTenantBlock({ id: "t1", country, showsTipCalculator: true }),
      }),
    );
    useCartStore.getState().clear();
    useCartStore.getState().add(AGUA, { quantity: "8" }); // 8 × 12.50 = 100.00
    mocked.listSaleChannels.mockResolvedValue([]);
  }

  const boton = (panel: HTMLElement, name: string) => within(panel).getByRole("button", { name });

  it("sin el ajuste no aparece nada de propina", async () => {
    mocked.listSaleChannels.mockResolvedValue([]);
    const panel = await renderCobro();

    expect(within(panel).queryByTestId("tip-calculator")).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Sin propina" })).toBeNull();
    await userEvent.click(boton(panel, "Tarjeta"));
    expect(within(panel).queryByRole("button", { name: "Sin propina" })).toBeNull();
  });

  it("en efectivo empieza en «Sin propina» con 10, 15 y 20 %, y sin propina no dice nada más", async () => {
    conCalculadora();
    const panel = await renderCobro();

    for (const nombre of ["Sin propina", "10 %", "15 %", "20 %", "Otra"]) {
      expect(boton(panel, nombre)).toBeInTheDocument();
    }
    expect(boton(panel, "Sin propina")).toHaveAttribute("aria-pressed", "true");
    expect(within(panel).queryByTestId("tip-amount")).toBeNull();
    expect(within(panel).queryByTestId("tip-note")).toBeNull();
  });

  it("sin propina el cobro que viaja es idéntico al de siempre, sin «tip»", async () => {
    conCalculadora();
    const panel = await renderCobro();

    await userEvent.type(within(panel).getByLabelText("Con cuánto paga"), "200");
    await userEvent.click(boton(panel, "Cobrar"));

    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()).toEqual({ paymentMethod: "cash", cashReceived: 200, lines: LINEAS_DE_100 });
  });

  it("15 % de $100 recibiendo $200: «Cambio con propina $85.00», el aviso del cajón, y el cobro lleva la propina en efectivo", async () => {
    conCalculadora();
    const panel = await renderCobro();

    await userEvent.type(within(panel).getByLabelText("Con cuánto paga"), "200");
    await userEvent.click(boton(panel, "15 %"));

    expect(within(panel).getByTestId("tip-amount")).toHaveTextContent("Propina 15 %$15.00");
    expect(within(panel).getByTestId("tip-change")).toHaveTextContent("Cambio con propina$85.00");
    expect(within(panel).getByTestId("tip-note")).toHaveTextContent(
      "Aparta la propina del cajón: el corte cuenta $100.00 de esta venta.",
    );
    // El cambio de la cuenta no cambia: es lo que el negocio le debe al cliente.
    expect(within(panel).getByTestId("checkout-change")).toHaveTextContent("$100.00");

    await userEvent.click(boton(panel, "Cobrar"));
    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()).toEqual({
      paymentMethod: "cash",
      cashReceived: 200,
      tip: { amount: 15, method: "cash" },
      lines: LINEAS_DE_100,
    });
  });

  it("si lo recibido cubre la cuenta pero no la propina, dice «Faltan $5.00 para la propina» y «Cobrar» se deshabilita", async () => {
    conCalculadora();
    const panel = await renderCobro();

    await userEvent.type(within(panel).getByLabelText("Con cuánto paga"), "110");
    await userEvent.click(boton(panel, "15 %"));

    expect(within(panel).getByTestId("tip-short")).toHaveTextContent(
      "Faltan $5.00 para la propina",
    );
    expect(within(panel).queryByTestId("tip-change")).toBeNull();
    expect(boton(panel, "Cobrar")).toBeDisabled();

    // Al completar lo que falta, «Cobrar» vuelve.
    await userEvent.clear(within(panel).getByLabelText("Con cuánto paga"));
    await userEvent.type(within(panel).getByLabelText("Con cuánto paga"), "115");
    expect(boton(panel, "Cobrar")).toBeEnabled();
  });

  it("«Otra» pide el importe y dice qué porcentaje es; viaja el importe tecleado", async () => {
    conCalculadora();
    const panel = await renderCobro();

    await userEvent.type(within(panel).getByLabelText("Con cuánto paga"), "150");
    await userEvent.click(boton(panel, "Otra"));
    expect(boton(panel, "Otra")).toHaveAttribute("aria-pressed", "true");
    await userEvent.type(within(panel).getByLabelText("Importe de la propina"), "12.50");

    expect(within(panel).getByTestId("tip-amount")).toHaveTextContent("Propina 12.5 %$12.50");
    expect(within(panel).getByTestId("tip-change")).toHaveTextContent("$37.50");

    await userEvent.click(boton(panel, "Cobrar"));
    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()).toMatchObject({ tip: { amount: 12.5, method: "cash" } });
  });

  // El verificador lo encontró: un importe mal tecleado en «Otra» dejaba
  // cobrar SIN propina y la tecleada se perdía. Como un descuento mal escrito,
  // bloquea «Cobrar» hasta que se corrija o se elija otra opción.
  it("«Otra» con un importe mal escrito deshabilita «Cobrar» hasta corregirlo", async () => {
    conCalculadora();
    const panel = await renderCobro();

    await userEvent.type(within(panel).getByLabelText("Con cuánto paga"), "150");
    await userEvent.click(boton(panel, "Otra"));
    await userEvent.type(within(panel).getByLabelText("Importe de la propina"), "12.345");
    expect(boton(panel, "Cobrar")).toBeDisabled();

    await userEvent.click(boton(panel, "Sin propina"));
    expect(boton(panel, "Cobrar")).toBeEnabled();
  });

  it("en Canadá los porcentajes son 15, 18 y 20 %", async () => {
    conCalculadora("CA");
    const panel = await renderCobro();

    expect(boton(panel, "15 %")).toBeInTheDocument();
    expect(boton(panel, "18 %")).toBeInTheDocument();
    expect(boton(panel, "20 %")).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "10 %" })).toBeNull();
  });

  it("con tarjeta los botones salen directo, y sin propina no hay casilla", async () => {
    conCalculadora();
    const panel = await renderCobro();

    await userEvent.click(boton(panel, "Tarjeta"));

    expect(within(panel).queryByRole("checkbox")).toBeNull();
    expect(boton(panel, "Sin propina")).toHaveAttribute("aria-pressed", "true");
    expect(boton(panel, "15 %")).toBeInTheDocument();
    expect(
      within(panel).queryByRole("checkbox", { name: "La propina la da en efectivo" }),
    ).toBeNull();
  });

  // F10-TIPS-REG S10 (Carlos): «me gustaba más el checkbox de propina en efectivo». Sin
  // marcar, la propina va con el mismo método que la cuenta; sin botones de «¿Cómo la da?».
  it("con tarjeta y 15 %: la casilla «La propina la da en efectivo» empieza sin marcar, dice «Total en la terminal $115.00» y el cobro lleva la propina con tarjeta", async () => {
    conCalculadora();
    const panel = await renderCobro();

    await userEvent.click(boton(panel, "Tarjeta"));
    await userEvent.click(boton(panel, "15 %"));

    expect(
      within(panel).getByRole("checkbox", { name: "La propina la da en efectivo" }),
    ).not.toBeChecked();
    expect(within(panel).queryByText("¿Cómo la da?")).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Con tarjeta" })).toBeNull();
    expect(within(panel).queryByRole("button", { name: "En efectivo" })).toBeNull();
    expect(within(panel).getByTestId("tip-terminal-total")).toHaveTextContent(
      "Total en la terminal$115.00",
    );
    expect(within(panel).queryByLabelText("Con cuánto paga la propina")).toBeNull();
    expect(within(panel).queryByTestId("tip-note")).toBeNull();

    await userEvent.click(boton(panel, "Cobrar"));
    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()).toEqual({
      paymentMethod: "card",
      tip: { amount: 15, method: "card" },
      lines: LINEAS_DE_100,
    });
  });

  it("con transferencia y 20 %: «Total de la transferencia $120.00» y el cobro lleva la propina por transferencia", async () => {
    conCalculadora();
    const panel = await renderCobro();

    await userEvent.click(boton(panel, "Transferencia"));
    await userEvent.click(boton(panel, "20 %"));

    expect(
      within(panel).getByRole("checkbox", { name: "La propina la da en efectivo" }),
    ).not.toBeChecked();
    expect(within(panel).getByTestId("tip-terminal-total")).toHaveTextContent(
      "Total de la transferencia$120.00",
    );

    await userEvent.click(boton(panel, "Cobrar"));
    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()).toEqual({
      paymentMethod: "transfer",
      tip: { amount: 20, method: "transfer" },
      lines: LINEAS_DE_100,
    });
  });

  it("con tarjeta y la propina en efectivo: pagando con $20 da «Cambio de la propina $5.00»; «Con cuánto paga la propina» no viaja", async () => {
    conCalculadora();
    const panel = await renderCobro();

    await userEvent.click(boton(panel, "Tarjeta"));
    await userEvent.click(boton(panel, "15 %"));
    await userEvent.click(
      within(panel).getByRole("checkbox", { name: "La propina la da en efectivo" }),
    );
    expect(
      within(panel).getByRole("checkbox", { name: "La propina la da en efectivo" }),
    ).toBeChecked();
    expect(within(panel).queryByTestId("tip-terminal-total")).toBeNull();
    expect(within(panel).getByTestId("tip-amount")).toHaveTextContent("Propina 15 %$15.00");
    await userEvent.type(within(panel).getByLabelText("Con cuánto paga la propina"), "20");

    expect(within(panel).getByTestId("tip-change")).toHaveTextContent("Cambio de la propina$5.00");
    expect(within(panel).getByTestId("tip-note")).toHaveTextContent(
      "La propina no entra al cajón: entrégala aparte.",
    );

    await userEvent.click(boton(panel, "Cobrar"));
    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()).toEqual({
      paymentMethod: "card",
      tip: { amount: 15, method: "cash" },
      lines: LINEAS_DE_100,
    });
  });

  it("con la propina en efectivo y lo que paga sin alcanzar, dice cuánto falta, y «Cobrar» sigue habilitado (la cuenta ya va por la terminal)", async () => {
    conCalculadora();
    const panel = await renderCobro();

    await userEvent.click(boton(panel, "Transferencia"));
    await userEvent.click(boton(panel, "20 %"));
    await userEvent.click(
      within(panel).getByRole("checkbox", { name: "La propina la da en efectivo" }),
    );
    await userEvent.type(within(panel).getByLabelText("Con cuánto paga la propina"), "15");

    expect(within(panel).getByTestId("tip-short")).toHaveTextContent(
      "Faltan $5.00 para la propina",
    );
    expect(within(panel).queryByTestId("tip-change")).toBeNull();
    expect(boton(panel, "Cobrar")).toBeEnabled();
  });

  it("al cambiar de efectivo a tarjeta la propina se queda y pasa a la tarjeta", async () => {
    conCalculadora();
    const panel = await renderCobro();

    await userEvent.click(boton(panel, "15 %"));
    await userEvent.click(boton(panel, "Tarjeta"));

    expect(boton(panel, "15 %")).toHaveAttribute("aria-pressed", "true");
    expect(within(panel).getByTestId("tip-terminal-total")).toHaveTextContent(
      "Total en la terminal$115.00",
    );

    await userEvent.click(boton(panel, "Cobrar"));
    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()).toEqual({
      paymentMethod: "card",
      tip: { amount: 15, method: "card" },
      lines: LINEAS_DE_100,
    });
  });

  it("al cambiar de tarjeta a efectivo la propina se queda y pasa a efectivo", async () => {
    conCalculadora();
    const panel = await renderCobro();

    await userEvent.click(boton(panel, "Tarjeta"));
    await userEvent.click(boton(panel, "15 %"));
    await userEvent.click(boton(panel, "Efectivo"));
    await userEvent.type(within(panel).getByLabelText("Con cuánto paga"), "200");

    expect(boton(panel, "15 %")).toHaveAttribute("aria-pressed", "true");
    expect(within(panel).getByTestId("tip-change")).toHaveTextContent("Cambio con propina$85.00");

    await userEvent.click(boton(panel, "Cobrar"));
    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()).toEqual({
      paymentMethod: "cash",
      cashReceived: 200,
      tip: { amount: 15, method: "cash" },
      lines: LINEAS_DE_100,
    });
  });

  it("una venta nueva vuelve a «Sin propina»", async () => {
    conCalculadora();
    const primera = await renderCobro();
    await userEvent.click(boton(primera, "15 %"));
    cleanup();

    const segunda = await renderCobro();
    expect(boton(segunda, "Sin propina")).toHaveAttribute("aria-pressed", "true");
  });
});

/**
 * F10-SPLITPAY — pagar con varios métodos. Los tres botones de «Cómo paga» no
 * cambian (salen así en los videos): debajo, el enlace «Pagar con varios
 * métodos» abre un importe por método. Tarjeta y transferencia van por su
 * importe exacto; el efectivo cubre el resto y es el único que da cambio.
 */
describe("pagar con varios métodos (F10-SPLITPAY)", () => {
  const LINEAS_DE_100 = [{ productId: "prod-agua", presentationId: "pres-pieza", quantity: 8 }];

  function cuentaDe100(propinas = false) {
    useAuthStore.getState().setAuth(
      "jwt",
      buildAuthUser({
        permissions: ["pos:sell"],
        tenant: buildTenantBlock({ id: "t1", showsTipCalculator: propinas }),
      }),
    );
    useCartStore.getState().clear();
    useCartStore.getState().add(AGUA, { quantity: "8" }); // 8 × 12.50 = 100.00
    mocked.listSaleChannels.mockResolvedValue([]);
  }

  const boton = (panel: HTMLElement, name: string) => within(panel).getByRole("button", { name });
  const importe = (panel: HTMLElement, metodo: string) =>
    within(within(panel).getByTestId("checkout-split")).getByLabelText(metodo);

  async function abrirVarios(panel: HTMLElement) {
    await userEvent.click(boton(panel, "Pagar con varios métodos"));
    return within(panel).getByTestId("checkout-split");
  }

  it("los tres botones siguen ahí y el enlace «Pagar con varios métodos» va debajo", async () => {
    cuentaDe100();
    const panel = await renderCobro();

    for (const nombre of ["Efectivo", "Tarjeta", "Transferencia"]) {
      expect(boton(panel, nombre)).toBeInTheDocument();
    }
    expect(boton(panel, "Efectivo")).toHaveAttribute("aria-pressed", "true");
    expect(boton(panel, "Pagar con varios métodos")).toBeInTheDocument();
    expect(within(panel).queryByTestId("checkout-split")).toBeNull();
  });

  it("$40 con tarjeta y $100 en efectivo: «Cambio $40.00» y el cobro manda los dos pagos", async () => {
    cuentaDe100();
    const panel = await renderCobro();
    await abrirVarios(panel);

    // Ninguno de los tres botones queda marcado: la venta va con varios.
    for (const nombre of ["Efectivo", "Tarjeta", "Transferencia"]) {
      expect(boton(panel, nombre)).toHaveAttribute("aria-pressed", "false");
    }
    await userEvent.type(importe(panel, "Tarjeta"), "40");
    await userEvent.type(importe(panel, "Efectivo"), "100");

    expect(within(panel).getByTestId("checkout-change")).toHaveTextContent("$40.00");
    expect(within(panel).queryByTestId("checkout-missing")).toBeNull();

    await userEvent.click(boton(panel, "Cobrar"));
    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()).toEqual({
      payments: [
        { method: "cash", amount: 60, received: 100 },
        { method: "card", amount: 40 },
      ],
      lines: LINEAS_DE_100,
    });
  });

  it("si el efectivo no alcanza para el resto dice «Faltan» y «Cobrar» se deshabilita", async () => {
    cuentaDe100();
    const panel = await renderCobro();
    await abrirVarios(panel);

    await userEvent.type(importe(panel, "Tarjeta"), "40");
    expect(within(panel).getByTestId("checkout-missing")).toHaveTextContent("Faltan $60.00");
    expect(boton(panel, "Cobrar")).toBeDisabled();

    await userEvent.type(importe(panel, "Efectivo"), "50");
    expect(within(panel).getByTestId("checkout-missing")).toHaveTextContent("Faltan $10.00");
    expect(boton(panel, "Cobrar")).toBeDisabled();
  });

  it("tarjeta y transferencia que pasan del total dicen «Pasa del total por $20.00» y «Cobrar» se deshabilita", async () => {
    cuentaDe100();
    const panel = await renderCobro();
    await abrirVarios(panel);

    await userEvent.type(importe(panel, "Tarjeta"), "70");
    await userEvent.type(importe(panel, "Transferencia"), "50");

    expect(within(panel).getByTestId("checkout-split-over")).toHaveTextContent(
      "Pasa del total por $20.00",
    );
    expect(boton(panel, "Cobrar")).toBeDisabled();
  });

  it("tarjeta y transferencia que cubren el total se cobran sin efectivo", async () => {
    cuentaDe100();
    const panel = await renderCobro();
    await abrirVarios(panel);

    await userEvent.type(importe(panel, "Tarjeta"), "70");
    await userEvent.type(importe(panel, "Transferencia"), "30");
    expect(within(panel).queryByTestId("checkout-missing")).toBeNull();

    await userEvent.click(boton(panel, "Cobrar"));
    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()).toEqual({
      payments: [
        { method: "card", amount: 70 },
        { method: "transfer", amount: 30 },
      ],
      lines: LINEAS_DE_100,
    });
  });

  it("tocar uno de los tres botones regresa al cobro de un solo método", async () => {
    cuentaDe100();
    const panel = await renderCobro();
    await abrirVarios(panel);
    await userEvent.type(importe(panel, "Tarjeta"), "40");

    await userEvent.click(boton(panel, "Tarjeta"));

    expect(within(panel).queryByTestId("checkout-split")).toBeNull();
    expect(boton(panel, "Tarjeta")).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(boton(panel, "Cobrar"));
    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()).toEqual({ paymentMethod: "card", lines: LINEAS_DE_100 });
  });

  it("con propina del 10 %: «Total en la terminal» es la parte con tarjeta más la propina, y la propina viaja con tarjeta", async () => {
    cuentaDe100(true);
    const panel = await renderCobro();
    await abrirVarios(panel);
    await userEvent.type(importe(panel, "Tarjeta"), "40");
    await userEvent.type(importe(panel, "Efectivo"), "60");

    await userEvent.click(boton(panel, "10 %"));

    expect(within(panel).getByTestId("tip-terminal-total")).toHaveTextContent(
      "Total en la terminal$50.00",
    );
    await userEvent.click(boton(panel, "Cobrar"));
    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()).toEqual({
      payments: [
        { method: "cash", amount: 60, received: 60 },
        { method: "card", amount: 40 },
      ],
      tip: { amount: 10, method: "card" },
      lines: LINEAS_DE_100,
    });
  });

  it("elegir la propina antes de escribir los importes no la borra: pasa a la tarjeta", async () => {
    cuentaDe100(true);
    const panel = await renderCobro();
    await abrirVarios(panel);
    await userEvent.click(boton(panel, "10 %"));

    await userEvent.type(importe(panel, "Tarjeta"), "40");
    await userEvent.type(importe(panel, "Efectivo"), "60");

    expect(boton(panel, "10 %")).toHaveAttribute("aria-pressed", "true");
    expect(within(panel).getByTestId("tip-terminal-total")).toHaveTextContent(
      "Total en la terminal$50.00",
    );
    await userEvent.click(boton(panel, "Cobrar"));
    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()?.tip).toEqual({ amount: 10, method: "card" });
  });

  it("abrir y cerrar «Pagar con varios métodos» no borra la propina", async () => {
    cuentaDe100(true);
    const panel = await renderCobro();
    await userEvent.click(boton(panel, "Tarjeta"));
    await userEvent.click(boton(panel, "10 %"));

    await abrirVarios(panel);
    expect(boton(panel, "10 %")).toHaveAttribute("aria-pressed", "true");
    await userEvent.type(importe(panel, "Tarjeta"), "40");
    await userEvent.type(importe(panel, "Efectivo"), "60");
    expect(within(panel).getByTestId("tip-terminal-total")).toHaveTextContent(
      "Total en la terminal$50.00",
    );

    await userEvent.click(boton(panel, "Tarjeta"));
    expect(boton(panel, "10 %")).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(boton(panel, "Cobrar"));
    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()).toEqual({
      paymentMethod: "card",
      tip: { amount: 10, method: "card" },
      lines: LINEAS_DE_100,
    });
  });

  it("con la propina en efectivo, lo recibido cubre la parte en efectivo y la propina", async () => {
    cuentaDe100(true);
    const panel = await renderCobro();
    await abrirVarios(panel);
    await userEvent.type(importe(panel, "Tarjeta"), "40");
    await userEvent.type(importe(panel, "Efectivo"), "65");
    await userEvent.click(boton(panel, "10 %"));
    await userEvent.click(within(panel).getByLabelText("La propina la da en efectivo"));

    expect(within(panel).getByTestId("tip-short")).toHaveTextContent(
      "Faltan $5.00 para la propina",
    );
    expect(within(panel).getByTestId("tip-note")).toHaveTextContent(
      "Aparta la propina del cajón: el corte cuenta $60.00 de esta venta.",
    );
    expect(boton(panel, "Cobrar")).toBeDisabled();

    await userEvent.clear(importe(panel, "Efectivo"));
    await userEvent.type(importe(panel, "Efectivo"), "80");
    expect(within(panel).getByTestId("tip-change")).toHaveTextContent("Cambio con propina$10.00");
    await userEvent.click(boton(panel, "Cobrar"));
    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));
    expect(enviado()).toEqual({
      payments: [
        { method: "cash", amount: 60, received: 80 },
        { method: "card", amount: 40 },
      ],
      tip: { amount: 10, method: "cash" },
      lines: LINEAS_DE_100,
    });
  });
});

/**
 * Visto al grabar el tutorial (2026-12-16): con un código equivocado, el aviso
 * rojo del cobro seguía ahí mientras el cajero escribía el bueno. El aviso es
 * del intento que falló: corregir el código lo quita, como cambiar de método.
 */
describe("el aviso del código equivocado en el cobro", () => {
  it("se quita en cuanto se corrige el código", async () => {
    useAuthStore.getState().setAuth(
      "jwt",
      buildAuthUser({
        permissions: ["pos:sell"],
        tenant: buildTenantBlock({ id: "t1", discountCodeSetAt: "2026-09-09T15:00:00.000Z" }),
      }),
    );
    mocked.createSale.mockRejectedValue({
      statusCode: 403,
      error: "Forbidden",
      message: "El código de autorización no es correcto.",
    });
    const user = userEvent.setup();
    const panel = await renderCobro();

    await user.click(within(panel).getByRole("button", { name: "Aplicar descuento" }));
    await user.type(within(panel).getByLabelText("Descuento"), "5");
    const codigo = within(panel).getByLabelText("Código de autorización");
    await user.type(codigo, "1111");
    await user.click(within(panel).getByRole("button", { name: "Tarjeta" }));
    await user.click(within(panel).getByRole("button", { name: "Cobrar" }));
    expect(
      await within(panel).findByText("El código de autorización no es correcto."),
    ).toBeInTheDocument();

    await user.clear(codigo);
    await user.type(codigo, "1");

    expect(within(panel).queryByText("El código de autorización no es correcto.")).toBeNull();
  });
});

/**
 * F10-SEC2-14 — cobrar con mala señal. Si se pierde la respuesta, la caja lo
 * explica en español y la llave del cobro vive con el carrito: cerrar el panel,
 * volver a abrirlo y cobrar manda la MISMA llave, y el servidor devuelve la
 * venta que ya quedó en vez de cobrarla dos veces.
 */
describe("cobrar con mala señal (F10-SEC2-14)", () => {
  const sinSenal = { statusCode: 0, message: "Network Error", error: "Network Error" };
  const llaveEnviada = (n: number) => mocked.createSale.mock.calls[n]?.[1];
  const cobrarConTarjeta = async (panel: HTMLElement) => {
    await userEvent.click(within(panel).getByRole("button", { name: "Tarjeta" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Cobrar" }));
  };

  it("si se pierde la respuesta, explica que la venta pudo quedar y cómo reintentar", async () => {
    mocked.listSaleChannels.mockResolvedValue([]);
    mocked.createSale.mockRejectedValueOnce(sinSenal);
    const panel = await renderCobro();

    await cobrarConTarjeta(panel);

    expect(
      await within(panel).findByText(
        "Se perdió la conexión al cobrar y no sabemos si la venta quedó registrada. Revísala en el historial de ventas antes de cambiar el carrito. Si vuelves a tocar «Cobrar» con este mismo carrito, no se cobrará dos veces.",
      ),
    ).toBeInTheDocument();
    expect(within(panel).queryByText("Network Error")).toBeNull();
  });

  it("cerrar y volver a abrir el cobro reintenta con la MISMA llave", async () => {
    mocked.listSaleChannels.mockResolvedValue([]);
    mocked.createSale.mockRejectedValueOnce(sinSenal);
    const panel = await renderCobro();
    await cobrarConTarjeta(panel);
    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));

    cleanup();
    const otraVez = await renderCobro();
    await cobrarConTarjeta(otraVez);

    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(2));
    expect(llaveEnviada(0)).toEqual(expect.any(String));
    expect(llaveEnviada(1)).toBe(llaveEnviada(0));
  });

  it("si el carrito cambia, la llave es otra: ya es otra venta", async () => {
    mocked.listSaleChannels.mockResolvedValue([]);
    mocked.createSale.mockRejectedValueOnce(sinSenal);
    const panel = await renderCobro();
    await cobrarConTarjeta(panel);
    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));

    cleanup();
    useCartStore.getState().add(AGUA); // 3 × 12.50
    const otraVez = await renderCobro();
    await cobrarConTarjeta(otraVez);

    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(2));
    expect(llaveEnviada(1)).not.toBe(llaveEnviada(0));
  });

  it("si la venta que quedó con esa llave ya se anuló, no la da por cobrada y la siguiente lleva otra llave", async () => {
    // Se pierde la respuesta, el cajero revisa el historial, anula esa venta
    // y vuelve a cobrar el mismo carrito: el servidor devuelve la anulada.
    mocked.listSaleChannels.mockResolvedValue([]);
    mocked.createSale.mockRejectedValueOnce(sinSenal);
    mocked.createSale.mockResolvedValueOnce({ ...venta(), status: "canceled" });
    const onDone = vi.fn();
    const panel = await renderCobro(onDone);
    await cobrarConTarjeta(panel);
    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));

    await userEvent.click(within(panel).getByRole("button", { name: "Cobrar" }));

    expect(
      await within(panel).findByText(
        "La venta que quedó con este carrito ya está anulada. Toca «Cobrar» otra vez para registrar una nueva.",
      ),
    ).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    expect(useCartStore.getState().lines).not.toHaveLength(0);

    await userEvent.click(within(panel).getByRole("button", { name: "Cobrar" }));

    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(3));
    expect(llaveEnviada(1)).toBe(llaveEnviada(0));
    expect(llaveEnviada(2)).not.toBe(llaveEnviada(0));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it("después de cobrar, la siguiente venta lleva otra llave", async () => {
    mocked.listSaleChannels.mockResolvedValue([]);
    const panel = await renderCobro();
    await cobrarConTarjeta(panel);
    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(1));

    cleanup();
    useCartStore.getState().add(AGUA, { quantity: "2" }); // el mismo carrito, otra venta
    const siguiente = await renderCobro();
    await cobrarConTarjeta(siguiente);

    await waitFor(() => expect(mocked.createSale).toHaveBeenCalledTimes(2));
    expect(llaveEnviada(1)).not.toBe(llaveEnviada(0));
  });
});
