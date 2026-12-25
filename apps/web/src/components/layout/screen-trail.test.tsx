import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import { SCREEN_PLACES } from "@/lib/nav/trail";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";

/**
 * F10-TRAIL — la ruta de niveles en la barra de arriba (Carlos, 2026-12-25:
 * «no me gustan los botones para volver al reporte anterior … para que todas
 * las pantallas tengan este path de profundidades»). Con ancho, todos los
 * niveles; sin ancho, una flecha al nivel de arriba.
 *
 * jsdom no calcula layout, así que aquí están las dos a la vez: cuál se ve en
 * cada ancho se verifica en el navegador.
 */
const PERMISSIONS = [
  "pos:sell",
  "pos:quote",
  "pos:view",
  "reports:read",
  "products:read",
  "products:manage",
  "suppliers:read",
  "suppliers:manage",
  "inventory:read",
  "reception:read",
  "reception:manage",
  "medical_clinic:read",
  "medical_clinic:attend",
  "purchases:read",
  "purchases:manage",
  "expenses:read",
  "expenses:manage",
];

const owner = (overrides: Partial<AuthUser> = {}): AuthUser =>
  buildAuthUser({
    permissions: PERMISSIONS,
    tenant: buildTenantBlock({ usesRestaurant: true, usesPurchaseOrders: true }),
    subscription: {
      ...SUBSCRIPTION_PLUS,
      modules: ["reception", "medical_clinic", "purchases", "expenses", "restaurant"],
    },
    ...overrides,
  });

async function open(path: string, { user = owner(), language = "es" } = {}) {
  useAuthStore.getState().setAuth("jwt-demo", user);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  const i18n = createI18n();
  await i18n.changeLanguage(language);
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await screen.findByRole("navigation", { name: /Navegación principal|Main navigation/ });
  return router;
}

const trail = () => screen.getByRole("navigation", { name: "Niveles de esta pantalla" });
const levels = () =>
  within(within(trail()).getByRole("list"))
    .getAllByRole("listitem")
    .map((item) => item.textContent);

afterEach(() => {
  cleanup();
  useAuthStore.getState().clearAuth();
});

describe("la ruta de niveles (F10-TRAIL)", () => {
  it("dice los tres niveles, y los de arriba son enlaces", async () => {
    await open("/reports/below-cost");

    expect(levels()).toEqual(["Reportes", "Costo contra precio", "Vendidos bajo su costo"]);
    const list = within(trail()).getByRole("list");
    expect(
      within(list)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual(["/reports", "/reports/margins"]);
    // El último es donde estás: se dice, y no lleva a ningún lado.
    expect(within(list).getByText("Vendidos bajo su costo")).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("los niveles de arriba no se anuncian como la pantalla abierta", async () => {
    await open("/reports/below-cost");

    for (const link of within(trail()).getAllByRole("link")) {
      expect(link).not.toHaveAttribute("aria-current");
    }
  });

  it("la flecha del celular sube UN nivel y dice a dónde", async () => {
    const router = await open("/reports/below-cost");

    const up = within(trail()).getByRole("link", { name: "Regresar a Costo contra precio" });
    expect(up).toHaveAttribute("href", "/reports/margins");
    await userEvent.click(up);
    expect(router.state.location.pathname).toBe("/reports/margins");
    expect(await screen.findByRole("link", { name: "Regresar a Reportes" })).toBeInTheDocument();
  });

  // El ancho se comprobó en el navegador (1024 px, cuatro niveles del
  // consultorio): aquí se fija quién cede primero.
  it("si no caben, se acorta primero el nombre largo y no el corto", async () => {
    await open("/reports/below-cost");
    const [first, second] = within(trail()).getAllByRole("listitem");
    expect(first).toHaveTextContent("Reportes");
    expect(first).not.toHaveClass("shrink-[9999]");
    expect(second).toHaveTextContent("Costo contra precio");
    expect(second).toHaveClass("shrink-[9999]");
  });

  it("en inglés también", async () => {
    await open("/reports/below-cost", { language: "en" });

    const nav = screen.getByRole("navigation", { name: "Levels of this screen" });
    expect(within(nav).getByRole("link", { name: /^Back to / })).toHaveAttribute(
      "href",
      "/reports/margins",
    );
  });

  it.each([
    ["/reports/sales", ["Reportes", "Ventas"]],
    ["/reports/shifts", ["Reportes", "Cierres de turno"]],
    ["/pos/quotes/new", ["Cotización", "Nueva cotización"]],
    ["/catalog/products/quick", ["Productos", "Carga rápida"]],
    ["/suppliers/new", ["Proveedores", "Registrar proveedor"]],
    ["/purchases/new", ["Compras", "Nueva compra"]],
    ["/purchase-orders/new", ["Órdenes de compra", "Nueva orden de compra"]],
    ["/expenses/new", ["Gastos", "Registrar gasto"]],
    ["/medical-clinic/patients/new", ["Atender paciente", "Paciente nuevo"]],
    ["/reception/customers/new", ["Registro de cliente", "Registrar cliente"]],
  ])("%s", async (path, expected) => {
    await open(path);

    await within(trail()).findByText(expected.at(-1) as string);
    expect(levels()).toEqual(expected);
  });

  it.each(["/dashboard", "/reports", "/catalog/products", "/expenses/categories", "/profile"])(
    "%s es primer nivel: no hay a dónde subir y no se pinta nada",
    async (path) => {
      await open(path);

      expect(
        screen.queryByRole("navigation", { name: "Niveles de esta pantalla" }),
      ).not.toBeInTheDocument();
    },
  );

  it("un nivel que tu rol no abre no aparece", async () => {
    // Puede cotizar, pero no ve reportes: no se le ofrece subir a donde no entra.
    await open("/reports/below-cost", { user: owner({ permissions: ["pos:quote"] }) });

    expect(
      screen.queryByRole("navigation", { name: "Niveles de esta pantalla" }),
    ).not.toBeInTheDocument();
  });
});

/**
 * BARRERA: toda pantalla dice en qué nivel está. El tipo de `SCREEN_PLACES` ya
 * obliga a declarar cada ruta; esto cuida que lo declarado exista de verdad.
 */
describe("dónde va cada pantalla (F10-TRAIL)", () => {
  const paths = Object.keys(SCREEN_PLACES);
  const clean = (path: string) => (path === "/" ? path : path.replace(/\/$/, ""));

  it("cada una cuelga de una pantalla de primer nivel", () => {
    const firstLevel = paths
      .filter((path) => SCREEN_PLACES[path as keyof typeof SCREEN_PLACES] === "first")
      .map(clean);
    const lost = Object.entries(SCREEN_PLACES).flatMap(([path, place]) =>
      typeof place === "object" && place.under !== null && !firstLevel.includes(place.under)
        ? [path]
        : [],
    );

    expect({ sinPrimerNivel: lost }).toEqual({ sinPrimerNivel: [] });
  });

  it("cada texto existe en español y en inglés", () => {
    const i18n = createI18n();
    const keys = Object.values(SCREEN_PLACES).flatMap((place) =>
      typeof place === "object"
        ? [place.titleKey, ...(place.between ?? []).map((level) => level.titleKey)]
        : [],
    );
    const missing = keys
      .filter((key) => key !== undefined)
      .filter((key) => !["es", "en"].every((lng) => i18n.exists(key, { lng, fallbackLng: [] })));

    expect(missing).toEqual([]);
  });
});
