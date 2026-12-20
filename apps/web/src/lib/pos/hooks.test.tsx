import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { createQueryClient } from "../query-client";
import * as posApi from "./api";
import { useSession, useSessionTotals } from "./hooks";

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  getSession: vi.fn(),
  getSessionTotals: vi.fn(),
}));

const mocked = vi.mocked(posApi);

/** La pantalla de venta: lee el turno y, con él abierto, su arqueo. */
function Caja() {
  useSession();
  useSessionTotals(true);
  return null;
}

/** La app se va al fondo (celular bloqueado, otra pestaña) y vuelve. */
function salirYVolver() {
  focusManager.setFocused(false);
  focusManager.setFocused(true);
}

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  vi.clearAllMocks();
});

/**
 * F10-SEC2-26 (S4-18) — el cliente ya no vuelve a pedir todo al regresar a la
 * app, pero el turno y su arqueo sí: con un turno que se cerró en otro equipo,
 * o un esperado que ya cambió, la cajera cobraría o cerraría con cifras viejas.
 */
describe("el turno de caja al volver a la app", () => {
  beforeEach(() => {
    mocked.getSession.mockResolvedValue({ session: null });
    mocked.getSessionTotals.mockResolvedValue({} as posApi.SessionArqueo);
  });

  it("vuelve a pedir el turno y su arqueo enseguida", async () => {
    render(
      <QueryClientProvider client={createQueryClient()}>
        <Caja />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(mocked.getSession).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocked.getSessionTotals).toHaveBeenCalledTimes(1));

    salirYVolver();

    await waitFor(() => expect(mocked.getSession).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mocked.getSessionTotals).toHaveBeenCalledTimes(2));
  });
});
