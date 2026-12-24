import { countryName } from "./country-name";

describe("countryName", () => {
  it("dice el país en el idioma de la interfaz", () => {
    expect(countryName("MX", "es")).toBe("México");
    expect(countryName("MX", "en")).toBe("Mexico");
  });

  it("sin país, nada; con un código raro, el código", () => {
    expect(countryName(null, "es")).toBeNull();
    expect(countryName("no-es-pais", "es")).toBe("no-es-pais");
  });
});
