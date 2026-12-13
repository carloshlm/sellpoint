import type { AuthUser } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { SUBSCRIPTION_PLUS } from "@/test/subscription-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { variantsOffered } from "./offer";

/**
 * F10-VARIANT-08 — a quién se le OFRECEN los modelos con tallas y colores en
 * Mi perfil: con el módulo en el plan (o pactado), y además un tipo con el
 * rasgo `sellsVariants` o el módulo ya encendido.
 */
const negocio = (opts: {
  businessType: AuthUser["tenant"]["businessType"];
  usesVariants?: boolean;
  modules?: AuthUser["subscription"]["modules"];
}): AuthUser =>
  buildAuthUser({
    tenant: buildTenantBlock({
      businessType: opts.businessType,
      usesVariants: opts.usesVariants ?? false,
    }),
    subscription: { ...SUBSCRIPTION_PLUS, modules: opts.modules ?? ["variants"] },
  });

describe("variantsOffered (F10-VARIANT-08)", () => {
  it("«Ropa y calzado», «Ferretería» y «Cosméticos y perfumería» con el módulo: sí", () => {
    expect(variantsOffered(negocio({ businessType: "clothing" }))).toBe(true);
    expect(variantsOffered(negocio({ businessType: "hardware" }))).toBe(true);
    expect(variantsOffered(negocio({ businessType: "cosmetics" }))).toBe(true);
  });

  it("una farmacia en Plus con el módulo apagado: no (mostrarlo a todo negocio del plan es el mutante)", () => {
    expect(variantsOffered(negocio({ businessType: "pharmacy" }))).toBe(false);
    expect(variantsOffered(negocio({ businessType: null }))).toBe(false);
  });

  it("una farmacia con el módulo ya encendido: sí (cambiar el tipo no apaga nada)", () => {
    expect(variantsOffered(negocio({ businessType: "pharmacy", usesVariants: true }))).toBe(true);
  });

  it("sin el módulo en el plan: no, aunque sea ropa o ya estuviera encendido", () => {
    expect(variantsOffered(negocio({ businessType: "clothing", modules: [] }))).toBe(false);
    expect(
      variantsOffered(negocio({ businessType: "pharmacy", usesVariants: true, modules: [] })),
    ).toBe(false);
  });

  it("tener las mesas no ofrece los modelos", () => {
    expect(variantsOffered(negocio({ businessType: "restaurant", modules: ["restaurant"] }))).toBe(
      false,
    );
  });
});
