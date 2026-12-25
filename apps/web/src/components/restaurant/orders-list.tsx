import {
  formatMoney,
  type RestaurantOrderListStatus,
  type RestaurantOrderSale,
  type RestaurantOrderStatus,
  type RestaurantOrderSummary,
} from "@sellpoint/shared";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { DateRangeFilter, type RangoDeFechas } from "@/components/common/date-range-filter";
import { Money } from "@/components/common/money";
import { WarehouseSelect } from "@/components/inventory/warehouse-select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TableSkeleton } from "@/components/ui/table-skeleton";
import { useScopedCurrency } from "@/lib/admin/scope";
import { apiErrorMessage } from "@/lib/api-error-message";
import { formatBusinessDate } from "@/lib/inventory/format-date";
import { useKeptState } from "@/lib/nav/kept-filters";
import {
  useRestaurantOrders,
  useRestaurantTables,
  useRestaurantWarehouses,
} from "@/lib/restaurant/hooks";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth.store";

/** El filtro de estado, en el orden en que se ofrece: el historial abre con todas. */
const FILTRO_DE_ESTADO = [
  "all",
  "open",
  "closed",
  "canceled",
] as const satisfies readonly RestaurantOrderListStatus[];

/** El semáforo de los listados: ámbar lo que sigue abierto, verde lo cerrado, rojo lo cancelado. */
const BADGE_DEL_ESTADO = {
  open: "warning",
  closed: "success",
  canceled: "destructive",
} as const satisfies Record<RestaurantOrderStatus, "warning" | "success" | "destructive">;

/**
 * F9-RESTO-28 — «Cuentas»: el historial de las cuentas de una sucursal, de la
 * más reciente a la más vieja, por fecha (el día en que se abrió), mesa y
 * estado. Cada cuenta dice su mesa, sus comensales, su estado, lo cobrado y
 * los folios de las ventas que la cobraron (de la vista
 * `restaurant_sold_items`, F9-RESTO-18: lo cobrado es lo que dice la venta).
 *
 * Una venta anulada no reabre su cotización ni la cuenta: aquí se marca, con
 * lo que esa venta había cobrado, y se corrige con una venta nueva. El folio
 * de la cuenta la abre; fuera de «Abierta», la pantalla de la cuenta se ve
 * sin acciones.
 *
 * La sucursal es la del salón (`useRestaurantWarehouses`: la asignada o la
 * única llegan elegidas) y la mesa se elige entre las de esa sucursal, también
 * las inactivas, que conservan su historial. La lista llega por páginas con
 * el cursor del API: «Ver más cuentas» suma la siguiente, y cambiar un filtro
 * vuelve a empezar desde la más reciente.
 */
