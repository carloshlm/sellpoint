import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_TICKET_SETTINGS, TICKET_LOGO_SVG } from "@sellpoint/shared";
import { buildTicketDefinition, type TicketInput, type TicketRow } from "./ticket.renderer";

/**
 * F4-TICKET-01 — el papel que el cliente se lleva.
 *
 * Se testea el `docDefinition`, no el binario: lo que importa es QUÉ dice el
 * papel, y comparar bytes de un PDF no lo responde. Mismo molde que
 * `document-pdf.renderer.spec.ts`.
 */
describe("buildTicketDefinition (F4-TICKET-01)", () => {
  const t = (key: string) => key;

  const fila: TicketRow = {
    kind: "product",
    description: "Paracetamol 500mg — Caja ×12",
    quantity: "2",
    baseUnit: "unit",
    isPackage: false,
    unitPrice: "15.00",
    lineTotal: "30.00",
    lotCode: null,
    taxGroupCode: null,
  };

  const base: TicketInput = {
    tenant: {
      name: "Mi Negocio",
      legalName: "DISTRIBUIDORA DEL NORTE S.A. DE C.V.",
      taxId: "DNO010203AB4",
      country: "MX",
    },
    // Ya colapsado por el service (2026-08-26): almacén con fallback al tenant.
    header: { address: "Av. Siempre Viva 742", phone: "+525512345678" },
    kind: "sale",
    folio: "VTA-000042",
    createdAt: new Date("2026-08-21T19:42:00Z"),
    timeZone: "America/Mexico_City",
    sellerName: "Ana Ruiz",
    warehouseName: "Central",
    rows: [fila],
    subtotal: "30.00",
    discount: "0.00",
    total: "30.00",
    taxMode: "included",
    taxBase: "30.00",
    taxes: [],
    taxMarks: [],
    paymentMethod: "cash",
    received: "50.00",
    change: "20.00",
    note: null,
    currency: "MXN",
    locale: "es",
    width: "58mm",
    settings: DEFAULT_TICKET_SETTINGS,
    logo: null,
  };

  const textos = (def: unknown): string => JSON.stringify(def);

  describe("el papel", () => {
    it("sale del ancho pedido y con alto AUTOMÁTICO", () => {
      const angosto = buildTicketDefinition(base, t) as { pageSize: { width: number } };
      const ancho = buildTicketDefinition({ ...base, width: "80mm" }, t) as {
        pageSize: { width: number; height: string };
      };

      expect(ancho.pageSize.width).toBeGreaterThan(angosto.pageSize.width);
      // Un ticket de tres líneas no puede salir con treinta centímetros de
      // papel en blanco abajo, que es lo que da un alto fijo.
      expect(ancho.pageSize.height).toBe("auto");
    });

    /**
     * Carlos (2026-10-31): en una térmica de 80 mm el ticket salía con margen
     * a la izquierda y cortado a la derecha. El cabezal no imprime los 80 mm:
     * imprime 72 (576 puntos a 203 ppp), y 48 en papel de 58. La página mide
     * eso, con 2 mm por lado, para que nada caiga fuera de lo imprimible.
     */
    it.each([
      ["80mm", 72],
      ["58mm", 48],
    ] as const)("en papel de %s la página mide lo que imprime el cabezal: %s mm", (papel, mm) => {
      const def = buildTicketDefinition({ ...base, width: papel }, t) as {
        pageSize: { width: number };
        pageMargins: number[];
      };
      const enMm = (pt: number) => Math.round((pt / 2.83) * 10) / 10;

      expect(enMm(def.pageSize.width)).toBe(mm);
      expect(enMm(def.pageMargins[0] ?? 0)).toBe(2);
      expect(enMm(def.pageMargins[2] ?? 0)).toBe(2);
    });

    it("encabeza con el nombre del negocio, y la razón social va junto al RFC", () => {
      const json = textos(buildTicketDefinition(base, t));

      expect(json).toContain("Mi Negocio");
      expect(json).toContain("DISTRIBUIDORA DEL NORTE S.A. DE C.V. · RFC: DNO010203AB4");
    });

    /**
     * El contacto del encabezado (2026-08-26) llega YA colapsado en `header`
     * (almacén con fallback al negocio — la regla vive en ticketHeaderContact
     * y se prueba allá). Acá solo se fija que el renderer lo pinta.
     */
    it("pinta la dirección y el teléfono del header", () => {
      const json = textos(buildTicketDefinition(base, t));

      expect(json).toContain("Av. Siempre Viva 742");
      expect(json).toContain("ticket.phone: +525512345678");
    });

    it("sin contacto no pinta líneas vacías (null y cadena en blanco)", () => {
      const sinContacto = textos(
        buildTicketDefinition({ ...base, header: { address: null, phone: null } }, t),
      );
      expect(sinContacto).not.toContain("ticket.phone");

      const enBlanco = textos(
        buildTicketDefinition({ ...base, header: { address: "   ", phone: "" } }, t),
      );
      expect(enBlanco).not.toContain("ticket.phone");
    });

    it("el folio va siempre: es lo que la persona busca", () => {
      expect(textos(buildTicketDefinition(base, t))).toContain("VTA-000042");
    });
  });

  describe("las líneas", () => {
    /**
     * ⚠ Lecciones del 2026-08-20. La unidad se NOMBRA y la cantidad se formatea
     * según su categoría: nadie lee «unit» y nadie cuenta «2.0000» piezas.
     */
    it("nombra la unidad y no imprime su código", () => {
      const json = textos(buildTicketDefinition(base, t));

      expect(json).toContain("2 piezas");
      expect(json).not.toContain("2 unit");
    });

    /** Carlos, 2026-09-12: «1 Bolsa 10Kg» salía como «1.000 kilogramo». */
    it("una presentación con factor imprime su nombre y la equivalencia en la unidad base", () => {
      const json = textos(
        buildTicketDefinition(
          {
            ...base,
            rows: [
              {
                ...fila,
                baseUnit: "kg",
                quantity: "1",
                isPackage: true,
                presentation: { name: "Bolsa 10Kg", factor: "10.0000" },
              },
            ],
          },
          t,
        ),
      );

      // Un valor redondo va entero (Carlos, 2026-11-23).
      expect(json).toContain("1 Bolsa 10Kg (10 kilogramos)");
      expect(json).not.toContain("1.000 kilogramo");
    });

    it("una cantidad por peso lleva sus tres decimales", () => {
      const json = textos(
        buildTicketDefinition({ ...base, rows: [{ ...fila, baseUnit: "kg", quantity: "0.5" }] }, t),
      );

      expect(json).toContain("0.500 kilogramos");
    });

    /**
     * Un servicio no sale del anaquel: no tiene unidad base, y ponerle
     * «piezas» sería inventar una medida que nadie definió.
     */
    it("un servicio no lleva unidad", () => {
      const json = textos(
        buildTicketDefinition(
          { ...base, rows: [{ ...fila, description: "Consulta", baseUnit: null, quantity: "1" }] },
          t,
        ),
      );

      expect(json).not.toContain("1 piezas");
      expect(json).toContain("Consulta");
    });

    it("el lote sale impreso cuando FEFO eligió uno", () => {
      const json = textos(
        buildTicketDefinition({ ...base, rows: [{ ...fila, lotCode: "L-8823" }] }, t),
      );

      expect(json).toContain("L-8823");
    });

    it("sin lote no se imprime una etiqueta vacía", () => {
      expect(textos(buildTicketDefinition(base, t))).not.toContain("ticket.lot");
    });
  });

  describe("los totales", () => {
    it("muestra el total", () => {
      expect(textos(buildTicketDefinition(base, t))).toContain("$30.00");
    });

    /**
     * Carlos (2026-10-31): el total se tiene que distinguir de un vistazo.
     * «TOTAL» en mayúsculas, la letra un poco más grande que los demás
     * importes (8) sin exagerar, y un poco de aire arriba y abajo.
     */
    it("el renglón del TOTAL va en mayúsculas, más grande y con aire", () => {
      const def = buildTicketDefinition(base, t) as { content: unknown[] };
      const renglon = def.content.find((nodo) => JSON.stringify(nodo).includes("TICKET.TOTAL")) as
        | { columns: { text: string; fontSize?: number }[]; margin: number[] }
        | undefined;

      expect(renglon?.columns.map((c) => c.text)).toEqual(["TICKET.TOTAL", "$30.00"]);
      for (const columna of renglon?.columns ?? []) {
        expect(columna.fontSize).toBeGreaterThan(8);
        expect(columna.fontSize).toBeLessThanOrEqual(11);
      }
      expect(renglon?.margin[1]).toBeGreaterThanOrEqual(4);
      expect(renglon?.margin[3]).toBeGreaterThanOrEqual(4);
    });

    it("sin descuento NO imprime la línea de subtotal: sería ruido", () => {
      const json = textos(buildTicketDefinition(base, t));

      expect(json).not.toContain("ticket.discount");
      expect(json).not.toContain("ticket.subtotal");
    });

    it("con descuento imprime subtotal y descuento", () => {
      const json = textos(buildTicketDefinition({ ...base, discount: "5.00", total: "25.00" }, t));

      expect(json).toContain("ticket.subtotal");
      expect(json).toContain("-$5.00");
    });

    it("con efectivo imprime el recibido y el vuelto", () => {
      const json = textos(buildTicketDefinition(base, t));

      expect(json).toContain("ticket.received");
      expect(json).toContain("$20.00");
    });
  });

  /**
   * F10-TIPS-REG — la propina bajo el cobro. Textos reales de `ticket.json`
   * (no la llave): lo que se prueba es lo que el cliente lee en su papel.
   */
  describe("la propina (F10-TIPS-REG)", () => {
    const real = (key: string): string => {
      const [archivo, ...ruta] = key.split(".");
      const raiz = JSON.parse(
        readFileSync(join(__dirname, `../../i18n/es/${archivo}.json`), "utf8"),
      ) as Record<string, unknown>;
      const valor = ruta.reduce<unknown>(
        (nodo, parte) => (nodo as Record<string, unknown> | undefined)?.[parte],
        raiz,
      );
      return typeof valor === "string" ? valor : key;
    };
    const conPropina = (extra: Partial<TicketInput>): string =>
      JSON.stringify(buildTicketDefinition({ ...base, ...extra }, real));
    /** Los textos en el orden en que salen en el papel. */
    const orden = (json: string, textos: string[]): number[] => textos.map((x) => json.indexOf(x));

    it("efectivo con propina en efectivo: Pago, Recibido, Propina 15 % y Cambio, en ese orden", () => {
      const json = conPropina({
        total: "100.00",
        received: "200.00",
        change: "85.00",
        tip: { amount: "15.00", percent: "15", method: "cash", grandTotal: "115.00" },
      });

      expect(json).toContain("Propina 15 %");
      expect(json).toContain("$15.00");
      expect(json).toContain("$85.00");
      const posiciones = orden(json, ["Pago", "Recibido", "Propina 15 %", "Cambio"]);
      expect(posiciones.every((p) => p >= 0)).toBe(true);
      expect([...posiciones].sort((a, b) => a - b)).toEqual(posiciones);
      expect(json).not.toContain("(en efectivo)");
      expect(json).not.toContain("Total en la terminal");
    });

    it("tarjeta con propina en tarjeta: Propina 15 % y «Total en la terminal» con la propina", () => {
      const json = conPropina({
        paymentMethod: "card",
        received: null,
        change: null,
        total: "100.00",
        tip: { amount: "15.00", percent: "15", method: "card", grandTotal: "115.00" },
      });

      expect(json).toContain("Propina 15 %");
      expect(json).toContain("Total en la terminal");
      expect(json).toContain("$115.00");
      expect(json).not.toContain("(en efectivo)");
    });

    it("transferencia con propina en transferencia: «Total transferido»", () => {
      const json = conPropina({
        paymentMethod: "transfer",
        received: null,
        change: null,
        total: "100.00",
        tip: { amount: "10.00", percent: "10", method: "transfer", grandTotal: "110.00" },
      });

      expect(json).toContain("Propina 10 %");
      expect(json).toContain("Total transferido");
      expect(json).toContain("$110.00");
    });

    it("tarjeta con propina en efectivo: «(en efectivo)» y sin total de terminal", () => {
      const json = conPropina({
        paymentMethod: "card",
        received: null,
        change: null,
        total: "100.00",
        tip: { amount: "20.00", percent: "20", method: "cash", grandTotal: "120.00" },
      });

      expect(json).toContain("Propina 20 %");
      expect(json).toContain("(en efectivo)");
      expect(json).not.toContain("Total en la terminal");
      expect(json).not.toContain("$120.00");
    });

    it("sin porcentaje que decir (cuenta en cero) imprime «Propina» a secas", () => {
      const json = conPropina({
        paymentMethod: "card",
        received: null,
        change: null,
        tip: { amount: "5.00", percent: null, method: "card", grandTotal: "5.00" },
      });

      expect(json).toContain('"text":"Propina"');
      expect(json).not.toContain("{percent}");
    });

    it("sin propina el papel es idéntico: tip ausente o null no agrega ni una línea", () => {
      const sin = JSON.stringify(buildTicketDefinition(base, real));

      expect(JSON.stringify(buildTicketDefinition({ ...base, tip: null }, real))).toBe(sin);
      expect(sin).not.toContain("Propina");
    });
  });

  describe("varios métodos de pago (F10-SPLITPAY)", () => {
    const real = (key: string): string => {
      const [archivo, ...ruta] = key.split(".");
      const raiz = JSON.parse(
        readFileSync(join(__dirname, `../../i18n/es/${archivo}.json`), "utf8"),
      ) as Record<string, unknown>;
      const valor = ruta.reduce<unknown>(
        (nodo, parte) => (nodo as Record<string, unknown> | undefined)?.[parte],
        raiz,
      );
      return typeof valor === "string" ? valor : key;
    };
    const mixto = (extra: Partial<TicketInput>): string =>
      JSON.stringify(buildTicketDefinition({ ...base, ...extra }, real));
    const orden = (json: string, textos: string[]): number[] => textos.map((x) => json.indexOf(x));
    const efectivoYTarjeta: Partial<TicketInput> = {
      total: "500.00",
      paymentMethod: null,
      payments: [
        { method: "cash", amount: "300.00" },
        { method: "card", amount: "200.00" },
      ],
      received: "500.00",
      change: "200.00",
    };

    it("un renglón por método con su importe, después Recibido y Cambio; sin el renglón «Pago»", () => {
      const json = mixto(efectivoYTarjeta);

      expect(json).toContain(
        '{"columns":[{"text":"Efectivo"},{"text":"$300.00","alignment":"right"}]}',
      );
      expect(json).toContain(
        '{"columns":[{"text":"Tarjeta"},{"text":"$200.00","alignment":"right"}]}',
      );
      expect(json).not.toContain('"text":"Pago"');
      const posiciones = orden(json, ["Efectivo", "Tarjeta", "Recibido", "Cambio"]);
      expect(posiciones.every((p) => p >= 0)).toBe(true);
      expect([...posiciones].sort((a, b) => a - b)).toEqual(posiciones);
    });

    it("con propina en tarjeta: «Total en la terminal» con lo de la tarjeta más la propina", () => {
      const json = mixto({
        ...efectivoYTarjeta,
        tip: { amount: "30.00", percent: "6", method: "card", grandTotal: "230.00" },
      });

      expect(json).toContain("Total en la terminal");
      expect(json).toContain("$230.00");
      expect(json).not.toContain("(en efectivo)");
    });

    it("con propina en efectivo y una parte en efectivo: no hay nota, el Cambio ya la descuenta", () => {
      const json = mixto({
        ...efectivoYTarjeta,
        change: "170.00",
        tip: { amount: "30.00", percent: "6", method: "cash", grandTotal: "330.00" },
      });

      expect(json).toContain("Propina 6 %");
      expect(json).toContain("$170.00");
      expect(json).not.toContain("(en efectivo)");
      expect(json).not.toContain("Total en la terminal");
    });

    it("tarjeta y transferencia sin efectivo, con propina en efectivo: «(en efectivo)», sin Recibido ni Cambio", () => {
      const json = mixto({
        total: "500.00",
        paymentMethod: null,
        payments: [
          { method: "card", amount: "300.00" },
          { method: "transfer", amount: "200.00" },
        ],
        received: null,
        change: null,
        tip: { amount: "20.00", percent: "4", method: "cash", grandTotal: "20.00" },
      });

      expect(json).toContain(
        '{"columns":[{"text":"Transferencia"},{"text":"$200.00","alignment":"right"}]}',
      );
      expect(json).toContain("(en efectivo)");
      expect(json).not.toContain("Recibido");
      expect(json).not.toContain("Cambio");
    });
  });

  describe("la cotización se ve DISTINTA de un ticket", () => {
    const cotizacion: TicketInput = {
      ...base,
      kind: "quote",
      folio: "COT-000007",
      paymentMethod: null,
      received: null,
      change: null,
    };

    /**
     * ⚠ Decisión de Carlos. Sin la marca, el cliente vuelve con un papel que
     * parece un comprobante de pago por algo que nunca pagó.
     */
    it("lleva la marca COTIZACIÓN", () => {
      expect(textos(buildTicketDefinition(cotizacion, t))).toContain("ticket.quoteMark");
    });

    /**
     * ⚠ La leyenda es una decisión de NEGOCIO, no cortesía: los precios no se
     * congelan (F4-QUOTE-02), así que el papel tiene que decir que el final se
     * calcula en caja. Sin eso, el cliente vuelve en un mes reclamando un
     * número que el sistema ya no reconoce.
     */
    it("lleva la leyenda de que el precio final se calcula en caja", () => {
      const json = textos(buildTicketDefinition(cotizacion, t));

      expect(json).toContain("ticket.quoteDisclaimer");
      expect(json).not.toContain("ticket.thanks");
    });

    it("NO imprime método de pago, recibido ni vuelto: no se cobró nada", () => {
      const json = textos(buildTicketDefinition(cotizacion, t));

      expect(json).not.toContain("ticket.payment");
      expect(json).not.toContain("ticket.received");
      expect(json).not.toContain("ticket.change");
    });

    it("una venta NO lleva la marca ni la leyenda", () => {
      const json = textos(buildTicketDefinition(base, t));

      expect(json).not.toContain("ticket.quoteMark");
      expect(json).not.toContain("ticket.quoteDisclaimer");
    });
  });

  describe("el dinero y el idioma", () => {
    /**
     * Carlos (2026-09-13): el ticket de un negocio de Canadá decía «CA$16.00»
     * en cada renglón. El negocio tiene UNA moneda: va el símbolo corto, como
     * en cualquier ticket de México, en los dos idiomas y para los tres
     * dólares. La moneda se NOMBRA en Mi perfil, no en cada renglón.
     */
    it.each([
      ["CAD", "en"],
      ["CAD", "es"],
      ["USD", "es"],
      ["MXN", "en"],
    ] as const)(
      "%s en %s: el dinero lleva «$» a secas, sin prefijo de país ni código ISO",
      (currency, locale) => {
        const json = textos(buildTicketDefinition({ ...base, currency, locale }, t));

        expect(json).toContain("$");
        expect(json).not.toMatch(/CA\$|MX\$|US\$/);
        expect(json).not.toContain(`${currency}\u00A0`);
      },
    );

    it("en inglés la unidad se nombra en inglés", () => {
      const json = textos(buildTicketDefinition({ ...base, locale: "en" }, t));

      expect(json).toContain("2 pieces");
    });
  });

  /**
   * F10-MANFIX-07 — la hora del papel es la del NEGOCIO. El renderer
   * formateaba sin `timeZone`, con la zona del proceso: en producción el API
   * corre en UTC y una venta de las 10:40 en la Ciudad de México salía a las
   * 16:40.
   *
   * F10-MANFIX-19 — la HORA ya no lleva «a.m./p.m.»: `fechaCorta` usaba
   * `es-MX`, el mismo formato de 12 horas que la 16 ya había sacado de la
   * barra del turno y el panel del vendedor. Ahora es el helper que también
   * usa el papel del turno de Recepción (antes tenía su propia copia,
   * `fechaYHora`, en `turn-ticket.renderer.ts`) — los dos papeles del
   * mostrador dicen la hora igual. Los PDF de inventario quedan fuera de
   * este arreglo: siguen con `a.m./p.m.`.
   */
  describe("la fecha y la hora (F10-MANFIX-07 y F10-MANFIX-19)", () => {
    const alas1640Utc: TicketInput = { ...base, createdAt: new Date("2026-09-24T16:40:00Z") };

    /** La línea de la fecha: la única del papel con forma de dd/mm/aa. */
    const lineaDeFecha = (input: TicketInput): string =>
      (buildTicketDefinition(input, t).content as { text?: unknown }[])
        .map((nodo) => nodo.text)
        .find(
          (texto): texto is string =>
            typeof texto === "string" && /\d{1,2}\/\d{1,2}\/\d{2}/.test(texto),
        ) ?? "";

    it("salen en la zona del negocio, no en la del servidor", () => {
      const cdmx = lineaDeFecha({ ...alas1640Utc, timeZone: "America/Mexico_City" });
      expect(cdmx).toContain("24/09/26");
      expect(cdmx).toMatch(/\b10:40\b/);
      // Otra zona, otra hora: la zona sale del negocio y no de la máquina que
      // imprime. Terranova va a media hora del resto, así que ni un servidor
      // en UTC ni una computadora de desarrollo caen en ella por accidente.
      expect(lineaDeFecha({ ...alas1640Utc, timeZone: "America/St_Johns" })).toMatch(/\b14:10\b/);
    });

    it("una zona inválida no deja sin ticket: cae a UTC", () => {
      expect(lineaDeFecha({ ...alas1640Utc, timeZone: "Zona/Inexistente" })).toMatch(/\b16:40\b/);
    });

    it("la hora no lleva «a.m.» ni «p.m.»", () => {
      const cdmx = lineaDeFecha({ ...alas1640Utc, timeZone: "America/Mexico_City" });
      expect(cdmx).not.toMatch(/a\.\s?m\.|p\.\s?m\./i);
    });
  });
  /**
   * F4-TICKETCFG-05 — el papel obedece la configuración del negocio: cada
   * línea del encabezado sale solo con su toggle, el pie es el mensaje propio
   * si lo hay, y el logotipo va arriba de todo. La leyenda de la cotización no
   * se apaga con nada.
   */
  /**
   * Filas, unidades y servicios (Carlos, 2026-11-16): una opción de la
   * configuración, apagada por omisión. La regla de conteo vive en
   * `ticket-counts.spec.ts`; aquí, cuándo y cómo sale en el papel.
   */
  describe("filas, unidades y servicios", () => {
    const conConteo = { ...DEFAULT_TICKET_SETTINGS, showItemCounts: true };
    const consulta: TicketRow = {
      ...fila,
      kind: "service",
      description: "Consulta médica",
      quantity: "1",
      baseUnit: null,
    };

    it("apagada (el default) no imprime la línea", () => {
      const json = textos(buildTicketDefinition({ ...base, rows: [fila, consulta] }, t));
      expect(json).not.toContain("ticket.countLines");
    });

    it("prendida dice filas, unidades y servicios", () => {
      const json = textos(
        buildTicketDefinition({ ...base, rows: [fila, consulta], settings: conConteo }, t),
      );
      expect(json).toContain(
        "ticket.countLines: 2 · ticket.countUnits: 2 · ticket.countServices: 1",
      );
    });

    it("5 bolsas de 1 kg son 5 unidades; lo de a granel sigue contando 1 por fila", () => {
      const bolsa: TicketRow = {
        ...fila,
        quantity: "5",
        baseUnit: "kg",
        isPackage: true,
        presentation: { name: "Bolsa 1 Kg", factor: "1.0000" },
      };
      const granel: TicketRow = { ...fila, quantity: "2", baseUnit: "kg" };
      const json = textos(
        buildTicketDefinition({ ...base, rows: [bolsa, granel], settings: conConteo }, t),
      );
      expect(json).toContain("ticket.countLines: 2 · ticket.countUnits: 6");
      // El renglón nombra la bolsa: «5 kilogramos» no explicaba las 5 unidades.
      expect(json).toContain("5 Bolsa 1 Kg (5 kilogramos)");
      expect(json).toContain("2 kilogramos");
    });

    it("sin servicios no dice «Servicios»", () => {
      const json = textos(buildTicketDefinition({ ...base, settings: conConteo }, t));
      expect(json).toContain("ticket.countLines: 1 · ticket.countUnits: 2");
      expect(json).not.toContain("ticket.countServices");
    });

    it("con solo servicios no dice «Unidades»", () => {
      const json = textos(
        buildTicketDefinition({ ...base, rows: [consulta], settings: conConteo }, t),
      );
      expect(json).toContain("ticket.countLines: 1 · ticket.countServices: 1");
      expect(json).not.toContain("ticket.countUnits");
    });

    it("también sale en la cotización", () => {
      const json = textos(
        buildTicketDefinition(
          { ...base, kind: "quote", folio: "COT-000007", settings: conConteo },
          t,
        ),
      );
      expect(json).toContain("ticket.countLines: 1 · ticket.countUnits: 2");
    });
  });

  describe("la configuración del ticket (F4-TICKETCFG-05)", () => {
    const apagado = {
      ...DEFAULT_TICKET_SETTINGS,
      showBusinessName: false,
      showTaxId: false,
      showAddress: false,
      showPhone: false,
      showWarehouse: false,
    };

    it("con todo apagado el encabezado no dice negocio, RFC, dirección ni teléfono, y la fecha va sin almacén", () => {
      const json = textos(buildTicketDefinition({ ...base, settings: apagado }, t));
      expect(json).not.toContain("DISTRIBUIDORA DEL NORTE");
      expect(json).not.toContain("DNO010203AB4");
      expect(json).not.toContain("Av. Siempre Viva 742");
      expect(json).not.toContain("+525512345678");
      expect(json).not.toContain("Central");
      // Lo que no es del encabezado sigue: folio y vendedor.
      expect(json).toContain("VTA-000042");
      expect(json).toContain("Ana Ruiz");
    });

    it("con todo prendido (defaults) el encabezado sigue completo", () => {
      const json = textos(buildTicketDefinition(base, t));
      expect(json).toContain("DISTRIBUIDORA DEL NORTE");
      expect(json).toContain("DNO010203AB4");
      expect(json).toContain("Central");
    });

    it("el pie es el mensaje propio si lo hay; si no, el de fábrica", () => {
      const propio = textos(
        buildTicketDefinition(
          { ...base, settings: { ...DEFAULT_TICKET_SETTINGS, footerMessage: "Vuelva pronto" } },
          t,
        ),
      );
      expect(propio).toContain("Vuelva pronto");
      expect(propio).not.toContain("ticket.thanks");
      expect(textos(buildTicketDefinition(base, t))).toContain("ticket.thanks");
    });

    it("en la cotización la leyenda del precio sigue aunque haya mensaje propio", () => {
      const json = textos(
        buildTicketDefinition(
          {
            ...base,
            kind: "quote",
            settings: { ...DEFAULT_TICKET_SETTINGS, footerMessage: "Vuelva pronto" },
          },
          t,
        ),
      );
      expect(json).toContain("ticket.quoteDisclaimer");
      expect(json).toContain("Vuelva pronto");
    });

    it("el logotipo va ARRIBA: un preset como nodo svg, una imagen propia como nodo image, y sin logotipo nada", () => {
      const conSvg = buildTicketDefinition({ ...base, logo: { svg: TICKET_LOGO_SVG.pharmacy } }, t);
      const primero = (conSvg.content as Record<string, unknown>[])[0];
      expect(primero).toMatchObject({ svg: TICKET_LOGO_SVG.pharmacy, alignment: "center" });
      expect(typeof primero?.width).toBe("number");

      const conPng = buildTicketDefinition(
        { ...base, logo: { dataUrl: "data:image/png;base64,AAAA" } },
        t,
      );
      const primeroPng = (conPng.content as Record<string, unknown>[])[0];
      expect(primeroPng).toMatchObject({
        image: "data:image/png;base64,AAAA",
        alignment: "center",
      });

      // Sin logotipo el papel EMPIEZA por el encabezado; el código de barras
      // del pie también es un nodo svg, así que se mira el primer nodo.
      const sinLogo = (buildTicketDefinition(base, t).content as Record<string, unknown>[])[0];
      expect(sinLogo).toHaveProperty("text");
      expect(sinLogo).not.toHaveProperty("svg");
      expect(sinLogo).not.toHaveProperty("image");
    });

    it("el logotipo escala con el papel: más ancho en 80 mm que en 58 mm", () => {
      const ancho = (w: "58mm" | "80mm") =>
        (
          buildTicketDefinition({ ...base, width: w, logo: { svg: TICKET_LOGO_SVG.cafe } }, t)
            .content as { width: number }[]
        )[0]?.width ?? 0;
      expect(ancho("80mm")).toBeGreaterThan(ancho("58mm"));
    });

    /**
     * 2026-12-19, pedido de Carlos: la imagen propia ocupa hasta el 70 % del
     * ancho útil y hasta 12 mm de alto en papel de 80 mm (7.8 mm en 58 mm).
     * El renderer convierte con 2.83 puntos por milímetro.
     */
    it("una imagen propia cabe en 47.6 × 12 mm en 80 mm y en 30.8 × 7.8 mm en 58 mm", () => {
      const cajaMm = (w: "58mm" | "80mm") => {
        const nodo = (
          buildTicketDefinition(
            { ...base, width: w, logo: { dataUrl: "data:image/png;base64,AAAA" } },
            t,
          ).content as { fit?: [number, number] }[]
        )[0];
        const [ancho, alto] = nodo?.fit ?? [0, 0];
        return { ancho: ancho / 2.83, alto: alto / 2.83 };
      };
      const ochenta = cajaMm("80mm");
      expect(ochenta.ancho).toBeCloseTo(47.6, 1);
      expect(ochenta.alto).toBeCloseTo(12, 1);
      const cincuentaYOcho = cajaMm("58mm");
      expect(cincuentaYOcho.ancho).toBeCloseTo(30.8, 1);
      expect(cincuentaYOcho.alto).toBeCloseTo(7.8, 1);
    });

    it("los dibujos de fábrica siguen al 40 % del ancho útil: 17.6 mm en 58 mm y 27.2 mm en 80 mm", () => {
      const anchoMm = (w: "58mm" | "80mm") =>
        ((
          buildTicketDefinition({ ...base, width: w, logo: { svg: TICKET_LOGO_SVG.pharmacy } }, t)
            .content as { width: number }[]
        )[0]?.width ?? 0) / 2.83;
      expect(Math.abs(anchoMm("58mm") - 17.6)).toBeLessThan(0.2);
      expect(Math.abs(anchoMm("80mm") - 27.2)).toBeLessThan(0.2);
    });
  });
  /**
   * 2026-12-20 — una impresora térmica solo tiene puntos negros. El controlador
   * convierte un gris en un patrón de puntos o no lo imprime, y a 6 puntos el
   * lote y la leyenda del IVA salían cortados o tenues en el ticket de un
   * cliente. Todo lo que se imprime va en negro; el lote y la leyenda, a 6
   * puntos para que no saturen el ticket (Carlos eligió ese tamaño).
   */
  describe("la impresora térmica solo imprime negro", () => {
    const conLoteEIva: TicketInput = {
      ...base,
      rows: [{ ...fila, lotCode: "L-8823", taxGroupCode: "IVA16" }],
      taxMarks: [{ code: "IVA16", mark: "A", label: "IVA 16%" }],
    };

    /** Junta cada nodo con `text` exacto, recorriendo todo el docDefinition. */
    const nodoConTexto = (def: unknown, texto: string): Record<string, unknown> | undefined => {
      if (Array.isArray(def)) {
        for (const hijo of def) {
          const hallado = nodoConTexto(hijo, texto);
          if (hallado) return hallado;
        }
        return undefined;
      }
      if (def !== null && typeof def === "object") {
        const nodo = def as Record<string, unknown>;
        if (nodo.text === texto) return nodo;
        for (const valor of Object.values(nodo)) {
          const hallado = nodoConTexto(valor, texto);
          if (hallado) return hallado;
        }
      }
      return undefined;
    };

    /** Todos los valores de `color`, `lineColor` y `fillColor` del docDefinition. */
    const colores = (def: unknown): string[] => {
      if (Array.isArray(def)) return def.flatMap(colores);
      if (def === null || typeof def !== "object") return [];
      return Object.entries(def as Record<string, unknown>).flatMap(([clave, valor]) =>
        ["color", "lineColor", "fillColor"].includes(clave) && typeof valor === "string"
          ? [valor]
          : colores(valor),
      );
    };

    it("el lote sale en negro y a 6 puntos", () => {
      const nodo = nodoConTexto(buildTicketDefinition(conLoteEIva, t), "ticket.lot: L-8823");

      expect(nodo).toBeDefined();
      expect(nodo?.color ?? "#000000").toBe("#000000");
      expect(nodo?.fontSize).toBe(6);
    });

    it("la leyenda del IVA sale en negro y a 6 puntos", () => {
      const nodo = nodoConTexto(buildTicketDefinition(conLoteEIva, t), "A = IVA 16%");

      expect(nodo).toBeDefined();
      expect(nodo?.color ?? "#000000").toBe("#000000");
      expect(nodo?.fontSize).toBe(6);
    });

    it("ningún texto ni línea del ticket ni de la cotización va en gris", () => {
      for (const kind of ["sale", "quote"] as const) {
        const def = buildTicketDefinition({ ...conLoteEIva, kind }, t);

        expect(colores(def).filter((c) => c.toLowerCase() !== "#000000")).toEqual([]);
      }
    });
  });
});

