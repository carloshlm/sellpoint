import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { buildOrderDetail } from "@/test/restaurant-order-fixture";
import { createQueryClient } from "../query-client";
import * as restaurantApi from "./api";
import { useRestaurantOrder } from "./hooks";

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  getRestaurantOrder: vi.fn(),
}));

const mocked = vi.mocked(restaurantApi);

/** La pantalla de la cuenta de una mesa. */
function Cuenta() {
  useRestaurantOrder("o1");
  return null;
}

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  vi.clearAllMocks();
});

/**
 * F10-SEC2-26 (S4-18) — el cliente ya no vuelve a pedir todo al regresar a la
 * app, pero la cuenta de una mesa sí: otro mesero pudo pedir en ella o la caja
 * cobrarla, y con la cuenta vieja se cobraría otro total. El salón lo prueba
 * `tables-floor.test.tsx` (F10-SEC2-17).
 */
describe("la cuenta de una mesa al volver a la app", () => {
  it("la vuelve a pedir enseguida", async () => {
    mocked.getRestaurantOrder.mockResolvedValue(buildOrderDetail());
    render(
      <QueryClientProvider client={createQueryClient()}>
        <Cuenta />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(mocked.getRestaurantOrder).toHaveBeenCalledTimes(1));

    focusManager.setFocused(false);
    focusManager.setFocused(true);

    await waitFor(() => expect(mocked.getRestaurantOrder).toHaveBeenCalledTimes(2));
  });
});
