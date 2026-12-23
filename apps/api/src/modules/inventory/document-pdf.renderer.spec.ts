import {
  buildDocumentDefinition,
  type PdfDocumentInput,
  type PdfRow,
} from "./document-pdf.renderer";

/**
 * F3-DOC-07 — el papel que alguien firma.
 *
 * Se testea el `docDefinition` y no el binario: lo que importa es QUÉ dice el
 * documento, y comparar bytes de un PDF sería frágil y no explicaría nada
 * cuando falle.
 */
describe("buildDocumentDefinition (F3-DOC-07)", () => {
  const t = (key: string) => key;

  const base: PdfDocumentInput = {
    tenant: {
      name: "Mi Negocio",
      legalName: "DISTRIBUIDORA DEL NORTE S.A. DE C.V.",
      taxId: "DNO010203AB4",
      timezone: "America/Mexico_City",
    },
    document: {
      folio: "ENT-000042",
      type: "entry",
      status: "confirmed",
      warehouseName: "Central",
      linkedWarehouseName: null,
      reasonCode: "invoice",
      reference: "F-88213",
      reasonNote: null,
      createdAt: new Date("2026-08-18T19:42:00Z"),
      confirmedAt: new Date("2026-08-18T19:45:00Z"),
      canceledAt: null,
      createdByName: "Ana Ruiz",
      authorizedByName: null,
    },
    locale: "es",
    currency: "MXN",
    rows: [
      {
        lineNo: 1,
        sku: "PAR-500",
        name: "Paracetamol",
        presentationName: "Caja ×12",
        presentationFactor: "12",
        isPackage: true,
        quantityInput: "3",
        quantityBase: "36",
        baseUnit: "unit",
        unitCost: "15.50",
        lotCode: null,
        expiresAt: null,
        location: null,
        theoretical: null,
        counted: null,
      },
    ],
  };

  /** La fila de referencia, ya estrechada: `base.rows[0]` es `PdfRow | undefined`. */
  const fila = base.rows[0] as PdfRow;

  const textos = (def: unknown): string => JSON.stringify(def);

  /**
   * F4-TICKET-03 — el papel nombra la unidad, no su código.
   *
   * Defecto preexistente de F3, reportado el 2026-08-20 y más visible desde que
   * `unit` se llama «Pieza»: la celda decía `36 unit`. **Es el papel que alguien
   * firma al recibir mercancía** — quien lo lee cuenta piezas, no códigos de un
   * catálogo interno que nunca vio.
   */
  describe("la unidad se NOMBRA, no se imprime su código (F4-TICKET-03)", () => {
    it("una fila en `unit` dice «piezas», no «unit»", () => {
      const json = textos(buildDocumentDefinition(base, t));

      expect(json).toContain("36 piezas");
      expect(json).not.toContain("36 unit");
    });

    it("en inglés dice «pieces»", () => {
      const json = textos(buildDocumentDefinition({ ...base, locale: "en" }, t));

      expect(json).toContain("36 pieces");
    });

    /**
     * Los decimales los decide la CATEGORÍA de la unidad: un peso lleva tres,
     * una pieza ninguna. Sin `formatQuantity`, la columna mostraba `2.5000` en
     * un producto que se cuenta de a uno.
     */
    it("una fila en `kg` lleva tres decimales y su nombre", () => {
      const json = textos(
        buildDocumentDefinition(
          {
            ...base,
            rows: [{ ...fila, baseUnit: "kg", quantityBase: "2.5", presentationName: null }],
          },
          t,
        ),
      );

      expect(json).toContain("2.500 kilogramos");
    });

    it("una pieza NO lleva decimales", () => {
      const json = textos(
        buildDocumentDefinition(
          { ...base, rows: [{ ...fila, quantityBase: "36.0000", presentationName: null }] },
          t,
        ),
      );

      expect(json).toContain("36 piezas");
      expect(json).not.toContain("36.0000");
    });

    /**
     * ⚠ LA BARRERA. Cualquier celda con el patrón `<número> <código>` es el
     * defecto volviendo por otra fila — el `quantityInput` de la equivalencia,
     * una columna nueva, un tipo de documento que nadie miró.
     */
    it("ninguna celda deja escapar un código de unidad crudo", () => {
      for (const unidad of ["unit", "kg", "gr", "l", "ml", "m", "cm"]) {
        const json = textos(
          buildDocumentDefinition({ ...base, rows: [{ ...fila, baseUnit: unidad }] }, t),
        );

        expect(json).not.toMatch(new RegExp(`\\d\\s${unidad}\\b`));
      }
    });
  });

  describe("el encabezado", () => {
    it("usa la razón social y el RFC del negocio", () => {
      const def = buildDocumentDefinition(base, t);

      expect(textos(def)).toContain("DISTRIBUIDORA DEL NORTE S.A. DE C.V.");
      expect(textos(def)).toContain("DNO010203AB4");
    });

    it("cae al nombre comercial si no hay razón social", () => {
      const def = buildDocumentDefinition(
        {
          ...base,
          tenant: {
            name: "Mi Negocio",
            legalName: null,
            taxId: null,
            timezone: "America/Mexico_City",
          },
        },
        t,
      );

      expect(textos(def)).toContain("Mi Negocio");
    });

    it("el folio va siempre, es lo que la persona busca", () => {
      expect(textos(buildDocumentDefinition(base, t))).toContain("ENT-000042");
    });
  });

  /**
   * El OTRO almacén de un traspaso no se llama igual de los dos lados: en la
   * SALIDA es a dónde va la mercancía, en la ENTRADA es de dónde vino.
   * Imprimir "Almacén destino" en la recepción le decía a quien recibe en
   * Almacén Sur que su destino era Almacén Central.
   */
  describe("el otro almacén del traspaso", () => {
    it("en una SALIDA se llama destino", () => {
      const def = buildDocumentDefinition(
        {
          ...base,
          document: {
            ...base.document,
            type: "exit",
            reasonCode: "transfer",
            linkedWarehouseName: "Almacén Sur",
          },
        },
        t,
      );

      expect(textos(def)).toContain("pdf.destination");
      expect(textos(def)).not.toContain("pdf.origin");
    });

    it("en una ENTRADA se llama ORIGEN", () => {
      const def = buildDocumentDefinition(
        {
          ...base,
          document: {
            ...base.document,
            type: "entry",
            reasonCode: "transfer",
            linkedWarehouseName: "Almacén Central",
          },
        },
        t,
      );

      expect(textos(def)).toContain("pdf.origin");
      expect(textos(def)).not.toContain("pdf.destination");
    });
  });

  describe("la marca de agua", () => {
    /**
     * Un papel sin marca es un papel que alguien va a firmar. Un borrador
     * impreso por error no puede parecer un documento asentado.
     */
    it("un borrador sale marcado", () => {
      const def = buildDocumentDefinition(
        { ...base, document: { ...base.document, status: "draft" } },
        t,
      );

      expect((def as { watermark?: unknown }).watermark).toBeDefined();
    });

    it("un anulado también", () => {
      const def = buildDocumentDefinition(
        { ...base, document: { ...base.document, status: "canceled" } },
        t,
      );

      expect((def as { watermark?: unknown }).watermark).toBeDefined();
    });

    it("un confirmado NO lleva marca: es el documento de verdad", () => {
      const def = buildDocumentDefinition(base, t);

      expect((def as { watermark?: unknown }).watermark).toBeUndefined();
    });
  });

  describe("el cuerpo cambia por tipo", () => {
    it("una entrada muestra presentación y costo", () => {
      const json = textos(buildDocumentDefinition(base, t));

      expect(json).toContain("Caja ×12");
      expect(json).toContain("15.50");
    });

    /**
     * Carlos, 2026-09-08: el PDF imprimía «6», «20.5», «15.2» — el decimal
     * crudo de la base. Un papel que alguien firma como comprobante de una
     * compra dice el importe como se lee: con su moneda y sus dos decimales,
     * igual que la pantalla donde se capturó.
     */
    it("el costo se imprime a dos decimales, sin símbolo: la moneda se dice UNA vez, en el encabezado", () => {
      // Carlos (2026-09-08, segunda pasada): «CA$40.00» en cada fila saturaba.
      // La moneda es una sola para todo el documento, así que va arriba.
      const json = textos(
        buildDocumentDefinition({ ...base, rows: [{ ...fila, unitCost: "1250.5" }] }, t),
      );

      expect(json).toContain("1,250.50");
      expect(json).not.toContain("$1,250.50");
      expect(json).not.toContain('"1250.5"');
    });

    it("la referencia va DEBAJO de la moneda: primero en qué moneda, luego qué factura", () => {
      const json = textos(buildDocumentDefinition(base, t));

      expect(json.indexOf("pdf.currency")).toBeGreaterThan(-1);
      expect(json.indexOf("pdf.currency")).toBeLessThan(json.indexOf("pdf.reference"));
    });

    it("el encabezado dice la moneda con su nombre y su código, en el idioma de quien lee", () => {
      const es = textos(buildDocumentDefinition(base, t));
      expect(es).toContain("pdf.currency");
      expect(es).toContain("Peso mexicano (MXN)");

      const en = textos(buildDocumentDefinition({ ...base, locale: "en", currency: "CAD" }, t));
      expect(en).toContain("Canadian Dollar (CAD)");
    });

    it("una línea sin costo deja la celda vacía, no un «$0.00» que nadie capturó", () => {
      const json = textos(
        buildDocumentDefinition({ ...base, rows: [{ ...fila, unitCost: null }] }, t),
      );

      expect(json).not.toContain("$0.00");
    });

    it("una salida NO muestra costo: no tiene precio de compra", () => {
      const json = textos(
        buildDocumentDefinition(
          {
            ...base,
            document: { ...base.document, type: "exit", reasonCode: "loss" },
            rows: [{ ...fila, unitCost: null }],
          },
          t,
        ),
      );

      expect(json).not.toContain("pdf.unitCost");
      // Sin importes no hay moneda que declarar.
      expect(json).not.toContain("pdf.currency");
    });

    it("un inventario físico muestra teórico, contado y diferencia", () => {
      const json = textos(
        buildDocumentDefinition(
          {
            ...base,
            document: { ...base.document, type: "physical_count", reasonCode: "physical_count" },
            rows: [
              {
                ...fila,
                presentationName: null,
                unitCost: null,
                theoretical: "120",
                counted: "115",
              },
            ],
          },
          t,
        ),
      );

      expect(json).toContain("pdf.theoretical");
      expect(json).toContain("pdf.counted");
      expect(json).toContain("pdf.difference");
      // 115 − 120 = −5, y la diferencia se muestra calculada.
      expect(json).toContain("-5");
    });
  });

  describe("el pie", () => {
    it("cuenta renglones y nunca suma cantidades de unidades distintas", () => {
      const json = textos(
        buildDocumentDefinition(
          {
            ...base,
            rows: [
              { ...fila, quantityBase: "36", baseUnit: "unit" },
              { ...fila, lineNo: 2, quantityBase: "2.5", baseUnit: "kg" },
            ],
          },
          t,
        ),
      );

      expect(json).toContain("pdf.countLines: 2");
      // Sumar 36 unidades + 2.5 kg daría 38.5 de nada.
      expect(json).not.toContain("38.5");
      expect(json).not.toContain("pdf.totalUnits");
    });

    /** Carlos, 2026-12-23: los números al pie de una factura, y el granel en su unidad. */
    describe("renglones, piezas y granel", () => {
      const pie = (rows: PdfRow[], document = base.document) => {
        const json = textos(buildDocumentDefinition({ ...base, document, rows }, t));
        return [/pdf\.countLines: (\d+)/, /pdf\.countPieces: ([\d.]+)/, /Kilogramos: ([\d.]+)/].map(
          (patron) => patron.exec(json)?.[1],
        );
      };
      const suelta: PdfRow = {
        ...fila,
        presentationName: null,
        presentationFactor: null,
        isPackage: false,
        quantityInput: "50",
        quantityBase: "50",
      };

      it("las piezas se suman, una caja cuenta 1 y los kilos van en su fila", () => {
        const granel = { ...suelta, baseUnit: "kg", quantityInput: "0.75", quantityBase: "0.75" };
        // 50 piezas + 3 cajas; lo que se pesa, aparte.
        expect(pie([suelta, fila, granel])).toEqual(["3", "53", "0.750"]);
      });

      it("una Bolsa 1 Kg repartida entre lotes suma sus bolsas, no kilos", () => {
        const bolsas = (cantidad: string): PdfRow => ({
          ...fila,
          presentationName: "Bolsa 1 Kg",
          presentationFactor: "1",
          baseUnit: "kg",
          quantityInput: cantidad,
          quantityBase: cantidad,
        });
        expect(pie([bolsas("1.5"), bolsas("3.5")])).toEqual(["2", "5", undefined]);
      });

      it("una caja que salió de dos lotes son dos filas y una sola pieza", () => {
        const parte = (quantityInput: string, quantityBase: string) => ({
          ...fila,
          quantityInput,
          quantityBase,
        });
        // 2 cajas de 12 repartidas en tres lotes: 8 + 8 + 8. Sumar los
        // redondeos (0.6666 × 3) no daría 2.
        const tercio = "0.66666666666666666667";
        expect(pie([parte(tercio, "8"), parte(tercio, "8"), parte(tercio, "8")])).toEqual([
          "3",
          "2",
          undefined,
        ]);
      });

      it("en un inventario físico son las piezas CONTADAS, no las teóricas", () => {
        const contada = { ...suelta, quantityInput: "40", theoretical: "40", counted: "35" };
        expect(
          pie(
            [
              contada,
              { ...contada, counted: null },
              { ...contada, baseUnit: "kg", counted: "0" },
              { ...contada, baseUnit: "kg", counted: "12.6" },
            ],
            { ...base.document, type: "physical_count" },
          ),
        ).toEqual(["4", "35", "12.600"]);
      });
    });

    it("lleva las tres líneas de firma", () => {
      const json = textos(buildDocumentDefinition(base, t));

      expect(json).toContain("pdf.deliveredBy");
      expect(json).toContain("pdf.receivedBy");
      expect(json).toContain("pdf.authorizedBy");
    });

    /**
     * Criterio de cierre de F3: «uno de 300 líneas sale paginado con el
     * encabezado repetido». `headerRows: 1` es lo que hace que pdfmake repita
     * la fila de títulos en cada hoja — sin él, de la página 2 en adelante hay
     * números sin decir de qué columna son. Estaba implementado y **sin un
     * solo test**: lo destapó ejecutar el checklist en vez de leerlo.
     */
    it("una tabla larga repite el encabezado en cada hoja", () => {
      const largo = {
        ...base,
        rows: Array.from({ length: 300 }, (_, indice) => ({
          ...(base.rows[0] as (typeof base.rows)[number]),
          lineNo: indice + 1,
        })),
      };

      const definicion = buildDocumentDefinition(largo, t) as unknown as {
        content: { table?: { headerRows?: number; body: unknown[] } }[];
      };
      const tabla = definicion.content.find((bloque) => bloque.table !== undefined)?.table;

      expect(tabla?.headerRows).toBe(1);
      // 300 líneas + la fila de encabezado.
      expect(tabla?.body).toHaveLength(301);
    });
  });
});

