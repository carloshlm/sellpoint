import { HttpStatus } from "@nestjs/common";
import { FifoSlot } from "../concurrency/fifo-slot";
import {
  SPREADSHEET_RETRY_AFTER_SECONDS,
  SPREADSHEET_SLOT_WAIT_MS,
  SpreadsheetBusyException,
  withSpreadsheetSlot,
} from "./spreadsheet-slot";

/**
 * F10-SEC2-26 (S4-14) — una sola hoja de cálculo pesada a la vez por proceso.
 * Las demás esperan en fila, en orden de llegada, con un tiempo máximo; el
 * lugar se libera siempre, también cuando la operación falla.
 */
describe("FifoSlot — una operación a la vez, en fila", () => {
  /** Una operación que no termina hasta que la prueba la suelta. */
  function retenida() {
    let soltar: () => void = () => undefined;
    const termina = new Promise<void>((resolve) => {
      soltar = resolve;
    });
    return { soltar, tarea: () => termina };
  }

  const sinPrisa = { waitMs: 5_000, onTimeout: () => new Error("tiempo agotado") };

  it("atiende en orden de llegada: la segunda empieza cuando termina la primera, y luego la tercera", async () => {
    const slot = new FifoSlot();
    const orden: string[] = [];
    const a = retenida();
    const b = retenida();

    const primera = slot.run(async () => {
      orden.push("A");
      await a.tarea();
    }, sinPrisa);
    const segunda = slot.run(async () => {
      orden.push("B");
      await b.tarea();
    }, sinPrisa);
    const tercera = slot.run(async () => {
      orden.push("C");
    }, sinPrisa);

    await new Promise((resolve) => setImmediate(resolve));
    expect(orden).toEqual(["A"]);

    a.soltar();
    await primera;
    await new Promise((resolve) => setImmediate(resolve));
    expect(orden).toEqual(["A", "B"]);

    b.soltar();
    await Promise.all([segunda, tercera]);
    expect(orden).toEqual(["A", "B", "C"]);
  });

  it("devuelve lo que devuelve la operación", async () => {
    const slot = new FifoSlot();
    await expect(slot.run(async () => 42, sinPrisa)).resolves.toBe(42);
  });

  it("libera el lugar aunque la operación falle, y el error llega tal cual", async () => {
    const slot = new FifoSlot();
    const falla = new Error("exceljs se cayó");

    await expect(
      slot.run(async () => {
        throw falla;
      }, sinPrisa),
    ).rejects.toBe(falla);

    // Si el lugar se hubiera quedado tomado, esto esperaría hasta agotarse.
    await expect(
      slot.run(async () => "siguiente", { waitMs: 50, onTimeout: sinPrisa.onTimeout }),
    ).resolves.toBe("siguiente");
  });

  it("libera el lugar también si la operación lanza antes de devolver su promesa", async () => {
    const slot = new FifoSlot();
    const falla = new Error("síncrono");

    await expect(
      slot.run(() => {
        throw falla;
      }, sinPrisa),
    ).rejects.toBe(falla);
    await expect(
      slot.run(async () => "siguiente", { waitMs: 50, onTimeout: sinPrisa.onTimeout }),
    ).resolves.toBe("siguiente");
  });

  it("si la espera se agota, rechaza con el error de tiempo agotado y la operación no corre", async () => {
    const slot = new FifoSlot();
    const a = retenida();
    const primera = slot.run(a.tarea, sinPrisa);
    const corrio = jest.fn(async () => undefined);
    const agotado = new Error("ocupado");

    const inicio = performance.now();
    await expect(slot.run(corrio, { waitMs: 30, onTimeout: () => agotado })).rejects.toBe(agotado);
    expect(performance.now() - inicio).toBeGreaterThanOrEqual(25);
    expect(corrio).not.toHaveBeenCalled();

    a.soltar();
    await primera;
    expect(corrio).not.toHaveBeenCalled();
  });

  it("el que se fue por tiempo no se queda con el lugar: el siguiente de la fila sí entra", async () => {
    const slot = new FifoSlot();
    const a = retenida();
    const primera = slot.run(a.tarea, sinPrisa);
    const seFue = slot.run(async () => "nunca", { waitMs: 10, onTimeout: () => new Error("x") });
    const espera = slot.run(async () => "entró", sinPrisa);

    await expect(seFue).rejects.toThrow("x");
    a.soltar();
    await primera;
    await expect(espera).resolves.toBe("entró");

    // Y el lugar quedó libre al final: una más entra sin esperar.
    await expect(
      slot.run(async () => "libre", { waitMs: 10, onTimeout: () => new Error("tomado") }),
    ).resolves.toBe("libre");
  });
});

describe("withSpreadsheetSlot — el lugar compartido de las hojas de cálculo", () => {
  it("dos operaciones a la vez no se enciman: la segunda empieza cuando acaba la primera", async () => {
    const eventos: string[] = [];
    const pausa = () => new Promise((resolve) => setTimeout(resolve, 20));

    await Promise.all([
      withSpreadsheetSlot(async () => {
        eventos.push("empieza 1");
        await pausa();
        eventos.push("acaba 1");
      }),
      withSpreadsheetSlot(async () => {
        eventos.push("empieza 2");
        await pausa();
        eventos.push("acaba 2");
      }),
    ]);

    expect(eventos).toEqual(["empieza 1", "acaba 1", "empieza 2", "acaba 2"]);
  });

  it("espera unos segundos, menos que los 10 s que aguanta el navegador", () => {
    expect(SPREADSHEET_SLOT_WAIT_MS).toBe(5_000);
    expect(SPREADSHEET_RETRY_AFTER_SECONDS).toBe(5);
  });

  it("el tiempo agotado es un 503 con su mensaje traducible y los segundos para reintentar", () => {
    const error = new SpreadsheetBusyException();
    expect(error.getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(error.getResponse()).toMatchObject({ message: "common.spreadsheet_busy" });
    expect(error.retryAfterSeconds).toBe(SPREADSHEET_RETRY_AFTER_SECONDS);
  });
});
