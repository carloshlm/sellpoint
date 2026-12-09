import { render, screen, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { TableSkeleton } from "@/components/ui/table-skeleton";
import { createI18n } from "@/i18n";

/**
 * La silueta de un listado mientras llegan sus filas (Carlos, 2026-12-08:
 * «Usar las mismas siluetas en los listados»). Es la hermana de las del
 * panel: los mismos recuadros de `Skeleton`, con la forma de una tabla.
 *
 * jsdom no pinta: aquí se fija lo que el navegador necesita para hacerlo
 * bien —que la pantalla avise UNA vez que está cargando, que la silueta tenga
 * la forma de la tabla que va a llegar y que tome el encabezado de las
 * constantes de la casa—. Cómo se ve se revisa en el navegador.
 */
function renderSkeleton(props: Parameters<typeof TableSkeleton>[0]) {
  return render(
    <I18nextProvider i18n={createI18n()}>
      <TableSkeleton {...props} />
    </I18nextProvider>,
  );
}

describe("la silueta de un listado", () => {
  it("avisa una sola vez que está cargando: un status ocupado con «Cargando…» para el lector", () => {
    renderSkeleton({ columns: 4 });

    const aviso = screen.getByRole("status");
    expect(aviso).toHaveAttribute("aria-busy", "true");
    expect(aviso).toHaveTextContent("Cargando…");
    // El texto es para el lector de pantalla: a la vista solo van los recuadros.
    expect(within(aviso).getByText("Cargando…")).toHaveClass("sr-only");
  });

  it("con otro aviso, el lector oye ese y no el genérico", () => {
    renderSkeleton({ columns: 4, label: "Cargando usuarios…" });

    expect(screen.getByRole("status")).toHaveTextContent(/^Cargando usuarios…$/);
  });

  it("tiene la forma de la tabla que va a llegar: un encabezado y seis filas, con sus columnas", () => {
    const { container } = renderSkeleton({ columns: 5 });

    const encabezado = container.querySelectorAll('[data-slot="table-skeleton-head"]');
    expect(encabezado).toHaveLength(1);
    expect(encabezado[0]?.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(5);

    const filas = container.querySelectorAll('[data-slot="table-skeleton-row"]');
    expect(filas).toHaveLength(6);
    for (const fila of filas) {
      expect(fila.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(5);
    }
  });

  it("el encabezado toma el fondo de las constantes de la casa, como cualquier tabla", () => {
    const { container } = renderSkeleton({ columns: 3 });

    expect(container.querySelector('[data-slot="table-skeleton-head"]')).toHaveClass("bg-muted/40");
  });

  it("va sobre la misma superficie de tarjeta que las tablas", () => {
    renderSkeleton({ columns: 3 });

    expect(screen.getByRole("status")).toHaveClass("rounded-lg", "border", "bg-card");
  });

  it("los recuadros son un dibujo: el lector de pantalla no los lee", () => {
    const { container } = renderSkeleton({ columns: 2 });

    const recuadros = container.querySelectorAll('[data-slot="skeleton"]');
    expect(recuadros.length).toBeGreaterThan(0);
    for (const recuadro of recuadros) {
      expect(recuadro).toHaveAttribute("aria-hidden", "true");
    }
  });
});