/**
 * ── EL CÓDIGO DE BARRAS DEL FOLIO (2026-08-24, pedido de Carlos) ──────────
 *
 * Al pie del ticket, en Code-128 con el folio COMPLETO — alfanumérico, así
 * que no hay tope de dígitos ni reinicio de numeración que inventar. Va en
 * AMBOS papeles a propósito: escanear una cotización en el carrito ya carga
 * la cotización a la venta (quoteLookup), y escanear una venta la encuentra
 * en el historial por el buscador de folio.
 */
describe("el código de barras del folio", () => {
  const t = (key: string) => key;
  const fila: TicketRow = {
    kind: "product",
    description: "Paracetamol 500mg",
    quantity: "1",
    baseUnit: "unit",
    isPackage: false,
    unitPrice: "15.00",
    lineTotal: "15.00",
    lotCode: null,
    taxGroupCode: null,
  };
  const base: TicketInput = {
    tenant: { name: "Mi Negocio", legalName: null, taxId: null, country: null },
    header: { address: null, phone: null },
    kind: "sale",
    folio: "VTA-000042",
    createdAt: new Date("2026-08-21T19:42:00Z"),
    timeZone: "America/Mexico_City",
    sellerName: "Ana",
    warehouseName: "Central",
    rows: [fila],
    subtotal: "15.00",
    discount: "0.00",
    total: "15.00",
    taxMode: "included",
    taxBase: "0.00",
    taxes: [],
    taxMarks: [],
    paymentMethod: "cash",
    received: null,
    change: null,
    note: null,
    currency: "MXN",
    locale: "es",
    width: "58mm",
    settings: DEFAULT_TICKET_SETTINGS,
    logo: null,
  };

  /**
   * ── EL CÓDIGO DIARIO DE 12 DÍGITOS (2026-08-24, diseño de Carlos) ────
   *
   * La venta nueva trae `barcode` (202608240045): las barras codifican ESO y
   * el número se pinta VISIBLE debajo — como nodo de texto de pdfmake y no
   * `includetext` de bwip, para que el papel tenga una sola tipografía. La
   * venta vieja (barcode null) y la cotización caen a las barras del folio.
   */
  it("una venta CON código diario pinta sus barras y el número visible", () => {
    const def = JSON.stringify(buildTicketDefinition({ ...base, barcode: "202608240045" }, t));

    expect(def).toContain("<svg");
    expect(def).toContain("202608240045");
  });

  it("una venta VIEJA (sin código) cae a las barras del folio", () => {
    const def = JSON.stringify(buildTicketDefinition({ ...base, barcode: null }, t));

    expect(def).toContain("<svg");
    // El número diario no existe: no puede aparecer ni inventarse.
    expect(def).not.toContain("202608240045");
  });

  it("la VENTA lleva el código al pie", () => {
    const def = JSON.stringify(buildTicketDefinition(base, t));

    expect(def).toContain('"svg"');
    expect(def).toContain("<svg");
  });

  it("la COTIZACIÓN también: escanearla carga la cotización a la venta", () => {
    const def = JSON.stringify(
      buildTicketDefinition({ ...base, kind: "quote", folio: "COT-000003" }, t),
    );

    expect(def).toContain("<svg");
  });

  it("el ancho se deriva del papel, nunca es fijo", () => {
    // Regla del archivo: todo elemento de ancho fijo revienta el margen de
    // 58 mm. El nodo svg declara su width calculado desde el ancho útil.
    const def = buildTicketDefinition(base, t) as {
      content: ({ svg?: string; width?: number } | unknown)[];
    };
    const nodo = def.content.find(
      (item): item is { svg: string; width: number } =>
        typeof item === "object" && item !== null && "svg" in item,
    );

    expect(nodo).toBeDefined();
    expect(nodo?.width).toBeGreaterThan(0);
    // 58mm ≈ 164pt de página menos márgenes: el código no puede excederlo.
    expect(nodo?.width).toBeLessThanOrEqual(58 * 2.83 - 2 * 5 * 2.83);
  });
});