/**
 * Carlos (2026-09-02): en el PDF del inventario físico salían vacías las
 * columnas de teórico y contado, y en el de entradas y salidas la caducidad
 * del lote decía «Sun Aug 23» — el `toString()` de un Date, en inglés y sin
 * año, en un papel que se firma en español.
 */
describe("el papel dice lo que la pantalla (Carlos, 2026-09-02)", () => {
  const t = (key: string) => key;
  const base: PdfDocumentInput = {
    tenant: { name: "Mi Negocio", legalName: null, taxId: null, timezone: "America/Mexico_City" },
    document: {
      folio: "INV-000014",
      type: "physical_count",
      status: "confirmed",
      warehouseName: "Central",
      linkedWarehouseName: null,
      reasonCode: "physical_count",
      reference: null,
      reasonNote: null,
      createdAt: new Date("2026-09-02T01:50:00Z"),
      confirmedAt: new Date("2026-09-02T01:55:00Z"),
      canceledAt: null,
      createdByName: "Carlos Cinco",
      authorizedByName: null,
    },
    locale: "es",
    currency: "MXN",
    rows: [],
  };
  const fila: PdfRow = {
    lineNo: 1,
    sku: "064042603179",
    name: "Oatmeal Bars",
    presentationName: null,
    presentationFactor: null,
    isPackage: false,
    quantityInput: null,
    quantityBase: null,
    baseUnit: "unit",
    unitCost: null,
    lotCode: null,
    expiresAt: null,
    location: null,
    theoretical: null,
    counted: null,
  };
  const textos = (def: unknown): string => JSON.stringify(def);

  it("el conteo imprime teórico, contado y diferencia formateados por su unidad", () => {
    const json = textos(
      buildDocumentDefinition(
        { ...base, rows: [{ ...fila, theoretical: "200.0000", counted: "185.0000" }] },
        t,
      ),
    );

    expect(json).toContain('"200","185","-15"');
    expect(json).not.toContain("200.0000");
  });

  it("un kilo contado con decimales conserva sus tres decimales", () => {
    const json = textos(
      buildDocumentDefinition(
        {
          ...base,
          rows: [{ ...fila, baseUnit: "kg", theoretical: "2.5000", counted: "2.2500" }],
        },
        t,
      ),
    );

    expect(json).toContain('"2.500","2.250","-0.250"');
  });

  it("la caducidad del lote sale como «2026 Ago 23» en español", () => {
    const json = textos(
      buildDocumentDefinition(
        {
          ...base,
          document: { ...base.document, type: "entry", reasonCode: "adjustment" },
          rows: [{ ...fila, quantityBase: "5", lotCode: "ST1", expiresAt: new Date("2026-08-23") }],
        },
        t,
      ),
    );

    expect(json).toContain("ST1 · 2026 Ago 23");
    expect(json).not.toContain("Sun Aug");
  });

  it("y como «2026 Aug 23» en inglés, aunque llegue como texto", () => {
    const json = textos(
      buildDocumentDefinition(
        {
          ...base,
          locale: "en",
          document: { ...base.document, type: "exit", reasonCode: "adjustment" },
          rows: [{ ...fila, quantityBase: "1", lotCode: "ST1", expiresAt: "2026-09-30" }],
        },
        t,
      ),
    );

    expect(json).toContain("ST1 · 2026 Sep 30");
  });
});

