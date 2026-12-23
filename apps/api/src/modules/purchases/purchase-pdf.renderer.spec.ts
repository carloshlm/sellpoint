import { buildPurchaseDefinition, type PdfPurchaseInput } from "./purchase-pdf.renderer";

/**
 * F9-PURCH-09 — el papel de la compra, sobre el `docDefinition` (el mismo
 * molde que `document-pdf.renderer.spec.ts`): se afirma lo que el papel DICE,
 * sin generar el binario.
 *
 * Lo que fija: el descuadre contra el total declarado se imprime con su
 * diferencia y desaparece cuando cuadra; los cargos salen en su propio
 * bloque; una compra anulada lleva marca de agua; y los importes van sin
 * símbolo, con la moneda dicha al pie.
 */
const t = (key: string) => key;

const base: PdfPurchaseInput = {
  tenant: {
    name: "Mi Negocio",
    legalName: "DISTRIBUIDORA DEL NORTE S.A. DE C.V.",
    address: "Av. Siempre Viva 742",
    phone: "+525512345678",
    timezone: "America/Mexico_City",
    showBusinessName: true,
    showAddress: true,
    showPhone: true,
    country: "MX",
    currency: "MXN",
  },
  purchase: {
    folio: "COM-000042",
    status: "confirmed",
    supplierName: "Distribuidora Norte",
    supplierTaxId: "DNO900101AB1",
    warehouseName: "Central",
    purchaseDate: "2026-09-11",
    receivedDate: null,
    supplierInvoice: "A-4471",
    taxMode: "excluded",
    subtotal: "1000",
    discount: "0",
    taxTotal: "160",
    extraChargesTotal: "0",
    total: "1160",
    declaredTotal: null,
    notes: null,
    entryFolio: null,
    orderFolio: null,
    receiptFolios: [],
  },
  lines: [
    {
      lineNo: 1,
      sku: "PAR-500",
      description: "Paracetamol 500 mg",
      presentationName: "Caja ×12",
      baseUnit: "unit",
      isPackage: true,
      quantity: "10",
      fractional: false,
      unitCost: "100",
      discount: "0",
      taxAmount: "160",
      lineTotal: "1160",
      lotCode: null,
      expiresAt: null,
      orderedUnitCost: null,
    },
  ],
  charges: [],
  taxes: [{ code: "IVA", name: "IVA 16%", rate: "16", base: "1000", amount: "160" }],
  locale: "es",
};

/** Todo el texto del documento, aplanado: lo que una persona leería. */
function textos(nodo: unknown): string[] {
  if (nodo === null || nodo === undefined) return [];
  if (typeof nodo === "string") return [nodo];
  if (Array.isArray(nodo)) return nodo.flatMap(textos);
  if (typeof nodo === "object") {
    return Object.entries(nodo as Record<string, unknown>).flatMap(([clave, valor]) =>
      clave === "style" || clave === "layout" ? [] : textos(valor),
    );
  }
  return [];
}
const papel = (input: PdfPurchaseInput) => textos(buildPurchaseDefinition(input, t)).join(" | ");