export function OrdersList() {
  const { t, i18n } = useTranslation();
  const k = (sufijo: string, opciones?: Record<string, unknown>) =>
    t(`restaurant.orders.${sufijo}`, opciones);
  const timeZone = useAuthStore((s) => s.user?.tenant?.timezone);
  const sucursales = useRestaurantWarehouses();

  const [warehouseId, setWarehouseId] = useKeptState<string | null>("warehouseId", null);
  const [tableId, setTableId] = useKeptState("tableId", "");
  const [status, setStatus] = useKeptState<RestaurantOrderListStatus>("status", "all");
  const [rango, setRango] = useKeptState<RangoDeFechas>("dates", { from: "", to: "" });

  const tablesQuery = useRestaurantTables(
    { warehouseId: warehouseId ?? undefined },
    { enabled: warehouseId !== null },
  );
  const ordersQuery = useRestaurantOrders(
    {
      ...(warehouseId !== null && { warehouseId }),
      status,
      ...(tableId !== "" && { tableId }),
      ...(rango.from !== "" && { from: rango.from }),
      ...(rango.to !== "" && { to: rango.to }),
    },
    { enabled: warehouseId !== null },
  );
  const cuentas = ordersQuery.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <section className="flex flex-col gap-4" data-testid="restaurant-orders">
      <div className="flex flex-col gap-1">
        <h1 className="font-semibold text-xl">{k("title")}</h1>
        <p className="text-muted-foreground text-sm">{k("intro")}</p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div className="flex w-full flex-col gap-1 sm:w-56">
          <Label htmlFor="restaurant-orders-warehouse">{k("warehouse")}</Label>
          <WarehouseSelect
            id="restaurant-orders-warehouse"
            value={warehouseId}
            onChange={(id) => {
              // Las mesas son de cada sucursal: la elegida no existe en otra.
              setTableId("");
              setWarehouseId(id);
            }}
            source={sucursales}
          />
        </div>
        <label className="flex flex-col gap-1 text-sm" htmlFor="restaurant-orders-table">
          {k("table")}
          <select
            id="restaurant-orders-table"
            className="h-9 rounded-md border bg-background px-2"
            value={tableId}
            disabled={warehouseId === null}
            onChange={(event) => setTableId(event.target.value)}
          >
            <option value="">{k("tableAll")}</option>
            {(tablesQuery.data ?? []).map((mesa) => (
              <option key={mesa.id} value={mesa.id}>
                {mesa.isActive ? mesa.name : k("tableInactive", { name: mesa.name })}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm" htmlFor="restaurant-orders-status">
          {k("status")}
          <select
            id="restaurant-orders-status"
            className="h-9 rounded-md border bg-background px-2"
            value={status}
            onChange={(event) => setStatus(event.target.value as RestaurantOrderListStatus)}
          >
            {FILTRO_DE_ESTADO.map((estado) => (
              <option key={estado} value={estado}>
                {k(`statusFilter.${estado}`)}
              </option>
            ))}
          </select>
        </label>
        <DateRangeFilter
          id="restaurant-orders"
          from={rango.from}
          to={rango.to}
          onChange={setRango}
        />
      </div>

      {warehouseId !== null &&
        (ordersQuery.isError ? (
          <p role="alert" className="text-destructive text-sm">
            {apiErrorMessage(t, ordersQuery.error, "restaurant.orders.loadFailed")}
          </p>
        ) : ordersQuery.isPending ? (
          <TableSkeleton columns={7} />
        ) : cuentas.length === 0 ? (
          <p className="text-muted-foreground text-sm">{k("empty")}</p>
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="px-2">{k("columns.folio")}</TableHead>
                  <TableHead className="px-2">{k("columns.openedAt")}</TableHead>
                  <TableHead className="px-2">{k("columns.table")}</TableHead>
                  <TableHead className="px-2 text-right">{k("columns.guests")}</TableHead>
                  <TableHead className="px-2">{k("columns.status")}</TableHead>
                  <TableHead className="px-2 text-right">{k("columns.charged")}</TableHead>
                  <TableHead className="px-2">{k("columns.sales")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {cuentas.map((cuenta) => (
                  <OrderRow
                    key={cuenta.id}
                    order={cuenta}
                    openedAt={formatBusinessDate(cuenta.openedAt, i18n.language, timeZone, true)}
                  />
                ))}
              </TableBody>
            </Table>
            {ordersQuery.hasNextPage && (
              <Button
                type="button"
                variant="outline"
                className="self-start"
                disabled={ordersQuery.isFetchingNextPage}
                onClick={() => void ordersQuery.fetchNextPage()}
              >
                {k("loadMore")}
              </Button>
            )}
          </>
        ))}
    </section>
  );
}

function OrderRow({ order, openedAt }: { order: RestaurantOrderSummary; openedAt: string }) {
  const { t } = useTranslation();
  const currency = useScopedCurrency();
  const locale = useAuthStore((s) => s.user?.locale ?? "es");
  const huboAnulada = Number(order.canceledTotal) > 0;

  return (
    <TableRow data-testid={`restaurant-orders-row-${order.id}`}>
      <TableCell className="px-2 font-medium">
        <Link
          to="/restaurant/orders/$orderId"
          params={{ orderId: order.id }}
          className="font-mono text-primary underline-offset-2 hover:underline"
        >
          {order.folio}
        </Link>
      </TableCell>
      <TableCell className="whitespace-nowrap px-2 tabular-nums">{openedAt}</TableCell>
      <TableCell className="px-2">{order.table.name}</TableCell>
      <TableCell className="px-2 text-right tabular-nums">{order.guests}</TableCell>
      <TableCell className="px-2">
        <Badge variant={BADGE_DEL_ESTADO[order.status]}>
          {t(`restaurant.order.status.${order.status}`)}
        </Badge>
      </TableCell>
      <TableCell className="px-2 text-right tabular-nums">
        <span className="flex flex-col items-end">
          <span>
            <Money value={order.chargedTotal} />
          </span>
          {huboAnulada && (
            <span className="text-destructive text-xs">
              {t("restaurant.orders.canceledAmount", {
                amount: formatMoney(Number(order.canceledTotal), currency, locale),
              })}
            </span>
          )}
        </span>
      </TableCell>
      <TableCell className="px-2">
        {order.sales.length === 0 ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <ul className="flex flex-col gap-1">
            {order.sales.map((sale) => (
              <SaleFolio key={sale.id} sale={sale} />
            ))}
          </ul>
        )}
      </TableCell>
    </TableRow>
  );
}

/** Un folio de venta; la anulada va tachada y con su marca, porque ya no cuenta en lo cobrado. */
function SaleFolio({ sale }: { sale: RestaurantOrderSale }) {
  const { t } = useTranslation();
  const anulada = sale.status === "canceled";
  return (
    <li data-testid={`restaurant-orders-sale-${sale.id}`} className="flex items-center gap-2">
      <span className={cn("font-mono", anulada && "text-muted-foreground line-through")}>
        {sale.folio}
      </span>
      {anulada && <Badge variant="destructive">{t("restaurant.orders.saleCanceled")}</Badge>}
    </li>
  );
}
