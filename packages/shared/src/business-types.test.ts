import { describe, expect, it } from "vitest";
import {
  BUSINESS_TYPES,
  BUSINESS_TYPES_BY_COUNTRY,
  businessTypeFilterSchema,
  businessTypeHasTrait,
  businessTypeSchema,
  businessTypesFor,
  NO_BUSINESS_TYPE,
  toBusinessType,
} from "./business-types";

/**
 * F10-BIZTYPE-01 — el tipo de negocio es un dato del PERFIL, como el país.
 * Una lista general de códigos estables y, por país, cuáles se muestran y en
 * qué orden. El código nunca pregunta por un tipo: pregunta por un rasgo.
 */
describe("tipos de negocio (F10-BIZTYPE-01)", () => {
  it("la lista general tiene los trece códigos aprobados, en el orden de la tabla", () => {
    expect(BUSINESS_TYPES).toEqual([
      "restaurant",
      "cafe",
      "bakery",
      "grocery",
      "convenience",
      "fresh_food",
      "pharmacy",
      "stationery",
      "hardware",
      "clothing",
      "cosmetics",
      "beauty",
      "other",
    ]);
  });

  it("businessTypeSchema acepta solo códigos de la lista general", () => {
    expect(businessTypeSchema.parse("restaurant")).toBe("restaurant");
    expect(businessTypeSchema.parse("other")).toBe("other");
    expect(businessTypeSchema.safeParse("bar").success).toBe(false);
    expect(businessTypeSchema.safeParse("").success).toBe(false);
    expect(businessTypeSchema.safeParse("Restaurant").success).toBe(false);
  });

  describe.each(Object.entries(BUSINESS_TYPES_BY_COUNTRY))("la lista de %s", (_country, list) => {
    it("usa solo códigos de la lista general", () => {
      for (const code of list ?? []) expect(BUSINESS_TYPES).toContain(code);
    });

    it("no repite ningún código", () => {
      expect(new Set(list).size).toBe(list?.length);
    });

    it("termina en «Otro»", () => {
      expect(list?.at(-1)).toBe("other");
    });

    // El tope era doce hasta que llegó «Cosméticos y perfumería» (2026-12-13), que
    // México necesitaba: sin ese tipo, la tienda no encendía los modelos por tono.
    it("no pasa de trece opciones", () => {
      expect(list?.length).toBeLessThanOrEqual(13);
    });
  });

  it("México, Canadá y Estados Unidos tienen su propia lista", () => {
    expect(Object.keys(BUSINESS_TYPES_BY_COUNTRY).sort()).toEqual(["CA", "MX", "US"]);
  });

  it("México muestra sus doce giros y «Otro», en el orden aprobado", () => {
    expect(businessTypesFor("MX")).toEqual([
      "grocery",
      "convenience",
      "restaurant",
      "cafe",
      "pharmacy",
      "stationery",
      "hardware",
      "bakery",
      "fresh_food",
      "clothing",
      "cosmetics",
      "beauty",
      "other",
    ]);
  });

  it("Canadá y Estados Unidos muestran sus nueve giros y «Other», en el orden aprobado", () => {
    const northAmerica = [
      "restaurant",
      "cafe",
      "bakery",
      "convenience",
      "grocery",
      "pharmacy",
      "hardware",
      "clothing",
      "beauty",
      "other",
    ];
    expect(businessTypesFor("CA")).toEqual(northAmerica);
    expect(businessTypesFor("US")).toEqual(northAmerica);
  });

  it("un país sin lista propia, o sin país, recibe la lista general", () => {
    expect(businessTypesFor("ES")).toEqual(BUSINESS_TYPES);
    expect(businessTypesFor("CO")).toEqual(BUSINESS_TYPES);
    expect(businessTypesFor(null)).toEqual(BUSINESS_TYPES);
    expect(businessTypesFor(undefined)).toEqual(BUSINESS_TYPES);
  });

  it("restaurant y cafe atienden en mesa; pharmacy y other no", () => {
    expect(businessTypeHasTrait("restaurant", "tableService")).toBe(true);
    expect(businessTypeHasTrait("cafe", "tableService")).toBe(true);
    expect(businessTypeHasTrait("pharmacy", "tableService")).toBe(false);
    expect(businessTypeHasTrait("other", "tableService")).toBe(false);
  });

  /**
   * F10-VARIANT-01 — a quién se le OFRECE el módulo de modelos con variantes
   * (Carlos, 2026-12-06): a la ropa y calzado y a la ferretería, por sus
   * tallas, colores y medidas; y desde el 2026-12-13, a los cosméticos, por
   * sus tonos. El módulo es genérico; el rasgo solo decide a
   * quién se le ofrece en el asistente.
   */
  it("clothing, hardware y cosmetics venden modelos con variantes; pharmacy, beauty y restaurant no", () => {
    expect(businessTypeHasTrait("clothing", "sellsVariants")).toBe(true);
    expect(businessTypeHasTrait("hardware", "sellsVariants")).toBe(true);
    expect(businessTypeHasTrait("cosmetics", "sellsVariants")).toBe(true);
    expect(businessTypeHasTrait("pharmacy", "sellsVariants")).toBe(false);
    expect(businessTypeHasTrait("beauty", "sellsVariants")).toBe(false);
    expect(businessTypeHasTrait("restaurant", "sellsVariants")).toBe(false);
    expect(BUSINESS_TYPES.filter((type) => businessTypeHasTrait(type, "sellsVariants"))).toEqual([
      "hardware",
      "clothing",
      "cosmetics",
    ]);
    expect(businessTypeHasTrait(null, "sellsVariants")).toBe(false);
  });

  it("atender en mesa sigue siendo solo de restaurant y cafe", () => {
    expect(BUSINESS_TYPES.filter((type) => businessTypeHasTrait(type, "tableService"))).toEqual([
      "restaurant",
      "cafe",
    ]);
  });

  it("sin tipo, o con un código desconocido, no hay rasgos", () => {
    expect(businessTypeHasTrait(null, "tableService")).toBe(false);
    expect(businessTypeHasTrait(undefined, "tableService")).toBe(false);
    expect(businessTypeHasTrait("bar", "tableService")).toBe(false);
    expect(businessTypeHasTrait("", "tableService")).toBe(false);
  });

  it("toBusinessType lee lo guardado: un código de la lista sale tal cual; lo demás, sin tipo", () => {
    expect(toBusinessType("cafe")).toBe("cafe");
    expect(toBusinessType(null)).toBeNull();
    expect(toBusinessType(undefined)).toBeNull();
    expect(toBusinessType("taqueria")).toBeNull();
  });

  it("el filtro del backoffice acepta un código o «sin tipo», y nada más (F10-BIZTYPE-04)", () => {
    expect(NO_BUSINESS_TYPE).toBe("none");
    expect(BUSINESS_TYPES).not.toContain(NO_BUSINESS_TYPE);
    expect(businessTypeFilterSchema.parse("pharmacy")).toBe("pharmacy");
    expect(businessTypeFilterSchema.parse("none")).toBe("none");
    expect(businessTypeFilterSchema.safeParse("taqueria").success).toBe(false);
  });
});
