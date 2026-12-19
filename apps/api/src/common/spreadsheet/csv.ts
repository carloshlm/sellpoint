/**
 * CSV mínimo para la importación de productos (F2-IMPORT).
 *
 * ── Por qué CSV y no un .xlsx binario ───────────────────────────────────
 * El tablero decía "Excel". Se implementó CSV **con BOM UTF-8** porque Excel
 * lo abre y lo guarda de forma nativa —la experiencia de "descargo la
 * plantilla, la lleno en Excel, la subo" es idéntica— y evita meter una
 * dependencia de parseo binario en el API por una funcionalidad que se usa
 * una vez cada tanto. El BOM es lo que hace que Excel muestre bien los
 * acentos en vez de "PrÃ³ducto".
 *
 * Si algún día un cliente exige .xlsx de verdad (formatos, varias hojas), se
 * cambia el serializador sin tocar el resto del flujo: el service trabaja con
 * filas, no con archivos.
 *
 * Estas funciones son PURAS y se testean sin DB ni Nest.
 */

/** BOM UTF-8: sin esto Excel asume Latin-1 y rompe los acentos. */
export const UTF8_BOM = "﻿";

/**
 * F10-SEC2-22 — una celda que Excel tomaría por fórmula. Un cajero escribe
 * «=HYPERLINK(...)» en una nota y el dueño abre el CSV en Excel: sin
 * neutralizarla, Excel la ejecuta. Se le antepone un apóstrofo, que Excel lee
 * como «esto es texto». Los apóstrofos de adelante cuentan para que la ida y
 * vuelta sea exacta: «'=x» sale como «''=x» y se vuelve a leer «'=x».
 */
const PARECE_FORMULA = /^'*[=+\-@\t\r]/;
/** Un número con signo (`-10.50`, `+3`) es un número, no una fórmula. */
const ES_NUMERO = /^[+-]?(\d+(\.\d+)?|\.\d+)$/;
const NEUTRALIZADA = /^'+[=+\-@\t\r]/;

function neutralizarFormula(cell: string): string {
  return PARECE_FORMULA.test(cell) && !ES_NUMERO.test(cell) ? `'${cell}` : cell;
}

/** Lo contrario de `neutralizarFormula`: quita el apóstrofo que le puso. */
function quitarNeutralizacion(field: string): string {
  return NEUTRALIZADA.test(field) ? field.slice(1) : field;
}

/**
 * Parsea CSV respetando comillas dobles, comas dentro de comillas y saltos de
 * línea dentro de un campo. Un `split(",")` alcanza hasta que alguien escribe
 * un nombre de producto con una coma — y ahí corrompe el archivo entero en
 * silencio.
 */
export function parseCsv(
  input: string,
  /**
   * Opcional: se llama con cada renglón recién leído y dice si cuenta (false =
   * en blanco). Puede lanzar para cortar el parseo apenas se pasa un tope, sin
   * armar antes todo el archivo (F10-SEC2-03).
   */
  guard?: (cells: readonly string[]) => boolean,
): string[][] {
  const text = input.startsWith(UTF8_BOM) ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];

    if (inQuotes) {
      if (char === '"') {
        // `""` dentro de comillas es una comilla literal.
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(quitarNeutralizacion(field));
      field = "";
    } else if (char === "\n") {
      row.push(quitarNeutralizacion(field));
      if (guard?.(row) !== false) {
        rows.push(row);
      }
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }

  // Última fila sin salto de línea final.
  if (field.length > 0 || row.length > 0) {
    row.push(quitarNeutralizacion(field));
    if (guard?.(row) !== false) {
      rows.push(row);
    }
  }

  return rows.filter((line) => line.some((cell) => cell.trim().length > 0));
}

/** Serializa filas a CSV, citando solo lo que lo necesita. */
export function toCsv(rows: readonly (readonly string[])[]): string {
  return (
    UTF8_BOM +
    rows
      .map((row) =>
        row
          .map(neutralizarFormula)
          .map((cell) => (/[",\n\r]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell))
          .join(","),
      )
      .join("\n")
  );
}