/**
 * F4-TAX-12 — el desglose del impuesto en el pie.
 *
 * Sin componentes, el papel es el de siempre (la migración de México no
 * cambia lo que ya se imprimía donde no hay impuesto). Con componentes:
 * México incluido cuadra base + IVA = total; Columbia Británica imprime GST
 * y PST en filas SEPARADAS (CRA), y también cuadra.
 */
describe("el desglose del impuesto (F4-TAX-12)", () => {
  const t = (key: string) => key;
  const conDescuento = (input: TicketInput): TicketInput => ({
    ...input,
    subtotal: "116.00",
    discount: "16.00",
    total: "100.00",
  });
  const baseSinImpuesto = (): TicketInput => ({
    tenant: { name: "Mi Negocio", legalName: null, taxId: null, country: null },
    header: { address: null, phone: null },
    kind: "sale",
    folio: "VTA-000001",
    createdAt: new Date("2026-09-06T18:00:00Z"),
    timeZone: "America/Mexico_City",
    sellerName: "Ana",
    warehouseName: "Central",
    rows: [],
    subtotal: "116.00",
    discount: "0.00",
    total: "116.00",
    taxMode: "included",
    taxBase: "116.00",
    taxes: [],
    taxMarks: [],
    paymentMethod: "cash",
    received: null,
    change: null,
    note: null,
    currency: "MXN",
    locale: "es",
    width: "58mm",
    settings: DEFAULT_TICKET_SETTINGS,
    logo: null,
  });
  const filasDelPie = (def: unknown): string[] => {
    const content = (def as { content: unknown[] }).content;
    return (
      content
        .map((n) => JSON.stringify(n))
        // Sin distinguir mayúsculas: el TOTAL va en mayúsculas (2026-10-31).
        .filter((s) => s.toLowerCase().includes("ticket.") || s.includes("%"))
    );
  };

  it("sin componentes, el pie es EXACTAMENTE el de siempre, con y sin descuento", () => {
    const sin = baseSinImpuesto();
    expect(textosDe(buildTicketDefinition(sin, t))).not.toContain("ticket.taxBase");
    expect(textosDe(buildTicketDefinition(sin, t))).not.toContain("ticket.subtotal");
    const con = buildTicketDefinition(conDescuento(sin), t);
    expect(textosDe(con)).toContain("ticket.subtotal");
    expect(textosDe(con)).toContain("ticket.discount");
    expect(textosDe(con)).not.toContain("ticket.taxBase");
  });

  /**
   * Carlos (2026-09-09): con descuento, «Subtotal» NO puede ser la base
   * gravable — las líneas de arriba suman 116 y el lector espera verlo. El
   * pie dice Subtotal 116 → Descuento −16 → Base gravable 86.21 → IVA 16%
   * 13.79 → Total 100, y las dos restas cierran. Sin descuento, el pie sigue
   * siendo el de F4-TAX-12 (la base como «Subtotal», como todo ticket
   * mexicano).
   */
  it("México incluido con descuento: Subtotal 116 → Descuento → Base gravable 86.21 → IVA 16% 13.79 → Total 100.00, y cuadra", () => {
    const mx = conDescuento({
      ...baseSinImpuesto(),
      taxBase: "86.21",
      taxes: [{ name: "IVA 16%", rate: "16", amount: "13.79" }],
    });
    const texto = textosDe(buildTicketDefinition(mx, t));
    expect(texto).toContain("ticket.subtotal");
    expect(texto).toContain("$116.00");
    expect(texto).toContain("ticket.discount");
    expect(texto).toContain("ticket.taxableBase");
    expect(texto).not.toContain("ticket.taxBase");
    expect(texto).toContain("IVA 16%");
    const pie = filasDelPie(buildTicketDefinition(mx, t)).join(" ");
    expect(pie.indexOf("ticket.subtotal")).toBeLessThan(pie.indexOf("ticket.discount"));
    expect(pie.indexOf("ticket.discount")).toBeLessThan(pie.indexOf("ticket.taxableBase"));
    expect(pie.indexOf("ticket.taxableBase")).toBeLessThan(pie.indexOf("IVA 16%"));
    // El total va en mayúsculas (Carlos, 2026-10-31).
    expect(pie.indexOf("IVA 16%")).toBeLessThan(pie.indexOf("TICKET.TOTAL"));
    expect((116 - 16).toFixed(2)).toBe("100.00");
    expect((86.21 + 13.79).toFixed(2)).toBe("100.00");
  });

  it("México incluido SIN descuento: el pie sigue siendo Subtotal (la base) → IVA → Total", () => {
    const mx: TicketInput = {
      ...baseSinImpuesto(),
      taxBase: "100.00",
      taxes: [{ name: "IVA 16%", rate: "16", amount: "16.00" }],
    };
    const texto = textosDe(buildTicketDefinition(mx, t));
    expect(texto).toContain("ticket.taxBase");
    expect(texto).not.toContain("ticket.taxableBase");
    expect(texto).not.toContain("ticket.subtotal");
    expect(texto).not.toContain("ticket.discount");
  });

  it("Columbia Británica: GST y PST salen en filas SEPARADAS y suman el total", () => {
    const bc: TicketInput = {
      ...baseSinImpuesto(),
      taxMode: "excluded",
      subtotal: "80.00",
      discount: "10.00",
      total: "78.40",
      taxBase: "70.00",
      taxes: [
        { name: "GST 5%", rate: "5", amount: "3.50" },
        { name: "PST 7%", rate: "7", amount: "4.90" },
      ],
    };
    const def = buildTicketDefinition(bc, t);
    const filas = filasDelPie(def);
    expect(filas.some((f) => f.includes("GST 5%") && f.includes("3.50"))).toBe(true);
    expect(filas.some((f) => f.includes("PST 7%") && f.includes("4.90"))).toBe(true);
    expect(filas.some((f) => f.includes("GST 5%") && f.includes("PST 7%"))).toBe(false);
    expect((70 + 3.5 + 4.9).toFixed(2)).toBe("78.40");
  });
});

