import { PassThrough } from "node:stream";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import ExcelJS from "exceljs";
import { parseCsv, toCsv } from "./csv";
import {
  assertColumnWithinLimit,
  assertZipWithinBudget,
  createRowGuard,
  SPREADSHEET_MAX_DATA_ROWS,
} from "./spreadsheet-limits";
import { withSpreadsheetSlot } from "./spreadsheet-slot";

export {
  SPREADSHEET_MAX_CELL_CHARS,
  SPREADSHEET_MAX_COLUMNS,
  SPREADSHEET_MAX_COUNT_ROWS,
  SPREADSHEET_MAX_DATA_ROWS,
  SPREADSHEET_MAX_UNCOMPRESSED_BYTES,
  SpreadsheetLimitError,
} from "./spreadsheet-limits";
export { SpreadsheetBusyException } from "./spreadsheet-slot";

/**
 * Capa de planillas de la importación (F2-IMPORT, ampliado el 2026-08-16 a
 * pedido de Carlos).
 *
 * El service trabaja con FILAS (`string[][]`) y no sabe en qué formato vino ni
 * en cuál se va. Esa separación es lo que hizo que sumar `.xlsx` fuera agregar
 * un serializador, no reescribir la importación — era justamente el motivo por
 * el que el CSV original se escribió así.
 *
 * `.xlsx` viaja en base64 porque es binario y el endpoint recibe JSON; el CSV
 * viaja como texto plano.
 */
export type SpreadsheetFormat = "csv" | "xlsx";

/**
 * Los defaults de F2-IMPORT, que nació primero y bautizó todo «Productos».
 * Siguen siendo el comportamiento sin opciones: los llamadores de la
 * importación no cambian ni una línea (F5-CORE-01).
 *
 * El nombre de la hoja no lo lee nadie al PARSEAR —el parser toma la primera,
 * sea cual sea su nombre—; existe para quien abre el archivo en Excel.
 */
const SHEET_NAME = "Productos";
const FILENAME_BASE = "productos";

/** Cómo se bautiza la planilla. Cada opción cae a SU default por separado. */
export interface SpreadsheetOptions {
  /** Nombre de la pestaña en el xlsx. Irrelevante en CSV, que no tiene hojas. */
  sheetName?: string;
  /** Nombre del archivo SIN extensión: la pone el formato. */
  filenameBase?: string;
  /**
   * Columnas (desde 0) que en el xlsx se escriben como NÚMERO cuando la celda
   * lo es, para que Excel las sume (Carlos, 2026-10-30: el Excel de un
   * movimiento). Todas las DEMÁS llevan el formato «Texto» de Excel, en sus
   * celdas y en la columna entera (Carlos, 2026-10-31): un código como «0042»
   * conserva su cero aunque alguien lo vuelva a teclear. Sin la opción, todo
   * va como texto; el encabezado nunca se toca.
   */
  numericColumns?: readonly number[];
}

/** Un número que se puede escribir sin perder nada: «448.8», «-3», «36». */
const NUMERO = /^-?\d+(\.\d+)?$/;

/** El formato «Texto» de Excel: lo que se escribe ahí se guarda tal cual se tecleó. */
const TEXT_FORMAT = "@";

/**
 * Cada cuántos renglones el armado de un xlsx suelta el proceso para que el API atienda lo que
 * esté esperando (ver `serializeSpreadsheet`). Una búsqueda de un cajero pasa por varios turnos
 * del proceso (permisos, transacción, consulta), y en cada uno espera a que termine un tramo: por
 * eso los tramos son cortos. Con 50 renglones, unos milisegundos.
 */
const ROWS_PER_YIELD = 50;

/**
 * Las posiciones (desde 0) que ocupan `columns` dentro de `header`, para
 * armar `numericColumns` a partir de los NOMBRES de las columnas y no de
 * posiciones escritas a mano, que se desfasan el día que alguien agrega una
 * columna en medio. Un nombre que el encabezado no trae no aporta nada: una
 * misma lista sirve para las variantes de una planilla (la de entrada tiene
 * «cantidad»; la de conteo, «contado»).
 */
export function columnIndexes(header: readonly string[], columns: readonly string[]): number[] {
  const wanted = new Set(columns);
  return header.flatMap((name, index) => (wanted.has(name) ? [index] : []));
}

