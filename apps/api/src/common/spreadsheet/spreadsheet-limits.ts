import { inflateRawSync } from "node:zlib";

/**
 * F10-SEC2-03 — topes de CONTENIDO de una planilla importada. El peso del
 * archivo no alcanza: un .xlsx de pocos KB puede inflarse a cientos de MB al
 * descomprimirse, o declarar una columna lejanísima que obliga a recorrer
 * millones de huecos. Los topes viven aquí, en un solo lugar, para todas las
 * importaciones.
 */

/** Renglones de DATOS, sin contar el encabezado (los mismos que una exportación). */
export const SPREADSHEET_MAX_DATA_ROWS = 10_000;
/**
 * F10-SEC2-28 — los renglones de DATOS de un conteo de inventario. La
 * plantilla de conteo sale con un renglón por producto y lote, así que un
 * catálogo grande la hace más larga que el tope general y la importación la
 * rechazaba (el catálogo real más grande conocido: 6,489 productos). Medido
 * con 9 columnas, las de la plantilla: 20,000 renglones ocupan ~55 MB de
 * memoria y ~0.4 s; 50,000, ~105 MB y ~0.9 s. Con 25,000 cabe con holgura en
 * el heap de producción (256 MB), y las hojas de cálculo pasan de una en una
 * (`spreadsheet-slot.ts`). Las demás importaciones siguen en 10,000.
 */
export const SPREADSHEET_MAX_COUNT_ROWS = 25_000;
/** Columnas, contadas hasta la última que trae un valor. */
export const SPREADSHEET_MAX_COLUMNS = 100;
/** Lo que puede pesar un .xlsx ya descomprimido, sumadas todas sus partes. */
export const SPREADSHEET_MAX_UNCOMPRESSED_BYTES = 30 * 1024 * 1024;
/**
 * F10-SEC2-28 — caracteres de UNA celda: 32,767, el máximo de Excel. Ninguna
 * planilla que salga de Excel trae más; sin tope, una sola celda podía ocupar
 * casi todo el presupuesto de 30 MB (medido: 72 MB de memoria al cargarla).
 * En un .xlsx se revisa en `assertZipWithinBudget`, antes de cargarlo; en un
 * CSV, renglón por renglón mientras se lee.
 */
export const SPREADSHEET_MAX_CELL_CHARS = 32_767;

export type SpreadsheetLimitReason =
  | "too_many_rows"
  | "too_many_columns"
  | "too_large_uncompressed"
  | "too_long_cell";

/** Qué tope se rebasó y cuánto vale; cada llamador lo traduce a su mensaje. */
export class SpreadsheetLimitError extends Error {
  constructor(
    readonly reason: SpreadsheetLimitReason,
    readonly limit: number,
  ) {
    super(`spreadsheet limit exceeded: ${reason} (${limit})`);
  }
}

/** La clave i18n (en `common.json`) del mensaje de cada tope, la misma para todos los importadores. */
function limitMessageKey(error: SpreadsheetLimitError): string {
  return `common.import_${error.reason}`;
}

/**
 * El cuerpo del 400 de un tope: su clave y el tope, escrito como lo lee una
 * persona («25,000»), porque el de renglones cambia según la importación (un
 * conteo acepta más) y el mensaje tiene que decir el que aplica. Es la única
 * forma de armar ese mensaje: la clave sola dejaría el `{max}` sin llenar.
 */
export function limitErrorBody(error: SpreadsheetLimitError): {
  message: string;
  args: { max: string };
} {
  return { message: limitMessageKey(error), args: { max: error.limit.toLocaleString("en-US") } };
}

const tooManyRows = (maxDataRows: number) =>
  new SpreadsheetLimitError("too_many_rows", maxDataRows);
const tooManyColumns = () => new SpreadsheetLimitError("too_many_columns", SPREADSHEET_MAX_COLUMNS);
const tooLarge = () =>
  new SpreadsheetLimitError("too_large_uncompressed", SPREADSHEET_MAX_UNCOMPRESSED_BYTES);
const tooLongCell = () => new SpreadsheetLimitError("too_long_cell", SPREADSHEET_MAX_CELL_CHARS);