function textosDe(def: unknown): string {
  return JSON.stringify(def);
}

/**
 * F4-TAXMARK-03 — la letra tras el importe y la leyenda bajo el total, SOLO
 * cuando el ticket mezcla grupos de impuesto (la CRA pide indicar el estatus
 * fiscal de cada línea). Sin marcas, el papel es el de siempre: ni una
 * columna vacía, que en 48 mm cuesta espacio real.
 */
describe("la marca de impuesto por línea (F4-TAXMARK-03)", () => {
  const t = (key: string) => key;
  const linea = (description: string, taxGroupCode: string | null): TicketRow => ({
    kind: "service",
    description,
    quantity: "1",
    baseUnit: null,
    isPackage: false,
    unitPrice: "6.00",
    lineTotal: "6.00",
    lotCode: null,
    taxGroupCode,
  });
  const marcas = [
    { code: "GST", mark: "A", label: "GST 5%" },
    { code: "HST", mark: "B", label: "HST 13%" },
  ];
  const base = (): TicketInput => ({
    tenant: { name: "Mi Negocio", legalName: null, taxId: null, country: null },
    header: { address: null, phone: null },
    kind: "sale",
    folio: "VTA-000008",
    createdAt: new Date("2026-09-10T20:40:00Z"),
    timeZone: "America/Mexico_City",
    sellerName: "Dos Test",
    warehouseName: "Main Warehouse",
    rows: [linea("Service Three", "GST"), linea("Service Four", "HST"), linea("Envío", null)],
    subtotal: "18.00",
    discount: "0.00",
    total: "19.94",
    taxMode: "excluded",
    taxBase: "18.00",
    taxes: [
      { name: "GST 5%", rate: "5", amount: "0.30" },
      { name: "HST 13%", rate: "13", amount: "1.64" },
    ],
    taxMarks: marcas,
    paymentMethod: "card",
    received: null,
    change: null,
    note: null,
    currency: "CAD",
    locale: "en",
    width: "58mm",
    settings: DEFAULT_TICKET_SETTINGS,
    logo: null,
  });
  /** La segunda línea de cada fila: la que trae «1 × $6.00» y el importe. */
  const columnasDeFila = (def: unknown): { text?: string }[][] =>
    (def as { content: { columns?: { text?: string }[] }[] }).content
      .filter((n) => n.columns !== undefined && JSON.stringify(n).includes(" × "))
      .map((n) => n.columns as { text?: string }[]);

  it("con dos grupos, cada fila lleva la letra de su grupo tras el importe; sin grupo, la celda va vacía", () => {
    const filas = columnasDeFila(buildTicketDefinition(base(), t));
    expect(filas.map((c) => c.length)).toEqual([3, 3, 3]);
    expect(filas.map((c) => c[2]?.text)).toEqual(["A", "B", ""]);
  });

  it("la leyenda dice el nombre del grupo, después del Total y antes del cobro", () => {
    const texto = JSON.stringify(buildTicketDefinition(base(), t));
    const leyenda = texto.indexOf("B = HST 13%");
    expect(leyenda).toBeGreaterThan(texto.indexOf("TICKET.TOTAL"));
    expect(leyenda).toBeLessThan(texto.indexOf("ticket.payment"));
    expect(texto).toContain("A = GST 5%");
  });

  it("sin marcas no existe la tercera columna ni la leyenda: el papel de siempre", () => {
    const def = buildTicketDefinition({ ...base(), taxMarks: [] }, t);
    expect(columnasDeFila(def).map((c) => c.length)).toEqual([2, 2, 2]);
    expect(JSON.stringify(def)).not.toContain(" = ");
  });
});

