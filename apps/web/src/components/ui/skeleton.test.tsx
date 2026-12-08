import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * El recuadro sin contenido que late mientras llega un dato (Carlos,
 * 2026-12-08: «muestra como recuadros sin contenido con animación que indica
 * que está cargando»).
 *
 * jsdom no calcula estilos ni animaciones: acá se fija lo que el navegador
 * necesita para hacerlo bien — que el lector de pantalla no lo lea, que la
 * animación respete «reducir movimiento» y que el color sea un token del tema.
 * Cómo se ve se revisa en el navegador, en el tema claro y en el oscuro.
 */
describe("el recuadro de carga", () => {
  it("el lector de pantalla no lo lee: es un dibujo, no un dato", () => {
    render(<Skeleton data-testid="recuadro" />);

    expect(screen.getByTestId("recuadro")).toHaveAttribute("aria-hidden", "true");
  });

  it("late solo si la persona no pidió reducir el movimiento", () => {
    render(<Skeleton data-testid="recuadro" />);

    const recuadro = screen.getByTestId("recuadro");
    expect(recuadro).toHaveClass("motion-safe:animate-pulse");
    // Un `animate-pulse` pelón latiría también con «reducir movimiento».
    expect(recuadro).not.toHaveClass("animate-pulse");
  });

  it("su color es un token del tema, nunca un literal", () => {
    render(<Skeleton data-testid="recuadro" />);

    expect(screen.getByTestId("recuadro").className).not.toMatch(
      /white|black|#|slate|gray|zinc|neutral/,
    );
  });

  it("recibe su tamaño de quien lo usa sin perder lo suyo", () => {
    render(<Skeleton data-testid="recuadro" className="h-8 w-24" />);

    const recuadro = screen.getByTestId("recuadro");
    expect(recuadro).toHaveClass("h-8", "w-24", "motion-safe:animate-pulse");
    expect(recuadro).toHaveAttribute("aria-hidden", "true");
  });

  it("aunque le pidan lo contrario, sigue escondido del lector de pantalla", () => {
    render(<Skeleton data-testid="recuadro" aria-hidden={false} />);

    expect(screen.getByTestId("recuadro")).toHaveAttribute("aria-hidden", "true");
  });
});
