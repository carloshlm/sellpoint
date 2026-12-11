import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CASH_MOVEMENT_REASONS_BY_TYPE } from "../pos/dto/cash-movement.dto";
import { buildShiftCloseDefinition, type PdfShiftCloseInput } from "./shift-pdf.renderer";

/**
 * Las llaves de verdad, de su archivo (`pdf.…` de `pdf.json`, el teléfono del
 * encabezado de `medical_clinic.json`): una que falte sale tal cual y la
 * prueba la ve.
 */
const t = (key: string): string => {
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

const base: PdfShiftCloseInput = {
  tenant: {
    name: "Abarrotes La Esquina",
    legalName: null,
    address: "Av. Juárez 10, Centro",
    phone: "5512345678",
    timezone: "America/Mexico_City",
    showBusinessName: true,
    showAddress: true,
    showPhone: true,
    currency: "MXN",
  },
  shift: {
    folio: "TUR-000042",
    status: "closed",
    warehouseName: "Almacén Central",
    openedBy: "Carlos Cinco",
    openedAt: new Date("2026-10-30T20:00:00.000Z"),
    closedBy: "Carlos Cinco",
    closedAt: new Date("2026-10-31T03:30:00.000Z"),
    salesCount: 3,
    openingCash: "1000",
    totals: [
      { method: "cash", total: "21", count: 1 },
      { method: "card", total: "992", count: 1 },
      { method: "transfer", total: "0", count: 0 },
    ],
    cashExpenses: { total: "50", count: 1 },
    calculatedCash: "971",
    declaredCash: "71",
    cashDifference: "-900",
    closingNote: "Faltó un billete",
  },
  sales: [
    {
      folio: "VTA-000069",
      createdAt: new Date("2026-10-30T21:15:00.000Z"),
      seller: "Carlos Cinco",
      paymentMethod: "cash",
      status: "completed",
      total: "21",
    },
    {
      folio: "VTA-000070",
      createdAt: new Date("2026-10-30T22:00:00.000Z"),
      seller: "Carlos Cinco",
      paymentMethod: "card",
      status: "completed",
      total: "992",
    },
    {
      folio: "VTA-000071",
      createdAt: new Date("2026-10-30T22:10:00.000Z"),
      seller: "Carlos Cinco",
      paymentMethod: "cash",
      status: "canceled",
      total: "300",
    },
  ],
  expenses: [
    {
      folio: "GAS-000007",
      category: "Agua",
      description: "Garrafón de agua",
      createdBy: "Carlos Cinco",
      total: "50",
    },
  ],
  locale: "es",
};

const texto = (input: PdfShiftCloseInput) => JSON.stringify(buildShiftCloseDefinition(input, t));

/**
 * Carlos (2026-11-16): el cierre de turno «con su header y abajo el detalle»,
 * en PDF carta, para control interno.
 */
describe("el PDF del cierre de turno", () => {
  it("es carta y lleva el negocio, el folio y quién y cuándo abrió y cerró", () => {
    const definicion = buildShiftCloseDefinition(base, t);
    expect(definicion.pageSize).toBe("LETTER");
    const todo = texto(base);
    for (const pedazo of [
      "Abarrotes La Esquina",
      "Cierre de turno TUR-000042",
      "Almacén Central",
      "Carlos Cinco",
      "30/10/26",
    ]) {
      expect(todo).toContain(pedazo);
    }
    // Ninguna llave sin traducir.
    expect(todo).not.toMatch(/"[a-z_]+\.[a-zA-Z_.]+:?/);
  });

  it("el encabezado es el nombre del negocio; la razón social, si es otra, va debajo", () => {
    const definicion = buildShiftCloseDefinition(
      { ...base, tenant: { ...base.tenant, legalName: "Ana Pérez" } },
      t,
    );
    const encabezado = JSON.stringify(definicion.content[0]);
    expect(encabezado.indexOf("Abarrotes La Esquina")).toBeLessThan(
      encabezado.indexOf("Ana Pérez"),
    );
  });

  it("el arqueo: fondo, cobrado por forma de pago, gastos, esperado, contado y diferencia", () => {
    const todo = texto(base);
    for (const pedazo of [
      "Fondo inicial",
      "1,000.00",
      "Efectivo (1)",
      "21.00",
      "Tarjeta (1)",
      "992.00",
      "Gastos en efectivo (1)",
      "-50.00",
      "Efectivo esperado",
      "971.00",
      "Efectivo contado",
      "71.00",
      "-900.00",
      "Faltó un billete",
    ]) {
      expect(todo).toContain(pedazo);
    }
  });

  it("un turno que cuadró lo dice con palabras", () => {
    const todo = texto({
      ...base,
      shift: { ...base.shift, declaredCash: "971", cashDifference: "0" },
    });
    expect(todo).toContain("Cuadró");
  });

  it("abajo van las ventas, con las canceladas marcadas, y los gastos del cajón", () => {
    const todo = texto(base);
    for (const pedazo of ["Ventas del turno", "VTA-000069", "VTA-000071", "Cancelada"]) {
      expect(todo).toContain(pedazo);
    }
    expect(todo).toContain("Gastos del cajón");
    expect(todo).toContain("Garrafón de agua");
    expect(texto({ ...base, expenses: [] })).not.toContain("Gastos del cajón");
  });

  /**
   * F10-SPLITPAY — una venta pagada con más de un método llega rotulada
   * `multiple` (el servicio decide el rótulo con sus pagos) y el papel dice
   * «Varios métodos»; en inglés, «Multiple methods».
   */
  it("una venta con varios métodos dice «Varios métodos» en la columna Pago (F10-SPLITPAY)", () => {
    const definicion = buildShiftCloseDefinition(
      {
        ...base,
        sales: [
          {
            folio: "VTA-000072",
            createdAt: new Date("2026-10-30T22:30:00.000Z"),
            seller: "Carlos Cinco",
            paymentMethod: "multiple",
            status: "completed",
            total: "500",
          },
        ],
      },
      t,
    );
    const ventas = JSON.stringify(definicion.content).split("Ventas del turno")[1] ?? "";
    expect(ventas).toContain('{"text":"Varios métodos"}');

    const ingles = JSON.parse(readFileSync(join(__dirname, "../../i18n/en/pdf.json"), "utf8")) as {
      shiftClose: { method: Record<string, string> };
    };
    expect(ingles.shiftClose.method.multiple).toBe("Multiple methods");
  });

  /**
   * F10-CASHREASON-07 — cada gasto del cajón dice su categoría, en su propia
   * columna: el pago desde la caja se reconoce por ella («Hielo»).
   */
  it("los gastos del cajón llevan la columna «Categoría» con la de cada uno (F10-CASHREASON-07)", () => {
    const definicion = buildShiftCloseDefinition(
      {
        ...base,
        expenses: [
          {
            folio: "GAS-000008",
            category: "Hielo",
            description: "Dos bolsas",
            createdBy: "Luis Caja",
            total: "80",
          },
        ],
      },
      t,
    );
    const gastos = JSON.stringify(definicion.content).split("Gastos del cajón")[1] ?? "";
    expect(gastos).toContain('{"text":"Categoría","bold":true}');
    expect(gastos).toContain('"GAS-000008","Hielo","Dos bolsas","Luis Caja"');
  });

  it("un turno abierto lleva marca de agua y no inventa el arqueo", () => {
    const abierto = buildShiftCloseDefinition(
      {
        ...base,
        shift: {
          ...base.shift,
          status: "open",
          closedBy: null,
          closedAt: null,
          calculatedCash: null,
          declaredCash: null,
          cashDifference: null,
        },
      },
      t,
    );
    expect(abierto.watermark).toMatchObject({ text: "TURNO ABIERTO" });
    expect(JSON.stringify(abierto)).not.toContain("Efectivo contado");
  });
  /**
   * F10-CASHMOV-06 — las entradas y los retiros de efectivo. En el arqueo, dos
   * renglones entre lo cobrado y los gastos, solo si hubo; abajo, la lista,
   * como la de los gastos del cajón, con el anulado y el retiro sin código
   * marcados: es lo primero que el dueño busca cuando no le cuadra.
   */
  describe("las entradas y los retiros de efectivo (F10-CASHMOV-06)", () => {
    const conMovimientos: PdfShiftCloseInput = {
      ...base,
      shift: { ...base.shift, cashIn: "400", cashOut: "2000" },
      movements: [
        {
          createdAt: new Date("2026-10-30T20:30:00.000Z"),
          type: "in",
          reason: "change_fund",
          amount: "400",
          createdBy: "Carlos Cinco",
          note: null,
          status: "active",
          authorized: false,
        },
        {
          createdAt: new Date("2026-10-30T23:00:00.000Z"),
          type: "out",
          reason: "safe",
          amount: "2000",
          createdBy: "Luis Caja",
          note: "Bolsa 17",
          status: "active",
          authorized: true,
        },
        {
          createdAt: new Date("2026-10-30T23:10:00.000Z"),
          type: "out",
          reason: "owner",
          amount: "300",
          createdBy: "Luis Caja",
          note: null,
          status: "canceled",
          authorized: false,
        },
        {
          createdAt: new Date("2026-10-30T23:20:00.000Z"),
          type: "out",
          reason: "bank_deposit",
          amount: "150",
          createdBy: "Luis Caja",
          note: null,
          status: "active",
          authorized: false,
        },
      ],
    };

    it("sin movimientos no aparecen ni los renglones ni la lista", () => {
      for (const input of [
        base,
        { ...base, shift: { ...base.shift, cashIn: "0", cashOut: "0" }, movements: [] },
      ]) {
        const todo = texto(input);
        expect(todo).not.toContain("Entradas de efectivo");
        expect(todo).not.toContain("Retiros de efectivo");
        expect(todo).not.toContain("Entradas y retiros");
      }
    });

    it("en el arqueo, la entrada suma y el retiro resta, antes de los gastos", () => {
      const definicion = buildShiftCloseDefinition(conMovimientos, t);
      const arqueo = JSON.stringify(
        (definicion.content[2] as { columns: { table?: unknown }[] }).columns[1]?.table,
      );
      expect(arqueo).toContain('"Entradas de efectivo"},{"text":"400.00"');
      expect(arqueo).toContain('"Retiros de efectivo"},{"text":"-2,000.00"');
      expect(arqueo.indexOf("Transferencia")).toBeLessThan(arqueo.indexOf("Entradas de efectivo"));
      expect(arqueo.indexOf("Retiros de efectivo")).toBeLessThan(
        arqueo.indexOf("Gastos en efectivo"),
      );
    });

    it("un renglón en cero no sale: solo entradas, solo su renglón", () => {
      const todo = texto({
        ...conMovimientos,
        shift: { ...base.shift, cashIn: "400", cashOut: "0" },
      });
      expect(todo).toContain("Entradas de efectivo");
      expect(todo).not.toContain("Retiros de efectivo");
    });

    it("la lista dice tipo, motivo, nota, quién e importe; marca el anulado y el retiro sin código", () => {
      const todo = texto(conMovimientos);
      for (const pedazo of [
        "Entradas y retiros de efectivo",
        "Entrada",
        "Retiro",
        "Fondo para cambio",
        "A la caja fuerte",
        "Retiro del dueño",
        "Depósito al banco",
        "Bolsa 17",
        "Luis Caja",
        "2,000.00",
        "Anulado",
        "Sin código",
      ]) {
        expect(todo).toContain(pedazo);
      }
      // Ninguna llave sin traducir.
      expect(todo).not.toMatch(/"[a-z_]+\.[a-zA-Z_.]+:?/);
    });

    /**
     * F10-CASHREASON-07 y 09 — un turno sin pagos desde la caja ni entradas
     * del catálogo imprime EXACTAMENTE lo de antes: la instantánea se tomó
     * con el papel previo a la columna «Categoría» y a las etiquetas por tipo.
     */
    it("un turno sin pagos ni categorías imprime igual que antes, byte a byte", () => {
      const turnoDeAntes: PdfShiftCloseInput = {
        ...conMovimientos,
        shift: {
          ...conMovimientos.shift,
          cashExpenses: { total: "0", count: 0 },
          cashIn: "450",
        },
        expenses: [],
        movements: [
          ...(conMovimientos.movements ?? []),
          {
            createdAt: new Date("2026-10-30T23:30:00.000Z"),
            type: "in",
            reason: "other",
            amount: "50",
            createdBy: "Luis Caja",
            note: "Cambio que trajo el dueño",
            status: "active",
            authorized: false,
          },
        ],
      };
      expect(JSON.stringify(buildShiftCloseDefinition(turnoDeAntes, t), null, 1)).toMatchSnapshot();
    });

    /**
     * F10-CASHREASON-07 — una entrada con motivo del catálogo dice el nombre de
     * su categoría en lugar de «Otro».
     */
    it("una entrada con categoría dice su nombre en lugar de «Otro» (F10-CASHREASON-07)", () => {
      const definicion = buildShiftCloseDefinition(
        {
          ...conMovimientos,
          movements: [
            {
              createdAt: new Date("2026-10-30T23:40:00.000Z"),
              type: "in",
              reason: "other",
              amount: "200",
              createdBy: "Luis Caja",
              note: null,
              status: "active",
              authorized: false,
              category: "Abono de un cliente",
            },
          ],
        },
        t,
      );
      const lista = JSON.stringify(definicion.content).split("Entradas y retiros de efectivo")[1];
      expect(lista).toContain('"text":"Abono de un cliente"');
      expect(lista).not.toContain('"text":"Otro"');
    });

    /**
     * F10-CASHCAT-01 — cualquier movimiento con categoría dice su nombre: un
     * retiro también, con el motivo fijo que sea. Sin categoría, la etiqueta
     * del motivo, como siempre.
     */
    it("un retiro con categoría dice su nombre en lugar de su motivo fijo (F10-CASHCAT-01)", () => {
      const retiro = {
        createdAt: new Date("2026-10-30T23:45:00.000Z"),
        type: "out" as const,
        amount: "300",
        createdBy: "Luis Caja",
        note: null,
        status: "active",
        authorized: true,
      };
      const definicion = buildShiftCloseDefinition(
        {
          ...conMovimientos,
          movements: [
            { ...retiro, reason: "bank_deposit", category: "Depósito en Banorte" },
            { ...retiro, reason: "safe", category: null },
          ],
        },
        t,
      );
      const lista = JSON.stringify(definicion.content).split("Entradas y retiros de efectivo")[1];
      expect(lista).toContain('"text":"Depósito en Banorte"');
      expect(lista).not.toContain('"text":"Depósito al banco"');
      expect(lista).toContain('"text":"A la caja fuerte"');
    });

    /**
     * F10-CASHREASON-09 — las etiquetas son por tipo: la caja fuerte y el dueño
     * dicen lo contrario en una entrada («De la caja fuerte», «Aportación del
     * dueño») que en un retiro, que no cambia.
     */
    it("una entrada de la caja fuerte o del dueño dice su espejo; el retiro no cambia (F10-CASHREASON-09)", () => {
      const definicion = buildShiftCloseDefinition(
        {
          ...conMovimientos,
          movements: [
            ...(conMovimientos.movements ?? []),
            {
              createdAt: new Date("2026-10-30T23:50:00.000Z"),
              type: "in",
              reason: "safe",
              amount: "1000",
              createdBy: "Luis Caja",
              note: null,
              status: "active",
              authorized: false,
            },
            {
              createdAt: new Date("2026-10-30T23:55:00.000Z"),
              type: "in",
              reason: "owner",
              amount: "500",
              createdBy: "Luis Caja",
              note: null,
              status: "active",
              authorized: false,
            },
          ],
        },
        t,
      );
      const lista = JSON.stringify(definicion.content).split("Entradas y retiros de efectivo")[1];
      for (const pedazo of [
        "De la caja fuerte",
        "Aportación del dueño",
        "A la caja fuerte",
        "Retiro del dueño",
      ]) {
        expect(lista).toContain(`"text":"${pedazo}"`);
      }
    });

    it.each(["es", "en"])(
      "%s: cada motivo de cada tipo tiene su etiqueta en el papel (F10-CASHREASON-09)",
      (locale) => {
        const pdf = JSON.parse(
          readFileSync(join(__dirname, `../../i18n/${locale}/pdf.json`), "utf8"),
        ) as { shiftClose: { movementReason: Record<string, Record<string, unknown>> } };
        const faltan = Object.entries(CASH_MOVEMENT_REASONS_BY_TYPE).flatMap(([tipo, motivos]) =>
          motivos.filter(
            (motivo) => typeof pdf.shiftClose.movementReason[tipo]?.[motivo] !== "string",
          ),
        );
        expect({ locale, faltan }).toEqual({ locale, faltan: [] });
      },
    );

    it("el anulado va tachado; la entrada nunca dice «Sin código» (no lo pide)", () => {
      const definicion = buildShiftCloseDefinition(conMovimientos, t);
      const lista = JSON.stringify(definicion.content).split("Entradas y retiros de efectivo")[1];
      const renglones = (lista ?? "").split("],[");
      const entrada = renglones.find((r) => r.includes("Fondo para cambio")) ?? "";
      const anulado = renglones.find((r) => r.includes("Retiro del dueño")) ?? "";
      const conCodigo = renglones.find((r) => r.includes("A la caja fuerte")) ?? "";
      expect(entrada).not.toContain("Sin código");
      expect(conCodigo).not.toContain("Sin código");
      expect(anulado).toContain("lineThrough");
      expect(anulado).toContain("Anulado");
    });
  });

  /** F10-TIPS-REG — las propinas del turno, aparte del arqueo y solo si hubo. */
  describe("las propinas del turno (F10-TIPS-REG)", () => {
    const conPropinas: PdfShiftCloseInput = {
      ...base,
      shift: {
        ...base.shift,
        tips: [
          { method: "cash", amount: "35.70", count: 2 },
          { method: "card", amount: "20", count: 1 },
        ],
      },
    };
    const texto = (input: PdfShiftCloseInput) =>
      JSON.stringify(buildShiftCloseDefinition(input, t));

    it("con propinas: el bloque, un renglón por método y la nota de que no cuentan en el esperado", () => {
      const json = texto(conPropinas);

      expect(json).toContain("Propinas del turno");
      expect(json).toContain("Efectivo (2)");
      expect(json).toContain("35.70");
      expect(json).toContain("Tarjeta (1)");
      expect(json).toContain("No cuentan en el efectivo esperado: se reparten aparte.");
    });

    it("sin propinas (ausente o vacío) el papel es el de siempre byte a byte", () => {
      const de = texto(base);

      expect(texto({ ...base, shift: { ...base.shift, tips: [] } })).toBe(de);
      expect(de).not.toContain("Propinas del turno");
    });
  });
});
