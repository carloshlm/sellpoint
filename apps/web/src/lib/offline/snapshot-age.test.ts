import { snapshotAge } from "./snapshot-age";

const HOUR = 60 * 60_000;
const NOW = Date.parse("2026-12-24T12:00:00.000Z");
const hoursAgo = (hours: number) => snapshotAge(NOW - hours * HOUR, NOW);

/** Carlos (2026-12-24): en rojo a las 24 horas; a los 7 días, sin precios. */
describe("snapshotAge (F10-OFFLINE-03)", () => {
  it("hasta las 24 horas es reciente", () => {
    expect(hoursAgo(0)).toBe("fresh");
    expect(hoursAgo(23.9)).toBe("fresh");
  });

  it("desde las 24 horas avisa; desde los 7 días ya no enseña precios", () => {
    expect(hoursAgo(24)).toBe("old");
    expect(hoursAgo(24 * 7 - 0.1)).toBe("old");
    expect(hoursAgo(24 * 7)).toBe("expired");
  });

  it("si el reloj del equipo se atrasó, la copia no se hace pasar por reciente", () => {
    expect(hoursAgo(-0.5)).toBe("fresh");
    expect(hoursAgo(-25)).toBe("old");
    expect(hoursAgo(-24 * 30)).toBe("expired");
  });
});
