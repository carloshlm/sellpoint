import { Injectable } from "@nestjs/common";
import { type Locale, unitName } from "@sellpoint/shared";
import { exportWithLimit } from "../../common/spreadsheet/export-guard";
import { columnIndexes } from "../../common/spreadsheet/spreadsheet";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import type { AuthUser } from "../auth/types/auth-user";
import type { OutOfStockExportQueryDto } from "./dto/out-of-stock-report.dto";
import { OutOfStockReportService } from "./out-of-stock-report.service";

/** Las columnas de la pantalla; la unidad va aparte para que la cantidad sea un número. */
const HEADERS: Record<Locale, string[]> = {
  es: ["Código interno", "Producto", "Última venta", "Vendido en 30 días", "Unidad", "Mínimo"],
  en: ["Internal code", "Product", "Last sale", "Sold in 30 days", "Unit", "Minimum"],
};

/** Las que van como NÚMERO en el xlsx; el código y la fecha quedan como texto. */
const NUMERIC_HEADERS: Record<Locale, string[]> = {
  es: ["Vendido en 30 días", "Mínimo"],
  en: ["Sold in 30 days", "Minimum"],
};

const SHEET_NAMES: Record<Locale, string> = { es: "Agotados", en: "Out of stock" };
const FILE_NAMES: Record<Locale, string> = { es: "agotados", en: "out-of-stock" };

/**
 * S7.2 — «Agotados» en Excel o CSV: los MISMOS renglones, en el mismo orden y
 * con los mismos filtros que la pantalla, sin paginar. Lo que nunca se vendió
 * lleva la fecha VACÍA.
 */
@Injectable()
export class OutOfStockExportService {
  constructor(private readonly outOfStock: OutOfStockReportService) {}

  async build(
    user: AuthUser,
    scope: UserScope,
    query: OutOfStockExportQueryDto,
    locale: Locale = "es",
  ) {
    const { format, ...filters } = query;
    const header = HEADERS[locale];
    return exportWithLimit({
      count: () => this.outOfStock.count(user, scope, filters),
      rows: async () =>
        (await this.outOfStock.all(user, scope, filters)).map((row) => [
          row.sku,
          row.name,
          row.lastSaleOn ?? "",
          row.soldLast30Days,
          unitName(row.baseUnit, locale),
          row.stockMin,
        ]),
      header,
      numericColumns: columnIndexes(header, NUMERIC_HEADERS[locale]),
      format,
      sheetName: SHEET_NAMES[locale],
      filenameBase: FILE_NAMES[locale],
    });
  }
}
