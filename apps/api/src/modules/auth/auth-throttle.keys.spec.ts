import { authEmailThrottleKey, normalizeThrottleEmail } from "./auth-throttle.keys";

describe("normalizeThrottleEmail", () => {
  it("un correo normal se recorta y pasa a minúsculas, igual que siempre", () => {
    const normalized = normalizeThrottleEmail("  Ana@Example.COM ");

    expect(normalized).toBe("ana@example.com");
    expect(authEmailThrottleKey(normalized as string)).toBe("throttle:auth-email:ana@example.com");
  });

  it("un correo de 254 caracteres (el máximo real) sigue contando por correo", () => {
    const email = `${"a".repeat(242)}@example.com`;

    expect(email).toHaveLength(254);
    expect(normalizeThrottleEmail(email)).toBe(email);
  });

  it("un texto larguísimo NO genera clave por correo: la clave no crece con el texto", () => {
    expect(normalizeThrottleEmail(`${"x".repeat(10_000)}@example.com`)).toBeUndefined();
  });

  it("vacío o no-cadena sigue sin clave", () => {
    expect(normalizeThrottleEmail("   ")).toBeUndefined();
    expect(normalizeThrottleEmail(42)).toBeUndefined();
  });
});
