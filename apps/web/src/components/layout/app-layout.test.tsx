import { readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";
import { type AuthUser, useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";

/**
 * BARRERA de layout: el contenedor del contenido puede ENCOGER.
 *
 * **Honestidad sobre su alcance (medido en navegador, 2026-08-20):** esto NO
 * es lo que arregla un desborde en celular hoy. Se midió la estructura real
 * con el CSS del proyecto a 390 px, con `min-w-0` y sin él: el `<main>` da 390
 * en los dos casos. La razón es que `main` es hijo de un flex COLUMNA, y ahí
 * `min-width: auto` no aplica al eje horizontal — el `min-w-0` que de verdad
 * importa ya lo tiene la columna (hijo del flex raíz, que sí es fila).
 *
 * Entonces, ¿para qué la barrera? Porque el día que alguien convierta esa
 * columna en fila, o mueva el `<main>` bajo otro flex horizontal, el
 * `min-width: auto` VUELVE a aplicar y la página entera se desborda de nuevo:
 * el `<main>` se niega a ser más angosto que su tabla más ancha. Es un
 * guardarraíl contra una refactorización futura, no un parche de hoy.
 *
 * La lección ya estaba escrita en `routes/catalog.schema.tsx` para las
 * tarjetas del grid: el conocimiento existía, la barrera no.
 */
const LAYOUT = join(__dirname, "app-layout.tsx");

describe("layout que encoge (LEY de responsive)", () => {
  it("el <main> del layout puede encoger: sin min-w-0 la página se desborda", () => {
    const contenido = readFileSync(LAYOUT, "utf-8");
    // `<main` a principio de etiqueta, no la palabra suelta: el propio
    // comentario del archivo la menciona y agarrarlo daría un falso rojo.
    const main = contenido.split("\n").find((linea) => /<main\s/.test(linea));

    expect(main).toBeDefined();
    expect(main).toContain("min-w-0");
  });

  /**
   * El contenedor de la columna también: es hijo del flex raíz.
   *
   * El selector busca un `<div` con `flex-1` y `flex-col`, no CUALQUIER línea
   * que los tenga: el 2026-08-22 el `<nav>` del menú ganó `flex-1 flex-col`
   * (para poder desplazarse) y, por estar antes en el archivo, se convirtió en
   * el primer match — este test se puso rojo señalando un elemento que no es
   * el que vigila. Un selector que agarra "la primera línea que se parezca"
   * mide lo que encuentra, no lo que le importa.
   */
  it("la columna que contiene header y main también encoge", () => {
    const contenido = readFileSync(LAYOUT, "utf-8");
    const columna = contenido
      .split("\n")
      .find(
        (linea) => /<div\s/.test(linea) && linea.includes("flex-1") && linea.includes("flex-col"),
      );

    expect(columna).toBeDefined();
    expect(columna).toContain("min-w-0");
  });

  /**
   * BLINDAJE, no diagnóstico. Carlos reportó que la página entera se desliza
   * de lado en su celular; se midió la estructura a 390 px con el CSS real y
   * NO se reprodujo, así que el elemento culpable sigue sin identificarse.
   *
   * En vez de un cuarto intento a ciegas, `overflow-x-hidden` en el `<main>`
   * hace la clase entera IMPOSIBLE: pase lo que pase adentro, la página no
   * arrastra el menú de lado. Es seguro porque todo lo ancho que tenemos
   * (las tablas) ya vive en su propia caja con scroll — nada queda
   * inaccesible, solo deja de empujar.
   *
   * Con una barra pegada abajo recorta con `clip` (F10-EXPIRED, 2026-12-25):
   * `hidden` vuelve al `<main>` su propia caja con scroll, y ahí la barra se
   * queda al final del contenido en vez de pegarse al borde de la pantalla.
   */
  it("el <main> no deja que la página se deslice de lado", () => {
    const contenido = readFileSync(LAYOUT, "utf-8");
    const main = contenido.split("\n").find((linea) => /<main\s/.test(linea));

    expect(main).toContain("overflow-x-hidden");
    expect(main).toContain("has-data-[slot=bottom-bar]:overflow-x-clip");
  });
});

/**
 * El logotipo del sidebar (Carlos, 2026-09-06).
 *
 * Dos archivos, uno por familia de tema, porque el logotipo es un círculo
 * MACIZO: el negro desaparece sobre un sidebar oscuro y el blanco sobre uno
 * claro. Se resuelve con las dos variantes en el DOM y `dark:` decidiendo
 * cuál se ve — el tema se aplica con la clase `.dark` en <html>
 * (`lib/theme/apply-theme.ts`), no con `prefers-color-scheme`, así que
 * `<picture media>` no serviría.
 *
 * jsdom no calcula layout: acá se fija QUÉ está en el DOM y con qué nombre
 * accesible. Que se VEA bien se verifica en el navegador.
 */
const usuarioDemo = (): AuthUser => buildAuthUser({ tenant: buildTenantBlock({ id: "t1" }) });

async function renderLayout(usuario: AuthUser = usuarioDemo()) {
  useAuthStore.getState().setAuth("jwt-demo", usuario);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/dashboard"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return await screen.findByRole("complementary");
}

afterEach(() => {
  useAuthStore.getState().clearAuth();
  // El menú recuerda si se quedó contraído (F10-MENU).
  localStorage.clear();
});

/**
 * F6-RELEASE-04 — el pie del menú dice qué versión corre. El build no se
 * enseña ni al pasar el mouse (Carlos, 2026-12-24): a quien usa la aplicación
 * no le dice nada. Queda como dato en la página, para revisar una falla.
 */
describe("la versión al pie del menú (F6-RELEASE-04)", () => {
  it("expandido muestra v<versión> (0.0.0 en local), sin texto al pasar el mouse", async () => {
    const sidebar = await renderLayout();
    const version = within(sidebar).getByTestId("app-version");
    expect(version).toHaveTextContent("v0.0.0");
    expect(version).not.toHaveAttribute("title");
    expect(version).toHaveAttribute("data-build", "local");
  });
});

/** El orden de los grupos del menú: Punto de venta sube antes de Catálogos (Carlos, 2026-09-22). */
describe("el orden de los grupos del menú", () => {
  it("Backoffice, luego Punto de venta, luego Catálogos", async () => {
    const sidebar = await renderLayout(
      buildAuthUser({
        tenant: buildTenantBlock({ id: "t1" }),
        permissions: ["pos:sell", "products:read", "inventory:read"],
        isPlatformAdmin: true,
      }),
    );
    const grupos = within(sidebar)
      .getAllByRole("group")
      .map((grupo) => grupo.getAttribute("aria-label"));
    expect(
      grupos.filter((nombre) =>
        ["Backoffice", "Punto de venta", "Catálogos"].includes(nombre ?? ""),
      ),
    ).toEqual(["Backoffice", "Punto de venta", "Catálogos"]);
    // Y Movimientos sigue después de Catálogos: solo subió la caja.
    expect(grupos.indexOf("Movimientos")).toBeGreaterThan(grupos.indexOf("Catálogos"));
  });

  /**
   * F10-TIPS-REG S11 (Carlos, 2026-12-01): «El menú de restaurante está muy
   * abajo, puedes ponerlo debajo del bloque de punto de Venta y antes de
   * Catálogos». Solo sube el restaurante: los demás módulos (Compras aquí)
   * siguen en su bloque, después de Movimientos.
   */
  it("Restaurante va entre Punto de venta y Catálogos; los demás módulos no se mueven", async () => {
    const sidebar = await renderLayout(
      buildAuthUser({
        tenant: buildTenantBlock({ id: "t1", usesRestaurant: true }),
        permissions: [
          "pos:sell",
          "products:read",
          "inventory:read",
          "restaurant:read",
          "purchases:read",
        ],
        subscription: { ...SUBSCRIPTION_PLUS, modules: ["restaurant", "purchases"] },
      }),
    );
    const grupos = within(sidebar)
      .getAllByRole("group")
      .map((grupo) => grupo.getAttribute("aria-label"));
    expect(
      grupos.filter((nombre) =>
        ["Punto de venta", "Restaurante", "Catálogos"].includes(nombre ?? ""),
      ),
    ).toEqual(["Punto de venta", "Restaurante", "Catálogos"]);
    expect(grupos.indexOf("Compras")).toBeGreaterThan(grupos.indexOf("Movimientos"));
  });

  /**
   * Los títulos de sección («Punto de venta», «Catálogos»…) se pintaban con
   * `text-muted-foreground`, el gris del CONTENIDO: sobre un menú oscuro
   * (SellPointy, Cabina, Carbón) casi no se veían. Un título del menú toma
   * su color del menú, y cada tema decide cuál con `--sidebar-section`
   * (Carlos, 2026-09-26: en SellPointy es el amarillo de la marca).
   */
  it("los títulos de sección toman su color del menú, no del contenido", async () => {
    const sidebar = await renderLayout(
      buildAuthUser({
        tenant: buildTenantBlock({ id: "t1" }),
        permissions: ["pos:sell", "products:read", "inventory:read"],
      }),
    );
    const titulos = Array.from(sidebar.querySelectorAll("span.uppercase"));
    expect(titulos.length).toBeGreaterThan(0);
    for (const titulo of titulos) {
      expect(titulo.className).toContain("text-sidebar-section");
      expect(titulo.className).not.toContain("text-muted-foreground");
    }
  });
});

describe("el logotipo del sidebar", () => {
  it("expandido: la palabra «SellPointy» y el logotipo a la derecha del recuadro", async () => {
    const sidebar = await renderLayout();
    const encabezado = within(sidebar).getByTestId("sidebar-brand");

    expect(within(encabezado).getByText("SellPointy")).toBeVisible();
    // `justify-between` es lo que manda el logotipo al extremo derecho.
    expect(encabezado.className).toContain("justify-between");
    expect(within(encabezado).getAllByRole("presentation", { hidden: true }).length).toBe(2);
  });

  it("contraído: el logotipo REEMPLAZA a «SP», y con nombre accesible", async () => {
    const sidebar = await renderLayout();
    const usuario = userEvent.setup();

    await usuario.click(screen.getByRole("button", { name: "Abrir o cerrar el menú" }));

    const encabezado = within(sidebar).getByTestId("sidebar-brand");
    expect(within(encabezado).queryByText("SP")).not.toBeInTheDocument();
    expect(within(encabezado).queryByText("SellPointy")).not.toBeInTheDocument();
    // Sin texto al lado, el logotipo deja de ser decorativo y NOMBRA la marca.
    expect(within(encabezado).getAllByAltText("SellPointy")).toHaveLength(2);
  });

  it("cada tema tiene su archivo: el claro se esconde en oscuro y al revés", async () => {
    const sidebar = await renderLayout();
    const encabezado = within(sidebar).getByTestId("sidebar-brand");
    const logos = within(encabezado).getAllByRole("presentation", { hidden: true });

    const claro = logos.find((l) => l.getAttribute("src")?.includes("logo-light"));
    const oscuro = logos.find((l) => l.getAttribute("src")?.includes("logo-dark"));
    expect(claro?.className).toContain("dark:hidden");
    expect(oscuro?.className).toContain("hidden");
    expect(oscuro?.className).toContain("dark:block");
  });
});

/**
 * El menú de usuario (Carlos, 2026-10-22).
 *
 * Con la piel de los temas, la barra superior lleva `backdrop-filter` y se
 * vuelve su propio contexto de apilamiento: el `z-50` del menú solo valía
 * DENTRO de ella, y las tarjetas del contenido (`position: relative`) lo
 * tapaban — «Cerrar sesión» incluido, en producción. jsdom no calcula capas:
 * la barrera fija la causa (la barra va por encima del contenido) y el
 * navegador verificó el efecto.
 */
describe("el menú de usuario", () => {
  it("la barra superior va por encima del contenido: si no, las tarjetas tapan el menú", () => {
    const lineas = readFileSync(LAYOUT, "utf-8").split("\n");
    const barra = lineas.findIndex((linea) => linea.includes('data-slot="topbar"'));
    const clases = lineas.slice(barra).find((linea) => linea.includes("className="));

    expect(barra).toBeGreaterThan(-1);
    expect(clases).toContain("relative");
    expect(clases).toContain("z-30");
  });

  it("el botón se llama por el nombre y el menú abre con el nombre completo y el correo", async () => {
    const user = userEvent.setup();
    await renderLayout();

    // El ícono de perfil y la flecha son decoración: el nombre accesible sigue siendo «Ana».
    await user.click(screen.getByRole("button", { name: "Ana" }));

    const menu = screen.getByRole("menu", { name: "Menú de usuario" });
    expect(within(menu).getByText("Ana Pérez")).toBeInTheDocument();
    expect(within(menu).getByText("ana@acme.mx")).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "Cerrar sesión" })).toBeInTheDocument();
  });
});
