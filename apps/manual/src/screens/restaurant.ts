import type { Page } from "playwright";
import { card, type Screen } from "./kit.js";

/** El título de la pantalla. */
const title = (page: Page, name: string) => page.getByRole("heading", { name, exact: true });

/** Las mesas de la tienda están en la Sucursal Centro; Ana tiene dos sucursales para elegir. */
async function centro(page: Page): Promise<void> {
  await page.getByLabel("Sucursal", { exact: true }).selectOption({ label: "Sucursal Centro" });
  await page.waitForLoadState("networkidle");
}

/**
 * Parte 8 — Restaurante (F9-RESTO-20). La tienda de ejemplo tiene encendidas
 * las mesas y cuentas: seis mesas y una barra en la Sucursal Centro, donde
 * sirve molletes y café con leche (`seed.ts`). Cada pantalla del módulo suma
 * aquí su captura en el mismo commit que la pantalla.
 */
export const RESTAURANT: Screen[] = [
  // ── Capítulo 35 — Mesas y cuentas ──────────────────────────────────────
  {
    id: "restaurant-setup",
    chapter: "08-restaurant/35-tables-and-bills.md",
    as: "owner",
    path: "/restaurant/setup",
    prepare: centro,
    target: (page) => [title(page, "Configurar mesas"), page.getByRole("table")],
  },
  {
    id: "restaurant-setup-bulk",
    chapter: "08-restaurant/35-tables-and-bills.md",
    as: "owner",
    path: "/restaurant/setup",
    // Se escribe cuántas para que se lean los nombres que saldrían; no se crea nada.
    prepare: async (page) => {
      await centro(page);
      await page.getByRole("button", { name: "Crear varias mesas" }).click();
      await page.getByLabel("Cuántas", { exact: true }).fill("12");
    },
    target: (page) => [card(page, "Crear varias mesas")],
  },
];
