import { readFileSync } from "node:fs";
import { join } from "node:path";
import { allowReloadForBuild } from "./reload-once-per-build";

/**
 * F10-SCREENERR — el enrutador anota en la pestaña cada recarga que hizo por
 * un archivo perdido, para no recargar sin fin. Safari dice lo mismo sin
 * importar qué archivo falte: con la app instalada en un iPad, la segunda
 * actualización ya no recargaba y salía la pantalla de error.
 */
describe("allowReloadForBuild", () => {
  const SAFARI = "tanstack_router_reload:Importing a module script failed.";

  beforeEach(() => sessionStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("una versión nueva vuelve a tener su recarga", () => {
    allowReloadForBuild("aaa");
    sessionStorage.setItem(SAFARI, "1");
    sessionStorage.setItem("otra-cosa", "se queda");

    allowReloadForBuild("bbb");

    expect(sessionStorage.getItem(SAFARI)).toBeNull();
    expect(sessionStorage.getItem("otra-cosa")).toBe("se queda");
  });

  it("la misma versión no: si el archivo falta de verdad, no recarga sin fin", () => {
    allowReloadForBuild("aaa");
    sessionStorage.setItem(SAFARI, "1");

    allowReloadForBuild("aaa");

    expect(sessionStorage.getItem(SAFARI)).toBe("1");
  });

  it("sin almacenamiento en la pestaña, la app arranca igual", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denegado", "SecurityError");
    });

    expect(() => allowReloadForBuild("aaa")).not.toThrow();
  });

  it("main.tsx lo corre al arrancar, con el build publicado", () => {
    const main = readFileSync(join(__dirname, "../main.tsx"), "utf-8");

    expect(main).toMatch(/allowReloadForBuild\(import\.meta\.env\.VITE_APP_BUILD/);
  });
});
