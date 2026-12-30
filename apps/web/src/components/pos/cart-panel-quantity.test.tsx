import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import type { LookupProductItem } from "@/lib/pos/api";
import { useCartStore } from "@/stores/cart.store";
import { CartPanel } from "./cart-panel";

/**
 * El renglón que no se podía quitar (un cliente, 2026-12-29): el nombre, largo
 * y sin espacios, empujó el «×» fuera de la pantalla; al borrar la cantidad, el
 * producto se quedó en $0.00 sin que nada dijera qué hacer.
 */
const LONG_NAME = "Ampigrim Adulto Ampicilina/metamizol/guaifenesina/clorfenamina/lidocaina 500mg";

const product = (id: string, name: string): LookupProductItem => ({
  type: "product",
  matchedBy: "sku",
  id,
  sku: id.toUpperCase(),
  name,
  baseUnit: "unit",
  isComposite: false,
  available: "50",
  expired: "0",
  presentations: [
    {
      id: `${id}-pieza`,
      name: "Pieza",
      factor: "1",
      price: "14.00",
      barcode: null,
      isDefaultSale: true,
      allowFractionalInput: false,
    },
  ],
  matchedPresentationId: null,
});

const HINT = "Escribe la cantidad o quita el producto.";
const row = (name: string) => screen.getByText(name).closest("li") as HTMLElement;

function renderPanel() {
  render(
    <I18nextProvider i18n={createI18n()}>
      <CartPanel />
    </I18nextProvider>,
  );
  act(() => {
    useCartStore.getState().add(product("ampi", LONG_NAME));
    useCartStore.getState().add(product("agua", "Agua 1L"));
  });
  return userEvent.setup();
}

describe("un renglón sin cantidad", () => {
  beforeEach(() => {
    useCartStore.getState().clear();
  });

  it("al cerrar el teclado se marca en rojo, dice qué hacer y cuál falta", async () => {
    const user = renderPanel();
    await user.click(screen.getByText("Agua 1L"));
    await user.click(screen.getByRole("button", { name: "Borrar el último dígito" }));
    await user.click(screen.getByRole("button", { name: "Ocultar teclado" }));

    expect(row("Agua 1L")).toHaveAttribute("data-missing-quantity", "true");
    expect(within(row("Agua 1L")).getByRole("alert")).toHaveTextContent(HINT);
    expect(row(LONG_NAME)).not.toHaveAttribute("data-missing-quantity");
    expect(screen.getByTestId("cart-missing-quantity")).toHaveTextContent(
      "Falta la cantidad de «Agua 1L».",
    );
  });

  it("mientras se escribe no se pone en rojo: para cambiar 1 por 3 primero se borra el 1", async () => {
    const user = renderPanel();
    await user.click(screen.getByText("Agua 1L"));
    await user.click(screen.getByRole("button", { name: "Borrar el último dígito" }));

    expect(row("Agua 1L")).not.toHaveAttribute("data-missing-quantity");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // Lo que falta se dice al final del panel, junto a «Cobrar»: debajo del
    // teclado, para que las teclas no se muevan.
    const missing = screen.getByTestId("cart-missing-quantity");
    expect(missing).toHaveTextContent("Falta la cantidad de «Agua 1L».");
    expect(screen.getByTestId("cart-panel").lastElementChild).toBe(missing);

    await user.click(screen.getByRole("button", { name: "3" }));
    expect(screen.queryByTestId("cart-missing-quantity")).not.toBeInTheDocument();
    expect(within(row("Agua 1L")).getByText("3 piezas")).toBeInTheDocument();
  });

  it("un cero tampoco es una cantidad, y quitar el producto lo resuelve", async () => {
    const user = renderPanel();
    act(() => {
      const [first] = useCartStore.getState().lines;
      useCartStore.getState().setQuantity(first?.key ?? "", "0");
    });
    expect(within(row(LONG_NAME)).getByRole("alert")).toHaveTextContent(HINT);

    await user.click(within(row(LONG_NAME)).getByRole("button", { name: "Quitar" }));

    expect(screen.queryByText(LONG_NAME)).not.toBeInTheDocument();
    expect(screen.queryByTestId("cart-missing-quantity")).not.toBeInTheDocument();
  });

  it("con todas las cantidades puestas no dice nada", () => {
    renderPanel();
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
    expect(screen.queryByTestId("cart-missing-quantity")).not.toBeInTheDocument();
  });
});

/**
 * jsdom no calcula anchos: aquí solo se cuida que nadie quite las clases. La
 * medida, con este mismo nombre, se hizo en el navegador de 360 a 1920 px.
 */
describe("un nombre largo sin espacios", () => {
  beforeEach(() => {
    useCartStore.getState().clear();
  });

  it("se parte, y el importe no tiene un ancho fijo que lo corte", () => {
    renderPanel();
    const line = row(LONG_NAME);
    const name = screen.getByText(LONG_NAME).closest("button");

    expect(name).toHaveClass("break-words");
    expect(name?.className).toMatch(/\bmin-w-/);
    const amount = line.querySelector('[data-testid^="cart-total-"]');
    expect(amount).toHaveClass("basis-24");
    expect(amount).not.toHaveClass("w-24");
  });
});
