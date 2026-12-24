import type { Page } from "playwright";
import { today } from "../demo.js";
import type { Screen } from "./kit.js";

const DASHBOARD = "06-insights/30-dashboard.md";
const REPORTS = "06-insights/31-reports.md";

/**
 * La rejilla del panel que contiene un texto: los mosaicos, las dos gráficas,
 * las dos listas. Se busca dentro de `main` para no chocar con el menú, que
 * repite algunos títulos («Próximos a vencer»).
 */
const gridWith = (page: Page, text: string) =>
  page
    .locator("main")
    .getByText(text, { exact: true })
    .locator("xpath=ancestor::div[contains(concat(' ', @class, ' '), ' grid ')][1]");

/** Las gráficas se dibujan con animación: se espera a que terminen. */
const waitForCharts = async (page: Page) => {
  await page.getByText("Ventas: mes actual vs anterior", { exact: true }).waitFor();
  await page.waitForTimeout(1800);
};

/** Parte 6 — Cómo va tu negocio. */
export const INSIGHTS: Screen[] = [
  // ── Capítulo 30 — El panel ─────────────────────────────────────────────
  {
    id: "dashboard-kpis",
    chapter: DASHBOARD,
    as: "owner",
    path: "/dashboard",
    target: (page) => [gridWith(page, "Ventas de hoy")],
  },
  {
    id: "dashboard-charts",
    chapter: DASHBOARD,
    as: "owner",
    path: "/dashboard",
    prepare: waitForCharts,
    target: (page) => [gridWith(page, "Ventas: mes actual vs anterior")],
  },
  {
    id: "dashboard-top-products",
    chapter: DASHBOARD,
    as: "owner",
    path: "/dashboard",
    // F10-KPI-18: solo la rejilla de las dos listas. Desde F10-KPI-15, «Control»
    // queda entre las pestañas y las listas: juntarlas daba una captura más alta
    // que la ventana, cortada en el primer renglón. Las pestañas ya salen en
    // `dashboard-control`.
    target: (page) => [gridWith(page, "Más vendidos")],
  },
  {
    // F10-KPI-15: la tarjeta «Control», justo bajo las pestañas de periodo.
    id: "dashboard-control",
    chapter: DASHBOARD,
    as: "owner",
    path: "/dashboard",
    target: (page) => [
      page.locator("main fieldset").filter({ has: page.getByRole("button", { name: "Hoy" }) }),
      page
        .locator("main section")
        .filter({ has: page.getByRole("heading", { name: "Control", exact: true }) }),
    ],
  },
  {
    id: "dashboard-inventory",
    chapter: DASHBOARD,
    as: "owner",
    path: "/dashboard",
    // La rejilla se busca por el donut, pero el inventario llega por su propia
    // consulta: sin esperarlo, saldría su silueta.
    prepare: async (page) => {
      await page
        .locator("main")
        .getByRole("heading", { name: "Inventario", exact: true })
        .waitFor();
      await waitForCharts(page);
    },
    target: (page) => [gridWith(page, "Métodos de pago")],
  },

  // ── Capítulo 31 — Reportes y exportarlos a Excel ───────────────────────
  {
    id: "reports-hub",
    chapter: REPORTS,
    as: "owner",
    path: "/reports",
    target: (page) => [page.getByTestId("reports-hub")],
  },
  {
    id: "reports-sales",
    chapter: REPORTS,
    as: "owner",
    path: "/reports/sales",
    // Más ancha (F10-KPI-12): con «Descuento» y «Motivo», en 1280 la tabla se
    // desliza y el motivo, del que habla el capítulo, queda fuera.
    viewport: { width: 1600, height: 900 },
    // El título, los filtros, el botón de Excel y las primeras ventas: la
    // tabla completa no cabe en la hoja.
    target: (page) => [
      page.getByTestId("sales-report").locator("h1"),
      page.getByRole("row").nth(6),
    ],
  },
  {
    id: "reports-sales-channels",
    chapter: REPORTS,
    as: "owner",
    path: "/reports/sales",
    // Alta: los dos pies van debajo de la tabla de 20 ventas.
    viewport: { width: 1600, height: 2000 },
    target: (page) => [
      page.getByTestId("sales-report-totals"),
      page.getByTestId("sales-report-channel-totals"),
    ],
  },
  {
    id: "reports-sales-by-product",
    chapter: REPORTS,
    as: "owner",
    path: "/reports/sales-by-product",
    // Abre con las ventas de HOY, y la demo vende hoy en dos turnos: el
    // título, los filtros y las primeras líneas, como en Ventas.
    target: (page) => [
      page.getByTestId("sales-by-product-report").locator("h1"),
      page.getByRole("row").nth(6),
    ],
  },
  {
    id: "reports-sales-by-service",
    chapter: REPORTS,
    as: "owner",
    path: "/reports/sales-by-service",
    // Los servicios de hoy (la recarga y el envío del turno de Luis) caben
    // con su pie: la pantalla entera.
    prepare: async (page) => {
      await page.getByRole("row").nth(1).waitFor();
    },
    target: (page) => [page.getByTestId("sales-by-service-report")],
  },
  {
    id: "reports-top-sold",
    chapter: REPORTS,
    as: "owner",
    path: "/reports/top-sold",
    // F10-RPT-04: abre con el mes en curso, y la demo vende una decena de
    // artículos cada día: el título, los filtros y los primeros renglones.
    target: (page) => [
      page.getByTestId("top-sold-report").locator("h1"),
      page.getByRole("row").nth(6),
    ],
  },
  {
    id: "reports-top-profit",
    chapter: REPORTS,
    as: "owner",
    path: "/reports/top-profit",
    target: (page) => [
      page.getByTestId("top-profit-report").locator("h1"),
      page.getByRole("row").nth(6),
    ],
  },
  {
    id: "reports-below-cost",
    chapter: REPORTS,
    as: "owner",
    path: "/reports/below-cost",
    // La pantalla entera: el aviso de arriba es de lo que habla el capítulo,
    // haya o no pérdidas en el mes de la demo.
    target: (page) => [page.getByTestId("below-cost-report")],
  },
  {
    id: "reports-margins",
    chapter: REPORTS,
    as: "owner",
    path: "/reports/margins",
    // S6: la frase del costo, los filtros, el resumen y los primeros renglones,
    // que son los de menor margen.
    prepare: async (page) => {
      await page.getByTestId("margins-report-summary").waitFor();
    },
    target: (page) => [
      page.getByTestId("margins-report").locator("h1"),
      page.getByRole("row").nth(6),
    ],
  },
  {
    id: "reports-margins-edit",
    chapter: REPORTS,
    as: "owner",
    path: "/reports/margins",
    viewport: { width: 1280, height: 560 },
    // La ventana recién abierta: no se escribe ni se guarda nada. Con todo su
    // fondo: recortada al borde, la tabla de atrás se trasluce sin desenfoque.
    prepare: async (page) => {
      await page.getByRole("button", { name: "Editar" }).first().click();
      await page.getByTestId("margin-preview").waitFor();
    },
    target: (page) => [page.getByTestId("dialog-backdrop")],
  },
  {
    id: "reports-shifts",
    chapter: REPORTS,
    as: "owner",
    path: "/reports/shifts",
    // Más ancha (2026-11-16): con la columna Folio, los botones «Ver» y «PDF»
    // quedaban cortados en 1280 y el capítulo habla del segundo. Con «Entradas»
    // y «Retiros» (F10-CASHMOV) la tabla pide 1,351 px y en 1600 «PDF» volvió a
    // quedar fuera; en 1720 cabe con margen.
    viewport: { width: 1720, height: 900 },
    // Los días alrededor del turno al que le faltaron $20: se ve una
    // diferencia y su nota junto a dos turnos que cuadraron.
    prepare: async (page) => {
      await page.getByLabel("Desde").fill(today(-10));
      await page.getByLabel("Hasta").fill(today(-8));
      await page.getByLabel("Hasta").blur();
      await page.getByRole("row").nth(3).waitFor();
    },
    target: (page) => [page.getByTestId("shifts-report")],
  },
  {
    id: "reports-taxes",
    chapter: REPORTS,
    as: "owner",
    path: "/reports/taxes",
    target: (page) => [page.getByTestId("tax-report")],
  },
  {
    id: "reports-out-of-stock",
    chapter: REPORTS,
    as: "owner",
    path: "/reports/out-of-stock",
    // S7: con toda la página marcada, el botón dice cuántos se desactivan.
    // Marcar no guarda nada.
    prepare: async (page) => {
      await page.getByRole("checkbox", { name: "Seleccionar toda la página" }).click();
    },
    target: (page) => [
      page.getByTestId("out-of-stock-report").locator("h1"),
      page.getByTestId("out-of-stock-report").getByRole("table"),
    ],
  },
];