/** Opciones de lectura de una importación. */
export interface SpreadsheetParseOptions {
  /**
   * Renglones de DATOS que acepta esta importación. Por omisión, el tope
   * general (`SPREADSHEET_MAX_DATA_ROWS`); un conteo de inventario pasa
   * `SPREADSHEET_MAX_COUNT_ROWS`.
   */
  maxDataRows?: number;
}

/**
 * Lee la planilla con los topes de contenido de F10-SEC2-03 y F10-SEC2-28
 * (renglones, columnas, tamaño descomprimido y largo de cada celda); al
 * pasarse lanza `SpreadsheetLimitError`.
 *
 * Lee de una en una con las demás hojas de cálculo del proceso
 * (`withSpreadsheetSlot`): si no le toca a tiempo, lanza
 * `SpreadsheetBusyException` (503), que quien llama tiene que dejar pasar tal
 * cual, no convertirla en «archivo ilegible».
 */
export async function parseSpreadsheet(
  content: string,
  format: SpreadsheetFormat,
  options: SpreadsheetParseOptions = {},
): Promise<string[][]> {
  const maxDataRows = options.maxDataRows ?? SPREADSHEET_MAX_DATA_ROWS;
  return withSpreadsheetSlot(() => readSpreadsheet(content, format, maxDataRows));
}

async function readSpreadsheet(
  content: string,
  format: SpreadsheetFormat,
  maxDataRows: number,
): Promise<string[][]> {
  if (format === "csv") {
    return parseCsv(content, createRowGuard(maxDataRows));
  }

  const file = Buffer.from(content, "base64");
  // Antes de que exceljs toque nada: un zip pequeño puede inflarse a cientos de
  // MB, y una sola celda puede traer casi todo ese presupuesto.
  assertZipWithinBudget(file, maxDataRows);

  const workbook = new ExcelJS.Workbook();
  // exceljs declara `interface Buffer extends ArrayBuffer` en el scope GLOBAL y
  // eso choca con el `Buffer` de @types/node. El cast es al tipo que el propio
  // método pide, no un `any`: si la firma cambia, esto vuelve a fallar.
  type XlsxInput = Parameters<typeof workbook.xlsx.load>[0];
  // Las validaciones de datos no se cargan: no cambian ningún valor, y exceljs
  // las expande celda por celda (una lista desplegable sobre «A1:CV50000» son
  // cinco millones de entradas y agotaba la memoria con un archivo de pocos KB).
  await workbook.xlsx.load(file as unknown as XlsxInput, { ignoreNodes: ["dataValidations"] });

  // La PRIMERA hoja, sea cual sea su nombre: quien exporta desde Excel a veces
  // la renombra, y fallar por eso sería hostil.
  const sheet = workbook.worksheets[0];
  if (!sheet) {
    return [];
  }

  const accept = createRowGuard(maxDataRows);
  const rows: string[][] = [];
  sheet.eachRow((row) => {
    // Solo las celdas CON valor: una hoja con formato en columnas lejanas no se
    // recorre hueco por hueco ni se rechaza por eso. La fila mide hasta su
    // última celda con valor.
    const cells: string[] = [];
    row.eachCell({ includeEmpty: false }, (cell, column) => {
      assertColumnWithinLimit(column);
      while (cells.length < column - 1) {
        cells.push("");
      }
      cells[column - 1] = cellToString(resolveFormula(sheet, row, cell.value));
    });
    if (accept(cells)) {
      rows.push(cells);
    }
  });

  return rows;
}

/**
 * Arma la planilla. Toda exportación pasa por aquí (las de `exportWithLimit` y
 * las plantillas que salen con el catálogo entero), así que aquí se toma el
 * turno de `withSpreadsheetSlot`: una hoja de cálculo a la vez por proceso. Si
 * no le toca a tiempo, lanza `SpreadsheetBusyException` (503).
 */
export async function serializeSpreadsheet(
  rows: readonly (readonly string[])[],
  format: SpreadsheetFormat,
  options: SpreadsheetOptions = {},
): Promise<{ body: Buffer; contentType: string; filename: string }> {
  return withSpreadsheetSlot(() => writeSpreadsheet(rows, format, options));
}