/**
 * Carlos (2026-09-02, revisado): «50 = 50 piezas» es decir lo mismo dos
 * veces. La equivalencia se imprime solo cuando la presentación NO es de
 * factor 1 — «3 = 36 piezas» sí le sirve a quien recibe.
 */
describe("la equivalencia solo cuando aporta", () => {
  const t = (key: string) => key;
  const base: PdfDocumentInput = {
    tenant: { name: "Mi Negocio", legalName: null, taxId: null, timezone: "America/Mexico_City" },
    document: {
      folio: "ENT-000024",
      type: "entry",
      status: "confirmed",
      warehouseName: "Central",
      linkedWarehouseName: null,
      reasonCode: "adjustment",
      reference: null,
      reasonNote: null,
      createdAt: new Date("2026-09-02T02:23:00Z"),
      confirmedAt: new Date("2026-09-02T02:30:00Z"),
      canceledAt: null,
      createdByName: "Carlos Cinco",
      authorizedByName: null,
    },
    locale: "es",
    currency: "MXN",
    rows: [],
  };
  const fila: PdfRow = {
    lineNo: 1,
    sku: "064042603179",
    name: "Oatmeal Bars",
    presentationName: "Pieza",
    presentationFactor: "1",
    isPackage: false,
    quantityInput: "50",
    quantityBase: "50.0000",
    baseUnit: "unit",
    unitCost: null,
    lotCode: null,
    expiresAt: null,
    location: null,
    theoretical: null,
    counted: null,
  };
  const textos = (def: unknown): string => JSON.stringify(def);

  it("con factor 1 la celda dice solo «50 piezas»", () => {
    const json = textos(buildDocumentDefinition({ ...base, rows: [fila] }, t));

    expect(json).toContain('"50 piezas"');
    expect(json).not.toContain("50 = 50");
  });

  it("con otro factor sigue diciendo «3 = 36 piezas»", () => {
    const json = textos(
      buildDocumentDefinition(
        {
          ...base,
          rows: [{ ...fila, presentationName: "Caja ×12", quantityInput: "3", quantityBase: "36" }],
        },
        t,
      ),
    );

    expect(json).toContain("3 = 36 piezas");
  });

  /** «Bolsa 1 Kg» vale 1, pero 5 bolsas no son «5 kilogramos» a secas (Carlos, 2026-12-23). */
  it("una Bolsa 1 Kg dice «5 = 5 kilogramos»; el kilo a granel, solo sus kilos", () => {
    const kilos: PdfRow = { ...fila, baseUnit: "kg", quantityInput: "5", quantityBase: "5.0000" };
    const celdas = (row: PdfRow) => textos(buildDocumentDefinition({ ...base, rows: [row] }, t));

    expect(celdas({ ...kilos, presentationName: "Bolsa 1 Kg", isPackage: true })).toContain(
      '"5 = 5 kilogramos"',
    );
    expect(celdas({ ...kilos, presentationName: "Kilogramo" })).toContain('"5 kilogramos"');
  });

  it("un empaque que vale una pieza sigue sin repetirse", () => {
    const json = textos(
      buildDocumentDefinition(
        { ...base, rows: [{ ...fila, presentationName: "Paquete", isPackage: true }] },
        t,
      ),
    );

    expect(json).toContain('"50 piezas"');
  });
});

