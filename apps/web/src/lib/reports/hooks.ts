import { useQuery } from "@tanstack/react-query";
import { useAdminTenantScope } from "@/lib/admin/scope";
import type { ApiError } from "@/lib/api";
import {
  getItemsReport,
  getMarginsReport,
  getOutOfStockReport,
  getSalesLinesReport,
  getSalesReport,
  getShiftDetail,
  getShiftsReport,
  getStockReport,
  getTaxReport,
  type ItemsReportPage,
  type ItemsReportQuery,
  type MarginsReportPage,
  type MarginsReportQuery,
  type OutOfStockReportPage,
  type OutOfStockReportQuery,
  type SalesLineKind,
  type SalesLinesPage,
  type SalesLinesQuery,
  type SalesReportPage,
  type SalesReportQuery,
  type ShiftDetail,
  type ShiftsReportPage,
  type ShiftsReportQuery,
  type StockReportPage,
  type StockReportQuery,
  type TaxReport,
  type TaxReportQuery,
} from "./api";

export const STOCK_REPORT_KEY = ["reports", "stock"] as const;
export const SALES_REPORT_KEY = ["reports", "sales"] as const;

/**
 * `placeholderData` conserva la página anterior mientras llega la nueva: sin
 * eso, cada cambio de filtro vacía la tabla y la pantalla parpadea entre
 * «Cargando…» y los datos. Mismo criterio que el kardex de F3.
 */
// F9-ADMIN-11: desde el expediente del backoffice el alcance apunta a OTRO
// negocio; sin alcance, la llamada es la de siempre.
export function useStockReport(query: StockReportQuery) {
  const { reportsPath, tenantId } = useAdminTenantScope();
  return useQuery<StockReportPage, ApiError>({
    queryKey: [...STOCK_REPORT_KEY, tenantId, query],
    queryFn: () => (tenantId === null ? getStockReport(query) : getStockReport(query, reportsPath)),
    placeholderData: (previous) => previous,
  });
}

export function useSalesReport(query: SalesReportQuery) {
  const { reportsPath, tenantId } = useAdminTenantScope();
  return useQuery<SalesReportPage, ApiError>({
    queryKey: [...SALES_REPORT_KEY, tenantId, query],
    queryFn: () => (tenantId === null ? getSalesReport(query) : getSalesReport(query, reportsPath)),
    placeholderData: (previous) => previous,
  });
}

export const SALES_LINES_REPORT_KEY = ["reports", "sales-lines"] as const;

/**
 * «Ventas por producto» y «Ventas por servicio». Desde el expediente del
 * backoffice van a los del negocio mirado, como Ventas (Carlos, 2026-11-02).
 */
export function useSalesLinesReport(kind: SalesLineKind, query: SalesLinesQuery) {
  const { reportsPath, tenantId } = useAdminTenantScope();
  return useQuery<SalesLinesPage, ApiError>({
    queryKey: [...SALES_LINES_REPORT_KEY, tenantId, kind, query],
    queryFn: () =>
      tenantId === null
        ? getSalesLinesReport(kind, query)
        : getSalesLinesReport(kind, query, reportsPath),
    placeholderData: (previous) => previous,
  });
}

export const SHIFTS_REPORT_KEY = ["reports", "shifts"] as const;

export function useShiftsReport(query: ShiftsReportQuery) {
  const { reportsPath, tenantId } = useAdminTenantScope();
  return useQuery<ShiftsReportPage, ApiError>({
    queryKey: [...SHIFTS_REPORT_KEY, tenantId, query],
    queryFn: () =>
      tenantId === null ? getShiftsReport(query) : getShiftsReport(query, reportsPath),
    placeholderData: (previous) => previous,
  });
}

/** El detalle de UN turno; sin id no pregunta (nadie pulsó «Ver»). */
export function useShiftDetail(id: string | null) {
  const { reportsPath, tenantId } = useAdminTenantScope();
  return useQuery<ShiftDetail, ApiError>({
    queryKey: [...SHIFTS_REPORT_KEY, tenantId, "detail", id],
    queryFn: () =>
      tenantId === null ? getShiftDetail(id as string) : getShiftDetail(id as string, reportsPath),
    enabled: id !== null,
  });
}

export const TAX_REPORT_KEY = ["reports", "taxes"] as const;

/** F4-TAX-21 — lo cobrado por componente y tasa; desde el backoffice, del negocio mirado. */
export function useTaxReport(query: TaxReportQuery) {
  const { reportsPath, tenantId } = useAdminTenantScope();
  return useQuery<TaxReport, ApiError>({
    queryKey: [...TAX_REPORT_KEY, tenantId, query],
    queryFn: () => (tenantId === null ? getTaxReport(query) : getTaxReport(query, reportsPath)),
    placeholderData: (previous) => previous,
  });
}

export const ITEMS_REPORT_KEY = ["reports", "items"] as const;

/**
 * F10-RPT-03 — «Más vendidos», «Mayor utilidad» y «Vendidos bajo su costo».
 * Desde el expediente del backoffice, del negocio mirado.
 */
export function useItemsReport(query: ItemsReportQuery) {
  const { reportsPath, tenantId } = useAdminTenantScope();
  return useQuery<ItemsReportPage, ApiError>({
    queryKey: [...ITEMS_REPORT_KEY, tenantId, query],
    queryFn: () => (tenantId === null ? getItemsReport(query) : getItemsReport(query, reportsPath)),
    placeholderData: (previous) => previous,
  });
}

export const MARGINS_REPORT_KEY = ["reports", "margins"] as const;

/** S6 — «Costo contra precio». Solo del negocio propio: el expediente no lo muestra. */
export function useMarginsReport(query: MarginsReportQuery) {
  return useQuery<MarginsReportPage, ApiError>({
    queryKey: [...MARGINS_REPORT_KEY, query],
    queryFn: () => getMarginsReport(query),
    placeholderData: (previous) => previous,
  });
}

export const OUT_OF_STOCK_REPORT_KEY = ["reports", "out-of-stock"] as const;

/** S7 — «Agotados». Solo del negocio propio, como «Costo contra precio». */
export function useOutOfStockReport(query: OutOfStockReportQuery) {
  return useQuery<OutOfStockReportPage, ApiError>({
    queryKey: [...OUT_OF_STOCK_REPORT_KEY, query],
    queryFn: () => getOutOfStockReport(query),
    placeholderData: (previous) => previous,
  });
}
