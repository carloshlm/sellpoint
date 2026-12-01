import { fireEvent, render, screen, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import type { CashboxSession, SessionArqueo } from "@/lib/pos/api";
import { CloseSession } from "./close-session";

/**
 * El cierre detalla los gastos que salieron del cajón (Carlos, 2026-11-01).
 *
 * El Encargado puede cargarle un gasto al turno de otro cajero. Con un total
 * suelto —«Gastos en efectivo (2 gastos) −$450»— ese cajero no sabe cuáles
 * son ni quién los puso: ahora cada uno aparece con su folio, su concepto,
 * quién lo registró y su monto.
 */
let arqueo: SessionArqueo;

vi.mock("@/lib/pos/hooks", () => ({
  useSessionTotals: () => ({ data: arqueo }),
  useCloseSession: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/lib/admin/scope", () => ({ useScopedCurrency: () => "MXN" }));

const TURNO: CashboxSession = {
  id: "s1",
  folio: "TUR-000001",
  warehouseId: "w1",
  status: "open",
  openedAt: "2026-11-01T15:00:00.000Z",
  closedAt: null,
  openingCash: "0",
  declaredCash: null,
  calculatedCash: null,
  cashDifference: null,
  closingNote: null,
  warehouse: { id: "w1", name: "Almacén Central" },
};

function renderCierre() {
  render(
    <I18nextProvider i18n={createI18n()}>
      <CloseSession session={TURNO} />
    </I18nextProvider>,
  );
}

describe("el cierre detalla los gastos del cajón", () => {
  it("cada gasto con su folio, su concepto, quién lo registró y su monto", () => {
    arqueo = {
      totals: [{ method: "cash", total: "500", count: 3 }],
      cashExpenses: {
        total: "450",
        count: 2,
        items: [
          {
            id: "e1",
            folio: "GAS-000012",
            description: "Garrafón de agua",
            total: "50",
            createdBy: { id: "u1", name: "Ana Pérez" },
          },
          {
            id: "e2",
            folio: "GAS-000013",
            description: "Mensajería",
            total: "400",
            createdBy: { id: "u2", name: "Luis Ramírez" },
          },
        ],
      },
      openingCash: "0",
      expectedCash: "50",
      tips: [],
    };
    renderCierre();

    const lista = screen.getByRole("list", { name: "Gastos en efectivo" });
    const renglones = within(lista).getAllByRole("listitem");
    expect(renglones).toHaveLength(2);
    expect(renglones[0]).toHaveTextContent("GAS-000012");
    expect(renglones[0]).toHaveTextContent("Garrafón de agua");
    expect(renglones[0]).toHaveTextContent("Registró Ana Pérez");
    expect(renglones[0]).toHaveTextContent("−$50.00");
    expect(renglones[1]).toHaveTextContent("Registró Luis Ramírez");
    expect(renglones[1]).toHaveTextContent("−$400.00");
    expect(screen.getByTestId("total-cash-expenses")).toHaveTextContent("−$450.00");
  });

  /**
   * F10-CASHREASON-07 — cada gasto dice su categoría cuando el API la manda.
   * Un pago desde la caja sin nota se describe con el nombre de su categoría:
   * «GAS-000080 · Hielo», sin repetirlo.
   */
  it("cada gasto dice su categoría, sin repetirla cuando es su descripción", () => {
    arqueo = {
      totals: [],
      cashExpenses: {
        total: "130",
        count: 2,
        items: [
          {
            id: "e1",
            folio: "GAS-000080",
            description: "Hielo",
            total: "80",
            createdBy: { id: "u2", name: "Luis Ramírez" },
            category: { id: "k1", name: "Hielo" },
          },
          {
            id: "e2",
            folio: "GAS-000081",
            description: "Garrafón para la cocina",
            total: "50",
            createdBy: { id: "u2", name: "Luis Ramírez" },
            category: { id: "k2", name: "Garrafón" },
          },
        ],
      },
      openingCash: "0",
      expectedCash: "0",
      tips: [],
    };
    renderCierre();

    const [hielo, garrafon] = within(
      screen.getByRole("list", { name: "Gastos en efectivo" }),
    ).getAllByRole("listitem") as HTMLElement[];
    expect(within(hielo as HTMLElement).getByTestId("cash-expense-category")).toHaveTextContent(
      "Hielo",
    );
    expect(hielo).toHaveTextContent(/^GAS-000080 · HieloRegistró Luis Ramírez−\$80\.00$/);
    expect(garrafon).toHaveTextContent("GAS-000081 · Garrafón · Garrafón para la cocina");
  });

  it("sin gastos no hay renglón ni lista", () => {
    arqueo = {
      totals: [],
      cashExpenses: { total: "0", count: 0, items: [] },
      openingCash: "0",
      expectedCash: "0",
      tips: [],
    };
    renderCierre();

    expect(screen.queryByTestId("total-cash-expenses")).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Gastos en efectivo" })).not.toBeInTheDocument();
  });
});

/**
 * F10-CASHMOV-05 — el cajero cuenta el cajón contra un esperado que tiene que
 * poder explicar: el efectivo que metió o sacó sin una venta tiene su renglón,
 * entre las ventas y los gastos. Sin movimientos, o con un API anterior que
 * todavía no manda `cashIn` ni `cashOut`, la pantalla queda como hoy.
 */
describe("el cierre dice las entradas y los retiros de efectivo", () => {
  const BASE: SessionArqueo = {
    totals: [{ method: "cash", total: "430.50", count: 3 }],
    cashExpenses: { total: "90", count: 1, items: [] },
    openingCash: "500",
    expectedCash: "840.50",
    tips: [],
  };

  it("con movimientos, los dos renglones van entre las ventas y los gastos", () => {
    arqueo = { ...BASE, expectedCash: "540.50", cashIn: "200", cashOut: "500" };
    renderCierre();

    const ventas = screen.getByTestId("total-cash");
    const entradas = screen.getByTestId("total-cash-in");
    const retiros = screen.getByTestId("total-cash-out");
    const gastos = screen.getByTestId("total-cash-expenses");
    expect(entradas).toHaveTextContent("+$200.00");
    expect(entradas.parentElement).toHaveTextContent("Entradas de efectivo");
    expect(retiros).toHaveTextContent("−$500.00");
    expect(retiros.parentElement).toHaveTextContent("Retiros de efectivo");
    // El orden de la cuenta: ventas, entradas, retiros, gastos.
    expect(
      ventas.compareDocumentPosition(entradas) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      entradas.compareDocumentPosition(retiros) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(retiros.compareDocumentPosition(gastos) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("expected-cash")).toHaveTextContent("$540.50");
  });

  it("contar lo que dice el esperado con un retiro cuadra en cero", () => {
    arqueo = { ...BASE, expectedCash: "340.50", cashIn: "0", cashOut: "500" };
    renderCierre();

    fireEvent.change(screen.getByLabelText("Efectivo contado en caja"), {
      target: { value: "340.50" },
    });
    expect(screen.getByTestId("cash-difference")).toHaveTextContent("$0.00");
    // Solo el renglón que tiene algo: una entrada en cero no se pinta.
    expect(screen.queryByTestId("total-cash-in")).not.toBeInTheDocument();
  });

  it("en cero no hay renglones: la pantalla queda como hoy", () => {
    arqueo = { ...BASE, cashIn: "0", cashOut: "0.00" };
    renderCierre();

    expect(screen.queryByTestId("total-cash-in")).not.toBeInTheDocument();
    expect(screen.queryByTestId("total-cash-out")).not.toBeInTheDocument();
    expect(screen.queryByText("Entradas de efectivo")).not.toBeInTheDocument();
    expect(screen.queryByText("Retiros de efectivo")).not.toBeInTheDocument();
    expect(screen.getByTestId("expected-cash")).toHaveTextContent("$840.50");
  });

  it("un API anterior, sin los dos campos, deja la pantalla como hoy", () => {
    arqueo = { ...BASE };
    renderCierre();

    expect(screen.queryByTestId("total-cash-in")).not.toBeInTheDocument();
    expect(screen.queryByTestId("total-cash-out")).not.toBeInTheDocument();
    expect(screen.getByTestId("total-cash-expenses")).toHaveTextContent("−$90.00");
    expect(screen.getByTestId("expected-cash")).toHaveTextContent("$840.50");
  });
});

/**
 * Carlos (2026-11-19): «Al cerrar el turno cuando coloco una "coma" en el
 * campo de "Efectivo contado en caja" me manda un error». `Number("1,")` es
 * NaN y `formatMoney(NaN)` lanza: la pantalla entera se caía en «Something
 * went wrong!». Lo contado se valida como cualquier importe, igual que «Con
 * cuánto paga» del cobro.
 */
describe("lo contado se valida como cualquier importe", () => {
  beforeEach(() => {
    arqueo = {
      totals: [{ method: "cash", total: "254", count: 2 }],
      cashExpenses: { total: "0", count: 0, items: [] },
      openingCash: "1000",
      expectedCash: "1254",
      tips: [],
    };
  });

  const escribir = (texto: string) =>
    fireEvent.change(screen.getByLabelText("Efectivo contado en caja"), {
      target: { value: texto },
    });

  it("una coma no tumba la pantalla: dice cómo escribirlo y no deja cerrar", () => {
    renderCierre();

    escribir("1,");

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Escribe el importe solo con números y punto decimal, como 150.00",
    );
    expect(screen.queryByTestId("cash-difference")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cerrar turno" })).toBeDisabled();
  });

  it("un importe con separador de miles tampoco: se escribe sin la coma", () => {
    renderCierre();

    escribir("1,254.00");

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cerrar turno" })).toBeDisabled();
  });

  it("un importe bien escrito sigue mostrando la diferencia y deja cerrar", () => {
    renderCierre();

    escribir("1250");

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByTestId("cash-difference")).toHaveTextContent("-$4.00");
    expect(screen.getByRole("button", { name: "Cerrar turno" })).toBeEnabled();
  });
});

/**
 * F10-TIPS-REG — el cierre dice cuánto se dio de propina en el turno, por
 * cómo se dio, y que no cuenta en el efectivo esperado.
 */
describe("el cierre y las propinas del turno (F10-TIPS-REG)", () => {
  it("con propinas: «Propinas del turno», un renglón por método con su conteo e importe, y la nota", () => {
    arqueo = {
      totals: [{ method: "cash", total: "500", count: 3 }],
      cashExpenses: { total: "0", count: 0, items: [] },
      openingCash: "0",
      expectedCash: "500",
      tips: [
        { method: "cash", amount: "35.70", count: 2 },
        { method: "card", amount: "17.85", count: 1 },
      ],
    };
    renderCierre();

    const bloque = screen.getByTestId("session-tips");
    expect(within(bloque).getByText("Propinas del turno")).toBeInTheDocument();
    expect(within(bloque).getByTestId("tips-cash")).toHaveTextContent("$35.70");
    expect(within(bloque).getByTestId("tips-card")).toHaveTextContent("$17.85");
    expect(bloque).toHaveTextContent("Efectivo (2 propinas)");
    expect(bloque).toHaveTextContent("Tarjeta (1 propina)");
    expect(within(bloque).queryByTestId("tips-transfer")).toBeNull();
    expect(bloque).toHaveTextContent("No cuentan en el efectivo esperado: se reparten aparte.");
    // El esperado no se mueve con las propinas.
    expect(screen.getByTestId("expected-cash")).toHaveTextContent("$500.00");
  });

  it("sin propinas la pantalla no cambia: no hay bloque ni nota", () => {
    arqueo = {
      totals: [{ method: "cash", total: "500", count: 3 }],
      cashExpenses: { total: "0", count: 0, items: [] },
      openingCash: "0",
      expectedCash: "500",
      tips: [],
    };
    renderCierre();

    expect(screen.queryByTestId("session-tips")).toBeNull();
    expect(screen.queryByText("Propinas del turno")).toBeNull();
    expect(screen.queryByText(/se reparten aparte/)).toBeNull();
  });
});
