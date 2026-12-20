import {
  authEmailIpThrottleKey,
  authEmailThrottleKey,
  authIpThrottleKey,
  authMailThrottleKey,
  normalizeThrottleEmail,
} from "./auth-throttle.keys";

describe("claves del límite de intentos (F10-SEC2-11)", () => {
  it("cada presupuesto tiene su clave: IP, correo e IP al entrar, correo al entrar y correos enviados", () => {
    expect(authIpThrottleKey("1.2.3.4")).toBe("throttle:auth-ip:1.2.3.4");
    expect(authEmailIpThrottleKey("1.2.3.4", "ana@example.com")).toBe(
      "throttle:auth-email-ip:1.2.3.4/ana@example.com",
    );
    expect(authEmailThrottleKey("ana@example.com")).toBe("throttle:auth-email:ana@example.com");
    expect(authMailThrottleKey("ana@example.com")).toBe("throttle:auth-mail:ana@example.com");
  });

  it("una IPv6 no se confunde con el correo: la IP va antes de la diagonal, que no lleva", () => {
    expect(authEmailIpThrottleKey("::1", "a@b.com")).toBe("throttle:auth-email-ip:::1/a@b.com");
    expect(authEmailIpThrottleKey("::1", "a@b.com")).not.toBe(
      authEmailIpThrottleKey("::", "1:a@b.com"),
    );
  });
});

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