/**
 * Lleva la cuenta de renglones con contenido (el primero es el encabezado) y
 * revisa las columnas y el largo de cada celda. Los renglones en blanco no
 * cuentan. El largo se mide en caracteres de JavaScript, la misma unidad que
 * usa Excel para su máximo.
 */
export function createRowGuard(
  maxDataRows: number = SPREADSHEET_MAX_DATA_ROWS,
): (cells: readonly string[]) => boolean {
  let counted = 0;
  return (cells) => {
    let last = cells.length;
    while (last > 0 && (cells[last - 1] ?? "").trim() === "") {
      last -= 1;
    }
    if (last === 0) {
      return false;
    }
    if (last > SPREADSHEET_MAX_COLUMNS) {
      throw tooManyColumns();
    }
    for (let index = 0; index < last; index += 1) {
      if ((cells[index] ?? "").length > SPREADSHEET_MAX_CELL_CHARS) {
        throw tooLongCell();
      }
    }
    counted += 1;
    if (counted > maxDataRows + 1) {
      throw tooManyRows(maxDataRows);
    }
    return true;
  };
}

/** Excede el tope si la columna (desde 1) de una celda con valor pasa de 100. */
export function assertColumnWithinLimit(column: number): void {
  if (column > SPREADSHEET_MAX_COLUMNS) {
    throw tooManyColumns();
  }
}

/**
 * Topes ESTRUCTURALES de las hojas, medidos mientras se descomprime el zip y
 * ANTES de que exceljs lo cargue: exceljs materializa todos los renglones y
 * celdas de TODAS las hojas, y los topes de arriba (renglones de datos,
 * columnas) corren después, cuando esa memoria ya se gastó. Se cuentan los
 * elementos `<row>` y `<c>` del XML, no los que traen valor: un renglón con
 * formato pero sin datos también ocupa memoria al cargarse.
 *
 * Los valores salen de MEDIR `parseSpreadsheet` con el heap de producción
 * (256 MB): cargar ~500,000 celdas (también con 100,000 renglones) ocupa
 * ~125 MB, y a partir de ~700,000 celdas con muchos renglones el proceso se
 * queda sin memoria. 510,000 deja pasar 10,001 renglones × 50 columnas con
 * valor; las hojas de importación reales (hasta ~20 columnas) usan una
 * fracción. Los renglones, en cambio, pesan poco si están vacíos: 100,000 con
 * formato y sin datos se cargan con holgura, así que ese tope es más alto que
 * el de renglones de DATOS (10,000).
 */
export const SPREADSHEET_MAX_XML_ROWS = 100_000;
export const SPREADSHEET_MAX_XML_CELLS = 510_000;

/** Columna (A = 1) y renglón de una referencia tipo «CV20000» o «$A$1»; null si no lo es. */
function parseCellReference(reference: string): { column: number; row: number } | null {
  const match = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(reference);
  if (!match) {
    return null;
  }
  let column = 0;
  for (const letter of (match[1] as string).toUpperCase()) {
    column = column * 26 + (letter.charCodeAt(0) - 64);
  }
  return { column, row: Number(match[2]) };
}

/**
 * Celdas de un rango «A1:CV20000» (o de una sola celda). Lo que no se
 * entiende cuenta como una celda: exceljs tampoco sabría expandirlo.
 */
function rangeArea(range: string): number {
  const [from, to = from] = range.split(":");
  const start = parseCellReference(from ?? "");
  const end = parseCellReference(to ?? "");
  if (!start || !end) {
    return 1;
  }
  return (Math.abs(end.column - start.column) + 1) * (Math.abs(end.row - start.row) + 1);
}

/** El valor del atributo `ref` dentro de una etiqueta, o null. */
function refAttribute(tag: string): string | null {
  const match = /\sref\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(tag);
  return match ? (match[1] ?? match[2] ?? null) : null;
}

/** ¿Es un dígito hexadecimal en MAYÚSCULAS? (los escapes `_xHHHH_` que decodifica exceljs). */
function isUpperHex(byte: number | undefined): boolean {
  return byte !== undefined && ((byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x46));
}