async function writeSpreadsheet(
  rows: readonly (readonly string[])[],
  format: SpreadsheetFormat,
  options: SpreadsheetOptions,
): Promise<{ body: Buffer; contentType: string; filename: string }> {
  const base = options.filenameBase ?? FILENAME_BASE;

  if (format === "csv") {
    return {
      body: Buffer.from(toCsv(rows), "utf8"),
      contentType: "text/csv; charset=utf-8",
      filename: `${base}.csv`,
    };
  }

  // El xlsx se arma con el escritor POR PARTES de exceljs (Carlos, 2026-11-28: «arregla el Excel
  // de ventas para que no frene a las cajas»). El API es un solo proceso de Node, y el escritor de
  // un jalón (`workbook.xlsx.writeBuffer`) armaba la hoja entera y la comprimía en JavaScript sin
  // soltar el proceso: con las 3,301 ventas de un mes, en un servidor como el de producción, medio
  // segundo en que ninguna caja era atendida. Por partes, cada renglón se escribe al confirmarlo
  // (`commit`), la compresión corre en el zlib de Node (fuera del hilo del API) y cada
  // ROWS_PER_YIELD el proceso atiende lo que esté esperando. El archivo sale igual, celda por
  // celda.
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", (chunk: Buffer) => chunks.push(chunk));
  const finished = new Promise<void>((resolve, reject) => {
    output.on("end", resolve);
    output.on("error", reject);
  });
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: output,
    useStyles: true,
    useSharedStrings: true,
  });
  // El mismo autor que ponía el escritor de un jalón; el de partes pondría «ExcelJS».
  workbook.creator = "Unknown";
  workbook.lastModifiedBy = "Unknown";
  // El nombre de la hoja pasa por la revisión del escritor de un jalón, que el de partes no hace:
  // un nombre con «/» o «:» sigue fallando como antes, en vez de salir en un archivo que Excel
  // tiene que reparar, y uno de más de 31 caracteres se corta igual que antes.
  const sheetName = new ExcelJS.Workbook().addWorksheet(options.sheetName ?? SHEET_NAME).name;
  // El encabezado congelado: con cientos de productos, perder de vista qué columna es cuál es el
  // problema real de una planilla larga.
  const sheet = workbook.addWorksheet(sheetName, {
    views: [{ state: "frozen", ySplit: 1 }],
  });

  const numericas = new Set(options.numericColumns ?? []);
  // Las fechas también van como Texto (Carlos, 2026-11-01): una fecha pegada
  // no cambia de formato; la importación las lee con `parseSpreadsheetDate`.
  const llevaTexto = (columna: number) => !numericas.has(columna);

  // Las columnas se declaran ANTES del primer renglón: el escritor por partes no vuelve atrás.
  // - Ancho por contenido, acotado: sin esto todas las columnas salen angostas y el usuario
  //   tiene que ensancharlas a mano antes de poder leer nada. El texto más largo de cada columna
  //   sale de UNA pasada por los renglones, que también suelta el proceso cada ROWS_PER_YIELD.
  // - Formato «Texto» en la columna, para las filas que alguien agregue después.
  const longest: number[] = [];
  for (const [fila, row] of rows.entries()) {
    for (const [columna, celda] of row.entries()) {
      // `?? ""` como antes: un exportador puede dejar una celda sin valor.
      longest[columna] = Math.max(longest[columna] ?? 0, (celda ?? "").length);
    }
    if (fila % ROWS_PER_YIELD === ROWS_PER_YIELD - 1) {
      await yieldToEventLoop();
    }
  }
  sheet.columns = Array.from({ length: longest.length }, (_, columna) => {
    return {
      width: Math.min(40, Math.max(12, (longest[columna] ?? 0) + 2)),
      ...(llevaTexto(columna) && { style: { numFmt: TEXT_FORMAT } }),
    };
  });

  for (const [fila, row] of rows.entries()) {
    const added = sheet.addRow(
      fila === 0 || numericas.size === 0
        ? [...row]
        : row.map((celda, columna) =>
            numericas.has(columna) && NUMERO.test(celda) ? Number(celda) : celda,
          ),
    );
    if (fila === 0) {
      // El encabezado en negrita y sin el formato «Texto» que sus celdas heredan de la columna:
      // así quedaba con el escritor de un jalón, que ponía el formato después de los renglones.
      added.eachCell((cell) => {
        cell.style = {};
      });
      added.font = { bold: true };
    } else {
      // Formato «Texto» en cada celda escrita de una columna que no es numérica.
      // Sin esto Excel las deja en «General», y quien corrige un código en la
      // planilla ve cómo «001000000018» se vuelve 1000000018 al dar Enter.
      for (const [columna, celda] of row.entries()) {
        if (llevaTexto(columna)) {
          added.getCell(columna + 1).numFmt = TEXT_FORMAT;
        } else if (numericas.has(columna)) {
          // El número se guarda limpio (2.5) y se MUESTRA con los decimales que
          // traía el texto («2.50»): Carlos decidió el 2026-09-02 que el kardex
          // pinte dos decimales, y un precio «116.00» no debe verse «116».
          const decimales = NUMERO.test(celda) ? (celda.split(".")[1]?.length ?? 0) : 0;
          if (decimales > 0) {
            added.getCell(columna + 1).numFmt = `0.${"0".repeat(decimales)}`;
          }
        }
      }
    }
    added.commit();
    if (fila % ROWS_PER_YIELD === ROWS_PER_YIELD - 1) {
      await yieldToEventLoop();
    }
  }

  sheet.commit();
  await workbook.commit();
  await finished;
  return {
    body: Buffer.concat(chunks),
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    filename: `${base}.xlsx`,
  };
}

