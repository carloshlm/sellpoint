import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Package } from "lucide-react";
import { activeMenuLink, type Menu, type MenuLink } from "@/lib/nav/menu";

/**
 * BARRERA: un link del menú que es PREFIJO de otro exige `exact`.
 *
 * **El porqué, medido en producción (2026-08-22):** estando en `/pos/quotes`
 * quedaban DOS items resaltados a la vez — «Venta» y «Cotización». TanStack
 * Router marca un `<Link>` como activo cuando la ruta actual *empieza* con su
 * destino, así que `/pos` se enciende también en `/pos/quotes`, `/pos/sales` y
 * `/pos/close`. Dos items resaltados no es solo feo: el menú deja de responder
 * la única pregunta que tiene que responder, «¿dónde estoy?».
 *
 * **Qué cambió con F10-MENU (2026-12-24):** el menú ya no está escrito enlace
 * por enlace. Todos se pintan con UN `<Link>` que solo pide coincidencia exacta
 * al router, y la opción encendida la decide `activeMenuLink`: la más específica
 * que contiene la pantalla. La barrera cuida esas dos cosas, para cualquier
 * opción que se agregue; que se encienda una sola lo prueba, pantalla por
 * pantalla, `components/layout/side-menu.test.tsx`.
 */
const MENU = join(__dirname, "../../components/layout/side-menu.tsx");

const link = (to: string): MenuLink => ({ to, label: to, icon: Package, locked: false });

describe("resaltado del menú (LEY de navegación)", () => {
  it("el menú tiene un solo <Link>, y pide coincidencia exacta", () => {
    const links = readFileSync(MENU, "utf8").split("<Link\n").slice(1);

    expect(links).toHaveLength(1);
    expect(links[0]).toContain("activeOptions={{ exact: true }}");
  });

  it("entre dos opciones que contienen la pantalla, gana la más específica", () => {
    const menu: Menu = {
      top: [link("/reports")],
      sections: [{ key: "pos", label: "POS", links: [link("/pos"), link("/pos/quotes")] }],
    };

    expect(activeMenuLink(menu, "/pos/quotes")).toBe("/pos/quotes");
    expect(activeMenuLink(menu, "/pos/quotes/new")).toBe("/pos/quotes");
    expect(activeMenuLink(menu, "/pos")).toBe("/pos");
    expect(activeMenuLink(menu, "/reports/stock")).toBe("/reports");
    // Empezar igual no es estar dentro: `/posters` no es de `/pos`.
    expect(activeMenuLink(menu, "/posters")).toBeUndefined();
  });
});
