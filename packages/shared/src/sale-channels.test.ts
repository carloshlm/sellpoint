import { describe, expect, it } from "vitest";
import {
  SALE_CHANNEL_KINDS,
  SALE_CHANNEL_NONE,
  SALE_CHANNEL_REF_MAX,
  SALE_CHANNELS_MAX,
  saleChannelFilterSchema,
  saleChannelInputSchema,
  saleChannelKindSchema,
  saleChannelRefSchema,
  saleChannelUpdateSchema,
} from "./sale-channels";

/**
 * F10-CHANNEL-01 — el canal de venta es un catálogo del NÚCLEO: nombre libre
 * («Para llevar», «Uber Eats») y un tipo de lista fija para los reportes.
 * El canal nunca es obligatorio y el número de pedido solo existe con canal.
 */
describe("canales de venta (F10-CHANNEL-01)", () => {
  const valido = {
    name: "Uber Eats",
    kind: "delivery_app",
    defaultPaymentMethod: "transfer",
    isDefault: false,
    isActive: true,
  };

  it("los seis tipos, en el orden del plan", () => {
    expect(SALE_CHANNEL_KINDS).toEqual([
      "counter",
      "dine_in",
      "takeout",
      "delivery",
      "delivery_app",
      "other",
    ]);
    expect(saleChannelKindSchema.parse("takeout")).toBe("takeout");
  });

  it("los topes del contrato: 40 caracteres de referencia y 20 canales por negocio", () => {
    expect(SALE_CHANNEL_REF_MAX).toBe(40);
    expect(SALE_CHANNELS_MAX).toBe(20);
  });

  it("un canal válido pasa, con el nombre sin espacios a los lados", () => {
    const r = saleChannelInputSchema.parse({ ...valido, name: "  Uber Eats  " });
    expect(r).toEqual({ ...valido, name: "Uber Eats" });
  });

  it("solo nombre y tipo son obligatorios; el método de pago se puede dejar en null", () => {
    expect(saleChannelInputSchema.parse({ name: "Mostrador", kind: "counter" })).toEqual({
      name: "Mostrador",
      kind: "counter",
    });
    expect(
      saleChannelInputSchema.parse({
        name: "Mostrador",
        kind: "counter",
        defaultPaymentMethod: null,
      }).defaultPaymentMethod,
    ).toBeNull();
  });

  it("rechaza un nombre vacío, solo de espacios o de 41 caracteres", () => {
    expect(saleChannelInputSchema.safeParse({ ...valido, name: "" }).success).toBe(false);
    expect(saleChannelInputSchema.safeParse({ ...valido, name: "   " }).success).toBe(false);
    expect(saleChannelInputSchema.safeParse({ ...valido, name: "a".repeat(41) }).success).toBe(
      false,
    );
    expect(saleChannelInputSchema.safeParse({ ...valido, name: "a".repeat(40) }).success).toBe(
      true,
    );
  });

  it("rechaza un tipo desconocido y un método de pago que no existe", () => {
    expect(saleChannelInputSchema.safeParse({ ...valido, kind: "uber" }).success).toBe(false);
    expect(
      saleChannelInputSchema.safeParse({ ...valido, defaultPaymentMethod: "platform" }).success,
    ).toBe(false);
  });

  it("rechaza campos que no son del contrato", () => {
    expect(saleChannelInputSchema.safeParse({ ...valido, tenantId: "x" }).success).toBe(false);
  });

  it("al editar, todo es opcional pero algo tiene que venir", () => {
    expect(saleChannelUpdateSchema.parse({ isActive: false })).toEqual({ isActive: false });
    expect(saleChannelUpdateSchema.safeParse({}).success).toBe(false);
    expect(saleChannelUpdateSchema.safeParse({ name: "a".repeat(41) }).success).toBe(false);
  });

  it("el número de pedido: de 1 a 40 caracteres, sin espacios a los lados", () => {
    expect(saleChannelRefSchema.parse("  4F2A ")).toBe("4F2A");
    expect(saleChannelRefSchema.safeParse("a".repeat(40)).success).toBe(true);
    expect(saleChannelRefSchema.safeParse("a".repeat(41)).success).toBe(false);
    expect(saleChannelRefSchema.safeParse("   ").success).toBe(false);
  });

  it("el filtro de los reportes acepta un id o el valor especial «sin canal»", () => {
    expect(SALE_CHANNEL_NONE).toBe("none");
    expect(saleChannelFilterSchema.parse("none")).toBe("none");
    const id = "6f1b8a2e-3c1d-4e5f-9a7b-1c2d3e4f5a6b";
    expect(saleChannelFilterSchema.parse(id)).toBe(id);
    expect(saleChannelFilterSchema.safeParse("mostrador").success).toBe(false);
  });
});
