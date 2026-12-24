import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Package } from "lucide-react";
import en from "@/i18n/en/common.json";
import es from "@/i18n/es/common.json";
import { type MenuSearchEntry, searchMenu } from "./menu";

/** F10-MENU — en qué orden salen los resultados del buscador del menú. */
const entry = (label: string, context: string | null = null, keywords = ""): MenuSearchEntry => ({
  to: `/${label}`,
  label,
  context,
  keywords,
  icon: Package,
  locked: false,
});

const labels = (entries: MenuSearchEntry[], query: string) =>
  searchMenu(entries, query).map((found) => found.label);

describe("searchMenu (F10-MENU)", () => {
  it("primero lo que empieza así, luego otra palabra del nombre y al final lo demás", () => {
    const entries = [
      entry("Entradas", "Movimientos", "existencias, venta de mostrador"),
      entry("Reporte de ventas", "Reportes"),
      entry("Venta", "Punto de venta"),
    ];

    expect(labels(entries, "vent")).toEqual(["Venta", "Reporte de ventas", "Entradas"]);
  });

  it("con dos palabras, tienen que estar las dos", () => {
    const entries = [entry("Órdenes de compra", "Compras y gastos"), entry("Compras", "Compras")];

    expect(labels(entries, "orden compra")).toEqual(["Órdenes de compra"]);
  });

  it("el nombre de la sección trae sus opciones", () => {
    const entries = [entry("Usuarios", "Sistema"), entry("Venta", "Punto de venta")];

    expect(labels(entries, "sistema")).toEqual(["Usuarios"]);
  });

  it("una palabra clave cuenta desde su inicio: «iva» no trae «Privado»", () => {
    const entries = [entry("Privado"), entry("Impuestos cobrados", null, "iva")];

    // El nombre sí se busca por dentro, pero va después de quien empieza así.
    expect(labels(entries, "iva")).toEqual(["Impuestos cobrados", "Privado"]);
    expect(labels([entry("Notas", null, "privado")], "iva")).toEqual([]);
  });

  it("sin nada escrito no hay resultados", () => {
    expect(labels([entry("Venta")], "   ")).toEqual([]);
  });
});

/** Las palabras del buscador: que ninguna pantalla se quede sin las suyas en un idioma. */
describe("las palabras clave del buscador (F10-MENU)", () => {
  it("cada clave que usa el buscador existe en español y en inglés, y ninguna sobra", () => {
    const source = readFileSync(join(__dirname, "use-menu-search.ts"), "utf8");
    const used = [
      ...[...source.matchAll(/"\/[^"]*": "(\w+)"/g)].map((match) => match[1]),
      ...[...source.matchAll(/keywordsOf\("(\w+)"\)/g)].map((match) => match[1]),
    ].sort();

    expect(used.length).toBeGreaterThan(30);
    expect(Object.keys(es.layout.menuSearch.keywords).sort()).toEqual(used);
    expect(Object.keys(en.layout.menuSearch.keywords).sort()).toEqual(used);
  });
});
