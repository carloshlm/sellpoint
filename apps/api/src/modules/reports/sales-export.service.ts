import { Injectable } from "@nestjs/common";
import { type Locale, PAYMENT_METHODS, type PaymentMethod } from "@sellpoint/shared";
import { exportWithLimit } from "../../common/spreadsheet/export-guard";
import { spreadsheetFilenameBase } from "../../common/spreadsheet/filenames";
import { localTime } from "../../common/spreadsheet/local-time";
import { columnIndexes } from "../../common/spreadsheet/spreadsheet";
import { Prisma } from "../../generated/prisma/client";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import type { AuthUser } from "../auth/types/auth-user";
import type { SalesExportQueryDto } from "./dto/sales-report.dto";
import { paymentLabel, SalesReportService } from "./sales-report.service";

const SIN_PAGINAR = { page: 1, pageSize: 100 } as const;

/**
 * El rótulo de cada método, y el de una venta pagada con varios (F10-SPLITPAY:
 * `paymentLabel` decide cuál toca por los pagos de la venta).
 */
const METODOS: Record<PaymentMethod | "multiple", string> = {
  cash: "Efectivo",
  card: "Tarjeta",
  transfer: "Transferencia",
  multiple: "Varios métodos",
};

/** F10-SPLITPAY — una columna de importe por método, en el orden del catálogo. */
const COLUMNAS_POR_METODO = PAYMENT_METHODS.map((metodo) => METODOS[metodo]);

const HEADER = [
  "Folio",
  "Código de barras",
  "Fecha",
  "Vendió",
  "Sucursal",
  "Estado",
  "Pago",
  // F4-TAX-21: neto e impuesto al lado del total, para que el archivo
  // cuadre contra el reporte de impuestos sin restar a mano.
  "Neto",
  "Impuesto",
  "Total",
  // F10-KPI-11: el descuento y los motivos, AL FINAL. Este archivo ya lo usa
  // gente —tablas dinámicas, fórmulas sobre una columna—: las diez de antes
  // no se mueven de lugar.
  "Descuento",
  "Motivo del descuento",
  "Canceló",
  "Fecha de cancelación",
  "Motivo de la cancelación",
  // F10-CHANNEL-07: el canal y el número de pedido de la aplicación, también
  // al final: las quince de antes no se mueven.
  "Canal",
  "Referencia",
  // F10-SPLITPAY: cuánto entró por cada método («Efectivo», «Tarjeta»,
  // «Transferencia»), también al final: las diecisiete de antes no se mueven.
  ...COLUMNAS_POR_METODO,
];

/**
 * F5-SALES-02 — el reporte de ventas en Excel.
 *
 * El **código de barras va segundo**, pegado al folio, igual que en la
 * pantalla del historial: las dos columnas contestan la misma pregunta —«cuál
 * venta es ésta»— y el archivo tiene que contar la misma historia que la
 * pantalla. Las ventas anteriores al campo dejan la celda VACÍA.
 *
 * Las **anuladas se exportan MARCADAS, no se omiten**: el criterio de F4-UI-03
 * —el filtro existe para acotar, no para tapar— vale igual en el papel. Quien
 * audita necesita ver la anulada justo cuando busca por qué no cuadra.
 */
@Injectable()
export class SalesExportService {
  constructor(private readonly sales: SalesReportService) {}

  async build(user: AuthUser, scope: UserScope, query: SalesExportQueryDto, locale: Locale = "es") {
    return exportWithLimit({
      count: () => this.sales.count(user, scope, { ...query, ...SIN_PAGINAR }),
      rows: () => this.filas(user, scope, query),
      header: HEADER,
      numericColumns: columnIndexes(HEADER, [
        "Neto",
        "Impuesto",
        "Total",
        "Descuento",
        ...COLUMNAS_POR_METODO,
      ]),
      format: query.format,
      sheetName: "Ventas",
      filenameBase: spreadsheetFilenameBase("ventas", locale),
    });
  }

  private async filas(user: AuthUser, scope: UserScope, query: SalesExportQueryDto) {
    // Las ventas por tandas, sin el conteo ni los totales de la pantalla (`exportRows`): pedir
    // `list` página por página frenaba a las cajas (Carlos, 2026-11-28).
    const rows = await this.sales.exportRows(user, scope, { ...query, ...SIN_PAGINAR });
    // El día del NEGOCIO, el mismo con que se filtró y el que enseña la pantalla.
    const local = localTime(await this.sales.timeZone(user));
    return rows.map((venta) => [
      venta.folio,
      // Vacío y no un guion: la celda vacía de una hoja de cálculo YA
      // significa «no hay dato», y un guion sería texto que ensucia
      // cualquier filtro o tabla dinámica que alguien arme encima.
      venta.barcode ?? "",
      local.date(venta.createdAt),
      venta.seller.name,
      venta.warehouse.name,
      // «Cancelada», como la dice la pantalla del reporte y el historial.
      venta.status === "canceled" ? "Cancelada" : "Cobrada",
      // F10-SPLITPAY: el método sale de los PAGOS (con más de uno, «Varios
      // métodos»), no de `sales.payment_method`, que en esa venta va en null.
      rotulo(venta.payments),
      new Prisma.Decimal(venta.total).minus(venta.taxTotal).toString(),
      venta.taxTotal,
      venta.total,
      venta.discount,
      venta.discountReason ?? "",
      venta.canceledBy?.name ?? "",
      // El mismo corte que «Fecha»: el día, sin la hora.
      venta.canceledAt ? local.date(venta.canceledAt) : "",
      venta.cancelReason ?? "",
      venta.channel?.name ?? "",
      venta.channelRef ?? "",
      // Un método que la venta no usó es un cero real: la columna se suma sin huecos.
      ...PAYMENT_METHODS.map(
        (metodo) => venta.payments.find((pago) => pago.method === metodo)?.amount ?? "0",
      ),
    ]);
  }
}

function rotulo(payments: Parameters<typeof paymentLabel>[0]): string {
  const metodo = paymentLabel(payments);
  return metodo === null ? "" : METODOS[metodo];
}
