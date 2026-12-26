import { localTime } from "./local-time";

describe("localTime: el instante en el reloj del negocio", () => {
  it("de noche en Ciudad de México sigue siendo el mismo día, aunque en hora universal ya sea otro", () => {
    const mexico = localTime("America/Mexico_City");

    expect(mexico.date("2026-11-21T01:30:00.000Z")).toBe("2026-11-20");
    expect(mexico.dateTime(new Date("2026-11-21T01:30:00.000Z"))).toBe("2026-11-20 19:30");
  });

  it("la medianoche se escribe 00:00, no 24:00", () => {
    expect(localTime("America/Mexico_City").dateTime("2026-11-21T06:00:00.000Z")).toBe(
      "2026-11-21 00:00",
    );
  });

  it("respeta el horario de verano de la zona", () => {
    const toronto = localTime("America/Toronto");

    expect(toronto.dateTime("2026-07-10T02:00:00.000Z")).toBe("2026-07-09 22:00");
    expect(toronto.dateTime("2026-12-10T02:00:00.000Z")).toBe("2026-12-09 21:00");
  });
});