/**
 * Caracteres del texto de `xml[start, end)` tal como quedan al cargarlo, sin
 * armar el string: un acento (varios bytes en UTF-8) cuenta uno, una entidad
 * (`&amp;`, `&#10;`) cuenta uno, un escape de Excel (`_x000D_`) cuenta uno, y
 * el retorno de carro no cuenta (el lector de XML lo quita del fin de línea).
 * Nunca cuenta MÁS que el largo que verá exceljs, así que no rechaza nada que
 * la revisión exacta de `createRowGuard` aceptaría.
 */
function countTextChars(xml: Buffer, start: number, end: number, decodeEntities: boolean): number {
  let chars = 0;
  for (let index = start; index < end; index += 1) {
    const byte = xml[index] as number;
    // Byte de continuación de UTF-8 (10xxxxxx) o retorno de carro: no es un carácter más.
    if ((byte & 0xc0) === 0x80 || byte === 0x0d) {
      continue;
    }
    if (decodeEntities && byte === 0x26) {
      // «&…;»: una entidad es un solo carácter.
      const semicolon = xml.indexOf(0x3b, index);
      if (semicolon !== -1 && semicolon < end && semicolon - index <= 12) {
        index = semicolon;
      }
    } else if (
      byte === 0x5f &&
      index + 6 < end &&
      xml[index + 1] === 0x78 &&
      isUpperHex(xml[index + 2]) &&
      isUpperHex(xml[index + 3]) &&
      isUpperHex(xml[index + 4]) &&
      isUpperHex(xml[index + 5]) &&
      xml[index + 6] === 0x5f
    ) {
      index += 6;
    }
    chars += 1;
  }
  return chars;
}

const CDATA_OPEN = Buffer.from("<![CDATA[");
const CDATA_CLOSE = Buffer.from("]]>");

/**
 * El texto de un elemento `<t>` o `<v>` cuya etiqueta de apertura termina en
 * `tagEnd` (el «>»): cuántos caracteres trae y dónde termina (el «<» de su
 * cierre). Sigue también las secciones CDATA, que exceljs leería igual.
 */
function readElementText(xml: Buffer, tagEnd: number): { chars: number; end: number } {
  let chars = 0;
  let cursor = tagEnd + 1;
  for (;;) {
    const lt = xml.indexOf(0x3c, cursor);
    const textEnd = lt === -1 ? xml.length : lt;
    chars += countTextChars(xml, cursor, textEnd, true);
    if (lt === -1 || !xml.subarray(lt, lt + CDATA_OPEN.length).equals(CDATA_OPEN)) {
      return { chars, end: textEnd };
    }
    const dataStart = lt + CDATA_OPEN.length;
    const close = xml.indexOf(CDATA_CLOSE, dataStart);
    const dataEnd = close === -1 ? xml.length : close;
    chars += countTextChars(xml, dataStart, dataEnd, false);
    if (close === -1) {
      return { chars, end: xml.length };
    }
    cursor = close + CDATA_CLOSE.length;
  }
}

/**
 * Cuenta los elementos `<row>` y `<c>` (con o sin prefijo de espacio de
 * nombres) de una parte, recorriendo los bytes sin armar un string gigante.
 * No cuenta `<cols>`, `<col>`, `<cfRule>`, `<rowBreaks>`… porque compara el
 * NOMBRE completo del elemento, no un prefijo.
 *
 * Un `<mergeCell ref="A1:CV20000">` suma el área de su rango a las celdas:
 * al cargar, exceljs crea una celda por cada celda combinada, así que un
 * archivo de pocos KB podía agotar la memoria. (Las validaciones de datos,
 * que exceljs también expande celda por celda, ni se cargan: ver
 * `parseSpreadsheet`.)
 *
 * F10-SEC2-28 — mide además el largo de cada celda: el texto de sus `<t>` y
 * `<v>` desde que abre una celda (`<c>`), un texto de la hoja compartida
 * (`<si>`) o uno en línea (`<is>`), hasta que abre la siguiente. Los tramos
 * de un texto con formato (`<si><r><t>…</t></r><r><t>…</t></r></si>`) se
 * suman. El texto que no está dentro de una celda (un dibujo, un comentario,
 * otra parte) no cuenta.
 */
