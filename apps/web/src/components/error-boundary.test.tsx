import { render, screen } from "@testing-library/react";
import { i18n } from "@/i18n";
import { reportError } from "@/lib/sentry";
import { ErrorBoundary } from "./error-boundary";

vi.mock("@/lib/sentry", () => ({ reportError: vi.fn() }));

function Bomb(): never {
  throw new Error("explotó");
}

describe("ErrorBoundary", () => {
  it("renderiza los hijos cuando no hay error", () => {
    render(
      <ErrorBoundary>
        <p data-testid="contenido">todo bien</p>
      </ErrorBoundary>,
    );

    expect(screen.getByTestId("contenido")).toBeInTheDocument();
  });

  it("muestra el fallback cuando un hijo lanza", () => {
    // silencia el error esperado que React loguea en consola
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>,
    );

    expect(screen.getByTestId("error-fallback")).toBeInTheDocument();
    spy.mockRestore();
  });

  it("usa la misma pantalla de error que el enrutador, y avisa de la falla", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await i18n.changeLanguage("es");

    render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>,
    );

    expect(
      screen.getByRole("heading", { name: "No pudimos mostrar esta pantalla" }),
    ).toBeInTheDocument();
    expect(reportError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "explotó" }),
      expect.anything(),
    );
    spy.mockRestore();
  });
});
