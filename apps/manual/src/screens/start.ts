import type { Page } from "playwright";
import { CASHIER, DEMO, NEWCOMER } from "../demo.js";
import { authColumn, card, demoSessions, type Screen } from "./kit.js";

/** Quita el foco del último control que se tocó: el anillo azul distrae en el papel. */
const blur = (page: Page) =>
  page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

/** Parte 1 — Primeros pasos. */
export const START: Screen[] = [
  // ── Capítulo 1 — Crear tu cuenta y el asistente de alta ────────────────
  {
    id: "sign-up",
    chapter: "01-start/01-create-account.md",
    as: "visitor",
    path: "/register",
    prepare: async (page) => {
      // Lo que escribiría Sofía Luna, sin presionar «Crear cuenta».
      await page.getByLabel("Nombre", { exact: true }).fill(NEWCOMER.firstName);
      await page.getByLabel("Apellido", { exact: true }).fill(NEWCOMER.lastName);
      await page.getByLabel("Email").fill(NEWCOMER.email);
      await page.getByLabel("Contraseña", { exact: true }).fill(NEWCOMER.password);
      await page.getByRole("button", { name: "Mostrar contraseña" }).click();
      await page.locator("#accept-terms").click();
      await page.locator("#accept-privacy").click();
      await blur(page);
    },
    target: authColumn,
  },
  {
    id: "wizard-business",
    chapter: "01-start/01-create-account.md",
    as: "newcomer",
    path: "/onboarding?step=1",
    // El paso 1 no cabe entero en una página: de «Paso 1 de 3» al RFC, con
    // el país y el tipo de negocio arriba (F10-BIZTYPE-05).
    target: (page) => [
      page.getByTestId("wizard-step-label"),
      page.getByText("Por ejemplo ABC010101AB1", { exact: true }),
    ],
  },
  {
    id: "wizard-tables",
    chapter: "01-start/01-create-account.md",
    as: "newcomer",
    path: "/onboarding?step=1",
    // F9-RESTO-33: un tipo que atiende en mesa muestra la casilla de las
    // mesas. Solo se elige en la pantalla; no se guarda nada.
    prepare: async (page) => {
      await page
        .getByLabel("Tipo de negocio", { exact: true })
        .selectOption({ label: "Restaurante, bar o fonda" });
    },
    target: (page) => [
      page.getByLabel("Tipo de negocio", { exact: true }),
      page.getByText("Atiendo a mis clientes en mesas", { exact: true }),
    ],
  },
  {
    id: "wizard-variants",
    chapter: "01-start/01-create-account.md",
    as: "newcomer",
    path: "/onboarding?step=1",
    // F10-VARIANT-08: un tipo que vende por talla, color o medida muestra la
    // casilla de los modelos. Solo se elige en la pantalla; no se guarda nada.
    prepare: async (page) => {
      await page
        .getByLabel("Tipo de negocio", { exact: true })
        .selectOption({ label: "Ropa y calzado" });
    },
    target: (page) => [
      page.getByLabel("Tipo de negocio", { exact: true }),
      page.getByText("Usar modelos con tallas y colores", { exact: true }),
    ],
  },
  {
    // La tarjeta del paso, sin el fondo vacío alrededor.
    id: "wizard-theme",
    chapter: "01-start/01-create-account.md",
    as: "newcomer",
    path: "/onboarding?step=3",
    target: (page) => [page.locator("[data-slot='card']")],
  },

  // ── Capítulo 2 — Entrar, salir y tu contraseña ─────────────────────────
  {
    id: "sign-in",
    chapter: "01-start/02-sign-in.md",
    as: "visitor",
    path: "/login",
    target: authColumn,
  },
  {
    id: "sign-in-eye",
    chapter: "01-start/02-sign-in.md",
    as: "visitor",
    path: "/login",
    prepare: async (page) => {
      await page.getByLabel("Email").fill(DEMO.email);
      await page.getByLabel("Contraseña", { exact: true }).fill(DEMO.password);
      await page.getByRole("button", { name: "Mostrar contraseña" }).click();
    },
    target: (page) => [page.locator("form")],
  },
  {
    id: "forgot-password",
    chapter: "01-start/02-sign-in.md",
    as: "visitor",
    path: "/forgot-password",
    target: authColumn,
  },
  {
    id: "user-menu",
    chapter: "01-start/02-sign-in.md",
    as: "owner",
    path: "/dashboard",
    prepare: async (page) => {
      // El botón lleva el nombre de la persona, así que se busca por lo que hace.
      await page.locator("button[aria-haspopup='menu']").click();
      await page.getByRole("menu").waitFor();
    },
    target: (page) => [page.locator("button[aria-haspopup='menu']"), page.getByRole("menu")],
  },
  {
    id: "change-password",
    chapter: "01-start/02-sign-in.md",
    as: "owner",
    path: "/profile",
    target: (page) => [card(page, "Cambiar contraseña")],
  },
  {
    id: "passkeys-card",
    chapter: "01-start/02-sign-in.md",
    as: "owner",
    path: "/profile",
    target: (page) => [card(page, "Passkeys")],
  },
  {
    // Como la siguiente: a nadie de la demo se la exigen, así que se le responde
    // al web lo que contestaría el API. El cuadro del equipo no se abre.
    id: "passkey-setup",
    chapter: "01-start/02-sign-in.md",
    as: "visitor",
    path: "/login",
    prepare: async (page) => {
      await page.route("**/auth/login", (route) =>
        route.request().method() === "POST"
          ? route.fulfill({
              json: {
                passkeySetupRequired: true,
                challengeToken: "manual",
                options: { challenge: "bWFudWFs" },
              },
              headers: {
                "access-control-allow-origin": new URL(page.url()).origin,
                "access-control-allow-credentials": "true",
              },
            })
          : route.fallback(),
      );
      await page.getByLabel("Email").fill(DEMO.email);
      await page.getByLabel("Contraseña", { exact: true }).fill(DEMO.password);
      await page.getByRole("button", { name: "Entrar" }).click();
      await page.getByText("Registra tu passkey", { exact: true }).waitFor();
      await page.getByLabel("Nombre", { exact: true }).fill("Mi celular");
    },
    target: authColumn,
  },
  {
    // Nadie en la demo tiene passkey (las demás capturas no podrían entrar), así
    // que aquí se le responde al web lo que contestaría el API: falta la passkey.
    id: "passkey-second-step",
    chapter: "01-start/02-sign-in.md",
    as: "visitor",
    path: "/login",
    prepare: async (page) => {
      // El equipo se queda esperando la huella, como mientras la persona la pone.
      await page.evaluate(() => {
        navigator.credentials.get = () => new Promise(() => {});
      });
      await page.route("**/auth/login", (route) =>
        route.request().method() === "POST"
          ? route.fulfill({
              json: {
                passkeyRequired: true,
                challengeToken: "manual",
                options: { challenge: "bWFudWFs", allowCredentials: [] },
              },
              headers: {
                "access-control-allow-origin": new URL(page.url()).origin,
                "access-control-allow-credentials": "true",
              },
            })
          : route.fallback(),
      );
      await page.getByLabel("Email").fill(DEMO.email);
      await page.getByLabel("Contraseña", { exact: true }).fill(DEMO.password);
      await page.getByRole("button", { name: "Entrar" }).click();
      await page.getByText("Confirma que eres tú", { exact: true }).waitFor();
    },
    target: authColumn,
  },
  {
    // Como las dos anteriores: a nadie de la demo se le limitan los equipos.
    id: "device-approval",
    chapter: "01-start/02-sign-in.md",
    as: "visitor",
    path: "/login",
    prepare: async (page) => {
      await page.route("**/auth/login", (route) =>
        route.request().method() === "POST"
          ? route.fulfill({
              json: { deviceApprovalRequired: true, code: "4821" },
              headers: {
                "access-control-allow-origin": new URL(page.url()).origin,
                "access-control-allow-credentials": "true",
              },
            })
          : route.fallback(),
      );
      await page.getByLabel("Email").fill(CASHIER.email);
      await page.getByLabel("Contraseña", { exact: true }).fill(CASHIER.password);
      await page.getByRole("button", { name: "Entrar" }).click();
      await page.getByText("Este equipo necesita autorización", { exact: true }).waitFor();
    },
    target: authColumn,
  },
  {
    id: "active-sessions",
    chapter: "01-start/02-sign-in.md",
    as: "owner",
    path: "/profile",
    apiOverrides: { "/auth/sessions": demoSessions({ current: true }) },
    target: (page) => [card(page, "Sesiones activas")],
  },

  // ── Capítulo 3 — Conoce la pantalla ────────────────────────────────────
  {
    // La ventana entera, un poco más chica que la de siempre: en el papel
    // sale reducida y así el menú se alcanza a leer.
    id: "app-screen",
    chapter: "01-start/03-the-screen.md",
    as: "owner",
    path: "/dashboard",
    viewport: { width: 1024, height: 720 },
    // Mientras llegan los datos, el panel pinta siluetas: se espera a los
    // textos que solo aparecen con ellos, los mosaicos y las gráficas.
    prepare: async (page) => {
      await page.getByText("Ventas de hoy", { exact: true }).waitFor();
      await page.getByText("Ventas: mes actual vs anterior", { exact: true }).waitFor();
    },
  },
  {
    // F10-TRAIL: los tres niveles en la barra de arriba, con el título del
    // reporte debajo para que se vea que el último nivel es esa pantalla.
    id: "screen-trail",
    chapter: "01-start/03-the-screen.md",
    as: "owner",
    path: "/reports/below-cost",
    viewport: { width: 1024, height: 420 },
    prepare: async (page) => {
      await page
        .getByRole("navigation", { name: "Niveles de esta pantalla" })
        .getByRole("link", { name: "Costo contra precio" })
        .first()
        .waitFor();
    },
    target: (page) => [
      page.getByRole("button", { name: "Abrir o cerrar el menú" }),
      page
        .getByRole("navigation", { name: "Niveles de esta pantalla" })
        .getByText("Vendidos bajo su costo", { exact: true }),
      page.getByRole("heading", { name: "Vendidos bajo su costo" }),
    ],
  },
  {
    // Solo el menú, en una ventana baja: los resultados son pocos y debajo no hay nada.
    id: "menu-search",
    chapter: "01-start/03-the-screen.md",
    as: "owner",
    path: "/dashboard",
    viewport: { width: 1024, height: 420 },
    prepare: async (page) => {
      await page.getByLabel("Buscar en el menú").fill("margen");
      await page.getByText("Costo contra precio", { exact: true }).waitFor();
    },
    target: (page) => [page.locator("#app-sidebar")],
  },
  {
    // Un celular chico: el menú del cajero cabe entero y no sobra media pantalla en blanco.
    id: "menu-phone",
    chapter: "01-start/03-the-screen.md",
    as: "cashier",
    path: "/pos",
    viewport: { width: 375, height: 667 },
    prepare: async (page) => {
      await page.getByRole("button", { name: "Abrir o cerrar el menú" }).click();
    },
  },
  {
    id: "theme-card",
    chapter: "01-start/03-the-screen.md",
    as: "owner",
    path: "/profile",
    colorScheme: "dark",
    target: (page) => [card(page, "Tema")],
  },

  // ── Capítulo 4 — Mi perfil: tus datos ──────────────────────────────────
  {
    id: "profile-details",
    chapter: "01-start/04-my-profile.md",
    as: "cashier",
    path: "/profile",
    target: (page) => [card(page, "Tus datos")],
  },
  {
    id: "preferences",
    chapter: "01-start/04-my-profile.md",
    as: "cashier",
    path: "/profile",
    target: (page) => [card(page, "Preferencias")],
  },
];
