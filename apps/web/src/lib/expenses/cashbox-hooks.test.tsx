import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { POS_SESSION_KEY } from "@/lib/pos/hooks";
import * as cashboxApi from "./cashbox-api";
import {
  useCreateCashboxEntry,
  useCreateCashboxPayment,
  useCreateCashboxWithdrawal,
} from "./cashbox-hooks";
import { EXPENSES_QUERY_KEY, EXPENSES_SUMMARY_KEY } from "./hooks";

vi.mock("./cashbox-api", () => ({
  listCashboxCategories: vi.fn(),
  createCashboxPayment: vi.fn(),
  createCashboxEntry: vi.fn(),
  createCashboxWithdrawal: vi.fn(),
  cancelCashboxPayment: vi.fn(),
}));
const mocked = vi.mocked(cashboxApi);

/** Monta el hook y devuelve las claves que invalidó. */
function montar<T>(hook: () => T) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidar = vi.spyOn(client, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(hook, { wrapper });
  const claves = () => invalidar.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey));
  return { result, claves };
}

/**
 * F10-CASHREASON-08 — un pago desde la caja es un gasto que sale del cajón:
 * refresca el arqueo y la lista del turno, Gastos y el reporte de cierres. Una
 * entrada o un traslado del catálogo es un movimiento: refresca el cajón,
 * nunca Gastos.
 */
describe("hooks de la caja de Gastos (F10-CASHREASON-08, F10-CASHCAT)", () => {
  it("un pago manda su llave y refresca el cajón, Gastos y el reporte de cierres", async () => {
    mocked.createCashboxPayment.mockResolvedValue({ id: "p1" } as cashboxApi.CashboxPayment);
    const { result, claves } = montar(() => useCreateCashboxPayment());

    result.current.mutate({
      input: { categoryId: "k1", amount: 80 },
      idempotencyKey: "llave-1",
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(mocked.createCashboxPayment).toHaveBeenCalledWith(
      { categoryId: "k1", amount: 80 },
      "llave-1",
    );
    expect(claves()).toEqual(
      expect.arrayContaining([
        JSON.stringify(EXPENSES_QUERY_KEY),
        JSON.stringify(EXPENSES_SUMMARY_KEY),
        JSON.stringify(["reports", "shifts"]),
        JSON.stringify([...POS_SESSION_KEY, "totals"]),
        JSON.stringify([...POS_SESSION_KEY, "movements"]),
      ]),
    );
  });

  it("una entrada del catálogo refresca el cajón y no toca Gastos", async () => {
    mocked.createCashboxEntry.mockResolvedValue({ id: "m1" } as never);
    const { result, claves } = montar(() => useCreateCashboxEntry());

    result.current.mutate({ categoryId: "k3", amount: 200 });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(claves()).toContain(JSON.stringify([...POS_SESSION_KEY, "movements"]));
    expect(claves()).not.toContain(JSON.stringify(EXPENSES_QUERY_KEY));
  });

  /**
   * F10-CASHCAT — un traslado del catálogo (a la caja fuerte, al banco) es un
   * movimiento, no un gasto: cambia el cajón y el reporte de cierres, nunca
   * Gastos ni su resumen.
   */
  it("un traslado del catálogo manda su cuerpo, refresca el cajón y el reporte, y no toca Gastos", async () => {
    mocked.createCashboxWithdrawal.mockResolvedValue({ id: "m2" } as never);
    const { result, claves } = montar(() => useCreateCashboxWithdrawal());

    result.current.mutate({ categoryId: "w1", amount: 500, code: "1234" });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(mocked.createCashboxWithdrawal).toHaveBeenCalledWith({
      categoryId: "w1",
      amount: 500,
      code: "1234",
    });
    expect(claves()).toEqual(
      expect.arrayContaining([
        JSON.stringify(["reports", "shifts"]),
        JSON.stringify([...POS_SESSION_KEY, "totals"]),
        JSON.stringify([...POS_SESSION_KEY, "movements"]),
      ]),
    );
    expect(claves()).not.toContain(JSON.stringify(EXPENSES_QUERY_KEY));
    expect(claves()).not.toContain(JSON.stringify(EXPENSES_SUMMARY_KEY));
  });
});