describe("buildPurchaseDefinition (F9-PURCH-09)", () => {
  it("imprime el folio, el proveedor con su registro fiscal y la factura del papel", () => {
    const texto = papel(base);

    expect(texto).toContain("COM-000042");
    expect(texto).toContain("Distribuidora Norte");
    expect(texto).toContain("DNO900101AB1");
    expect(texto).toContain("A-4471");
    // Los importes van sin símbolo y la moneda se dice una vez, al pie.
    expect(texto).toContain("pdf.currency");
    expect(texto).toContain("MXN");
    expect(texto).not.toContain("$1,160");
  });

  /** Los números al pie de la factura del proveedor (Carlos, 2026-12-23). */
  it("dice renglones, piezas y lo que va a granel, cada uno en su fila", () => {
    const linea = base.lines[0] as PdfPurchaseInput["lines"][number];
    const texto = papel({
      ...base,
      lines: [
        linea,
        { ...linea, lineNo: 2, presentationName: null, isPackage: false, quantity: "50" },
        {
          ...linea,
          lineNo: 3,
          presentationName: null,
          isPackage: false,
          baseUnit: "kg",
          quantity: "2.5",
        },
      ],
    });

    // 10 cajas + 50 piezas; el granel va en su unidad, con el formato de la app.
    expect(texto).toContain("pdf.countLines: 3 | pdf.countPieces: 60 | Kilogramos: 2.500");
  });

  it("una compra solo a granel dice sus kilos y no «Piezas: 0»", () => {
    const linea = base.lines[0] as PdfPurchaseInput["lines"][number];
    const granel = { ...linea, isPackage: false, presentationName: null, baseUnit: "kg" };
    const texto = papel({ ...base, lines: [{ ...granel, quantity: "40" }] });

    expect(texto).toContain("pdf.countLines: 1 | Kilogramos: 40");
    expect(texto).not.toContain("pdf.countPieces");
  });

  it("con un total declarado DISTINTO aparece la leyenda con la diferencia", () => {
    const texto = papel({
      ...base,
      purchase: { ...base.purchase, declaredTotal: "1200" },
    });

    expect(texto).toContain("pdf.purchase.declaredTotal");
    // La leyenda lleva la diferencia real: 1200 − 1160 = 40.
    expect(texto).toContain("pdf.purchase.mismatch 40.00");
  });

  it("cuando el papel CUADRA, no hay leyenda de descuadre", () => {
    const texto = papel({
      ...base,
      purchase: { ...base.purchase, declaredTotal: "1160" },
    });

    expect(texto).toContain("pdf.purchase.declaredTotal");
    expect(texto).not.toContain("pdf.purchase.mismatch");
  });

  it("«1160.00» y «1160» son el mismo importe: no inventa un descuadre", () => {
    const texto = papel({
      ...base,
      purchase: { ...base.purchase, declaredTotal: "1160.00", total: "1160" },
    });

    expect(texto).not.toContain("pdf.purchase.mismatch");
  });

  it("los cargos van en su propio bloque y suman aparte de la mercancía", () => {
    const texto = papel({
      ...base,
      purchase: { ...base.purchase, extraChargesTotal: "232", total: "1392", taxTotal: "192" },
      charges: [{ description: "Flete", amount: "200", taxAmount: "32", lineTotal: "232" }],
      taxes: [{ code: "IVA", name: "IVA 16%", rate: "16", base: "1200", amount: "192" }],
    });

    expect(texto).toContain("pdf.purchase.chargesTitle");
    expect(texto).toContain("Flete");
    expect(texto).toContain("pdf.purchase.charges");
    // El subtotal sigue siendo la MERCANCÍA: el cargo no es mercancía.
    expect(texto).toContain("1,000.00");
  });

  it("el impuesto no repite la tasa que su nombre ya dice; sin ella en el nombre, la agrega", () => {
    expect(papel(base)).toContain("IVA 16%");
    expect(papel(base)).not.toContain("(16%)");

    const sinTasa = papel({
      ...base,
      taxes: [{ code: "LOCAL", name: "IVA", rate: "16", base: "1000", amount: "160" }],
    });
    expect(sinTasa).toContain("IVA (16%)");
  });

  it("una compra ANULADA lleva marca de agua, y una confirmada no", () => {
    const anulada = buildPurchaseDefinition(
      { ...base, purchase: { ...base.purchase, status: "canceled" } },
      t,
    ) as { watermark?: unknown };
    expect(anulada.watermark).toMatchObject({ text: "pdf.purchase.canceled" });

    const confirmada = buildPurchaseDefinition(base, t) as { watermark?: unknown };
    expect(confirmada.watermark).toBeUndefined();
  });

  /** Carlos (2026-09-15): «10.000» en una pieza que no se parte es ruido. */
  it("la cantidad va entera si la presentación no se parte, y con 3 decimales si se parte", () => {
    const linea = base.lines[0] as PdfPurchaseInput["lines"][number];
    const entera = papel({ ...base, lines: [{ ...linea, quantity: "10.0000" }] });
    expect(entera).toContain(" | 10 | ");
    expect(entera).not.toContain("10.000");

    const granel = papel({ ...base, lines: [{ ...linea, quantity: "2.5000", fractional: true }] });
    expect(granel).toContain("2.500");
  });

  it("con lotes la tabla gana sus dos columnas; sin lotes, no las pinta", () => {
    const conLote = papel({
      ...base,
      lines: [
        {
          ...(base.lines[0] as PdfPurchaseInput["lines"][number]),
          lotCode: "L-2026",
          expiresAt: "2027-01-31",
        },
      ],
    });
    expect(conLote).toContain("pdf.lot");
    expect(conLote).toContain("L-2026");
    expect(conLote).toContain("2027-01-31");

    expect(papel(base)).not.toContain("pdf.lot");
  });

  it("dice el folio de la entrada de inventario cuando la compra ya la generó", () => {
    const texto = papel({
      ...base,
      purchase: { ...base.purchase, entryFolio: "ENT-000012" },
    });

    expect(texto).toContain("pdf.purchase.entry");
    expect(texto).toContain("ENT-000012");
  });

  /** F9-PO-09 — nacida de una orden: el origen se imprime y la variación de precio no se esconde. */
  it("nacida de una orden imprime el origen, y la línea facturada a otro costo, su variación", () => {
    const deOrden: PdfPurchaseInput = {
      ...base,
      purchase: {
        ...base.purchase,
        orderFolio: "OCO-000007",
        receiptFolios: ["RCP-000003", "RCP-000004"],
      },
      lines: [
        {
          ...(base.lines[0] as PdfPurchaseInput["lines"][number]),
          unitCost: "125",
          orderedUnitCost: "120",
        },
      ],
    };
    const texto = papel(deOrden);
    expect(texto).toContain(
      "pdf.purchase.order: OCO-000007 · pdf.purchase.receipts: RCP-000003, RCP-000004",
    );
    expect(texto).toContain("pdf.purchase.priceVariance #1: 120.00 → 125.00");
    // Al costo acordado, ninguna leyenda.
    expect(
      papel({
        ...deOrden,
        lines: [{ ...(deOrden.lines[0] as PdfPurchaseInput["lines"][number]), unitCost: "120" }],
      }),
    ).not.toContain("priceVariance");
    expect(papel(base)).not.toContain("pdf.purchase.order");
  });

  /**
   * Lo que ocupa la tabla de productos SIN la columna del producto («*»): los
   * anchos fijos más el relleno que el diseño deja a cada lado de cada celda.
   * Con una columna «auto» no se puede saber de antemano y puede salirse de la hoja.
   */
  function anchoSinProducto(input: PdfPurchaseInput): number {
    const definicion = buildPurchaseDefinition(input, t) as { content: unknown[] };
    const nodo = definicion.content.find(
      (n) => (n as { table?: { headerRows?: number } }).table?.headerRows === 1,
    ) as {
      table: { widths: (number | string)[] };
      layout: {
        paddingLeft: (i: number, node: unknown) => number;
        paddingRight: (i: number, node: unknown) => number;
      };
    };
    const { widths } = nodo.table;
    expect(widths.filter((w) => w === "*")).toHaveLength(1);
    expect(widths.every((w) => w === "*" || typeof w === "number")).toBe(true);
    const fijos = widths.reduce<number>((suma, w) => suma + (typeof w === "number" ? w : 0), 0);
    const relleno = widths.reduce<number>(
      (suma, _w, i) => suma + nodo.layout.paddingLeft(i, nodo) + nodo.layout.paddingRight(i, nodo),
      0,
    );
    return fijos + relleno;
  }

  it("con lotes, la tabla cabe en la hoja carta y la caducidad no se sale del papel (Carlos, 2026-12-20)", () => {
    // Hoja carta: 612 pt menos 40 de margen por lado. Al producto le quedan al
    // menos 70 pt, el ancho que tenía en el papel que Carlos imprimió.
    const anchoUtil = 612 - 40 - 40;
    const conLote: PdfPurchaseInput = {
      ...base,
      lines: [
        {
          ...(base.lines[0] as PdfPurchaseInput["lines"][number]),
          sku: "7501842952890",
          lotCode: "GSR503526",
          expiresAt: "2031-08-01",
        },
      ],
    };
    expect(anchoSinProducto(conLote)).toBeLessThanOrEqual(anchoUtil - 70);
    // Sin lotes sobra todavía más espacio.
    expect(anchoSinProducto(base)).toBeLessThanOrEqual(anchoUtil - 70);
  });
});
