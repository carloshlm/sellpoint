import { LabStudyImportService } from "./study-import.service";

/**
 * F9-CLINIC — importar el catálogo de estudios desde Excel, con el MISMO
 * molde que servicios (Carlos, 2026-09-04): la plantilla trae lo ya dado de
 * alta, el match es por código y una corrida en seco no escribe nada.
 */
const TENANT = "11111111-1111-1111-1111-111111111111";
const USER = { userId: "u-1", tenantId: TENANT, permissions: [], locale: "es" as const };
const META = { ip: "127.0.0.1", userAgent: "jest" };
type Mock = jest.Mock;

/** Un Excel de verdad, armado con la misma utilidad que lo lee. */
async function excel(filas: string[][]): Promise<string> {
  const { serializeSpreadsheet } = await import("../../common/spreadsheet/spreadsheet.js");
  const { body } = await serializeSpreadsheet(filas, "xlsx", {
    sheetName: "Estudios",
    filenameBase: "estudios",
  });
  return body.toString("base64");
}

const CABECERA = ["codigo", "nombre", "descripcion", "costo", "precio"];

describe("StudyImportService (F9-CLINIC)", () => {
  let delegate: { findMany: Mock; createMany: Mock; update: Mock };
  let prisma: { withTenantContext: Mock };
  let audit: { record: Mock };
  let i18n: { translate: Mock };
  let service: LabStudyImportService;

  beforeEach(() => {
    delegate = {
      findMany: jest.fn().mockResolvedValue([]),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({ id: "e-1" }),
    };
    prisma = {
      withTenantContext: jest.fn((_t: string, fn: (tx: unknown) => unknown) =>
        // F4-TAX-11: la importación resuelve la columna «impuesto» contra los grupos del negocio.
        fn({
          medicalClinicLabStudy: delegate,
          taxGroup: { findMany: jest.fn().mockResolvedValue([]) },
        }),
      ),
    };
    audit = { record: jest.fn() };
    i18n = { translate: jest.fn((key: string) => key) };
    // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
    service = new LabStudyImportService(prisma as any, audit as any, i18n as any);
  });

  const correr = async (filas: string[][], opciones = {}) =>
    service.run(
      USER,
      await excel([CABECERA, ...filas]),
      { dryRun: false, skipErrors: false, locale: "es" as const, ...opciones },
      META,
    );

  it("la plantilla trae los estudios ya dados de alta, con su cabecera", async () => {
    delegate.findMany.mockResolvedValue([
      { id: "e-1", code: "BH", name: "Biometría", description: null, cost: "120", price: "350" },
    ]);
    const { body, filename } = await service.template(USER);
    expect(filename).toContain("estudios");
    expect(body.byteLength).toBeGreaterThan(0);
  });

  /**
   * Carlos (2026-10-31): en el xlsx, costo y precio llevan NÚMEROS; el código,
   * el nombre, la descripción y el impuesto van con formato Texto. Y la
   * plantilla se vuelve a subir sin perder nada: el 8.5 sigue siendo 8.5 y el
   * código conserva sus ceros.
   */
  it("la plantilla lleva costo y precio como número, lo demás como texto, y se reimporta igual", async () => {
    const ExcelJS = (await import("exceljs")).default;
    delegate.findMany.mockResolvedValue([
      {
        id: "e-1",
        code: "001000000018",
        name: "Biometría",
        description: "0042",
        cost: "8.5",
        price: "350",
        taxGroupId: null,
      },
    ]);
    const { body } = await service.template(USER);

    const workbook = new ExcelJS.Workbook();
    type XlsxInput = Parameters<typeof workbook.xlsx.load>[0];
    await workbook.xlsx.load(body as unknown as XlsxInput);
    const fila = workbook.worksheets[0]?.getRow(2);
    expect([fila?.getCell(4).type, fila?.getCell(4).value]).toEqual([
      ExcelJS.ValueType.Number,
      8.5,
    ]);
    expect([fila?.getCell(5).type, fila?.getCell(5).value]).toEqual([
      ExcelJS.ValueType.Number,
      350,
    ]);
    for (const [columna, valor] of [
      [1, "001000000018"],
      [2, "Biometría"],
      [3, "0042"],
    ] as const) {
      expect({
        columna,
        value: fila?.getCell(columna).value,
        numFmt: fila?.getCell(columna).numFmt,
      }).toEqual({
        columna,
        value: valor,
        numFmt: "@",
      });
    }
    expect(fila?.getCell(6).numFmt).toBe("@");

    const reporte = await service.run(
      USER,
      body.toString("base64"),
      { dryRun: false, skipErrors: false, locale: "es" as const },
      META,
    );
    expect(reporte).toMatchObject({ valid: 1, failed: 0, created: 0, updated: 1 });
    expect(delegate.update).toHaveBeenCalledWith({
      where: { id: "e-1" },
      data: expect.objectContaining({
        name: "Biometría",
        description: "0042",
        cost: 8.5,
        price: 350,
      }),
    });
  });

  it("da de alta lo nuevo y actualiza por CÓDIGO lo que ya existe", async () => {
    delegate.findMany.mockResolvedValue([{ id: "e-9", code: "BH" }]);
    const reporte = await correr([
      ["BH", "Biometría hemática", "", "120", "350"],
      ["QS", "Química sanguínea", "6 elementos", "150", "420"],
    ]);
    expect(reporte).toMatchObject({ valid: 2, failed: 0, created: 1, updated: 1, applied: true });
    expect(delegate.update).toHaveBeenCalledWith({
      where: { id: "e-9" },
      data: expect.objectContaining({ name: "Biometría hemática" }),
    });
    expect(delegate.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          code: "QS",
          name: "Química sanguínea",
          description: "6 elementos",
          cost: 150,
          price: 420,
          tenantId: TENANT,
          createdBy: "u-1",
        }),
      ],
    });
    expect(audit.record).toHaveBeenCalled();
  });

  it("una fila sin código o sin nombre, un código repetido y un monto inválido se reportan", async () => {
    const reporte = await correr(
      [
        ["", "Sin código", "", "", ""],
        ["BH", "Biometría", "", "", ""],
        ["BH", "Repetida", "", "", ""],
        ["EGO", "Orina", "", "-5", ""],
      ],
      { skipErrors: true },
    );
    expect(reporte.failed).toBe(3);
    expect(reporte.errors.map((e) => e.message)).toEqual([
      "medical_clinic.import_missing_required",
      "medical_clinic.import_duplicate_code",
      "medical_clinic.import_invalid_money",
    ]);
    // Con `skipErrors` lo bueno entra igual.
    expect(reporte.created).toBe(1);
    expect(reporte.applied).toBe(true);
  });

  it("con errores y sin skipErrors no escribe NADA", async () => {
    const reporte = await correr([
      ["BH", "Biometría", "", "", ""],
      ["", "Sin código", "", "", ""],
    ]);
    expect(reporte.applied).toBe(false);
    expect(delegate.createMany).not.toHaveBeenCalled();
  });

  it("una corrida en seco reporta pero no toca la base", async () => {
    const reporte = await correr([["BH", "Biometría", "", "", ""]], { dryRun: true });
    expect(reporte).toMatchObject({ valid: 1, created: 1, applied: false });
    expect(delegate.createMany).not.toHaveBeenCalled();
  });

  /**
   * F10-SEC2-30 (r1-7) — los mismos largos que el formulario. Un código de 65
   * pasaba la revisión y fallaba al guardar; un nombre de 30,000 caracteres se
   * guardaba y salía en cada ticket.
   */
  it.each([
    ["codigo", ["C".repeat(65), "Biometría", "", "", ""], "medical_clinic.import_code_too_long"],
    ["nombre", ["BH", "N".repeat(201), "", "", ""], "medical_clinic.import_name_too_long"],
    [
      "descripcion",
      ["BH", "Biometría", "D".repeat(2001), "", ""],
      "medical_clinic.import_description_too_long",
    ],
  ])(
    "un texto más largo que el del formulario en «%s» es un error de esa fila",
    async (field, fila, message) => {
      const reporte = await correr([fila], { dryRun: true });
      expect(reporte).toMatchObject({ valid: 0, failed: 1 });
      expect(reporte.errors[0]).toMatchObject({ row: 2, field, message });
    },
  );

  it("los largos exactos del formulario sí entran", async () => {
    const reporte = await correr([["C".repeat(64), "N".repeat(200), "D".repeat(2000), "", ""]], {
      dryRun: true,
    });
    expect(reporte).toMatchObject({ valid: 1, failed: 0 });
  });

  it("la bitácora dice a qué estudios les cambió el costo o el precio, de cuánto a cuánto", async () => {
    delegate.findMany.mockResolvedValue([
      { id: "e-1", code: "BH", cost: "120", price: "350" },
      { id: "e-2", code: "QS", cost: "150.00", price: "420.00" },
      { id: "e-3", code: "EGO", cost: null, price: "90" },
      { id: "e-4", code: "TP", cost: "10", price: "20" },
    ]);
    await correr([
      ["BH", "Biometría", "", "120", "1"],
      // Igual que antes: no es un cambio.
      ["QS", "Química", "", "150", "420"],
      ["EGO", "Orina", "", "30", "90"],
      // Una celda vacía conserva lo que había: tampoco es un cambio.
      ["TP", "Protrombina", "", "", ""],
      ["NUEVO", "Estudio nuevo", "", "5", "9"],
    ]);
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(audit.record.mock.calls[0][1]).toMatchObject({
      action: "medical_clinic.lab_study.imported",
      before: {
        prices: [
          { code: "BH", price: "350" },
          { code: "EGO", cost: null },
        ],
      },
      after: {
        created: 1,
        updated: 4,
        failed: 0,
        prices: [
          { code: "BH", price: "1" },
          { code: "EGO", cost: "30" },
        ],
      },
    });
  });
});
