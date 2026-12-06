import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MODULE_KEYS } from "@sellpoint/shared";

/**
 * F9-RECEP-23 — barrera de FUENTE de la ley 16 de la Fase 9: el núcleo no
 * importa NADA de un módulo vertical.
 *
 * Con el punto de extensión de la venta (ley 31) la tentación es obvia: el día
 * que haga falta «un detalle más» de Recepción en la caja, importarlo es una
 * línea. Esa línea es la que vuelve al núcleo dependiente de cada vertical, y
 * ninguna prueba de comportamiento la ve: la venta funciona igual. Esta sí.
 *
 * Nació vigilando solo el POS. El 2026-12-06 se extendió a inventario,
 * reportes, productos y catálogos (pedido de Carlos), cuando se vio que el PDF
 * de los documentos de inventario y el del cierre de turno tomaban sus
 * funciones de `medical-clinic/medical-pdf-blocks`: nadie lo notó porque esta
 * barrera no miraba esas carpetas. Esas funciones viven ahora en `common/pdf`.
 *
 * Se arma el nombre de la CARPETA de cada módulo desde `MODULE_KEYS` (con
 * guion: `medical_clinic` vive en `medical-clinic/`), así que un vertical
 * nuevo queda vigilado sin tocar este archivo.
 *
 * Las pruebas (`.spec.ts`) no se revisan: pueden cruzar módulos para verificar
 * un contrato compartido —`catalogs/code-contract.spec.ts` revisa el código de
 * los estudios del consultorio—. La ley es del código que se despliega.
 */
const MODULES_DIR = __dirname;

/** Las carpetas del núcleo: ningún giro puede volverse su dependencia. */
const NUCLEO = ["pos", "inventory", "reports", "products", "catalogs"];

function fuentes(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const ruta = join(dir, entry.name);
    if (entry.isDirectory()) return fuentes(ruta);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".spec.ts") ? [ruta] : [];
  });
}

const carpetas = MODULE_KEYS.map((key) => key.replaceAll("_", "-"));

describe.each(NUCLEO)("%s no importa módulos verticales (ley 16)", (nucleo) => {
  const archivos = fuentes(join(MODULES_DIR, nucleo));

  it("hay fuentes que revisar (si esto falla, la barrera no está mirando nada)", () => {
    expect(archivos.length).toBeGreaterThan(5);
  });

  it("ningún import apunta a la carpeta de un módulo vertical", () => {
    const infractores = archivos.flatMap((ruta) => {
      const texto = readFileSync(ruta, "utf8");
      const imports = [...texto.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1] ?? "");
      return imports
        .filter((destino) =>
          carpetas.some((c) => destino.includes(`/${c}/`) || destino.endsWith(`/${c}`)),
        )
        .map((destino) => `${ruta.slice(MODULES_DIR.length + 1)} → ${destino}`);
    });

    expect(infractores).toEqual([]);
  });
});
