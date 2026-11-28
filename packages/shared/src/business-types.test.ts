import { describe, expect, it } from "vitest";
import {
  BUSINESS_TYPES,
  BUSINESS_TYPES_BY_COUNTRY,
  businessTypeHasTrait,
  businessTypeSchema,
  businessTypesFor,
} from "./business-types";

/**
 * F10-BIZTYPE-01 — el tipo de negocio es un dato del PERFIL, como el país.
 * Una lista general de códigos estables y, por país, cuáles se muestran y en
 * qué orden. El código nunca pregunta por un tipo: pregunta por un rasgo.
 */
describe("tipos de negocio (F10-BIZTYPE-01)", () => {
  it("la lista general tiene los doce códigos aprobados, en el orden de la tabla", () => {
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

    it("no pasa de doce opciones", () => {
      expect(list?.length).toBeLessThanOrEqual(12);
    });
  });

  it("México, Canadá y Estados Unidos tienen su propia lista", () => {
    expect(Object.keys(BUSINESS_TYPES_BY_COUNTRY).sort()).toEqual(["CA", "MX", "US"]);
  });

  it("México muestra sus diez giros y «Otro», en el orden aprobado", () => {
    expect(businessTypesFor("MX")).toEqual([
      "grocery",
      "restaurant",
      "cafe",
      "pharmacy",
      "stationery",
      "hardware",
      "bakery",
      "fresh_food",
      "clothing",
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

  it("sin tipo, o con un código desconocido, no hay rasgos", () => {
    expect(businessTypeHasTrait(null, "tableService")).toBe(false);
    expect(businessTypeHasTrait(undefined, "tableService")).toBe(false);
    expect(businessTypeHasTrait("bar", "tableService")).toBe(false);
    expect(businessTypeHasTrait("", "tableService")).toBe(false);
  });
});
