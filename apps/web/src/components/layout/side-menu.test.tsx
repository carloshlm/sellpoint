import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { useBillingStore } from "@/stores/billing.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";

/**
 * F10-MENU — el menú lateral con secciones que se abren y se cierran, un
 * buscador arriba y ocho secciones en lugar de once (Carlos, 2026-12-24: «el
 * menú de la izquierda del sistema ha crecido mucho y a veces es difícil
 * encontrar la sección que se necesita abrir»).
 *
 * jsdom no calcula layout: que quede fijo, que se desplace solo y que abra a la
 * vista de la opción activa se verifica en el navegador.
 */
const ALL_PERMISSIONS = [
  "pos:sell",
  "pos:quote",
  "pos:view",
  "reports:read",
  "products:read",
  "catalogs:read",
  "catalogs:manage",
  "services:read",
  "warehouses:read",
  "suppliers:read",
  "inventory:read",
  "reception:read",
  "medical_clinic:read",
  "medical_clinic:attend",
  "purchases:read",
  "expenses:read",
  "restaurant:read",
  "restaurant:manage",
  "users:read",
  "users:manage",
  "roles:read",
  "tenants:manage",
];

const CASHIER_PERMISSIONS = ["pos:sell", "pos:quote", "pos:view", "products:read", "services:read"];

const fullOwner = (overrides: Partial<AuthUser> = {}): AuthUser =>
  buildAuthUser({
    permissions: ALL_PERMISSIONS,
    tenant: buildTenantBlock({ usesRestaurant: true, usesPurchaseOrders: true }),
    subscription: {
      ...SUBSCRIPTION_PLUS,
      modules: [
        "reception",
        "medical_clinic",
        "purchases",
        "expenses",
        "restaurant",
        "trusted_devices",
        "sign_in_history",
      ],
    },
    ...overrides,
  });

const cashier = () => buildAuthUser({ permissions: CASHIER_PERMISSIONS });

async function renderMenu(user: AuthUser, path = "/dashboard") {
  useAuthStore.getState().setAuth("jwt-demo", user);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  const menu = await screen.findByRole("navigation", { name: "Navegación principal" });
  return { router, menu };
}

/** El menú se vuelve a montar al cambiar de pantalla: se lee de nuevo cada vez. */
const menuNow = () => screen.getByRole("navigation", { name: "Navegación principal" });
const sectionNames = () =>
  within(menuNow())
    .getAllByRole("group")
    .map((group) => group.getAttribute("aria-label"));
const linkNames = (scope: HTMLElement) =>
  within(scope)
    .queryAllByRole("link")
    .map((link) => link.getAttribute("aria-label"));
const section = (name: string) => within(menuNow()).getByRole("group", { name });
const sectionButton = (name: string) => within(section(name)).getByRole("button", { name });
const search = () => screen.getByRole("searchbox", { name: "Buscar en el menú" });