function countSheetElements(
  xml: Buffer,
  totals: { rows: number; cells: number },
  maxDataRows: number,
): void {
  const length = xml.length;
  // Caracteres de la celda en curso; -1 = fuera de una celda.
  let cellChars = -1;
  let position = xml.indexOf(0x3c); // «<»
  while (position !== -1) {
    const nameStart = position + 1;
    let cursor = nameStart;
    let localStart = nameStart; // después del último «:» del prefijo
    while (cursor < length) {
      const byte = xml[cursor] as number;
      if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) break;
      if (byte === 0x3e || byte === 0x2f) break; // «>» o «/»
      if (byte === 0x3a) localStart = cursor + 1; // «:»
      cursor += 1;
    }
    if (cursor >= length) {
      return;
    }
    const nameLength = cursor - localStart;
    if (
      nameLength === 3 &&
      xml[localStart] === 0x72 &&
      xml[localStart + 1] === 0x6f &&
      xml[localStart + 2] === 0x77
    ) {
      totals.rows += 1;
      if (totals.rows > SPREADSHEET_MAX_XML_ROWS) {
        throw tooManyRows(maxDataRows);
      }
    } else if (nameLength === 1 && xml[localStart] === 0x63) {
      totals.cells += 1;
      if (totals.cells > SPREADSHEET_MAX_XML_CELLS) {
        throw tooLarge();
      }
      cellChars = 0;
    } else if (
      nameLength === 2 &&
      ((xml[localStart] === 0x73 && xml[localStart + 1] === 0x69) || // «si»
        (xml[localStart] === 0x69 && xml[localStart + 1] === 0x73)) // «is»
    ) {
      cellChars = 0;
    } else if (
      nameLength === 1 &&
      (xml[localStart] === 0x74 || xml[localStart] === 0x76) && // «t» o «v»
      cellChars !== -1
    ) {
      const tagEnd = xml.indexOf(0x3e, cursor);
      if (tagEnd === -1) {
        return;
      }
      if (xml[tagEnd - 1] !== 0x2f) {
        // No es «<t/>»: su texto llega hasta el «<» del cierre.
        const text = readElementText(xml, tagEnd);
        cellChars += text.chars;
        if (cellChars > SPREADSHEET_MAX_CELL_CHARS) {
          throw tooLongCell();
        }
        cursor = text.end;
      }
    } else if (nameLength === 9 && xml.toString("latin1", localStart, cursor) === "mergeCell") {
      const tagEnd = xml.indexOf(0x3e, cursor);
      const ref = refAttribute(xml.toString("latin1", cursor, tagEnd === -1 ? length : tagEnd));
      totals.cells += ref === null ? 1 : rangeArea(ref);
      if (totals.cells > SPREADSHEET_MAX_XML_CELLS) {
        throw tooLarge();
      }
    }
    position = xml.indexOf(0x3c, cursor);
  }
}

/**
 * Descomprime TODAS las partes del .xlsx (un zip) con un presupuesto total y
 * lanza `SpreadsheetLimitError` si se pasa, ANTES de que exceljs lo cargue.
 * No se fía del tamaño que declara el zip: mide lo que sale de descomprimir, y
 * `maxOutputLength` corta la inflada en cuanto se rebasa lo que queda. En
 * TODAS las partes cuenta además renglones, celdas y el largo de cada celda
 * (ver `SPREADSHEET_MAX_XML_ROWS` y `SPREADSHEET_MAX_CELL_CHARS`), no solo en
 * las que se llaman como hoja: JSZip toma el nombre del encabezado local o del
 * campo Unicode Path, no del directorio central que lee este guard, así que
 * filtrar por nombre dejaba pasar una hoja con otro nombre. Ninguna otra parte
 * de un .xlsx usa elementos llamados `row` o `c`.
 *
 * El guard y exceljs (JSZip) deben leer EXACTAMENTE el mismo directorio
 * central: si el zip es ambiguo (datos antepuestos o intercalados, ZIP64,
 * varios discos, campos saturados) se rechaza como un archivo ilegible común,
 * no como un tope, porque un archivo así puede esconderle a uno de los dos
 * partes enormes. Un .xlsx de importación nunca necesita nada de eso.
 */
