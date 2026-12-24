import { buildPriceIndex, PRICE_RESULTS_LIMIT, searchPrices } from "./price-search";
import { snapshotProduct } from "./price-snapshot-fixture";

/**
 * F10-OFFLINE-03 — buscar en la copia. Las mismas reglas que el buscador de la
 * caja (`lookup.strategies.ts`): un código exacto corta la búsqueda y trae SU
 * presentación; lo demás es una lista para que una persona elija.
 */
const soap = snapshotProduct({
  id: "jabon",
  sku: "JAB-01",
  name: "Jabón de tocador Rosa",
  presentations: [
    { id: "pieza", name: "Pieza", factor: "1", barcode: "012345678905", code: null, price: "25" },
    { id: "caja", name: "Caja 12", factor: "12", barcode: null, code: "JABCAJA", price: "270" },
  ],
});
const shampoo = snapshotProduct({ id: "shampoo", sku: "SH-9", name: "Shampoo de rosas" });
const sneakers = snapshotProduct({
  id: "tenis",
  sku: "TENRUN-26-NEGRO",
  name: "Tenis Runner · 26 · Negro",
  model: { code: "TENRUN", name: "Tenis Runner" },
  variantValues: ["26", "Negro"],
});
const index = buildPriceIndex([shampoo, sneakers, soap]);

const ids = (text: string) => searchPrices(index, text).items.map((item) => item.product.id);

describe("searchPrices (F10-OFFLINE-03)", () => {
  it("encuentra por nombre sin importar acentos, mayúsculas ni orden, en orden alfabético", () => {
    expect(ids("jabon")).toEqual(["jabon"]);
    expect(ids("ROSA")).toEqual(["jabon", "shampoo"]);
    expect(ids("rosa tocador")).toEqual(["jabon"]);
    expect(ids("negro 26")).toEqual(["tenis"]);
  });

  it("una variante con nombre propio también sale por su talla o su color", () => {
    const renamed = buildPriceIndex([{ ...sneakers, sku: "X-1", name: "Tenis de correr" }, soap]);
    expect(searchPrices(renamed, "runner negro").items[0]?.product.id).toBe("tenis");
  });

  it("primero el que se llama así, luego los que empiezan así, aunque haya más de 50", () => {
    const names = ["Bidón de agua", "Agua mineral", "Agua"];
    const others = Array.from({ length: 60 }, (_, i) => `Aceite sin agua ${i}`);
    const crowded = buildPriceIndex(
      [...others, ...names].map((name, i) => snapshotProduct({ id: `${i}`, name })),
    );

    const { items, total } = searchPrices(crowded, "agua");

    expect(total).toBe(63);
    expect(items.slice(0, 3).map(({ product }) => product.name)).toEqual([
      "Agua",
      "Agua mineral",
      "Aceite sin agua 0",
    ]);
  });

  it("el SKU exacto corta la búsqueda; a medias, es una lista", () => {
    expect(searchPrices(index, " jab-01 ")).toMatchObject({ exact: true, total: 1 });
    expect(ids("jab-01")).toEqual(["jabon"]);
    expect(searchPrices(index, "jab-")).toMatchObject({ exact: false, total: 1 });
    expect(ids("TENRUN")).toEqual(["tenis"]);
  });

  it("el código de barras trae la presentación que lo lleva", () => {
    expect(searchPrices(index, "012345678905").items).toEqual([
      { product: soap, matchedPresentationId: "pieza" },
    ]);
  });

  it("encuentra el mismo código como lo escriba cada lector: UPC-A o EAN-13", () => {
    expect(ids("0012345678905")).toEqual(["jabon"]);
  });

  it("solo a los dígitos se les buscan otras escrituras: «JAB01» y «JAB-01» son dos SKU", () => {
    const lookalikes = buildPriceIndex([soap, snapshotProduct({ id: "otro", sku: "JAB02" })]);
    expect(searchPrices(lookalikes, "jab-02").items).toEqual([]);
  });

  it("el código interno de una presentación también", () => {
    expect(searchPrices(index, "jabcaja")).toMatchObject({
      exact: true,
      items: [{ matchedPresentationId: "caja" }],
    });
  });

  it("un código que no está no trae nada parecido", () => {
    expect(searchPrices(index, "7501055300075")).toEqual({ exact: false, total: 0, items: [] });
  });

  it("con menos de dos letras no busca", () => {
    expect(ids("j")).toEqual([]);
    expect(ids("  ")).toEqual([]);
  });

  it("enseña hasta el tope y dice cuántos hay en total", () => {
    const many = buildPriceIndex(
      Array.from({ length: PRICE_RESULTS_LIMIT + 7 }, (_, i) =>
        snapshotProduct({ id: `p${i}`, name: `Vela ${i}` }),
      ),
    );
    const result = searchPrices(many, "vela");
    expect(result.items).toHaveLength(PRICE_RESULTS_LIMIT);
    expect(result.total).toBe(PRICE_RESULTS_LIMIT + 7);
  });
});
