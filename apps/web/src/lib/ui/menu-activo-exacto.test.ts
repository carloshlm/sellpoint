import { readFileSync } from "node:fs";
import { join } from "node:path";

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
 * al router, y cuál se enciende lo dice `SCREEN_PLACES` (F10-TRAIL), ruta por
 * ruta. Que se encienda una sola lo prueba, pantalla por pantalla,
 * `components/layout/side-menu.test.tsx`.
 */
const MENU = join(__dirname, "../../components/layout/side-menu.tsx");

describe("resaltado del menú (LEY de navegación)", () => {
  it("el menú tiene un solo <Link>, y pide coincidencia exacta", () => {
    const links = readFileSync(MENU, "utf8").split("<Link\n").slice(1);

    expect(links).toHaveLength(1);
    expect(links[0]).toContain("activeOptions={{ exact: true }}");
  });
});