/**
 * F4-TAXMARK-04 — el registro fiscal sale con su nombre según el país del
 * negocio; sin nombre universal, el genérico traducido. La CRA lo exige en
 * tickets de $30 o más, y un número sin nombre no le sirve a nadie.
 */
describe("la etiqueta del registro fiscal por país (F4-TAXMARK-04)", () => {
  const t = (key: string) => key;
  const conRegistro = (country: string | null, taxId: string): TicketInput => ({
    tenant: { name: "Mi Negocio", legalName: null, taxId, country },
    header: { address: null, phone: null },
    kind: "sale",
    folio: "VTA-000001",
    createdAt: new Date("2026-09-10T18:00:00Z"),
    timeZone: "America/Mexico_City",
    sellerName: "Ana",
    warehouseName: "Central",
    rows: [],
    subtotal: "10.00",
    discount: "0.00",
    total: "10.00",
    taxMode: "included",
    taxBase: "10.00",
    taxes: [],
    taxMarks: [],
    paymentMethod: "cash",
    received: null,
    change: null,
    note: null,
    currency: "MXN",
    locale: "es",
    width: "58mm",
    settings: DEFAULT_TICKET_SETTINGS,
    logo: null,
  });

  it("México dice «RFC: …» y Canadá «GST/HST No.: …»", () => {
    expect(JSON.stringify(buildTicketDefinition(conRegistro("MX", "DNO010203AB4"), t))).toContain(
      "RFC: DNO010203AB4",
    );
    expect(
      JSON.stringify(buildTicketDefinition(conRegistro("CA", "123456789 RT0001"), t)),
    ).toContain("GST/HST No.: 123456789 RT0001");
  });

  it("un país no curado (o sin país) va con el genérico traducido", () => {
    expect(JSON.stringify(buildTicketDefinition(conRegistro("JP", "T1234567890123"), t))).toContain(
      "ticket.taxId: T1234567890123",
    );
    expect(JSON.stringify(buildTicketDefinition(conRegistro(null, "X1"), t))).toContain(
      "ticket.taxId: X1",
    );
  });

  it("con la casilla apagada no sale ni el nombre", () => {
    const def = buildTicketDefinition(
      {
        ...conRegistro("MX", "DNO010203AB4"),
        settings: { ...DEFAULT_TICKET_SETTINGS, showTaxId: false },
      },
      t,
    );
    expect(JSON.stringify(def)).not.toContain("RFC");
  });
});