/**
 * Carlos (2026-09-02): la «Fecha» del papel es la del ESTADO del documento —
 * el asiento o la cancelación—, en la zona del NEGOCIO y en el idioma de
 * quien imprime. Salía la apertura, en `es-MX` y en UTC fijos: un conteo
 * asentado a las 7 de la noche de CDMX decía «mañana».
 */
describe("la fecha del papel es la del estado, en la zona del negocio", () => {
  const t = (key: string) => key;
  const base: PdfDocumentInput = {
    tenant: { name: "Mi Negocio", legalName: null, taxId: null, timezone: "America/Mexico_City" },
    document: {
      folio: "INV-000014",
      type: "physical_count",
      status: "confirmed",
      warehouseName: "Central",
      linkedWarehouseName: null,
      reasonCode: "physical_count",
      reference: null,
      reasonNote: null,
      // 1 de septiembre a las 19:50 en CDMX (UTC−6): en UTC ya es día 2.
      createdAt: new Date("2026-09-02T01:50:00Z"),
      confirmedAt: new Date("2026-09-03T15:00:00Z"),
      canceledAt: null,
      createdByName: "Carlos Cinco",
      authorizedByName: null,
    },
    locale: "es",
    currency: "MXN",
    rows: [],
  };
  const textos = (def: unknown): string => JSON.stringify(def);

  it("un confirmado imprime el día del asiento, y la captura aparte si fue otro día", () => {
    const json = textos(buildDocumentDefinition(base, t));

    expect(json).toMatch(/pdf\.date: ","bold":true\},"03\/09\/26/);
    expect(json).toMatch(/pdf\.openedAt: ","bold":true\},"01\/09\/26/);
  });

  it("si se capturó y asentó el mismo día, la captura no se repite", () => {
    const json = textos(
      buildDocumentDefinition(
        { ...base, document: { ...base.document, confirmedAt: new Date("2026-09-02T03:10:00Z") } },
        t,
      ),
    );

    expect(json).toMatch(/pdf\.date: ","bold":true\},"01\/09\/26/);
    expect(json).not.toContain("pdf.openedAt");
  });

  it("en inglés la fecha sigue el formato del idioma", () => {
    const json = textos(buildDocumentDefinition({ ...base, locale: "en" }, t));

    expect(json).toMatch(/pdf\.date: ","bold":true\},"9\/3\/26/);
  });

  it("un cancelado imprime el día de la cancelación", () => {
    const json = textos(
      buildDocumentDefinition(
        {
          ...base,
          document: {
            ...base.document,
            status: "canceled",
            confirmedAt: null,
            canceledAt: new Date("2026-09-05T20:00:00Z"),
          },
        },
        t,
      ),
    );

    expect(json).toMatch(/pdf\.date: ","bold":true\},"05\/09\/26/);
  });

  /**
   * F10-MANFIX-19 — la HORA no lleva «a.m./p.m.»: `fecha()` usaba
   * `es-MX`/`en-US` completos, con `dateStyle` y `timeStyle` en el MISMO
   * locale, y la hora salía en 12 horas — el formato que la 16 ya había
   * sacado de la barra del turno y el panel del vendedor.
   */
  it("la hora sale sin «a.m.» ni «p.m.» — 22:15 UTC son las 16:15 en CDMX", () => {
    const json = textos(
      buildDocumentDefinition(
        { ...base, document: { ...base.document, confirmedAt: new Date("2026-09-03T22:15:00Z") } },
        t,
      ),
    );

    expect(json).toMatch(/pdf\.date: ","bold":true\},"03\/09\/26 16:15/);
    expect(json).not.toMatch(/a\.\s?m\.|p\.\s?m\./i);
  });
});
