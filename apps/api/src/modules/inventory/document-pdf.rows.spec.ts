import { Prisma } from "../../generated/prisma/client";
import { pdfRowsFor } from "./document-pdf.service";

/**
 * Carlos (2026-09-02): el PDF de un inventario físico CONFIRMADO salía con
 * teórico y contado vacíos y el doble de filas. Un confirmado se armaba con
 * sus movimientos —lo correcto para entradas y salidas, donde FEFO puede
 * partir una línea en varios lotes—, pero un conteo asienta DOS movimientos
 * por línea (salida del teórico, entrada de lo contado) y ninguno sabe qué
 * se contó. El papel de un conteo son sus líneas, siempre.
 */
describe("pdfRowsFor", () => {
  const producto = { sku: "A-1", name: "Jabón", baseUnit: "unit" };
  const linea = {
    lineNo: 1,
    productId: "p1",
    quantity: new Prisma.Decimal("200"),
    theoretical: null,
    counted: new Prisma.Decimal("185"),
    unitCost: null,
    lotCode: "ST1",
    expiresAt: new Date("2026-09-30"),
    location: "O-01-02",
    product: producto,
    presentation: null,
  };
  const movimiento = (
    direction: "entry" | "exit",
    quantity: string,
    presentation: { id: string; name: string; factor: Prisma.Decimal } | null = null,
  ) => ({
    productId: "p1",
    quantity: new Prisma.Decimal(quantity),
    direction,
    unitCost: null,
    location: "O-01-02",
    product: producto,
    presentation,
    lot: { lotCode: "ST1", expiresAt: new Date("2026-09-30") },
  });

  it("un conteo confirmado usa sus líneas: el teórico capturado y lo contado", () => {
    const rows = pdfRowsFor(
      {
        type: "physical_count",
        status: "confirmed",
        lines: [linea],
        movements: [movimiento("exit", "200"), movimiento("entry", "185")],
      },
      new Set(),
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ theoretical: "200", counted: "185", lotCode: "ST1" });
  });

  /**
   * Carlos (2026-11-01), el Queso Oaxaca: la fila de los 33 kg sin lote se
   * subió vacía y su lote (ST2) se puso en pantalla, así que el teórico
   * capturado era el TOTAL del producto (448.8). El papel decía −415.8; la
   * aprobación hizo +33. El teórico de un confirmado es el que se aplicó.
   */
  it("un conteo confirmado imprime el teórico que se APLICÓ, no el capturado", () => {
    const rows = pdfRowsFor(
      {
        type: "physical_count",
        status: "confirmed",
        lines: [
          {
            ...linea,
            lineNo: 1,
            lotCode: "ST2",
            quantity: new Prisma.Decimal("448.8"),
            counted: new Prisma.Decimal("33"),
          },
          {
            ...linea,
            lineNo: 2,
            lotCode: "ST1",
            quantity: new Prisma.Decimal("448.8"),
            counted: new Prisma.Decimal("448.8"),
          },
        ],
        movements: [{ ...movimiento("entry", "33"), lot: { lotCode: "ST2", expiresAt: null } }],
      },
      new Set(),
    );

    expect(rows.map((r) => [r.lotCode, r.theoretical, r.counted])).toEqual([
      ["ST2", "0", "33"],
      ["ST1", "448.8", "448.8"],
    ]);
  });

  it("un conteo anulado no movió nada: conserva el teórico que se vio al capturar", () => {
    const rows = pdfRowsFor(
      {
        type: "physical_count",
        status: "canceled",
        lines: [linea],
        movements: [],
      },
      new Set(),
    );

    expect(rows[0]).toMatchObject({ theoretical: "200", counted: "185" });
  });

  it("una entrada confirmada sí sale de sus movimientos, uno por lote", () => {
    const rows = pdfRowsFor(
      {
        type: "entry",
        status: "confirmed",
        lines: [linea],
        movements: [movimiento("entry", "120"), movimiento("entry", "80")],
      },
      new Set(),
    );

    expect(rows.map((r) => r.quantityBase)).toEqual(["120", "80"]);
  });

  /**
   * Carlos (2026-09-02, revisado): el movimiento se guarda en unidad base,
   * pero quien lee el papel capturó cajas. Con el factor se reconstruye lo
   * tecleado, igual que en el kardex.
   */
  it("un movimiento con presentación reconstruye lo tecleado con el factor", () => {
    const rows = pdfRowsFor(
      {
        type: "entry",
        status: "confirmed",
        lines: [linea],
        movements: [
          movimiento("entry", "36", {
            id: "caja",
            name: "Caja ×12",
            factor: new Prisma.Decimal(12),
          }),
        ],
      },
      new Set(),
    );

    expect(rows[0]).toMatchObject({
      quantityInput: "3",
      quantityBase: "36",
      presentationName: "Caja ×12",
      presentationFactor: "12",
      isPackage: true,
    });
  });

  /** Decía «3 piezas» en el papel de 3 cajas anuladas (Carlos, 2026-12-23). */
  it("un documento anulado, que sale de sus líneas, también convierte a la unidad base", () => {
    const caja = { id: "caja", name: "Caja ×12", factor: new Prisma.Decimal(12) };
    const cantidad = (presentation: typeof caja | null, quantity: Prisma.Decimal | null) => {
      const [row] = pdfRowsFor(
        {
          type: "entry",
          status: "canceled",
          lines: [{ ...linea, presentation, quantity }],
          movements: [],
        },
        new Set(),
      );
      return [row?.quantityInput, row?.quantityBase];
    };

    expect(cantidad(caja, new Prisma.Decimal("3"))).toEqual(["3", "36"]);
    expect(cantidad(null, new Prisma.Decimal("3"))).toEqual(["3", "3"]);
    expect(cantidad(caja, null)).toEqual([null, null]);
  });

  /** «Bolsa 1 Kg» y «Kilogramo» valen 1 las dos: solo la marca de base las distingue. */
  it("una Bolsa 1 Kg es un empaque y la presentación base no, en líneas y en movimientos", () => {
    const uno = (id: string, name: string) => ({ id, name, factor: new Prisma.Decimal(1) });
    const kilo = uno("kilo", "Kilogramo");
    const bolsa = uno("bolsa", "Bolsa 1 Kg");
    const documento = {
      type: "entry",
      lines: [
        { ...linea, presentation: kilo },
        { ...linea, lineNo: 2, presentation: bolsa },
        { ...linea, lineNo: 3 },
      ],
      movements: [
        movimiento("entry", "2.5", kilo),
        movimiento("entry", "5", bolsa),
        movimiento("entry", "1"),
      ],
    };

    for (const status of ["confirmed", "canceled"]) {
      const rows = pdfRowsFor({ ...documento, status }, new Set(["kilo"]));
      expect(rows.map((r) => r.isPackage)).toEqual([false, true, false]);
    }
  });

  /**
   * La asignación de lote (Carlos, 2026-12-19) asienta una salida sin lote y
   * una entrada por lote con el mismo folio: el total no cambia. El papel y el
   * Excel muestran solo los lotes; con la salida, sumaban el doble.
   */
  it("una asignación de lote imprime solo los lotes, no la salida sin lote", () => {
    const rows = pdfRowsFor(
      {
        type: "entry",
        status: "confirmed",
        reasonCode: "lot_assignment",
        lines: [],
        movements: [
          { ...movimiento("exit", "50"), location: "", lot: null },
          { ...movimiento("entry", "30"), location: "", lot: { lotCode: "PA", expiresAt: null } },
          { ...movimiento("entry", "20"), location: "", lot: { lotCode: "PB", expiresAt: null } },
        ],
      },
      new Set(),
    );

    expect(rows.map((r) => [r.lineNo, r.quantityBase, r.lotCode])).toEqual([
      [1, "30", "PA"],
      [2, "20", "PB"],
    ]);
  });
});
