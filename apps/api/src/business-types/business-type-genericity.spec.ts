import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { BUSINESS_TYPES } from "@sellpoint/shared";

/**
 * F10-BIZTYPE-07 — la barrera de la LEY DE GENERICIDAD con su excepción
 * acotada (Carlos, 2026-11-27).
 *
 * El tipo de negocio es un dato del PERFIL, como el país, y el código nunca
 * pregunta «¿es restaurante?»: pregunta por un RASGO del tipo con
 * `businessTypeHasTrait(tipo, "tableService")`. Un `if (tenant.businessType
 * === "restaurant")` funciona hoy y es exactamente lo que vuelve al producto
 * un producto por giro; ninguna prueba de comportamiento lo ve. Esta sí.
 *
 * Recorre `apps/api/src`, `apps/web/src` y `packages/shared/src` y falla si
 * un archivo, fuera de `business-types.ts`, de los textos (JSON) y de las
 * pruebas:
 * - compara `businessType` (o `business_type` en SQL) contra un código de la
 *   lista con `===`, `!==`, `==`, `!=` o `=`;
 * - hace `switch` sobre `businessType`;
 * - pregunta `[…códigos…].includes(…businessType…)` (o `.has` de un `Set`);
 * - lee `BUSINESS_TYPE_TRAITS` directamente.
 *
 * Los códigos salen de `BUSINESS_TYPES`: un tipo nuevo queda vigilado sin
 * tocar este archivo. Compara contra `null`, contra `""` o contra otra
 * variable no cuenta: eso no es preguntar por un giro.
 */
const REPO = join(__dirname, "..", "..", "..", "..");
const RAICES = ["apps/api/src", "apps/web/src", "packages/shared/src"].map((r) => join(REPO, r));
const CONTRATO = join(REPO, "packages/shared/src/business-types.ts");

const CODIGO = `["'\`](?:${BUSINESS_TYPES.join("|")})["'\`]`;
const CAMPO = String.raw`\bbusiness(?:Type|_type)\b`;
const FORMAS_PROHIBIDAS: { nombre: string; patron: RegExp }[] = [
  {
    nombre: "compara businessType contra un código",
    patron: new RegExp(String.raw`${CAMPO}["'\]]?\s*\)?\s*(?:[!=]==?|<>|=)\s*${CODIGO}`),
  },
  {
    nombre: "compara un código contra businessType",
    patron: new RegExp(String.raw`${CODIGO}\s*[!=]==?\s*[\w$.?!()\[\]"']*${CAMPO}`),
  },
  { nombre: "switch sobre businessType", patron: new RegExp(String.raw`switch\s*\([^)]*${CAMPO}`) },
  {
    nombre: "una lista de códigos pregunta por businessType",
    patron: new RegExp(
      String.raw`\[[^\]]*${CODIGO}[^\]]*\]\s*\)?\s*\.(?:includes|has)\(\s*[^)]*${CAMPO}`,
    ),
  },
  { nombre: "lee BUSINESS_TYPE_TRAITS", patron: /\bBUSINESS_TYPE_TRAITS\b/ },
];

/** Quita los comentarios: la documentación puede nombrar lo prohibido para explicarlo. */
function sinComentarios(fuente: string): string {
  return fuente.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

/** Las formas prohibidas que trae un código fuente. */
function infraccionesDe(fuente: string): string[] {
  const codigo = sinComentarios(fuente);
  return FORMAS_PROHIBIDAS.filter(({ patron }) => patron.test(codigo)).map(({ nombre }) => nombre);
}

const ES_PRUEBA = /\.(?:spec|test|e2e-spec)\.tsx?$/;

function fuentes(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const ruta = join(dir, entry.name);
    if (entry.isDirectory()) {
      // El cliente de Prisma generado no es código nuestro.
      return entry.name === "generated" || entry.name === "node_modules" ? [] : fuentes(ruta);
    }
    if (!/\.tsx?$/.test(entry.name) || ES_PRUEBA.test(entry.name)) return [];
    return ruta === CONTRATO ? [] : [ruta];
  });
}

describe("la ley de genericidad: nadie pregunta por un tipo de negocio (F10-BIZTYPE-07)", () => {
  const archivos = RAICES.flatMap(fuentes);

  it("hay fuentes que revisar en los tres paquetes (si esto falla, la barrera no mira nada)", () => {
    for (const raiz of RAICES) {
      expect(archivos.filter((ruta) => ruta.startsWith(raiz)).length).toBeGreaterThan(20);
    }
  });

  it("ningún archivo fuera de business-types.ts compara businessType ni lee los rasgos", () => {
    const infractores = archivos.flatMap((ruta) =>
      infraccionesDe(readFileSync(ruta, "utf8")).map(
        (forma) => `${relative(REPO, ruta)}: ${forma}`,
      ),
    );

    expect(infractores).toEqual([]);
  });

  it.each([
    ['if (tenant.businessType === "restaurant") {}'],
    ["const mesa = user.tenant.businessType !== 'cafe';"],
    ['if ("pharmacy" === tenant?.businessType) {}'],
    ["switch (tenant.businessType) { default: }"],
    ['const enMesa = ["restaurant", "cafe"].includes(tenant.businessType ?? "");'],
    ['new Set(["bakery"]).has(fila.businessType)'],
    ["const r = BUSINESS_TYPE_TRAITS.tableService;"],
    ["SELECT 1 FROM tenants WHERE business_type = 'restaurant'"],
  ])("detecta la forma prohibida: %s", (muestra) => {
    expect(infraccionesDe(muestra)).not.toEqual([]);
  });

  it.each([
    ['businessTypeHasTrait(tenant.businessType, "tableService")'],
    ["if (tenant.businessType === null) {}"],
    ['if (values.businessType !== "") {}'],
    ["(fila.businessType ?? NO_BUSINESS_TYPE) === tipo"],
    ['// nunca escribas tenant.businessType === "restaurant": pregunta por un rasgo'],
    ["/** BUSINESS_TYPE_TRAITS se lee solo en business-types.ts */"],
    ['const url = "https://sellpointy.com"; // businessType === "cafe" no cuenta en un comentario'],
  ])("deja pasar lo permitido: %s", (muestra) => {
    expect(infraccionesDe(muestra)).toEqual([]);
  });
});
