import { BUSINESS_TYPES, businessTypeHasTrait } from "@sellpoint/shared";
import { createI18n } from "@/i18n";
import { usesVariantsHintKeys } from "./labels";

/**
 * La ayuda de «Usar modelos con tallas y colores» cambia con el tipo de negocio
 * (Carlos, 2026-12-13): primero se busca el texto de ese tipo y, si no tiene
 * uno propio, sale el general. El código no compara ningún tipo.
 */
describe("usesVariantsHintKeys", () => {
  const i18n = createI18n();
  const hint = (type: Parameters<typeof usesVariantsHintKeys>[0], lng: "es" | "en") =>
    i18n.t(usesVariantsHintKeys(type), { lng });
  const general = (lng: "es" | "en") => i18n.t("onboarding.step1.usesVariantsHint", { lng });

  it.each(["es", "en"] as const)(
    "en %s, cada tipo que vende modelos tiene su propio texto, y ninguno se repite",
    (lng) => {
      const types = BUSINESS_TYPES.filter((type) => businessTypeHasTrait(type, "sellsVariants"));
      const hints = types.map((type) => hint(type, lng));
      expect(new Set([...hints, general(lng)]).size).toBe(types.length + 1);
    },
  );

  it("un tipo sin texto propio, o sin elegir, recibe el general, nunca la clave cruda", () => {
    expect(hint("pharmacy", "es")).toBe(general("es"));
    expect(hint("", "es")).toBe(general("es"));
    expect(general("es")).toMatch(/^Das de alta un modelo/);
  });
});
