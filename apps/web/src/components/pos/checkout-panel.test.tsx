import type { SaleChannel } from "@sellpoint/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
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
