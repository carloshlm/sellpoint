import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import { ChartBars } from "./chart-bars";
import { ChartDonut } from "./chart-donut";
import { ChartLine } from "./chart-line";

/**
 * F5-DASH-08 — los TRES envoltorios de gráficas.
 *
 * Lo que se fija acá es el CONTRATO del envoltorio, no el dibujo (jsdom no
 * calcula layout — lo visual lo verifica F5-DASH-16 en el navegador):
 * cada uno monta su gráfica cuando hay datos, muestra su vacío honesto
 * cuando no, y es una región accesible con nombre.
 */
function pintar(ui: React.ReactElement) {
  return render(<I18nextProvider i18n={createI18n()}>{ui}</I18nextProvider>);
}

describe("Los envoltorios de gráficas (F5-DASH-08)", () => {
  const puntos = [
    { dia: "1", actual: 100, anterior: 80 },
    { dia: "2", actual: 150, anterior: 120 },
  ];

  it("ChartLine con datos monta la gráfica como región nombrada", () => {
    const { container } = pintar(
      <ChartLine
        label="Ventas del mes"
        data={puntos}
        xKey="dia"
        lines={[
          { dataKey: "actual", token: "primary" },
          { dataKey: "anterior", token: "muted" },
        ]}
      />,
    );

    expect(screen.getByRole("img", { name: "Ventas del mes" })).toBeInTheDocument();
    expect(container.querySelector(".recharts-responsive-container")).not.toBeNull();
  });

  describe("ChartLine con la serie de referencia (2026-12-06)", () => {
    beforeEach(() => {
      // Relojes falsos: la animación de entrada termina al adelantar el tiempo,
      // no cuando la máquina tenga a bien (con la suite completa tardaba más de 3 s).
      vi.useFakeTimers({
        toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance", "setTimeout"],
      });
      // Sin medidas, recharts no dibuja ninguna línea en jsdom.
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 600,
        bottom: 260,
        width: 600,
        height: 260,
        toJSON: () => ({}),
      } as DOMRect);
    });

    // En `afterEach` y no al final de la prueba: si falla, los relojes falsos no
    // se quedan prendidos para las que siguen.
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it("la pinta punteada, como la de las barras, y con su leyenda", () => {
      const { container } = pintar(
        <ChartLine
          label="Ventas del mes"
          data={puntos}
          xKey="dia"
          lines={[
            { dataKey: "actual", token: "primary", name: "Mes actual" },
            { dataKey: "anterior", token: "muted", name: "Mes anterior" },
          ]}
        />,
      );

      // Mientras dibuja su animación de entrada, recharts pone su propio
      // `stroke-dasharray`: el punteado aparece cuando termina.
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      const [actual, anterior] = [
        ...container.querySelectorAll(".recharts-line path.recharts-curve"),
      ];
      expect(actual?.getAttribute("stroke-dasharray")).not.toBe("5 4");
      expect(anterior?.getAttribute("stroke")).toBe("var(--muted-foreground)");
      expect(anterior?.getAttribute("stroke-dasharray")).toBe("5 4");
      expect(screen.getByText("Mes actual")).toBeInTheDocument();
      expect(screen.getByText("Mes anterior")).toBeInTheDocument();
      expect(screen.getByRole("img", { name: "Ventas del mes" })).toBeInTheDocument();
    });
  });

  it("ChartLine sin datos dice «Sin datos del período», no un hueco", () => {
    const { container } = pintar(
      <ChartLine label="Ventas del mes" data={[]} xKey="dia" lines={[{ dataKey: "actual" }]} />,
    );

    expect(screen.getByText("Sin datos del período")).toBeInTheDocument();
    expect(container.querySelector(".recharts-responsive-container")).toBeNull();
  });

  it("ChartBars con datos monta y sin datos muestra su vacío", () => {
    const { container, rerender } = pintar(
      <ChartBars label="Por hora" data={puntos} xKey="dia" barKey="actual" />,
    );
    expect(container.querySelector(".recharts-responsive-container")).not.toBeNull();

    rerender(
      <I18nextProvider i18n={createI18n()}>
        <ChartBars label="Por hora" data={[]} xKey="dia" barKey="actual" />
      </I18nextProvider>,
    );
    expect(screen.getByText("Sin datos del período")).toBeInTheDocument();
  });

  /**
   * F10-KPI-04 — la serie de referencia de ChartBars. Para que recharts dibuje
   * en jsdom, el contenedor dice medir 600×260 (jsdom mide todo en cero).
   */
  describe("ChartBars con referencia (F10-KPI-04)", () => {
    const horas = [
      { hora: "10", total: 50, referencia: 80 },
      { hora: "11", total: 200, referencia: 250 },
      { hora: "12", total: 0, referencia: 120 },
    ];

    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 600,
        bottom: 260,
        width: 600,
        height: 260,
        toJSON: () => ({}),
      } as DOMRect);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("dibuja la referencia como línea atenuada sobre las barras, con su leyenda", () => {
      const { container } = pintar(
        <ChartBars
          label="Por hora"
          data={horas}
          xKey="hora"
          barKey="total"
          barName="Hoy"
          referenceKey="referencia"
          referenceName="Mismo día, últimas 4 semanas"
        />,
      );

      expect(container.querySelectorAll(".recharts-bar-rectangle").length).toBeGreaterThan(0);
      const linea = container.querySelector(".recharts-line path.recharts-curve");
      expect(linea).not.toBeNull();
      // El token `muted` del tema, nunca un color literal.
      expect(linea?.getAttribute("stroke")).toBe("var(--muted-foreground)");
      // La línea va DESPUÉS de las barras en el SVG: se pinta encima.
      const capas = [...container.querySelectorAll(".recharts-bar, .recharts-line")].map((capa) =>
        capa.classList.contains("recharts-line") ? "línea" : "barras",
      );
      expect(capas).toEqual(["barras", "línea"]);
      expect(screen.getByText("Hoy")).toBeInTheDocument();
      expect(screen.getByText("Mismo día, últimas 4 semanas")).toBeInTheDocument();
      // La región sigue nombrada.
      expect(screen.getByRole("img", { name: "Por hora" })).toBeInTheDocument();
    });

    it("el tooltip enseña las dos cifras de la hora, cada una con su nombre", async () => {
      const { container } = pintar(
        <ChartBars
          label="Por hora"
          data={horas}
          xKey="hora"
          barKey="total"
          barName="Hoy"
          referenceKey="referencia"
          referenceName="Mismo día, últimas 4 semanas"
          formatValue={(valor) => `$${valor.toFixed(2)}`}
          formatLabel={(hora) => `${hora} hrs.`}
        />,
      );

      // La hora de en medio (las 11) ocupa el centro de los 600 px.
      const lienzo = container.querySelector(".recharts-wrapper") as HTMLElement;
      fireEvent.mouseMove(lienzo, { clientX: 330, clientY: 120 });

      const tooltip = await waitFor(() => {
        const caja = container.querySelector(".recharts-tooltip-wrapper");
        expect(caja?.textContent).toContain("11 hrs.");
        return caja as HTMLElement;
      });
      expect(tooltip.textContent).toContain("Hoy");
      expect(tooltip.textContent).toContain("$200.00");
      expect(tooltip.textContent).toContain("Mismo día, últimas 4 semanas");
      expect(tooltip.textContent).toContain("$250.00");
    });

    it("sin referencia (null o un API anterior que no la manda) queda como hoy: sin línea ni leyenda", () => {
      const { container, rerender } = pintar(
        <ChartBars
          label="Por hora"
          data={horas.map(({ hora, total }) => ({ hora, total, referencia: null }))}
          xKey="hora"
          barKey="total"
          barName="Hoy"
          referenceKey="referencia"
          referenceName="Mismo día, últimas 4 semanas"
        />,
      );
      expect(container.querySelectorAll(".recharts-bar-rectangle").length).toBeGreaterThan(0);
      expect(container.querySelector(".recharts-line")).toBeNull();
      expect(screen.queryByText("Mismo día, últimas 4 semanas")).not.toBeInTheDocument();

      rerender(
        <I18nextProvider i18n={createI18n()}>
          <ChartBars
            label="Por hora"
            data={horas.map(({ hora, total }) => ({ hora, total }))}
            xKey="hora"
            barKey="total"
            barName="Hoy"
            referenceKey="referencia"
            referenceName="Mismo día, últimas 4 semanas"
          />
        </I18nextProvider>,
      );
      expect(container.querySelector(".recharts-line")).toBeNull();
      expect(screen.queryByText("Hoy")).not.toBeInTheDocument();
    });
  });

  it("ChartDonut con datos monta, y con puros ceros muestra el vacío (un donut de ceros es un aro mudo)", () => {
    const { container, rerender } = pintar(
      <ChartDonut
        label="Métodos de pago"
        data={[
          { name: "Efectivo", value: 62 },
          { name: "Tarjeta", value: 38 },
        ]}
      />,
    );
    expect(container.querySelector(".recharts-responsive-container")).not.toBeNull();

    rerender(
      <I18nextProvider i18n={createI18n()}>
        <ChartDonut label="Métodos de pago" data={[{ name: "Efectivo", value: 0 }]} />
      </I18nextProvider>,
    );
    expect(screen.getByText("Sin datos del período")).toBeInTheDocument();
  });

  /**
   * El GUARDIÁN del contrato: recharts solo se importa en los envoltorios.
   * Quien lo importe directo en una pantalla se salta los tokens del tema y
   * el vacío honesto — y este test lo delata por nombre.
   */
  it("nadie importa recharts fuera de los tres envoltorios", () => {
    const raiz = join(__dirname, "../..");
    // El propio guardián contiene el texto que busca: se exime a sí mismo.
    const permitidos = new Set([
      "chart-line.tsx",
      "chart-bars.tsx",
      "chart-donut.tsx",
      "charts.test.tsx",
    ]);
    const infractores = readdirSync(raiz, { recursive: true })
      .map(String)
      .filter((ruta) => /\.(ts|tsx)$/.test(ruta) && !ruta.includes("node_modules"))
      .filter((ruta) => {
        const nombre = ruta.split("/").at(-1) ?? "";
        if (permitidos.has(nombre)) {
          return false;
        }
        return readFileSync(join(raiz, ruta), "utf8").includes('from "recharts"');
      });

    expect(infractores).toEqual([]);
  });
});