/**
 * F10-MANFIX-14 — el nombre que el cliente conoce va ARRIBA. El encabezado
 * usaba `legalName ?? name`, y el ticket de «Abarrotes La Esquina» decía «Ana
 * Pérez»: para una persona física, el nombre legal deja fuera el que el
 * cliente buscaría. Decisión de Carlos (2026-09-24): el nombre del negocio
 * arriba y el legal junto al RFC; si falta o es el mismo, sale una vez.
 */
describe("el nombre en el ticket (F10-MANFIX-14)", () => {
  const t = (key: string) => key;
  const esquina = (): TicketInput => ({
    tenant: {
      name: "Abarrotes La Esquina",
      legalName: "Ana Pérez",
      taxId: "PEAA850315AB3",
      country: "MX",
    },
    header: { address: "Av. Juárez 123", phone: "+525555012345" },
    kind: "sale",
    folio: "VTA-000482",
    createdAt: new Date("2026-09-24T16:40:00Z"),
    timeZone: "America/Mexico_City",
    sellerName: "Luis Ramírez",
    warehouseName: "Sucursal Centro",
    rows: [],
    subtotal: "258.50",
    discount: "15.00",
    total: "243.50",
    taxMode: "included",
    taxBase: "243.50",
    taxes: [],
    taxMarks: [],
    paymentMethod: "cash",
    received: null,
    change: null,
    note: null,
    currency: "MXN",
    locale: "es",
    width: "58mm",
    settings: DEFAULT_TICKET_SETTINGS,
    logo: null,
  });
  /** Los renglones de texto del papel, en orden. */
  const renglones = (input: TicketInput): { text: string; bold?: boolean }[] =>
    (buildTicketDefinition(input, t).content as { text?: unknown; bold?: boolean }[]).filter(
      (nodo): nodo is { text: string; bold?: boolean } => typeof nodo.text === "string",
    );
  const cuantasVeces = (input: TicketInput, texto: string) =>
    JSON.stringify(buildTicketDefinition(input, t)).split(texto).length - 1;

  it("arriba y en negritas va el nombre del negocio, no el legal", () => {
    const [primero] = renglones(esquina());
    expect(primero).toMatchObject({ text: "Abarrotes La Esquina", bold: true });
  });

  it("el nombre legal va en el renglón del RFC, y una sola vez", () => {
    const textos = renglones(esquina()).map((r) => r.text);
    expect(textos[1]).toBe("Ana Pérez · RFC: PEAA850315AB3");
    expect(cuantasVeces(esquina(), "Ana Pérez")).toBe(1);
  });

  it("sin nombre legal, o si es el mismo nombre, el negocio se nombra una sola vez", () => {
    const sinLegal = esquina();
    sinLegal.tenant = { ...sinLegal.tenant, legalName: null };
    expect(
      renglones(sinLegal)
        .map((r) => r.text)
        .slice(0, 2),
    ).toEqual(["Abarrotes La Esquina", "RFC: PEAA850315AB3"]);

    const mismo = esquina();
    mismo.tenant = { ...mismo.tenant, legalName: "ABARROTES LA ESQUINA" };
    expect(renglones(mismo)[1]?.text).toBe("RFC: PEAA850315AB3");
    expect(cuantasVeces(mismo, "ABARROTES LA ESQUINA")).toBe(0);
  });

  /**
   * El nombre legal VIAJA con el RFC: la casilla del registro fiscal decide
   * los dos. Quien apaga el RFC no quiere su identidad fiscal en el papel, y
   * para una persona física el nombre legal es su nombre propio.
   */
  it("con el RFC apagado, el nombre legal tampoco sale", () => {
    const apagado = { ...esquina(), settings: { ...DEFAULT_TICKET_SETTINGS, showTaxId: false } };
    expect(cuantasVeces(apagado, "Ana Pérez")).toBe(0);
    expect(cuantasVeces(apagado, "PEAA850315AB3")).toBe(0);
    expect(renglones(apagado)[0]?.text).toBe("Abarrotes La Esquina");
  });

  it("con el nombre del negocio apagado, el renglón del RFC sigue con el nombre legal", () => {
    const sinNombre = {
      ...esquina(),
      settings: { ...DEFAULT_TICKET_SETTINGS, showBusinessName: false },
    };
    expect(cuantasVeces(sinNombre, "Abarrotes La Esquina")).toBe(0);
    expect(renglones(sinNombre)[0]?.text).toBe("Ana Pérez · RFC: PEAA850315AB3");
  });

  it("un nombre legal sin RFC capturado sale solo, en ese mismo renglón", () => {
    const sinRfc = esquina();
    sinRfc.tenant = { ...sinRfc.tenant, taxId: null };
    expect(
      renglones(sinRfc)
        .map((r) => r.text)
        .slice(0, 2),
    ).toEqual(["Abarrotes La Esquina", "Ana Pérez"]);
  });

  it("la cotización lleva el mismo encabezado", () => {
    const cotizacion: TicketInput = { ...esquina(), kind: "quote", folio: "COT-000002" };
    expect(
      renglones(cotizacion)
        .map((r) => r.text)
        .slice(0, 2),
    ).toEqual(["Abarrotes La Esquina", "Ana Pérez · RFC: PEAA850315AB3"]);
  });
});

