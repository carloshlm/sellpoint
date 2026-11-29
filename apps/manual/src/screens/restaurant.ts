import type { Page } from "playwright";
import { card, type Screen } from "./kit.js";

/** El título de la pantalla. */
const title = (page: Page, name: string) => page.getByRole("heading", { name, exact: true });

/** El celular de quien atiende: el salón se piensa primero para 390 px. */
const PHONE = { width: 390, height: 844 };

/** Las mesas de la tienda están en la Sucursal Centro; Ana tiene dos sucursales para elegir. */
async function centro(page: Page): Promise<void> {
  await page.getByLabel("Sucursal", { exact: true }).selectOption({ label: "Sucursal Centro" });
  await page.waitForLoadState("networkidle");
}

/**
 * La cuenta abierta de la Mesa 3, que Luis atiende (`seed.ts`): se entra
 * desde el salón, como el mesero, y se espera su dirección.
 */
async function mesa3(page: Page): Promise<void> {
  await centro(page);
  await page.getByRole("link", { name: /^Mesa 3\b/ }).click();
  await page.waitForURL(/\/restaurant\/orders\//);
  await page.waitForLoadState("networkidle");
}

/**
 * Parte 8 — Restaurante (F9-RESTO-20). La tienda de ejemplo tiene encendidas
 * las mesas y cuentas: seis mesas y una barra en la Sucursal Centro, donde
 * sirve molletes y café con leche, y la Mesa 3 con su cuenta abierta: tres
 * personas y dos rondas (`seed.ts`). Cada pantalla del módulo suma aquí su
 * captura en el mismo commit que la pantalla.
 */
export const RESTAURANT: Screen[] = [
  // ── Capítulo 35 — Mesas y cuentas ──────────────────────────────────────
  {
    id: "restaurant-floor",
    chapter: "08-restaurant/35-tables-and-bills.md",
    as: "cashier",
    path: "/restaurant/tables",
    viewport: PHONE,
    prepare: centro,
  },
  {
    id: "restaurant-open-table",
    chapter: "08-restaurant/35-tables-and-bills.md",
    as: "cashier",
    path: "/restaurant/tables",
    viewport: PHONE,
    // Se toca la mesa para ver la pregunta; no se abre ninguna cuenta.
    prepare: async (page) => {
      await centro(page);
      await page.getByRole("button", { name: /^Mesa 1\b/ }).click();
      await page.getByRole("dialog").waitFor();
    },
    target: (page) => [page.getByRole("dialog")],
  },
  {
    id: "restaurant-order",
    chapter: "08-restaurant/35-tables-and-bills.md",
    as: "cashier",
    path: "/restaurant/tables",
    viewport: PHONE,
    prepare: mesa3,
    // Lo que ya se pidió, por persona, hasta el total estimado.
    target: (page) => [
      page.getByRole("heading", { level: 1 }),
      page.getByTestId("restaurant-order-total"),
    ],
  },
  {
    id: "restaurant-order-round",
    chapter: "08-restaurant/35-tables-and-bills.md",
    as: "cashier",
    path: "/restaurant/tables",
    viewport: PHONE,
    // Se arma una ronda de un café para la persona 2; no se agrega a la cuenta.
    prepare: async (page) => {
      await mesa3(page);
      const pedir = page.getByRole("region", { name: "Pedir" });
      await pedir
        .getByRole("group", { name: "¿Para quién?" })
        .getByRole("button", { name: "Persona 2" })
        .click();
      await pedir.getByLabel("Buscar producto o servicio", { exact: true }).fill("Café con");
      await pedir.getByRole("button", { name: /^Café con leche/ }).click();
      await pedir.getByLabel("Nota para la cocina", { exact: true }).fill("Con canela");
    },
    target: (page) => [page.getByRole("region", { name: "Pedir" })],
  },
  {
    id: "restaurant-order-move",
    chapter: "08-restaurant/35-tables-and-bills.md",
    as: "cashier",
    path: "/restaurant/tables",
    viewport: PHONE,
    // Se abre «Cambiar de mesa» para ver las libres; la cuenta no se cambia.
    prepare: async (page) => {
      await mesa3(page);
      await page.getByRole("button", { name: "Cambiar de mesa" }).click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /^Mesa 1\b/ })
        .waitFor();
    },
    target: (page) => [page.getByRole("dialog")],
  },
  {
    id: "restaurant-order-join",
    chapter: "08-restaurant/35-tables-and-bills.md",
    as: "cashier",
    path: "/restaurant/tables",
    viewport: PHONE,
    // Se abre «Unir mesa» para ver las mesas que se pueden juntar; no se une ninguna.
    prepare: async (page) => {
      await mesa3(page);
      await page.getByRole("button", { name: "Unir mesa" }).click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /^Mesa 1\b/ })
        .waitFor();
    },
    target: (page) => [page.getByRole("dialog")],
  },
  {
    id: "restaurant-split",
    chapter: "08-restaurant/35-tables-and-bills.md",
    as: "cashier",
    path: "/restaurant/tables",
    viewport: PHONE,
    // Se elige «Una por persona» para ver a quién se suma lo compartido; no se
    // pide la cuenta (cada cuenta pedida gastaría un folio de cotización).
    prepare: async (page) => {
      await mesa3(page);
      await page.getByRole("button", { name: "Pedir la cuenta" }).click();
      const dialogo = page.getByRole("dialog");
      await dialogo.getByRole("button", { name: "Una por persona" }).click();
      await dialogo.getByLabel("Lo compartido se cobra a…", { exact: true }).waitFor();
    },
    target: (page) => [page.getByRole("dialog")],
  },
  {
    id: "restaurant-orders",
    chapter: "08-restaurant/35-tables-and-bills.md",
    as: "owner",
    path: "/restaurant/orders",
    // El historial de la Sucursal Centro: la cuenta abierta de la Mesa 3.
    prepare: centro,
    target: (page) => [title(page, "Cuentas"), page.getByRole("table")],
  },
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
