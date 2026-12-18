import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import ExcelJS from "exceljs";
import { parseSpreadsheet, SpreadsheetLimitError, serializeSpreadsheet } from "./spreadsheet";

/**
 * F10-SEC2-03 — las importaciones tienen tope de CONTENIDO, no solo de peso:
 * renglones, columnas y tamaño descomprimido. Todos los archivos «malos» se
 * construyen aquí; nada binario en el repo.
 */
describe("parseSpreadsheet — topes de contenido (F10-SEC2-03)", () => {
  jest.setTimeout(30_000);

  const aBase64 = async (workbook: ExcelJS.Workbook): Promise<string> =>
    Buffer.from(await workbook.xlsx.writeBuffer()).toString("base64");

  /** Mide cuánto tarda en rechazarse y devuelve el error. */
  async function rechazo(
    content: string,
    format: "csv" | "xlsx",
  ): Promise<{ error: unknown; ms: number }> {
    const inicio = performance.now();
    try {
      await parseSpreadsheet(content, format);
    } catch (error) {
      return { error, ms: performance.now() - inicio };
    }
    throw new Error("se esperaba un rechazo y el archivo se aceptó");
  }

  /** Un .zip a mano: cada entrada en deflate, con el tamaño que se quiera DECLARAR. */
  function zip(entries: { name: string; data: Buffer; declaredSize?: number }[]): Buffer {
    const locales: Buffer[] = [];
    const centrales: Buffer[] = [];
    let offset = 0;
    for (const { name, data, declaredSize } of entries) {
      const nombre = Buffer.from(name);
      const comprimido = deflateRawSync(data);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(8, 8);
      local.writeUInt32LE(crc32(data), 14);
      local.writeUInt32LE(comprimido.length, 18);
      local.writeUInt32LE(declaredSize ?? data.length, 22);
      local.writeUInt16LE(nombre.length, 26);
      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);
      central.writeUInt16LE(20, 6);
      central.writeUInt16LE(8, 10);
      central.writeUInt32LE(crc32(data), 16);
      central.writeUInt32LE(comprimido.length, 20);
      central.writeUInt32LE(declaredSize ?? data.length, 24);
      central.writeUInt16LE(nombre.length, 28);
      central.writeUInt32LE(offset, 42);
      locales.push(local, nombre, comprimido);
      centrales.push(central, nombre);
      offset += local.length + nombre.length + comprimido.length;
    }
    const directorio = Buffer.concat(centrales);
    const fin = Buffer.alloc(22);
    fin.writeUInt32LE(0x06054b50, 0);
    fin.writeUInt16LE(entries.length, 8);
    fin.writeUInt16LE(entries.length, 10);
    fin.writeUInt32LE(directorio.length, 12);
    fin.writeUInt32LE(offset, 16);
    return Buffer.concat([...locales, directorio, fin]);
  }

  const u16 = (n: number): Buffer => {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(n);
    return b;
  };
  const u32 = (n: number): Buffer => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n >>> 0);
    return b;
  };
  const u64 = (n: number): Buffer => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt(n));
    return b;
  };

  /**
   * Piezas de un zip con el directorio central APARTE, para poder armar zips
   * ambiguos (datos antepuestos, ZIP64) donde el directorio que ve el guard no
   * es el que ve exceljs. `inicio` es el desplazamiento de la primera parte.
   */
  function piezas(
    entries: { name: string; data: Buffer; centralName?: string; centralExtra?: Buffer }[],
    inicio: number,
  ): { locales: Buffer; directorio: Buffer; cdOffset: number; cuenta: number } {
    const locales: Buffer[] = [];
    const centrales: Buffer[] = [];
    let offset = inicio;
    for (const { name, data, centralName, centralExtra = Buffer.alloc(0) } of entries) {
      const nombre = Buffer.from(name);
      // El directorio central puede llevar OTRO nombre que el encabezado local.
      const nombreCentral = Buffer.from(centralName ?? name);
      const comprimido = deflateRawSync(data, { level: 9 });
      const crc = crc32(data);
      const local = Buffer.concat([
        u32(0x04034b50),
        u16(20),
        u16(0),
        u16(8),
        u16(0),
        u16(0),
        u32(crc),
        u32(comprimido.length),
        u32(data.length),
        u16(nombre.length),
        u16(0),
        nombre,
      ]);
      centrales.push(
        Buffer.concat([
          u32(0x02014b50),
          u16(20),
          u16(20),
          u16(0),
          u16(8),
          u16(0),
          u16(0),
          u32(crc),
          u32(comprimido.length),
          u32(data.length),
          u16(nombreCentral.length),
          u16(centralExtra.length),
          u16(0),
          u16(0),
          u16(0),
          u32(0),
          u32(offset),
          nombreCentral,
          centralExtra,
        ]),
      );
      locales.push(local, comprimido);
      offset += local.length + comprimido.length;
    }
    return {
      locales: Buffer.concat(locales),
      directorio: Buffer.concat(centrales),
      cdOffset: offset,
      cuenta: entries.length,
    };
  }

  const eocd = (cuenta: number, tamano: number, offset: number, disco = 0): Buffer =>
    Buffer.concat([
      u32(0x06054b50),
      u16(disco),
      u16(0),
      u16(cuenta),
      u16(cuenta),
      u32(tamano),
      u32(offset),
      u16(0),
    ]);

  /** Una parte grande de ceros: por encima del presupuesto de 30 MB al inflarse, pero de pocos KB comprimida. */
  const bomba = (): { name: string; data: Buffer } => ({
    name: "xl/media/image1.png",
    data: Buffer.alloc(40 * 1024 * 1024),
  });
  const parteChica = { name: "docProps/app.xml", data: Buffer.from("<a/>") };

  const ILEGIBLE = "invalid xlsx zip";

  /** Lee las partes (nombre y bytes) de un zip bien formado, sin dependencias. */
  function leerPartes(zipBuffer: Buffer): { name: string; data: Buffer }[] {
    const fin = zipBuffer.length - 22;
    const cuenta = zipBuffer.readUInt16LE(fin + 10);
    let p = zipBuffer.readUInt32LE(fin + 16);
    const partes: { name: string; data: Buffer }[] = [];
    for (let i = 0; i < cuenta; i += 1) {
      const metodo = zipBuffer.readUInt16LE(p + 10);
      const comprimido = zipBuffer.readUInt32LE(p + 20);
      const largoNombre = zipBuffer.readUInt16LE(p + 28);
      const largoExtra = zipBuffer.readUInt16LE(p + 30);
      const largoComentario = zipBuffer.readUInt16LE(p + 32);
      const local = zipBuffer.readUInt32LE(p + 42);
      const name = zipBuffer.subarray(p + 46, p + 46 + largoNombre).toString();
      const inicio =
        local + 30 + zipBuffer.readUInt16LE(local + 26) + zipBuffer.readUInt16LE(local + 28);
      const bruto = zipBuffer.subarray(inicio, inicio + comprimido);
      partes.push({ name, data: metodo === 8 ? inflateRawSync(bruto) : bruto });
      p += 46 + largoNombre + largoExtra + largoComentario;
    }
    return partes;
  }

  describe("zips ambiguos: el guard y exceljs deben leer el MISMO directorio central", () => {
    it("datos antepuestos: un directorio falso en el offset declarado y el real desplazado se rechazan como ilegibles", async () => {
      const real = piezas([parteChica, bomba()], 0);
      // Un local diminuto al inicio y, justo donde el EOCD declara el directorio,
      // un directorio FALSO cuyas entradas apuntan a ese local.
      const diminuto = piezas([parteChica], 0);
      const falso = Buffer.concat(Array(real.cuenta).fill(diminuto.directorio));
      const relleno = Buffer.alloc(real.cdOffset - diminuto.locales.length);
      const prefijo = Buffer.concat([diminuto.locales, relleno, falso]);
      const archivo = Buffer.concat([
        prefijo,
        real.locales,
        real.directorio,
        eocd(real.cuenta, real.directorio.length, real.cdOffset),
      ]);
      const { error, ms } = await rechazo(archivo.toString("base64"), "xlsx");
      expect(error).not.toBeInstanceOf(SpreadsheetLimitError);
      expect((error as Error).message).toBe(ILEGIBLE);
      expect(ms).toBeLessThan(1000);
    });

    it("ZIP64 con disco 0xFFFF: un segundo directorio que solo ve exceljs se rechaza como ilegible", async () => {
      const benigno = piezas([parteChica], 0);
      const inicio = benigno.locales.length + benigno.directorio.length;
      const bombaZip = piezas([parteChica, bomba()], inicio);
      const z64Offset = bombaZip.cdOffset + bombaZip.directorio.length;
      const z64 = Buffer.concat([
        u32(0x06064b50),
        u64(44),
        u16(45),
        u16(45),
        u32(0),
        u32(0),
        u64(bombaZip.cuenta),
        u64(bombaZip.cuenta),
        u64(bombaZip.directorio.length),
        u64(bombaZip.cdOffset),
      ]);
      const localizador = Buffer.concat([u32(0x07064b50), u32(0), u64(z64Offset), u32(1)]);
      const archivo = Buffer.concat([
        benigno.locales,
        benigno.directorio,
        bombaZip.locales,
        bombaZip.directorio,
        z64,
        localizador,
        eocd(benigno.cuenta, benigno.directorio.length, benigno.locales.length, 0xffff),
      ]);
      const { error, ms } = await rechazo(archivo.toString("base64"), "xlsx");
      expect(error).not.toBeInstanceOf(SpreadsheetLimitError);
      expect((error as Error).message).toBe(ILEGIBLE);
      expect(ms).toBeLessThan(1000);
    });

    it("un xlsx real al que se le altera un campo del fin de directorio (disco, entradas) se rechaza como ilegible", async () => {
      const workbook = new ExcelJS.Workbook();
      workbook.addWorksheet("Hoja").addRow(["a", "b"]);
      const real = Buffer.from(await workbook.xlsx.writeBuffer());
      const fin = real.length - 22; // exceljs escribe el zip sin comentario
      expect(real.readUInt32LE(fin)).toBe(0x06054b50);
      for (const [campo, valor] of [
        [4, 1], // número de disco
        [6, 1], // disco del directorio central
        [8, real.readUInt16LE(fin + 10) + 1], // entradas en este disco distintas de las totales
      ] as const) {
        const alterado = Buffer.from(real);
        alterado.writeUInt16LE(valor, fin + campo);
        const { error } = await rechazo(alterado.toString("base64"), "xlsx");
        expect(error).not.toBeInstanceOf(SpreadsheetLimitError);
        expect((error as Error).message).toBe(ILEGIBLE);
      }
    });

    it("un zip con basura antepuesta pero estructura consistente aún se rechaza como ilegible (no se adivina el desplazamiento)", async () => {
      const workbook = new ExcelJS.Workbook();
      workbook.addWorksheet("Hoja").addRow(["a", "b"]);
      const real = Buffer.from(await workbook.xlsx.writeBuffer());
      const archivo = Buffer.concat([Buffer.from("MZ-basura-antepuesta"), real]);
      const { error } = await rechazo(archivo.toString("base64"), "xlsx");
      expect(error).not.toBeInstanceOf(SpreadsheetLimitError);
    });
  });

  describe("topes estructurales de la hoja, medidos antes de cargarla en exceljs", () => {
    /** Un xlsx mínimo pero legible cuya hoja es el XML dado (en pedazos, para no armar un string gigante). */
    async function xlsxConHoja(
      cuerpo: (push: (trozo: string) => void) => void,
      {
        antes = "",
        despues = "",
        central = {},
      }: {
        antes?: string;
        despues?: string;
        /** Cómo aparece la hoja en el directorio central (por omisión, igual que en el local). */
        central?: { centralName?: string; centralExtra?: Buffer };
      } = {},
    ): Promise<string> {
      const trozos: string[] = [];
      cuerpo((t) => trozos.push(t));
      const hoja = Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${antes}<sheetData>${trozos.join("")}</sheetData>${despues}</worksheet>`,
      );
      const base = new ExcelJS.Workbook();
      base.addWorksheet("Hoja").addRow(["x"]);
      const original = Buffer.from(await base.xlsx.writeBuffer());
      // Se reutilizan las partes del xlsx real salvo la hoja, que se sustituye.
      const partes = leerPartes(original).map((p) =>
        p.name === "xl/worksheets/sheet1.xml" ? { name: p.name, data: hoja, ...central } : p,
      );
      const z = piezas(partes, 0);
      return Buffer.concat([
        z.locales,
        z.directorio,
        eocd(z.cuenta, z.directorio.length, z.cdOffset),
      ]).toString("base64");
    }

    it("600,000 elementos de renglón se rechazan por renglones, con el tope visible (10,000), sin cargar la hoja y en menos de 1 s", async () => {
      const archivo = await xlsxConHoja((push) => {
        push("<row><c><v>1</v></c></row>".repeat(600_000));
      });
      const { error, ms } = await rechazo(archivo, "xlsx");
      expect(error).toBeInstanceOf(SpreadsheetLimitError);
      expect(error).toMatchObject({ reason: "too_many_rows", limit: 10_000 });
      expect(ms).toBeLessThan(1000);
    });

    it("el prefijo de espacio de nombres (x:row) cuenta igual", async () => {
      const archivo = await xlsxConHoja((push) => {
        push("<x:row><x:c><x:v>1</x:v></x:c></x:row>".repeat(150_000));
      });
      const { error } = await rechazo(archivo, "xlsx");
      expect(error).toMatchObject({ reason: "too_many_rows", limit: 10_000 });
    });

    it("1,200,000 celdas en pocos renglones se rechazan por tamaño, en menos de 1 s", async () => {
      const archivo = await xlsxConHoja((push) => {
        const renglon = `<row>${"<c/>".repeat(100)}</row>`;
        push(renglon.repeat(12_000));
      });
      const { error, ms } = await rechazo(archivo, "xlsx");
      expect(error).toBeInstanceOf(SpreadsheetLimitError);
      expect(error).toMatchObject({ reason: "too_large_uncompressed" });
      expect(ms).toBeLessThan(1000);
    });

    it("la hoja se cuenta aunque el directorio central le dé otro nombre (JSZip usa el del encabezado local)", async () => {
      const archivo = await xlsxConHoja(
        (push) => {
          push("<row><c><v>1</v></c></row>".repeat(600_000));
        },
        { central: { centralName: "xl/media/rows.bin" } },
      );
      const { error, ms } = await rechazo(archivo, "xlsx");
      expect(error).toMatchObject({ reason: "too_many_rows", limit: 10_000 });
      expect(ms).toBeLessThan(1000);
    });

    it("la hoja se cuenta aunque su nombre llegue por el campo Unicode Path (0x7075) del directorio central", async () => {
      const crudo = Buffer.from("xl/media/rows.bin");
      const unicode = Buffer.from("xl/worksheets/sheet1.xml");
      const extra = Buffer.concat([
        u16(0x7075),
        u16(1 + 4 + unicode.length),
        Buffer.from([1]),
        u32(crc32(crudo)),
        unicode,
      ]);
      const archivo = await xlsxConHoja(
        (push) => {
          push("<row><c><v>1</v></c></row>".repeat(600_000));
        },
        { central: { centralName: crudo.toString(), centralExtra: extra } },
      );
      const { error, ms } = await rechazo(archivo, "xlsx");
      expect(error).toMatchObject({ reason: "too_many_rows", limit: 10_000 });
      expect(ms).toBeLessThan(1000);
    });

    it("un rango combinado enorme (A1:CV20000) cuenta sus celdas: se rechaza por tamaño sin cargarlo", async () => {
      const archivo = await xlsxConHoja(
        (push) => push('<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c></row>'),
        { despues: '<mergeCells count="1"><mergeCell ref="A1:CV20000"/></mergeCells>' },
      );
      const { error, ms } = await rechazo(archivo, "xlsx");
      expect(error).toBeInstanceOf(SpreadsheetLimitError);
      expect(error).toMatchObject({ reason: "too_large_uncompressed" });
      expect(ms).toBeLessThan(1000);
    });

    it("las combinaciones normales (un título sobre varias columnas) se leen igual", async () => {
      const archivo = await xlsxConHoja(
        (push) =>
          push(
            '<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>b</t></is></c><c r="B2" t="inlineStr"><is><t>c</t></is></c></row>',
          ),
        { despues: '<mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>' },
      );
      expect(await parseSpreadsheet(archivo, "xlsx")).toEqual([
        ["a", "a"],
        ["b", "c"],
      ]);
    });

    it("una validación de datos sobre un rango enorme no se expande: la hoja se lee al instante", async () => {
      const inicio = performance.now();
      const archivo = await xlsxConHoja(
        (push) => push('<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c></row>'),
        {
          despues:
            '<dataValidations count="1"><dataValidation type="list" sqref="A1:CV50000"><formula1>"x,y"</formula1></dataValidation></dataValidations>',
        },
      );
      expect(await parseSpreadsheet(archivo, "xlsx")).toEqual([["a"]]);
      expect(performance.now() - inicio).toBeLessThan(1000);
    });

    it("<cols>, <col>, <cfRule> y <rowBreaks> no cuentan como renglones ni celdas", async () => {
      const archivo = await xlsxConHoja(
        (push) => push('<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c></row>'),
        {
          antes: `<cols>${'<col min="1" max="1" width="9"/>'.repeat(150_000)}</cols>`,
          despues: `<conditionalFormatting sqref="A1">${"<cfRule/>".repeat(150_000)}</conditionalFormatting><rowBreaks>${"<brk/>".repeat(1000)}</rowBreaks>`,
        },
      );
      expect(await parseSpreadsheet(archivo, "xlsx")).toEqual([["a"]]);
    });

    it("una hoja con 20,000 renglones vacíos CON formato (sin valores) se lee igual que antes", async () => {
      const archivo = await xlsxConHoja((push) => {
        push('<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c></row>');
        for (let r = 2; r <= 20_001; r += 1) {
          push(`<row r="${r}" s="1" customFormat="1"/>`);
        }
        push('<row r="20002"><c r="A20002" t="inlineStr"><is><t>b</t></is></c></row>');
      });
      expect(await parseSpreadsheet(archivo, "xlsx")).toEqual([["a"], ["b"]]);
    });

    it("una importación realista (10,000 renglones × 20 columnas) se lee completa", async () => {
      const filas = [
        Array.from({ length: 20 }, (_, i) => `col${i}`),
        ...Array.from({ length: 10_000 }, (_, r) =>
          Array.from({ length: 20 }, (_, c) => `v${r}-${c}`),
        ),
      ];
      const { body } = await serializeSpreadsheet(filas, "xlsx");
      const leidas = await parseSpreadsheet(body.toString("base64"), "xlsx");
      expect(leidas).toHaveLength(10_001);
      expect(leidas[10_000]?.[19]).toBe("v9999-19");
    });
  });

  it("un valor en la columna 101 se rechaza por columnas, con el tope en el error, en menos de 1 s", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Hoja");
    sheet.addRow(["nombre"]);
    sheet.getCell(2, 101).value = "lejos";
    const { error, ms } = await rechazo(await aBase64(workbook), "xlsx");
    expect(error).toBeInstanceOf(SpreadsheetLimitError);
    expect(error).toMatchObject({ reason: "too_many_columns", limit: 100 });
    expect(ms).toBeLessThan(1000);
  });

  it("10,001 renglones de datos se rechazan por renglones, con el tope en el error, en menos de 1 s", async () => {
    const filas = [["codigo"], ...Array.from({ length: 10_001 }, (_, i) => [`C${i}`])];
    const { body } = await serializeSpreadsheet(filas, "xlsx");
    const { error, ms } = await rechazo(body.toString("base64"), "xlsx");
    expect(error).toBeInstanceOf(SpreadsheetLimitError);
    expect(error).toMatchObject({ reason: "too_many_rows", limit: 10_000 });
    expect(ms).toBeLessThan(1000);
  });

  it("exactamente 10,000 renglones de datos todavía se leen", async () => {
    const filas = [["codigo"], ...Array.from({ length: 10_000 }, (_, i) => [`C${i}`])];
    const { body } = await serializeSpreadsheet(filas, "xlsx");
    const leidas = await parseSpreadsheet(body.toString("base64"), "xlsx");
    expect(leidas).toHaveLength(10_001);
  });

  it("un zip que se infla por encima de 30 MB se rechaza por tamaño, en menos de 1 s", async () => {
    const hoja = Buffer.alloc(31 * 1024 * 1024, 0x20);
    const archivo = zip([{ name: "xl/worksheets/sheet1.xml", data: hoja }]);
    expect(archivo.length).toBeLessThan(200_000);
    const { error, ms } = await rechazo(archivo.toString("base64"), "xlsx");
    expect(error).toBeInstanceOf(SpreadsheetLimitError);
    expect(error).toMatchObject({ reason: "too_large_uncompressed" });
    expect(ms).toBeLessThan(1000);
  });

  it("el tamaño declarado en el zip no se cree: se mide al descomprimir", async () => {
    const hoja = Buffer.alloc(31 * 1024 * 1024, 0x20);
    const archivo = zip([{ name: "xl/worksheets/sheet1.xml", data: hoja, declaredSize: 100 }]);
    const { error, ms } = await rechazo(archivo.toString("base64"), "xlsx");
    expect(error).toMatchObject({ reason: "too_large_uncompressed" });
    expect(ms).toBeLessThan(1000);
  });

  it("varias partes que SUMAN más de 30 MB también se rechazan", async () => {
    const parte = Buffer.alloc(16 * 1024 * 1024, 0x20);
    const archivo = zip([
      { name: "a.xml", data: parte },
      { name: "b.xml", data: parte },
    ]);
    const { error } = await rechazo(archivo.toString("base64"), "xlsx");
    expect(error).toMatchObject({ reason: "too_large_uncompressed" });
  });

  it("una hoja con FORMATO en columnas lejanas pero sin valores se lee bien", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Hoja");
    sheet.addRow(["nombre", "precio"]);
    sheet.addRow(["Lápiz", "12"]);
    sheet.getCell(2, 250).fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFFF0000" },
    };
    sheet.getCell(1, 300).numFmt = "@";
    expect(await parseSpreadsheet(await aBase64(workbook), "xlsx")).toEqual([
      ["nombre", "precio"],
      ["Lápiz", "12"],
    ]);
  });

  it("un xlsx normal con huecos entre columnas conserva su forma", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Hoja");
    sheet.addRow(["a", null, "c"]);
    sheet.addRow(["1", "2", "3"]);
    expect(await parseSpreadsheet(await aBase64(workbook), "xlsx")).toEqual([
      ["a", "", "c"],
      ["1", "2", "3"],
    ]);
  });

  it("un archivo que no es zip sigue fallando como error común, no como tope", async () => {
    const { error } = await rechazo(Buffer.from("esto no es un xlsx").toString("base64"), "xlsx");
    expect(error).not.toBeInstanceOf(SpreadsheetLimitError);
  });

  describe("CSV", () => {
    it("101 columnas con valor se rechazan por columnas", async () => {
      const csv = `${Array.from({ length: 101 }, (_, i) => `c${i}`).join(",")}\n`;
      const { error, ms } = await rechazo(csv, "csv");
      expect(error).toMatchObject({ reason: "too_many_columns", limit: 100 });
      expect(ms).toBeLessThan(1000);
    });

    it("100 columnas todavía se leen, y las vacías del final no cuentan", async () => {
      const cien = Array.from({ length: 100 }, (_, i) => `c${i}`).join(",");
      expect((await parseSpreadsheet(cien, "csv"))[0]).toHaveLength(100);
      const conVacias = `a,b${",".repeat(200)}\n1,2${",".repeat(200)}\n`;
      expect(await parseSpreadsheet(conVacias, "csv")).toHaveLength(2);
    });

    it("10,002 renglones se rechazan por renglones y 10,001 (encabezado + 10,000) se leen", async () => {
      const csv = (n: number) => `${Array.from({ length: n }, (_, i) => `r${i}`).join("\n")}\n`;
      expect(await parseSpreadsheet(csv(10_001), "csv")).toHaveLength(10_001);
      const { error, ms } = await rechazo(csv(10_002), "csv");
      expect(error).toMatchObject({ reason: "too_many_rows", limit: 10_000 });
      expect(ms).toBeLessThan(1000);
    });

    it("los renglones en blanco no cuentan para el tope", async () => {
      const csv = `a\n${"\n".repeat(20_000)}b\n`;
      expect(await parseSpreadsheet(csv, "csv")).toEqual([["a"], ["b"]]);
    });
  });
});