export function assertZipWithinBudget(
  file: Buffer,
  /** El tope de renglones de DATOS que se informa si la hoja trae demasiados `<row>`. */
  maxDataRows: number = SPREADSHEET_MAX_DATA_ROWS,
): void {
  const EOCD = 0x06054b50;
  const ZIP64_LOCATOR = 0x07064b50;
  const CENTRAL = 0x02014b50;
  const LOCAL = 0x04034b50;
  const corrupt = () => new Error("invalid xlsx zip");

  // Igual que JSZip: de atrás hacia adelante, la primera firma que aparezca, sin ventana.
  let end = -1;
  for (let i = file.length - 4; i >= 0; i -= 1) {
    if (file.readUInt32LE(i) === EOCD) {
      end = i;
      break;
    }
  }
  if (end < 0 || end + 22 > file.length) {
    throw corrupt();
  }
  const disk = file.readUInt16LE(end + 4);
  const diskWithCentral = file.readUInt16LE(end + 6);
  const entriesOnDisk = file.readUInt16LE(end + 8);
  const entries = file.readUInt16LE(end + 10);
  const centralSize = file.readUInt32LE(end + 12);
  const centralOffset = file.readUInt32LE(end + 16);
  if (
    disk !== 0 ||
    diskWithCentral !== 0 ||
    entriesOnDisk !== entries ||
    entries === 0xffff ||
    centralSize === 0xffffffff ||
    centralOffset === 0xffffffff ||
    (end >= 20 && file.readUInt32LE(end - 20) === ZIP64_LOCATOR) ||
    // El fin de directorio va JUSTO después del directorio central: así JSZip no
    // desplaza offsets (datos antepuestos) y los dos leen el mismo directorio.
    end !== centralOffset + centralSize
  ) {
    throw corrupt();
  }

  let remaining = SPREADSHEET_MAX_UNCOMPRESSED_BYTES;
  const totals = { rows: 0, cells: 0 };
  let pointer = centralOffset;
  for (let entry = 0; entry < entries; entry += 1) {
    if (pointer + 46 > end || file.readUInt32LE(pointer) !== CENTRAL) {
      throw corrupt();
    }
    const method = file.readUInt16LE(pointer + 10);
    const compressedSize = file.readUInt32LE(pointer + 20);
    const uncompressedSize = file.readUInt32LE(pointer + 24);
    const nameLength = file.readUInt16LE(pointer + 28);
    const extraLength = file.readUInt16LE(pointer + 30);
    const commentLength = file.readUInt16LE(pointer + 32);
    const diskStart = file.readUInt16LE(pointer + 34);
    const localOffset = file.readUInt32LE(pointer + 42);
    pointer += 46 + nameLength + extraLength + commentLength;
    if (
      pointer > end ||
      diskStart !== 0 ||
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localOffset === 0xffffffff
    ) {
      throw corrupt(); // ZIP64 o estructura rota: un xlsx de importación no lo necesita.
    }

    if (localOffset + 30 > file.length || file.readUInt32LE(localOffset) !== LOCAL) {
      throw corrupt();
    }
    const start =
      localOffset + 30 + file.readUInt16LE(localOffset + 26) + file.readUInt16LE(localOffset + 28);
    const data = file.subarray(start, start + compressedSize);
    if (data.length !== compressedSize) {
      throw corrupt();
    }

    let content: Buffer;
    if (method === 0) {
      remaining -= compressedSize;
      content = data;
    } else if (method === 8) {
      try {
        content = inflateRawSync(data, { maxOutputLength: Math.max(1, remaining) });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") {
          throw tooLarge();
        }
        throw corrupt();
      }
      remaining -= content.length;
    } else {
      throw corrupt();
    }
    if (remaining < 0) {
      throw tooLarge();
    }
    countSheetElements(content, totals, maxDataRows);
  }
  // JSZip lee entradas hasta que la firma deja de ser la de un directorio central:
  // si sobran, hay más de las declaradas.
  if (pointer !== end) {
    throw corrupt();
  }
}
