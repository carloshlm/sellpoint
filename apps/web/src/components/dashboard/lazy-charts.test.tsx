import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { reportError } from "@/lib/sentry";
import { lazyChart } from "./lazy-charts";

vi.mock("@/lib/sentry", () => ({ reportError: vi.fn() }));

/** Lo que dice Chrome cuando el archivo ya no existe en el servidor. */
const archivoPerdido = (nombre: string) =>
  new TypeError(
    `Failed to fetch dynamically imported module: https://app.test/assets/${nombre}-abc.js`,
  );

/** Monta esperando a lo que quedó suspendido, como lo pide React al usar `use`. */
async function montar(ui: ReactNode) {
  return await act(async () => render(ui));
}

/**
 * F10-SCREENERR — cada actualización cambia el nombre de los archivos, y una
 * pestaña abierta desde antes pide los que ya no existen. Las pantallas se
 * recargan solas (el enrutador); las gráficas del Panel no lo hacían y
 * tumbaban toda la página, con todo y menú.
 */
describe("lazyChart (las gráficas del Panel)", () => {
  const reload = vi.fn();
  const Silueta = () => <p>silueta</p>;

  beforeEach(() => {
    sessionStorage.clear();
    vi.clearAllMocks();
    vi.stubGlobal("location", { ...window.location, reload });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("pinta su silueta mientras baja y luego la gráfica, con sus datos", async () => {
    const Pagos = ({ period }: { period: string }) => <p>pagos de {period}</p>;
    let llega = (_modulo: { Pagos: typeof Pagos }) => {};
    const Grafica = lazyChart<{ period: string }>(
      () => new Promise<{ Pagos: typeof Pagos }>((resolve) => (llega = resolve)),
      "Pagos",
      Silueta,
    );
    await montar(<Grafica period="month" />);
    expect(screen.getByText("silueta")).toBeInTheDocument();

    await act(async () => llega({ Pagos }));

    expect(screen.getByText("pagos de month")).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });

  it("si su archivo ya no existe, recarga la página una vez y no enseña ningún error", async () => {
    const Grafica = lazyChart(() => Promise.reject(archivoPerdido("uno")), "x", Silueta);
    await montar(<Grafica />);

    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(screen.getByText("silueta")).toBeInTheDocument();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("si después de recargar sigue sin existir, falta SOLO la gráfica y se avisa", async () => {
    const roto = () => Promise.reject(archivoPerdido("dos"));
    const Antes = lazyChart(roto, "x", Silueta);
    const { unmount } = await montar(<Antes />);
    await waitFor(() => expect(reload).toHaveBeenCalled());
    unmount();
    reload.mockClear();

    // La página ya recargada: el módulo arranca de nuevo, la pestaña es la misma.
    const Despues = lazyChart(roto, "x", Silueta);
    await montar(
      <>
        <h1>Panel</h1>
        <Despues />
      </>,
    );

    await waitFor(() => expect(reportError).toHaveBeenCalled());
    expect(screen.getByRole("heading", { name: "Panel" })).toBeInTheDocument();
    expect(screen.queryByText("silueta")).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it("una gráfica que truena al dibujarse tampoco se lleva el Panel", async () => {
    const Grafica = lazyChart(
      async () => ({
        Rota: () => {
          throw new Error("dato raro");
        },
      }),
      "Rota",
      Silueta,
    );
    await montar(
      <>
        <h1>Panel</h1>
        <Grafica />
      </>,
    );

    await waitFor(() =>
      expect(reportError).toHaveBeenCalledWith(
        expect.objectContaining({ message: "dato raro" }),
        expect.anything(),
      ),
    );
    expect(screen.getByRole("heading", { name: "Panel" })).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });

  it("el Panel y su copia del backoffice usan estas gráficas, sin un `lazy` suelto", () => {
    for (const ruta of ["../../routes/dashboard.tsx", "../admin/tenant-dashboard-tab.tsx"]) {
      const codigo = readFileSync(join(__dirname, ruta), "utf-8");
      expect(codigo).toContain('from "@/components/dashboard/lazy-charts"');
      expect(codigo).not.toMatch(/\blazy\(/);
    }
  });
});
