import { suggestedChannels } from "./suggested-channels";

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
