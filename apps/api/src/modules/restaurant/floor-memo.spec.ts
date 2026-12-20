import type { ClockPort } from "../../infrastructure/clock/clock.port";
import {
  FLOOR_MEMO_MAX_TENANTS,
  FLOOR_MEMO_SWEEP_MS,
  FLOOR_MEMO_TTL_MS,
  FloorMemo,
  floorMemoKey,
} from "./floor-memo";

/**
 * F10-SEC2-17 — la memoria de dos segundos del salón: cuánto dura, qué
 * comparte y, sobre todo, qué nunca comparte.
 */
describe("FloorMemo: la memoria del salón (F10-SEC2-17)", () => {
  let now: number;
  const clock: ClockPort = { now: () => new Date(now) };
  let memo: FloorMemo;

  /** Un cálculo que cuenta cuántas veces corrió y devuelve lo que se le diga. */
  function counter<T>(value: T) {
    const compute = jest.fn(async () => value);
    return compute;
  }

  beforeEach(() => {
    now = Date.UTC(2026, 11, 19, 12, 0, 0);
    memo = new FloorMemo(clock);
  });

  it("dos lecturas de lo mismo dentro de dos segundos calculan una sola vez", async () => {
    const compute = counter(["Mesa 1"]);

    await expect(memo.remember("t1", "k", compute)).resolves.toEqual(["Mesa 1"]);
    now += FLOOR_MEMO_TTL_MS - 1;
    await expect(memo.remember("t1", "k", compute)).resolves.toEqual(["Mesa 1"]);

    expect(compute).toHaveBeenCalledTimes(1);
  });

  it("pasados los dos segundos, la siguiente lectura vuelve a calcular", async () => {
    const compute = counter("salón");

    await memo.remember("t1", "k", compute);
    now += FLOOR_MEMO_TTL_MS;
    await memo.remember("t1", "k", compute);

    expect(compute).toHaveBeenCalledTimes(2);
  });

  it("las lecturas que llegan mientras se calcula se suman a ese cálculo", async () => {
    let release: (value: string) => void = () => {};
    const compute = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );

    const reads = Array.from({ length: 40 }, () => memo.remember("t1", "k", compute));
    await Promise.resolve();
    release("salón");

    await expect(Promise.all(reads)).resolves.toEqual(Array(40).fill("salón"));
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it("dos negocios con la misma clave nunca comparten lectura", async () => {
    await memo.remember("negocio-a", "k", async () => "mesas de A");

    await expect(memo.remember("negocio-b", "k", async () => "mesas de B")).resolves.toBe(
      "mesas de B",
    );
    await expect(memo.remember("negocio-a", "k", async () => "otra cosa")).resolves.toBe(
      "mesas de A",
    );
  });

  it("la clave distingue el alcance, la sucursal y el filtro de activas; el orden del alcance no importa", () => {
    const allScopeKey = floorMemoKey({ warehouseIds: "all" }, { warehouseId: "w1", active: true });

    expect(floorMemoKey({ warehouseIds: ["w1"] }, { warehouseId: "w1", active: true })).not.toBe(
      allScopeKey,
    );
    expect(floorMemoKey({ warehouseIds: "all" }, { warehouseId: "w2", active: true })).not.toBe(
      allScopeKey,
    );
    expect(floorMemoKey({ warehouseIds: "all" }, { warehouseId: "w1" })).not.toBe(allScopeKey);
    expect(floorMemoKey({ warehouseIds: "all" }, { active: true })).not.toBe(allScopeKey);
    expect(floorMemoKey({ warehouseIds: [] }, {})).not.toBe(
      floorMemoKey({ warehouseIds: "all" }, {}),
    );
    expect(floorMemoKey({ warehouseIds: ["w2", "w1"] }, {})).toBe(
      floorMemoKey({ warehouseIds: ["w1", "w2"] }, {}),
    );
  });

  it("tirar la memoria de un negocio obliga a recalcular sus lecturas y deja intactas las de otro", async () => {
    await memo.remember("t1", "k", async () => "antes");
    await memo.remember("t2", "k", async () => "de t2");

    memo.invalidate("t1");

    await expect(memo.remember("t1", "k", async () => "después")).resolves.toBe("después");
    await expect(memo.remember("t2", "k", async () => "recalculado")).resolves.toBe("de t2");
  });

  it("una lectura que se calculaba cuando se tiró la memoria ya no se le da a quien llega después", async () => {
    let release: (value: string) => void = () => {};
    const inFlight = memo.remember(
      "t1",
      "k",
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    await Promise.resolve();

    memo.invalidate("t1");
    const afterInvalidation = memo.remember("t1", "k", async () => "con lo escrito");
    release("de antes");

    await expect(inFlight).resolves.toBe("de antes");
    await expect(afterInvalidation).resolves.toBe("con lo escrito");
    await expect(memo.remember("t1", "k", async () => "otra")).resolves.toBe("con lo escrito");
  });

  it("lo que falla no se guarda: la siguiente lectura lo intenta de nuevo", async () => {
    await expect(
      memo.remember("t1", "k", async () => {
        throw new Error("la base no respondió");
      }),
    ).rejects.toThrow("la base no respondió");

    await expect(memo.remember("t1", "k", async () => "salón")).resolves.toBe("salón");
  });

  it("lo caducado se tira cada pocos segundos: un negocio que dejó de mirar el salón no ocupa memoria", async () => {
    await memo.remember("t1", "k", async () => "salón");
    expect(memo.tenantCount).toBe(1);

    now += FLOOR_MEMO_SWEEP_MS;
    await memo.remember("t2", "k", async () => "salón de t2");

    expect(memo.tenantCount).toBe(1);
  });

  it("nunca guarda más negocios que su tope: sale el más antiguo", async () => {
    for (let i = 0; i <= FLOOR_MEMO_MAX_TENANTS; i += 1) {
      await memo.remember(`t${i}`, "k", async () => i);
    }

    expect(memo.tenantCount).toBe(FLOOR_MEMO_MAX_TENANTS);
    await expect(memo.remember("t0", "k", async () => "recalculado")).resolves.toBe("recalculado");
  });
});
