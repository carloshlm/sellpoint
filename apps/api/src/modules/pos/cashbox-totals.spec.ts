import { propinasPorSesion, totalesEnCero, totalesPorSesion } from "./cashbox-totals";

/**
 * Una consulta para varios turnos; cada uno vuelve con los tres métodos en el
 * orden del catálogo, en cero cuando no vendió con ese. Las anuladas no
 * entran: el filtro `completed` es parte del contrato.
 *
 * F10-SPLITPAY: suma los PAGOS, no las ventas. Una venta de $500 pagada con
 * $300 en efectivo y $200 con tarjeta suma 300 al efectivo y 200 a la tarjeta,
 * y cuenta una vez en cada método.
 */
describe("totalesPorSesion (F5-SHIFT-01)", () => {
  const groupBy = jest.fn();
  const findMany = jest.fn();
  const tx = { salePayment: { groupBy, findMany } } as never;

  beforeEach(() => {
    findMany.mockReset();
    findMany.mockResolvedValue([]);
    groupBy.mockReset();
    groupBy.mockResolvedValue([
      {
        cashboxSessionId: "s1",
        method: "cash",
        _sum: { amount: "150.00" },
        _count: { _all: 2 },
      },
      {
        cashboxSessionId: "s1",
        method: "card",
        _sum: { amount: "40.00" },
        _count: { _all: 1 },
      },
      {
        cashboxSessionId: "s2",
        method: "transfer",
        _sum: { amount: "9.50" },
        _count: { _all: 1 },
      },
    ]);
  });

  it("arma los tres métodos por turno, en cero los que no vendieron", async () => {
    const mapa = await totalesPorSesion(tx, "t1", ["s1", "s2", "s3"]);
    expect(mapa.get("s1")).toEqual([
      { method: "cash", total: "150.00", count: 2 },
      { method: "card", total: "40.00", count: 1 },
      { method: "transfer", total: "0", count: 0 },
    ]);
    expect(mapa.get("s2")?.[2]).toEqual({ method: "transfer", total: "9.50", count: 1 });
    expect(mapa.get("s3")).toEqual(totalesEnCero());
  });

  it("solo cuenta ventas completadas y solo de esos turnos, en UNA consulta", async () => {
    await totalesPorSesion(tx, "t1", ["s1", "s2"]);
    expect(groupBy).toHaveBeenCalledTimes(1);
    expect(groupBy.mock.calls[0]?.[0]).toMatchObject({
      by: ["cashboxSessionId", "method"],
      where: {
        tenantId: "t1",
        cashboxSessionId: { in: ["s1", "s2"] },
        sale: { status: "completed" },
      },
    });
  });

  it("sin turnos no consulta nada", async () => {
    expect((await totalesPorSesion(tx, "t1", [])).size).toBe(0);
    expect(groupBy).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
  });

  /**
   * 2026-12-17 — un turno cerrado se queda con los números con los que cuadró:
   * una venta que se canceló DESPUÉS de su cierre sigue contando en él (su
   * efectivo salió del turno abierto de quien canceló). Una cancelada antes
   * del cierre, no: ya no contaba al cerrar.
   */
  it("un turno cerrado sigue contando lo que se canceló después de su cierre, y no lo de antes", async () => {
    const cerro = new Date("2026-12-17T19:00:00Z");
    findMany.mockResolvedValue([
      {
        cashboxSessionId: "s1",
        method: "cash",
        amount: "300.00",
        sale: { canceledAt: new Date("2026-12-17T20:00:00Z") },
        session: { closedAt: cerro },
      },
      {
        cashboxSessionId: "s1",
        method: "card",
        amount: "40.00",
        sale: { canceledAt: new Date("2026-12-17T18:00:00Z") },
        session: { closedAt: cerro },
      },
    ]);

    const mapa = await totalesPorSesion(tx, "t1", ["s1", "s2"]);

    expect(mapa.get("s1")).toEqual([
      { method: "cash", total: "450", count: 3 },
      { method: "card", total: "40.00", count: 1 },
      { method: "transfer", total: "0", count: 0 },
    ]);
    expect(mapa.get("s2")?.[2]).toEqual({ method: "transfer", total: "9.50", count: 1 });
    expect(findMany.mock.calls[0]?.[0]).toMatchObject({
      where: {
        tenantId: "t1",
        cashboxSessionId: { in: ["s1", "s2"] },
        sale: { status: "canceled" },
        session: { status: "closed" },
      },
    });
  });
});

describe("propinasPorSesion (F10-TIPS-REG)", () => {
  const groupBy = jest.fn();
  const findMany = jest.fn();
  const tx = { sale: { groupBy, findMany } } as never;

  beforeEach(() => {
    groupBy.mockReset();
    groupBy.mockResolvedValue([
      {
        cashboxSessionId: "s1",
        tipMethod: "cash",
        _sum: { tipAmount: "20.00" },
        _count: { _all: 1 },
      },
    ]);
    findMany.mockReset();
    findMany.mockResolvedValue([]);
  });

  it("solo las de ventas completadas, por método", async () => {
    const mapa = await propinasPorSesion(tx, "t1", ["s1", "s2"]);
    expect(mapa.get("s1")).toEqual([{ method: "cash", amount: "20.00", count: 1 }]);
    expect(mapa.get("s2")).toEqual([]);
  });

  // 2026-12-17: como los totales, la propina de una venta cancelada después
  // del cierre se queda en el turno cerrado.
  it("un turno cerrado sigue contando la propina de lo que se canceló después de su cierre", async () => {
    const cerro = new Date("2026-12-17T19:00:00Z");
    findMany.mockResolvedValue([
      {
        cashboxSessionId: "s2",
        tipMethod: "card",
        tipAmount: "15.00",
        canceledAt: new Date("2026-12-17T20:00:00Z"),
        session: { closedAt: cerro },
      },
      {
        cashboxSessionId: "s1",
        tipMethod: "cash",
        tipAmount: "5.00",
        canceledAt: new Date("2026-12-17T18:00:00Z"),
        session: { closedAt: cerro },
      },
    ]);

    const mapa = await propinasPorSesion(tx, "t1", ["s1", "s2"]);

    expect(mapa.get("s1")).toEqual([{ method: "cash", amount: "20.00", count: 1 }]);
    expect(mapa.get("s2")).toEqual([{ method: "card", amount: "15", count: 1 }]);
    expect(findMany.mock.calls[0]?.[0]).toMatchObject({
      where: {
        tenantId: "t1",
        cashboxSessionId: { in: ["s1", "s2"] },
        status: "canceled",
        tipAmount: { not: null },
        session: { status: "closed" },
      },
    });
  });
});