/**
 * F9-RECEP-24 — lo que un módulo le anotó a la venta (ley 31) sale en el
 * papel. El primer uso es Recepción: «TURNO 7» en grande, para que el paciente
 * lo lea de un vistazo. Sin anotaciones, el papel es EL DE SIEMPRE, renglón por
 * renglón: los negocios que no usan Recepción no ven ni un espacio de más.
 */
describe("las anotaciones del ticket (F9-RECEP-24)", () => {
  const tr = (key: string) => (key === "reception.saleAnnotation.turn" ? "Turno" : key);
  const base: TicketInput = {
    tenant: { name: "Clínica", legalName: null, taxId: null, country: "MX" },
    header: { address: null, phone: null },
    kind: "sale",
    folio: "VTA-000123",
    createdAt: new Date("2026-10-21T16:00:00Z"),
    timeZone: "America/Mexico_City",
    sellerName: "Luis",
    warehouseName: "Central",
    rows: [
      {
        kind: "service",
        description: "Consulta médica",
        quantity: "1",
        baseUnit: null,
        isPackage: false,
        unitPrice: "500.00",
        lineTotal: "500.00",
        lotCode: null,
        taxGroupCode: null,
      },
    ],
    subtotal: "500.00",
    discount: "0.00",
    total: "500.00",
    taxMode: "included",
    taxBase: "500.00",
    taxes: [],
    taxMarks: [],
    paymentMethod: "cash",
    received: "500.00",
    change: "0.00",
    note: null,
    currency: "MXN",
    locale: "es",
    width: "58mm",
    settings: DEFAULT_TICKET_SETTINGS,
    logo: null,
  };
  const nodos = (def: unknown) => (def as { content: Record<string, unknown>[] }).content;

  it("sin anotaciones el papel es idéntico al de siempre", () => {
    expect(buildTicketDefinition({ ...base, annotations: [] }, tr)).toEqual(
      buildTicketDefinition(base, tr),
    );
  });

  it("una enfática sale en grande, centrada y en mayúsculas: «TURNO 7»", () => {
    const def = buildTicketDefinition(
      {
        ...base,
        annotations: [{ labelKey: "reception.saleAnnotation.turn", value: "7", emphasis: true }],
      },
      tr,
    );
    const turno = nodos(def).find((n) => n.text === "TURNO 7");

    expect(turno).toMatchObject({ alignment: "center", bold: true });
    expect(Number(turno?.fontSize)).toBeGreaterThanOrEqual(14);
  });

  it("una no enfática sale como renglón chico, con su etiqueta traducida", () => {
    const def = buildTicketDefinition(
      {
        ...base,
        annotations: [{ labelKey: "reception.saleAnnotation.turn", value: "7", emphasis: false }],
      },
      tr,
    );
    const json = JSON.stringify(def);

    expect(json).toContain('"Turno"');
    expect(json).not.toContain("TURNO 7");
  });
});

