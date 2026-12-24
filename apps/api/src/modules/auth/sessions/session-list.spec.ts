import { groupSessionsByFamily, type RefreshTokenFamilyRow, sessionOrigin } from "./session-list";

const CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0 Safari/537.36";

/** `at` es el día de agosto en que se creó la fila; vence siete después. */
function row(familyId: string, at: number, more: Partial<RefreshTokenFamilyRow> = {}) {
  return {
    familyId,
    createdAt: new Date(Date.UTC(2026, 7, at)),
    expiresAt: new Date(Date.UTC(2026, 7, at + 7)),
    userAgent: null,
    ip: null,
    device: null,
    ...more,
  };
}

describe("groupSessionsByFamily (F10-SESS)", () => {
  it("varias filas de la misma familia son una sesión: entró con la más vieja y lo demás sale de la más nueva", () => {
    const sessions = groupSessionsByFamily(
      [
        row("a", 10, { ip: "10.0.0.1", userAgent: "viejo" }),
        row("a", 12, { ip: "10.0.0.2", userAgent: CHROME, device: { name: "Caja 1" } }),
        row("a", 11),
      ],
      null,
    );

    expect(sessions).toEqual([
      {
        familyId: "a",
        createdAt: new Date("2026-08-10T00:00:00Z"),
        lastUsedAt: new Date("2026-08-12T00:00:00Z"),
        expiresAt: new Date("2026-08-19T00:00:00Z"),
        browser: "Chrome",
        os: "Windows",
        deviceName: "Caja 1",
        ip: "10.0.0.2",
        current: false,
      },
    ]);
  });

  it("primero la que se usó más recientemente, aunque haya entrado antes", () => {
    const sessions = groupSessionsByFamily(
      [row("vieja en uso", 1), row("vieja en uso", 14), row("media", 7), row("nueva", 13)],
      null,
    );
    expect(sessions.map((s) => s.familyId)).toEqual(["vieja en uso", "nueva", "media"]);
  });

  it("marca como actual solo la sesión desde la que se mira", () => {
    const rows = [row("a", 10), row("b", 11)];
    const current = (own: string | null) =>
      groupSessionsByFamily(rows, own)
        .filter((s) => s.current)
        .map((s) => s.familyId);
    expect(current("b")).toEqual(["b"]);
    expect(current(null)).toEqual([]);
  });

  it("de una sesión de antes de guardar desde dónde, no inventa el navegador", () => {
    expect(groupSessionsByFamily([row("a", 10)], null)[0]).toMatchObject({
      browser: null,
      os: null,
      deviceName: null,
      ip: null,
    });
  });

  it("el hash del token no sale aunque venga en la fila", () => {
    const withHash = { ...row("a", 10), tokenHash: "secreto" };
    expect(JSON.stringify(groupSessionsByFamily([withHash], null))).not.toContain("secreto");
  });
});

describe("sessionOrigin (F10-SESS)", () => {
  it("escribe la IPv4 como se conoce y recorta lo que no cabe en su columna", () => {
    expect(sessionOrigin({ ip: "::ffff:10.0.0.1", userAgent: "x".repeat(600) })).toEqual({
      ip: "10.0.0.1",
      userAgent: "x".repeat(512),
    });
    expect(sessionOrigin({ ip: "2001:db8::1" })).toEqual({ ip: "2001:db8::1", userAgent: null });
    expect(sessionOrigin({})).toEqual({ ip: null, userAgent: null });
  });
});
