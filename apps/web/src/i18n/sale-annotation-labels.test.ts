import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * BARRERA — toda etiqueta de ANOTACIÓN que un módulo del API le devuelve a la
 * caja (ley 31 de la Fase 9) tiene texto en el web, en español y en inglés.
 *
 * **El bug que cierra (QA del restaurante, 2026-11-28):** la franja verde de
 * la caja decía «Venta VTA-000483 cobrada. restaurant.saleAnnotation.table 3».
 * El API mandaba la clave y la traducía en su ticket, pero el web no la tenía:
 * `t()` devuelve la clave tal cual cuando no existe. La caja no sabe de
 * módulos (ley 16), así que no puede saber qué claves le van a llegar; la
 * única red es comparar lo que el API MANDA con lo que el web DEFINE.
 *
 * **Por qué lee el código del API y no un mock:** la verdad de «qué etiquetas
 * existen» vive en los `labelKey` que escriben los hooks de cada módulo. Un
 * módulo nuevo con su anotación revienta ACÁ si se le olvida su texto en el
 * web, no en la caja con el cliente enfrente. Lee los literales
 * (`labelKey: "reception.saleAnnotation.turn"`) y las constantes en
 * MAYÚSCULAS (`labelKey: TABLE_LABEL_KEY`), que busca en todo el API.
 */
const RAIZ = join(__dirname, "../../../..");
const API_SRC = join(RAIZ, "apps/api/src");
const I18N_WEB = join(RAIZ, "apps/web/src/i18n");

/** El código del API que corre en producción: sin pruebas ni el cliente generado de Prisma. */
function fuentesDelApi(): Array<{ file: string; code: string }> {
  return (readdirSync(API_SRC, { recursive: true }) as string[])
    .map(String)
    .filter((file) => file.endsWith(".ts") && !/\.spec\.ts$|\.test\.ts$/.test(file))
    .filter((file) => !file.startsWith("generated"))
    .map((file) => ({ file, code: readFileSync(join(API_SRC, file), "utf8") }));
}

/** Cada `labelKey` que el API escribe en una anotación, con el archivo que la manda. */
function etiquetasDelApi(): Map<string, string> {
  const fuentes = fuentesDelApi();
  const constantes = new Map<string, string>();
  for (const { code } of fuentes) {
    for (const m of code.matchAll(/\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*"([^"]+)"/g)) {
      constantes.set(m[1] as string, m[2] as string);
    }
  }
  const etiquetas = new Map<string, string>();
  for (const { file, code } of fuentes) {
    for (const m of code.matchAll(/\blabelKey:\s*"([^"]+)"/g)) {
      etiquetas.set(m[1] as string, file);
    }
    for (const m of code.matchAll(/\blabelKey:\s*([A-Z][A-Z0-9_]*)\b/g)) {
      const nombre = m[1] as string;
      // Una constante que no se encuentra no se salta: se reporta como tal.
      etiquetas.set(constantes.get(nombre) ?? `<constante ${nombre} sin valor>`, file);
    }
  }
  return etiquetas;
}

/** El texto de `ns.a.b` en el catálogo del web de ese idioma, o `undefined`. */
function textoWeb(lang: "es" | "en", clave: string): unknown {
  const [ns, ...ruta] = clave.split(".");
  let catalogo: unknown;
  try {
    catalogo = JSON.parse(readFileSync(join(I18N_WEB, lang, `${ns}.json`), "utf8"));
  } catch {
    return undefined;
  }
  return ruta.reduce<unknown>(
    (actual, parte) =>
      typeof actual === "object" && actual !== null
        ? (actual as Record<string, unknown>)[parte]
        : undefined,
    catalogo,
  );
}

const etiquetas = etiquetasDelApi();

describe("anotaciones de venta: toda etiqueta que manda el API tiene texto en el web", () => {
  it("el escáner encuentra las etiquetas de verdad (no se volvió verde por vacío)", () => {
    expect([...etiquetas.keys()]).toEqual(
      expect.arrayContaining(["reception.saleAnnotation.turn", "restaurant.saleAnnotation.table"]),
    );
  });

  it.each([...etiquetas.entries()])(
    "«%s» (de %s) tiene texto en español y en inglés",
    (clave, file) => {
      for (const lang of ["es", "en"] as const) {
        const texto = textoWeb(lang, clave);
        expect(
          typeof texto,
          `falta ${clave} en apps/web/src/i18n/${lang}/ (la manda ${file})`,
        ).toBe("string");
        expect((texto as string).trim().length).toBeGreaterThan(0);
      }
    },
  );
});
