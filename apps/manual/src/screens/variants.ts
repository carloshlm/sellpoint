import type { Page } from "playwright";
import { card, type Screen } from "./kit.js";

const CHAPTER = "09-variants/36-product-models.md";

/** Más alta que la ventana de escritorio: el formulario y la ficha no caben en 800 px. */
const tall = async (page: Page, height = 1600) => {
  await page.setViewportSize({ width: 1280, height });
};

/** Quita el foco del campo que se acaba de llenar: el anillo azul distrae en el papel. */
const blur = (page: Page) =>
  page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

/**
 * La ficha de las calcetas escolares (`seed.ts`), abierta como la abre la
 * dueña: desde la columna «Modelo» de la lista de Productos.
 */
async function openModel(page: Page): Promise<void> {
  await tall(page);
  await page.getByRole("link", { name: "Calcetas escolares", exact: true }).first().click();
  await page.waitForURL(/\/catalog\/product-models\/[^/]+$/);
  await page.waitForLoadState("networkidle");
}

/**
 * Parte 9 — Modelos con tallas y colores (F10-VARIANT). La tienda de ejemplo
 * tiene encendido «Usar modelos con tallas y colores» y vende calcetas
 * escolares en tres tallas y dos colores; a la Mediana azul marino no le ha
 * llegado nada (`seed.ts`). Ninguna captura guarda: el alta se llena y no se
 * presiona Guardar, y en el precio en bloque solo se eligen variantes.
 */
export const VARIANTS: Screen[] = [
  // ── Capítulo 36 — Modelos con tallas y colores ─────────────────────────
  {
    id: "product-model-new",
    chapter: CHAPTER,
    as: "owner",
    path: "/catalog/product-models/new",
    // Otro modelo que la tienda podría vender, con su vista previa: las seis
    // variantes que se crearían, sin crearlas.
    prepare: async (page) => {
      await tall(page, 1800);
      await page.getByLabel("Nombre del modelo").fill("Calcetas tobilleras");
      await page.getByLabel("Código del modelo").fill("CALTOB");
      await page.getByLabel("Valores de «Talla»").fill("Chica, Mediana, Grande,");
      await page.getByLabel("Valores de «Color»").fill("Blanco, Negro,");
      await page.getByLabel("Costo (sin impuesto)").fill("18");
      await page.getByLabel("Precio de venta (con impuesto incluido)").fill("35");
      await blur(page);
    },
    target: (page) => [card(page, "Agregar modelo")],
  },
  {
    id: "product-model-sheet",
    chapter: CHAPTER,
    as: "owner",
    path: "/catalog/products",
    prepare: openModel,
    // El encabezado, la existencia por talla y color, y los valores de cada eje.
    target: (page) => [
      page.getByRole("heading", { level: 1, name: "Calcetas escolares" }),
      card(page, "Existencia"),
      card(page, "Tallas, colores o medidas"),
    ],
  },
  {
    id: "product-model-prices",
    chapter: CHAPTER,
    as: "owner",
    path: "/catalog/products",
    // Se eligen las dos tallas chicas y se escribe el precio; no se guarda.
    prepare: async (page) => {
      await openModel(page);
      const precios = card(page, "Precio y costo en bloque");
      await precios
        .getByRole("checkbox", { name: "Elegir Calcetas escolares · Chica · Blanco" })
        .click();
      await precios
        .getByRole("checkbox", { name: "Elegir Calcetas escolares · Chica · Azul marino" })
        .click();
      await precios.getByLabel("Precio de venta (con impuesto incluido)").fill("42");
      await blur(page);
    },
    target: (page) => [card(page, "Precio y costo en bloque")],
  },
  {
    id: "products-list-models",
    chapter: CHAPTER,
    as: "owner",
    path: "/catalog/products",
    // El filtro «Modelo» deja solo las seis calcetas, con su columna.
    prepare: async (page) => {
      await page
        .getByLabel("Modelo", { exact: true })
        .selectOption({ label: "Calcetas escolares" });
      await page.waitForLoadState("networkidle");
    },
    target: (page) => [
      page.getByRole("heading", { level: 1, name: "Productos" }),
      page.getByRole("table"),
    ],
  },
  {
    id: "pos-variant-picker",
    chapter: CHAPTER,
    as: "cashier",
    path: "/pos",
    // Luis busca las calcetas y abre su selector. NO elige ninguna variante:
    // la captura solo mira. El nombre del renglón se arma con el código del
    // modelo, por eso va con una regex.
    prepare: async (page) => {
      await page.getByLabel("Buscar", { exact: true }).fill("calcetas");
      await page.getByRole("button", { name: /\(CALC\)/ }).click();
      await page.getByRole("dialog", { name: "Calcetas escolares" }).waitFor();
      await page.waitForLoadState("networkidle");
    },
    target: (page) => [page.getByRole("dialog", { name: "Calcetas escolares" })],
  },
];
