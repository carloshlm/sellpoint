import type PdfPrinter from "pdfmake";
import { renderizar } from "./pdf-blocks";
import { PDF_RETRY_AFTER_SECONDS, PDF_SLOT_WAIT_MS, PdfBusyException } from "./pdf-slot";

/**
 * F10-SEC2-30 (r1-6) — armar un PDF ocupa el procesador sin soltarlo: una orden
 * de 500 renglones, alrededor de 0.3 s. Pasan de uno en uno, y entre uno y otro
 * el API atiende lo que esté esperando.
 */
describe("los PDF de hoja carta pasan de uno en uno", () => {
  /** Un PDF que no termina hasta que la prueba lo suelta. */
  function impresora() {
    const terminar: (() => void)[] = [];
    let empezados = 0;
    const printer = {
      createPdfKitDocument: () => {
        empezados += 1;
        const oyentes = new Map<string, (dato?: unknown) => void>();
        return {
          on: (evento: string, fn: (dato?: unknown) => void) => oyentes.set(evento, fn),
          end: () => {
            terminar.push(() => {
              oyentes.get("data")?.(Buffer.from("%PDF"));
              oyentes.get("end")?.();
            });
          },
        };
      },
    } as unknown as PdfPrinter;
    return { printer, terminar, empezados: () => empezados };
  }

  const vueltas = async (n = 5) => {
    for (let i = 0; i < n; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };

  it("el segundo no empieza hasta que termina el primero", async () => {
    const { printer, terminar, empezados } = impresora();
    const primero = renderizar(printer, {});
    const segundo = renderizar(printer, {});
    await vueltas();
    expect(empezados()).toBe(1);

    terminar[0]?.();
    await expect(primero).resolves.toEqual(Buffer.from("%PDF"));
    await vueltas();
    expect(empezados()).toBe(2);

    terminar[1]?.();
    await expect(segundo).resolves.toEqual(Buffer.from("%PDF"));
  });

  it("entre un PDF y el siguiente, el API atiende lo que esté esperando", async () => {
    const orden: string[] = [];
    const printer = {
      createPdfKitDocument: () => {
        orden.push("pdf");
        const oyentes = new Map<string, () => void>();
        return {
          on: (evento: string, fn: () => void) => oyentes.set(evento, fn),
          end: () => oyentes.get("end")?.(),
        };
      },
    } as unknown as PdfPrinter;
    const pdfs = [renderizar(printer, {}), renderizar(printer, {}), renderizar(printer, {})];
    const cobro = () => {
      orden.push("cobro");
      if (orden.filter((x) => x === "pdf").length < 3) setImmediate(cobro);
    };
    setImmediate(cobro);
    await Promise.all(pdfs);
    // Nunca dos PDF seguidos sin que alguien más pasara en medio.
    expect(orden.join(" ")).not.toContain("pdf pdf");
  });

  it("si uno falla, libera el lugar para el siguiente", async () => {
    const malo = {
      createPdfKitDocument: () => {
        throw new Error("sin fuente");
      },
    } as unknown as PdfPrinter;
    await expect(renderizar(malo, {})).rejects.toThrow("sin fuente");

    const { printer, terminar } = impresora();
    const siguiente = renderizar(printer, {});
    await vueltas();
    terminar[0]?.();
    await expect(siguiente).resolves.toEqual(Buffer.from("%PDF"));
  });

  it("si la fila no avanza a tiempo, responde 503 con su mensaje y cuándo reintentar", async () => {
    jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick", "queueMicrotask"] });
    try {
      const { printer, terminar, empezados } = impresora();
      const primero = renderizar(printer, {});
      const segundo = renderizar(printer, {});
      const rechazo = expect(segundo).rejects.toBeInstanceOf(PdfBusyException);
      await vueltas();
      jest.advanceTimersByTime(PDF_SLOT_WAIT_MS);
      await rechazo;
      expect(empezados()).toBe(1);
      terminar[0]?.();
      await primero;
    } finally {
      jest.useRealTimers();
    }
    const error = new PdfBusyException();
    expect(error.getStatus()).toBe(503);
    expect(error.getResponse()).toMatchObject({ message: "common.pdf_busy" });
    expect(error.retryAfterSeconds).toBe(PDF_RETRY_AFTER_SECONDS);
  });
});