/** Finge el ancho de la pantalla: jsdom no implementa `matchMedia`. */
function fakeScreen(isDesktop: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: () => ({
      matches: isDesktop,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
}

afterEach(() => {
  useAuthStore.getState().clearAuth();
  useBillingStore.setState({ plansModalOpen: false });
  localStorage.clear();
  Reflect.deleteProperty(window, "matchMedia");
});

describe("las secciones del menú (F10-MENU)", () => {
  it("son ocho, en su orden, con Panel y Reportes sueltos arriba", async () => {
    const { menu } = await renderMenu(fullOwner());

    expect(sectionNames()).toEqual([
      "Punto de venta",
      "Restaurante",
      "Catálogos",
      // Una compra termina en una entrada: van juntos. Recepción y Consultorio
      // son atender clientes, y también van seguidos (Carlos, 2026-12-24).
      "Movimientos",
      "Compras y gastos",
      "Recepción",
      "Consultorio Médico",
      "Sistema",
    ]);
    // Los dos sueltos van antes que la primera sección, en este orden.
    expect(linkNames(menu).slice(0, 2)).toEqual(["Panel", "Reportes"]);
  });

  it("«Mi perfil» ya no está en el menú: vive en tu nombre, arriba a la derecha", async () => {
    await renderMenu(cashier());

    expect(within(menuNow()).queryByRole("link", { name: "Mi perfil" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Ana" }));
    expect(screen.getByRole("menuitem", { name: "Mi perfil" })).toHaveAttribute("href", "/profile");
  });

  it("Catálogos junta los de siempre con Campos y Subcatálogos", async () => {
    await renderMenu(fullOwner(), "/catalog/products");

    expect(linkNames(section("Catálogos"))).toEqual([
      "Sucursales",
      "Productos",
      "Servicios",
      "Proveedores",
      "Campos",
      "Subcatálogos",
    ]);
  });

  it("Compras y gastos junta los dos módulos; las categorías dicen de qué son", async () => {
    await renderMenu(fullOwner(), "/purchases");

    expect(linkNames(section("Compras y gastos"))).toEqual([
      "Compras",
      "Órdenes de compra",
      "Gastos",
      "Categorías de gastos",
    ]);
  });

  it("con uno solo de los dos módulos, la sección lleva el nombre de ese módulo", async () => {
    await renderMenu(
      fullOwner({ subscription: { ...SUBSCRIPTION_PLUS, modules: ["expenses"] } }),
      "/expenses",
    );

    expect(sectionNames()).toContain("Gastos");
    expect(sectionNames()).not.toContain("Compras y gastos");
  });

  it("«Mi plan» va dentro de Sistema, al final", async () => {
    await renderMenu(fullOwner(), "/system/users");

    expect(linkNames(section("Sistema"))).toEqual([
      "Usuarios",
      "Roles",
      "Equipos autorizados",
      "Inicios de sesión",
      "Mi plan",
    ]);
  });
});

describe("abrir y cerrar secciones (F10-MENU)", () => {
  it("en el Panel solo está abierto Punto de venta, y no se puede cerrar", async () => {
    await renderMenu(fullOwner());

    expect(linkNames(section("Punto de venta"))).toEqual([
      "Venta",
      "Cotización",
      "Historial",
      "Cierre de turno",
    ]);
    expect(within(section("Punto de venta")).queryByRole("button")).not.toBeInTheDocument();
    for (const name of sectionNames().filter((name) => name !== "Punto de venta")) {
      expect(sectionButton(name as string)).toHaveAttribute("aria-expanded", "false");
      expect(linkNames(section(name as string))).toEqual([]);
    }
  });

  it("está abierta la sección de la pantalla en la que estás", async () => {
    await renderMenu(fullOwner(), "/movements/exits");

    expect(sectionButton("Movimientos")).toHaveAttribute("aria-expanded", "true");
    expect(within(section("Movimientos")).getByRole("link", { name: "Salidas" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(sectionButton("Catálogos")).toHaveAttribute("aria-expanded", "false");
  });

  it("abrir una cierra la otra, y presionarla de nuevo la cierra", async () => {
    await renderMenu(fullOwner(), "/movements/exits");

    await userEvent.click(sectionButton("Sistema"));
    expect(sectionButton("Sistema")).toHaveAttribute("aria-expanded", "true");
    expect(sectionButton("Movimientos")).toHaveAttribute("aria-expanded", "false");
    // Cerrada, la sección en la que estás se sigue distinguiendo.
    expect(sectionButton("Movimientos")).toHaveAttribute("aria-current", "true");
    expect(sectionButton("Catálogos")).not.toHaveAttribute("aria-current");

    await userEvent.click(sectionButton("Sistema"));
    expect(sectionButton("Sistema")).toHaveAttribute("aria-expanded", "false");
  });

  it("al ir a otra pantalla, queda abierta la sección a la que fuiste", async () => {
    const { router } = await renderMenu(fullOwner(), "/movements/exits");

    await userEvent.click(sectionButton("Catálogos"));
    await userEvent.click(within(section("Catálogos")).getByRole("link", { name: "Servicios" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/catalog/services"));
    await waitFor(() =>
      expect(sectionButton("Catálogos")).toHaveAttribute("aria-expanded", "true"),
    );
    expect(sectionButton("Movimientos")).toHaveAttribute("aria-expanded", "false");
  });

  it("quien ve pocas opciones, como un cajero, tiene todo abierto y nada que cerrar", async () => {
    await renderMenu(cashier());

    expect(linkNames(menuNow())).toEqual([
      "Panel",
      "Venta",
      "Cotización",
      "Historial",
      "Cierre de turno",
      "Productos",
      "Servicios",
    ]);
    expect(within(menuNow()).queryByRole("button")).not.toBeInTheDocument();
  });

  it("contraído a íconos se ven todas las opciones: no hay títulos con qué abrirlas", async () => {
    await renderMenu(fullOwner());

    await userEvent.click(screen.getByRole("button", { name: "Abrir o cerrar el menú" }));

    expect(linkNames(menuNow())).toContain("Productos");
    expect(linkNames(menuNow())).toContain("Mi plan");
    // El nombre sale al pasar el mouse: sin él, un ícono solo es una adivinanza.
    expect(within(menuNow()).getByRole("link", { name: "Productos" })).toHaveAttribute(
      "title",
      "Productos",
    );
  });
});

describe("una sola opción encendida (F10-MENU)", () => {
  const activeLinks = () =>
    within(menuNow())
      .getAllByRole("link")
      .filter((link) => link.getAttribute("aria-current") === "page")
      .map((link) => link.getAttribute("aria-label"));

  it.each([
    ["/expenses/categories", "Categorías de gastos"],
    ["/expenses/new", "Gastos"],
    ["/pos/quotes", "Cotización"],
    ["/reports/margins", "Reportes"],
    ["/catalog/products/quick", "Productos"],
    ["/catalog/product-models/new", "Productos"],
    ["/medical-clinic/patients/new", "Atender paciente"],
  ])("en %s se enciende «%s» y nada más", async (path, name) => {
    await renderMenu(fullOwner(), path);

    expect(activeLinks()).toEqual([name]);
  });

  /**
   * BARRERA: toda pantalla con menú enciende algo. Con las secciones cerradas,
   * una pantalla que no enciende nada deja a la persona sin saber dónde está.
   * El tipo de `SCREEN_PLACES` obliga a declarar cada ruta; aquí, que la opción
   * declarada exista en el menú.
   */
  it("toda pantalla con menú enciende su opción", async () => {
    const { menuLinks } = await import("@/lib/nav/menu");
    const { SCREEN_PLACES } = await import("@/lib/nav/trail");
    const { useMenu } = await import("@/lib/nav/use-menu");
    let menu: ReturnType<typeof useMenu> | undefined;
    function Probe() {
      menu = useMenu();
      return null;
    }
    useAuthStore.getState().setAuth("jwt-demo", fullOwner({ isPlatformAdmin: true }));
    render(
      <I18nextProvider i18n={createI18n()}>
        <QueryClientProvider client={createQueryClient()}>
          <Probe />
        </QueryClientProvider>
      </I18nextProvider>,
    );

    // Mi perfil se abre desde el nombre, no desde el menú; y un documento cuelga
    // de la lista de su tipo, que se sabe al cargarlo.
    const withoutLink = ["/profile", "/movements/documents/$documentId"];
    const options = menu ? menuLinks(menu).map((link) => link.to) : [];
    const lost = Object.entries(SCREEN_PLACES)
      .filter(([path, place]) => place !== "outside" && !withoutLink.includes(path))
      .map(([path, place]) => (typeof place === "object" ? place.under : path.replace(/\/$/, "")))
      .filter((option) => option === null || !options.includes(option));

    expect({ pantallasSinOpcion: lost }).toEqual({ pantallasSinOpcion: [] });
  });
});

describe("el menú recuerda si lo contrajiste (F10-MENU)", () => {
  it("contraído, sigue contraído al volver a entrar; y completo, completo", async () => {
    await renderMenu(cashier());
    const toggle = () => screen.getByRole("button", { name: "Abrir o cerrar el menú" });

    await userEvent.click(toggle());
    cleanup();
    await renderMenu(cashier());
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(within(menuNow()).queryByText("Panel")).not.toBeInTheDocument();

    await userEvent.click(toggle());
    cleanup();
    await renderMenu(cashier());
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
  });
});

describe("el buscador del menú (F10-MENU)", () => {
  /** Lo que se lee en cada resultado: la opción y, si la tiene, su sección. */
  const results = () =>
    within(menuNow())
      .queryAllByRole("link")
      .map((link) => link.textContent);

  it("encuentra por otras palabras: «lote» lleva a Próximos a vencer", async () => {
    await renderMenu(fullOwner());

    await userEvent.type(search(), "lote");

    expect(results()).toEqual(["Próximos a vencerMovimientos"]);
    // Las secciones se guardan mientras buscas.
    expect(within(menuNow()).queryByRole("group")).not.toBeInTheDocument();
  });

  it("encuentra los reportes, que no están en el menú: «margen»", async () => {
    await renderMenu(fullOwner());

    await userEvent.type(search(), "margen");

    expect(results()).toEqual(["Costo contra precioReportes"]);
    expect(within(menuNow()).getByRole("link")).toHaveAttribute("href", "/reports/margins");
  });

  it("no pide acentos ni mayúsculas", async () => {
    await renderMenu(fullOwner());

    await userEvent.type(search(), "CATEGORIAS de g");

    expect(results()).toEqual(["Categorías de gastosCompras y gastos"]);
  });

  it("lo que está en Mi perfil también se encuentra", async () => {
    await renderMenu(cashier());

    await userEvent.type(search(), "contraseña");

    expect(within(menuNow()).getByRole("link", { name: /Mi perfil/ })).toHaveAttribute(
      "href",
      "/profile",
    );
  });

  it("solo encuentra lo que esa persona puede abrir", async () => {
    await renderMenu(cashier());

    await userEvent.type(search(), "margen");

    expect(results()).toEqual([]);
    expect(within(menuNow()).getByRole("status")).toHaveTextContent(
      "Nada en el menú coincide con «margen».",
    );
  });

  it("Enter abre el primero y el menú vuelve a sus secciones", async () => {
    const { router } = await renderMenu(fullOwner());

    await userEvent.type(search(), "margen{Enter}");

    await waitFor(() => expect(router.state.location.pathname).toBe("/reports/margins"));
    await waitFor(() => expect(search()).toHaveValue(""));
    expect(sectionNames()).toContain("Punto de venta");
  });

  it("Enter sin nada escrito, o sin resultados, no va a ningún lado", async () => {
    const { router } = await renderMenu(fullOwner());

    await userEvent.type(search(), "{Enter}");
    await userEvent.type(search(), "zzz{Enter}");

    expect(router.state.location.pathname).toBe("/dashboard");
  });

  it("Escape y la ✕ borran lo escrito", async () => {
    await renderMenu(fullOwner());

    await userEvent.type(search(), "lote{Escape}");
    expect(search()).toHaveValue("");

    await userEvent.type(search(), "lote");
    await userEvent.click(screen.getByRole("button", { name: "Borrar la búsqueda" }));
    expect(search()).toHaveValue("");
    expect(search()).toHaveFocus();
  });

  it("lo que el plan no incluye sale con candado y abre los planes", async () => {
    await renderMenu(
      fullOwner({
        subscription: {
          ...SUBSCRIPTION_PLUS,
          features: { ...SUBSCRIPTION_PLUS.features, lots: false },
        },
      }),
    );

    await userEvent.type(search(), "lote{Enter}");

    expect(within(menuNow()).getByRole("button", { name: /Próximos a vencer/ })).toBeVisible();
    expect(useBillingStore.getState().plansModalOpen).toBe(true);
  });

  it("contraído, la lupa abre el menú y deja el cursor en el buscador", async () => {
    await renderMenu(fullOwner());
    await userEvent.click(screen.getByRole("button", { name: "Abrir o cerrar el menú" }));

    await userEvent.click(screen.getByRole("button", { name: "Buscar en el menú" }));

    expect(search()).toHaveFocus();
  });
});

describe("el menú en el celular (F10-MENU)", () => {
  const toggle = () => screen.getByRole("button", { name: "Abrir o cerrar el menú" });

  it("empieza cerrado aunque en la computadora se haya quedado completo", async () => {
    fakeScreen(false);
    await renderMenu(cashier());

    expect(toggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("abrirlo y cerrarlo no cambia lo que recuerda la computadora", async () => {
    fakeScreen(false);
    await renderMenu(cashier());
    await userEvent.click(toggle());
    await userEvent.click(toggle());
    cleanup();

    fakeScreen(true);
    await renderMenu(cashier());
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
  });

  it("elegir la opción en la que ya estás también lo cierra", async () => {
    fakeScreen(false);
    await renderMenu(cashier());
    await userEvent.click(toggle());

    await userEvent.click(within(menuNow()).getByRole("link", { name: "Panel" }));

    expect(toggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("no pone el cursor en el buscador: el teclado taparía las opciones", async () => {
    fakeScreen(false);
    await renderMenu(cashier());
    await userEvent.click(toggle());

    expect(search()).not.toHaveFocus();
  });
});
