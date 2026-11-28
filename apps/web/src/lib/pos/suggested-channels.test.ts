import { suggestedChannels, untakenSuggestions } from "./suggested-channels";

/**
 * F10-CHANNEL-08 — las sugerencias de la tarjeta «Canales de venta»: los
 * genéricos traducidos y las aplicaciones de reparto del país, que se
 * sugieren con «Transferencia» porque la plataforma deposita después.
 */
describe("suggestedChannels", () => {
  const t = (key: string) => key.replace("pos.channels.suggested.", "");

  it("México sugiere sus aplicaciones después de los genéricos", () => {
    const nombres = suggestedChannels("MX", t).map((s) => s.name);
    expect(nombres).toEqual([
      "counter",
      "dine_in",
      "takeout",
      "delivery",
      "Uber Eats",
      "Rappi",
      "DiDi Food",
    ]);
  });

  it("Canadá sugiere las suyas; un país sin lista, solo Uber Eats", () => {
    expect(
      suggestedChannels("CA", t)
        .filter((s) => s.kind === "delivery_app")
        .map((s) => s.name),
    ).toEqual(["Uber Eats", "DoorDash", "SkipTheDishes"]);
    expect(
      suggestedChannels(null, t)
        .filter((s) => s.kind === "delivery_app")
        .map((s) => s.name),
    ).toEqual(["Uber Eats"]);
  });

  it("una aplicación se sugiere con Transferencia; un genérico, sin método", () => {
    const [mostrador] = suggestedChannels("MX", t);
    const rappi = suggestedChannels("MX", t).find((s) => s.name === "Rappi");
    expect(mostrador).toEqual({ name: "counter", kind: "counter", defaultPaymentMethod: null });
    expect(rappi).toEqual({
      name: "Rappi",
      kind: "delivery_app",
      defaultPaymentMethod: "transfer",
    });
  });
});

/**
 * Carlos (2026-11-28): en inglés seguía sugiriendo «Counter» con «Mostrador»
 * ya dado de alta, porque se comparaba por NOMBRE. Un genérico se oculta por
 * su TIPO; una aplicación de reparto, por su nombre (todas comparten el tipo
 * «Aplicación de reparto», y tener Uber Eats no quita sugerir Rappi).
 */
describe("untakenSuggestions", () => {
  const t = (key: string) => key.replace("pos.channels.suggested.", "");
  const en = (key: string) =>
    ({
      "pos.channels.suggested.counter": "Counter",
      "pos.channels.suggested.dine_in": "Dine-in",
      "pos.channels.suggested.takeout": "Takeout",
      "pos.channels.suggested.delivery": "Delivery",
    })[key] ?? key;

  it("con «Mostrador» (mostrador) dado de alta, en inglés ya no sugiere «Counter»", () => {
    const nombres = untakenSuggestions(suggestedChannels("MX", en), [
      { name: "Mostrador", kind: "counter" },
    ]).map((s) => s.name);

    expect(nombres).not.toContain("Counter");
    expect(nombres).toContain("Dine-in");
  });

  it("un genérico se oculta por su tipo aunque se llame distinto", () => {
    const nombres = untakenSuggestions(suggestedChannels("MX", t), [
      { name: "Barra", kind: "dine_in" },
      { name: "Moto", kind: "delivery" },
    ]).map((s) => s.name);

    expect(nombres).toEqual(["counter", "takeout", "Uber Eats", "Rappi", "DiDi Food"]);
  });

  it("una aplicación se oculta por su nombre: con Uber Eats, Rappi se sigue sugiriendo", () => {
    const nombres = untakenSuggestions(suggestedChannels("MX", t), [
      { name: " uber eats ", kind: "delivery_app" },
    ]).map((s) => s.name);

    expect(nombres).not.toContain("Uber Eats");
    expect(nombres).toContain("Rappi");
    expect(nombres).toContain("DiDi Food");
  });

  it("un canal de tipo «Otro» con el nombre de un genérico también lo oculta", () => {
    const nombres = untakenSuggestions(suggestedChannels("MX", t), [
      { name: "Takeout", kind: "other" },
    ]).map((s) => s.name);

    expect(nombres).not.toContain("takeout");
  });
});
