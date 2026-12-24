import { Injectable } from "@nestjs/common";
import type { Locale, MarginStatus } from "@sellpoint/shared";
import { exportWithLimit } from "../../common/spreadsheet/export-guard";
import { columnIndexes } from "../../common/spreadsheet/spreadsheet";
import type { AuthUser } from "../auth/types/auth-user";
import type { MarginsExportQueryDto } from "./dto/margins-report.dto";
import { type MarginsReportRow, MarginsReportService } from "./margins-report.service";

/** Las columnas, en el orden de la pantalla. */
const HEADERS: Record<Locale, string[]> = {
  es: [
    "Código interno",
    "Producto",
    "Presentación",
    "Costo sin impuesto",
    "Precio sin impuesto",
    "Utilidad",
    "Margen %",
    "Estado",
  ],
  en: [
    "Internal code",
    "Product",
    "Presentation",
    "Cost before tax",
    "Price before tax",
    "Profit",
    "Margin %",
    "Status",
  ],
};

/** Las que van como NÚMERO en el xlsx; el código queda como texto. */
const NUMERIC_HEADERS: Record<Locale, string[]> = {
  es: ["Costo sin impuesto", "Precio sin impuesto", "Utilidad", "Margen %"],
  en: ["Cost before tax", "Price before tax", "Profit", "Margin %"],
};

/** Los mismos textos que pinta la pantalla (`reports.margins.statuses` en el web). */
const STATUS_LABELS: Record<MarginStatus, Record<Locale, string>> = {
  loss: { es: "Pierdes", en: "Losing money" },
  "break-even": { es: "Sin ganancia", en: "No profit" },
  low: { es: "Margen bajo", en: "Low margin" },
  healthy: { es: "Bien", en: "Good" },
  "no-cost": { es: "Sin costo", en: "No cost" },
  "no-price": { es: "Sin precio", en: "No price" },
};

const SHEET_NAMES: Record<Locale, string> = { es: "Costo contra precio", en: "Cost vs. price" };
const FILE_NAMES: Record<Locale, string> = { es: "costo-contra-precio", en: "cost-vs-price" };

/**
 * S6.7 — «Costo contra precio» en Excel o CSV: los MISMOS renglones, en el
 * mismo orden y con los mismos filtros que la pantalla, sin paginar. Lo que
 * falta queda VACÍO: un 0 en la columna de margen se leería como dato.
 */
@Injectable()
export class MarginsExportService {
  constructor(private readonly margins: MarginsReportService) {}

  async build(user: AuthUser, query: MarginsExportQueryDto, locale: Locale = "es") {
    const { format, ...filters } = query;
    const header = HEADERS[locale];
    return exportWithLimit({
      count: () => this.margins.count(user, filters),
      rows: async () => (await this.margins.all(user, filters)).map((row) => toCells(row, locale)),
      header,
      numericColumns: columnIndexes(header, NUMERIC_HEADERS[locale]),
      format,
      sheetName: SHEET_NAMES[locale],
      filenameBase: FILE_NAMES[locale],
    });
  }
}

function toCells(row: MarginsReportRow, locale: Locale): string[] {
  return [
    row.sku,
    row.name,
    row.presentation,
    row.cost ?? "",
    row.price ?? "",
    row.profit ?? "",
    row.margin === null ? "" : String(row.margin),
    STATUS_LABELS[row.status][locale],
  ];
}