/**
 * F10-CHANNEL-06 — el ticket imprime el canal de la venta: bajo el folio, un
 * renglón con su nombre y, si la aplicación dio número de pedido, ese número
 * («Uber Eats · 4F2A»). Se lee de lo GUARDADO, así que reimprime igual. Sin
 * canal, el papel es el de antes BYTE A BYTE: la instantánea se tomó con el
 * renderer anterior a los canales (2026-11-28) y no se regenera para que
 * pase; si cambia, cambió el papel de todos los negocios sin canales.
 */
describe("el canal en el ticket (F10-CHANNEL-06)", () => {
  const tr = (key: string) => key;
  const base: TicketInput = {
    tenant: {
      name: "Fonda Doña Mary",
      legalName: "María López",
      taxId: "LOMM800101AB1",
      country: "MX",
    },
    header: { address: "Calle 5 de Mayo 12", phone: "+525512345678" },
    kind: "sale",
    folio: "VTA-000777",
    barcode: "202611280007",
    createdAt: new Date("2026-11-28T19:42:00Z"),
    timeZone: "America/Mexico_City",
    sellerName: "Luis Cajero",
    warehouseName: "Central",
    rows: [
      {
        kind: "product",
        description: "Enchiladas verdes",
        quantity: "2",
        baseUnit: "unit",
        isPackage: false,
        unitPrice: "85.00",
        lineTotal: "170.00",
        lotCode: null,
        taxGroupCode: null,
      },
    ],
    subtotal: "170.00",
    discount: "0.00",
    total: "170.00",
    taxMode: "included",
    taxBase: "170.00",
    taxes: [],
    taxMarks: [],
    paymentMethod: "cash",
    received: "200.00",
    change: "30.00",
    note: null,
    currency: "MXN",
    locale: "es",
    width: "58mm",
    settings: DEFAULT_TICKET_SETTINGS,
    logo: null,
  };
  const nodos = (def: unknown) => (def as { content: Record<string, unknown>[] }).content;
  /** El renglón que sigue al folio. */
  const bajoElFolio = (def: unknown) => {
    const contenido = nodos(def);
    const folio = contenido.findIndex((n) => n.text === base.folio);
    return contenido[folio + 1];
  };

  it("con canal y número de pedido, bajo el folio va «Uber Eats · 4F2A»", () => {
    const def = buildTicketDefinition({ ...base, channel: { name: "Uber Eats", ref: "4F2A" } }, tr);

    expect(bajoElFolio(def)).toEqual({
      text: "Uber Eats · 4F2A",
      alignment: "center",
      fontSize: 7,
    });
  });

  it("con canal y sin número de pedido, bajo el folio va solo el nombre del canal", () => {
    const def = buildTicketDefinition({ ...base, channel: { name: "Para llevar", ref: null } }, tr);

    expect(bajoElFolio(def)).toEqual({ text: "Para llevar", alignment: "center", fontSize: 7 });
    // El resto del papel no se mueve: después del canal sigue la fecha.
    const contenido = nodos(def);
    const folio = contenido.findIndex((n) => n.text === base.folio);
    expect(String(contenido[folio + 2]?.text)).toContain("Central");
  });

  it("sin canal, la definición es igual byte a byte a la de antes de los canales", () => {
    for (const width of ["58mm", "80mm"] as const) {
      expect(JSON.stringify(buildTicketDefinition({ ...base, width }, tr))).toMatchSnapshot(width);
      expect(JSON.stringify(buildTicketDefinition({ ...base, width, channel: null }, tr))).toBe(
        JSON.stringify(buildTicketDefinition({ ...base, width }, tr)),
      );
    }
  });
});

/**
 * F9-RESTO-17 — el papel de la cuenta de una mesa sale del MISMO renderer que
 * la cotización (F9-RESTO-01(a)): `titleKey` y `disclaimerKey` reemplazan la
 * marca y la leyenda de la cotización. Ausentes, el papel de una cotización y
 * el de una venta quedan igual byte a byte a los de antes de la cuenta: las
 * instantáneas se tomaron con el renderer ANTERIOR a estos campos.
 */
describe("el papel de la cuenta del restaurante (F9-RESTO-17)", () => {
  const tr = (key: string) => key;
  const base: TicketInput = {
    tenant: { name: "La Fonda", legalName: null, taxId: null, country: "MX" },
    header: { address: null, phone: null },
    kind: "quote",
    folio: "COT-000031",
    createdAt: new Date("2026-11-28T20:15:00Z"),
    timeZone: "America/Mexico_City",
    sellerName: "Luis Mesero",
    warehouseName: "Centro",
    rows: [
      {
        kind: "product",
        description: "Enchiladas verdes — Orden",
        quantity: "2",
        baseUnit: "unit",
        isPackage: false,
        unitPrice: "95.00",
        lineTotal: "190.00",
        lotCode: null,
        taxGroupCode: null,
      },
    ],
    subtotal: "190.00",
    discount: "0",
    total: "190.00",
    taxMode: "included",
    taxBase: "163.79",
    taxes: [{ name: "IVA 16%", rate: "0.16", amount: "26.21" }],
    taxMarks: [],
    paymentMethod: null,
    received: null,
    change: null,
    note: null,
    currency: "MXN",
    locale: "es",
    width: "58mm",
    settings: DEFAULT_TICKET_SETTINGS,
    logo: null,
  };

  it("sin titleKey ni disclaimerKey, la cotización y la venta son las de siempre byte a byte", () => {
    for (const width of ["58mm", "80mm"] as const) {
      expect(JSON.stringify(buildTicketDefinition({ ...base, width }, tr))).toMatchSnapshot(
        `cotización ${width}`,
      );
      expect(
        JSON.stringify(
          buildTicketDefinition(
            {
              ...base,
              width,
              kind: "sale",
              folio: "VTA-000031",
              paymentMethod: "cash",
              received: "200.00",
              change: "10.00",
            },
            tr,
          ),
        ),
      ).toMatchSnapshot(`venta ${width}`);
    }
  });

  it("con titleKey y disclaimerKey, el papel dice «Cuenta» y su leyenda en lugar de los de la cotización", () => {
    const papel = textos(
      buildTicketDefinition(
        {
          ...base,
          titleKey: "restaurant.checkTicket.title",
          disclaimerKey: "restaurant.checkTicket.disclaimer",
          annotations: [
            { labelKey: "restaurant.saleAnnotation.table", value: "4", emphasis: true },
            { labelKey: "restaurant.saleAnnotation.check", value: "2 de 3", emphasis: false },
          ],
        },
        tr,
      ),
    );

    expect(papel).toContain("restaurant.checkTicket.title");
    expect(papel).toContain("restaurant.checkTicket.disclaimer");
    expect(papel).not.toContain("ticket.quoteMark");
    expect(papel).not.toContain("ticket.quoteDisclaimer");
    // Las anotaciones del módulo se pintan como en la venta: la mesa en grande.
    expect(papel).toContain("RESTAURANT.SALEANNOTATION.TABLE 4");
    expect(papel).toContain("2 de 3");
  });

  it("en la venta, titleKey y disclaimerKey no pintan nada: el papel de la venta no cambia", () => {
    const venta: TicketInput = {
      ...base,
      kind: "sale",
      folio: "VTA-000031",
      paymentMethod: "cash",
    };
    expect(
      textos(
        buildTicketDefinition(
          { ...venta, titleKey: "restaurant.checkTicket.title", disclaimerKey: "x.y" },
          tr,
        ),
      ),
    ).toBe(textos(buildTicketDefinition(venta, tr)));
  });

  const textos = (def: unknown): string => JSON.stringify(def);
});