/** Una referencia simple a otra celda: `G2`, `$G$2`. Nada más. */
const SIMPLE_REFERENCE = /^\$?([A-Z]{1,3})\$?(\d+)$/;

interface FormulaCell {
  formula?: unknown;
  sharedFormula?: unknown;
  result?: unknown;
}

/**
 * Una fórmula SIN resultado en caché no es lo que Excel escribe —Excel siempre
 * guarda el valor calculado—: es lo que ExcelJS devuelve cuando ese valor es
 * «falsy» (`if (model.value)` en su cell-xform), o sea un 0. En un conteo, un
 * `=G2` que da 0 es «conté cero», no «no conté» (Carlos, 2026-09-01).
 *
 * Se resuelve solo el caso que se puede resolver sin evaluar nada: la fórmula
 * es una referencia simple a una celda de la MISMA fila (la de `=G2`
 * arrastrado hacia abajo). Para una compartida, la fila es la de la celda
 * hija, no la de la maestra. Cualquier otra fórmula queda como estaba.
 */
function resolveFormula(sheet: ExcelJS.Worksheet, row: ExcelJS.Row, value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  const cell = value as FormulaCell;
  if (cell.result !== undefined) {
    return value;
  }
  const formula =
    typeof cell.formula === "string"
      ? cell.formula
      : typeof cell.sharedFormula === "string"
        ? (sheet.getCell(cell.sharedFormula).value as FormulaCell | null)?.formula
        : undefined;
  if (typeof formula !== "string") {
    return value;
  }
  const match = SIMPLE_REFERENCE.exec(formula.trim().toUpperCase());
  if (match === null) {
    return value;
  }
  const [, column, referencedRow] = match;
  if (column === undefined || referencedRow === undefined) {
    return value;
  }
  // La maestra tiene que apuntar a su propia fila para que arrastrarla
  // signifique «la misma columna, en cada fila».
  const masterRow =
    typeof cell.sharedFormula === "string"
      ? Number(sheet.getCell(cell.sharedFormula).row)
      : row.number;
  if (Number(referencedRow) !== masterRow) {
    return value;
  }
  const referenced = row.getCell(column).value;
  // Un solo salto: si la referida también es una fórmula sin caché, no se
  // persigue — se devuelve vacío en vez de adivinar.
  return referenced !== null && typeof referenced === "object" && "formula" in referenced
    ? ""
    : referenced;
}

/**
 * Excel devuelve tipos ricos donde el importador espera texto: fechas, fórmulas
 * con su resultado calculado, hipervínculos y texto con formato por tramos.
 * Aplanar todo a string acá evita que el service tenga que conocerlos.
 */
function cellToString(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "object") {
    const rich = value as {
      text?: string;
      result?: unknown;
      richText?: { text: string }[];
      hyperlink?: string;
    };
    if (Array.isArray(rich.richText)) {
      return rich.richText.map((part) => part.text).join("");
    }
    if (rich.result !== undefined) {
      // Fórmula: se toma su RESULTADO, no la fórmula en sí.
      return cellToString(rich.result);
    }
    if (typeof rich.text === "string") {
      return rich.text;
    }
    return "";
  }
  return String(value);
}
