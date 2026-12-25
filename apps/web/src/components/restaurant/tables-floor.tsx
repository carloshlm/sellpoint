import type { RestaurantTable } from "@sellpoint/shared";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Money } from "@/components/common/money";
import { WarehouseSelect } from "@/components/inventory/warehouse-select";
import { Badge } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import type { ApiError } from "@/lib/api";
import { apiErrorMessage } from "@/lib/api-error-message";
import { usePermissions } from "@/lib/auth/permissions";
import { usePlan } from "@/lib/billing/use-plan";
import { useKeptState } from "@/lib/nav/kept-filters";
import {
  useOpenRestaurantOrder,
  useRestaurantTables,
  useRestaurantWarehouses,
} from "@/lib/restaurant/hooks";
import { cn } from "@/lib/utils";
import { GuestsForm } from "./guests-form";

/**
 * Cada cuánto se vuelve a pedir el salón: otro mesero pudo abrir o cerrar una
 * mesa. F10-SEC2-17: 15 s y no 10, porque cada celular del local lo pide por
 * su cuenta y todos salen por la misma IP que la caja. Con la pantalla fuera de
 * la vista no se pide (`useRestaurantTables`), y al volver se pide enseguida.
 */
export const FLOOR_REFRESH_MS = 15_000;

const BADGE_DEL_ESTADO = {
  free: "success",
  occupied: "warning",
  billing: "destructive",
} as const satisfies Record<RestaurantTable["state"], "success" | "warning" | "destructive">;

const BORDE_DEL_ESTADO: Record<RestaurantTable["state"], string> = {
  free: "border-l-success",
  occupied: "border-l-warning",
  billing: "border-l-destructive",
};

/** La hora de ahora, renovada cada `ms`: el tiempo de cada mesa avanza sin pedir nada al API. */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}

/**
 * F9-RESTO-22 — «Mesas»: el salón de un vistazo, pensado primero para el
 * celular del mesero (390 px).
 *
 * Una tarjeta por mesa con su estado: libre, ocupada (con su folio, cuántos
 * son, cuánto tiempo lleva y el total ESTIMADO) o por cobrar. Se refresca cada
 * 15 s (`FLOOR_REFRESH_MS`). Tocar una libre pregunta cuántos son y abre la cuenta; tocar una
 * ocupada entra a ella. Si otro mesero la abrió primero, el API responde 409
 * `restaurant.table_busy` con la cuenta que ya existe, y se entra a esa.
 *
 * F9-RESTO-36 — una mesa unida a la cuenta de otra se ve ocupada (o por
 * cobrar, como esa cuenta) con «Unida a Mesa 2» y el folio, y tocarla entra a
 * la cuenta principal.
 *
 * La sucursal sale de la lista que el usuario puede leer: con
 * `warehouses:read`, la del inventario; el Cajero y el Mesero no lo tienen, y
 * usan la del restaurante (`GET /restaurant/warehouses`, `useRestaurantWarehouses`).
 */
export function TablesFloor() {
  const { t } = useTranslation();
  const { has } = usePermissions();
  const { canWrite } = usePlan();
  const canAttend = has("restaurant:attend") && canWrite;
  const sucursales = useRestaurantWarehouses();

  const [warehouseId, setWarehouseId] = useKeptState<string | null>("warehouseId", null);
  const tablesQuery = useRestaurantTables(
    { warehouseId: warehouseId ?? undefined, active: true },
    { enabled: warehouseId !== null, refetchInterval: FLOOR_REFRESH_MS },
  );
  const [opening, setOpening] = useState<RestaurantTable | null>(null);
  const now = useNow(30_000);

  const mesas = tablesQuery.data ?? [];
  const cuantas = (state: RestaurantTable["state"]) =>
    mesas.filter((m) => m.state === state).length;

  return (
    <div className="flex flex-col gap-4">
      <h1 className="font-semibold text-xl">{t("restaurant.floor.title")}</h1>

      <div className="flex flex-col gap-2 sm:max-w-xs">
        <Label htmlFor="restaurant-floor-warehouse">{t("restaurant.floor.warehouse")}</Label>
        <WarehouseSelect
          id="restaurant-floor-warehouse"
          value={warehouseId}
          onChange={setWarehouseId}
          source={sucursales}
          highlighted
        />
      </div>

      {warehouseId !== null &&
        (tablesQuery.isError ? (
          <p role="alert" className="text-destructive text-sm">
            {apiErrorMessage(t, tablesQuery.error, "restaurant.floor.loadFailed")}
          </p>
        ) : tablesQuery.isPending ? (
          <p role="status" className="text-muted-foreground text-sm">
            {t("common.form.loading")}
          </p>
        ) : mesas.length === 0 ? (
          <div className="flex flex-col items-start gap-2">
            <p className="text-muted-foreground text-sm">{t("restaurant.floor.empty")}</p>
            {has("restaurant:manage") && (
              <Link
                to="/restaurant/setup"
                className="text-primary text-sm underline-offset-4 hover:underline"
              >
                {t("restaurant.floor.setupLink")}
              </Link>
            )}
          </div>
        ) : (
          <>
            <dl
              aria-label={t("restaurant.floor.summary")}
              className="flex flex-wrap gap-x-4 gap-y-1 text-sm"
            >
              {(["free", "occupied", "billing"] as const).map((state) => (
                <div key={state} className="flex items-baseline gap-1">
                  <dt className="text-muted-foreground">{t(`restaurant.floor.count.${state}`)}</dt>
                  <dd className="font-semibold tabular-nums">{cuantas(state)}</dd>
                </div>
              ))}
            </dl>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {mesas.map((mesa) => (
                <li key={mesa.id}>
                  <TableCard
                    table={mesa}
                    now={now}
                    canAttend={canAttend}
                    onOpen={() => setOpening(mesa)}
                  />
                </li>
              ))}
            </ul>
          </>
        ))}

      {opening && <OpenTableDialog table={opening} onClose={() => setOpening(null)} />}
    </div>
  );
}

const TARJETA =
  "flex h-full min-h-28 w-full flex-col gap-1 rounded-lg border border-l-4 bg-card p-3 text-left shadow-xs";
const TOCABLE =
  "transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

/**
 * La tarjeta de una mesa. Ocupada es un enlace a su cuenta; libre, un botón para
 * abrirla. Unida a la cuenta de otra mesa (F9-RESTO-36) dice «Unida a Mesa 2»
 * con el folio, y lleva a esa cuenta.
 */
function TableCard({
  table,
  now,
  canAttend,
  onOpen,
}: {
  table: RestaurantTable;
  now: number;
  canAttend: boolean;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const k = (sufijo: string, opciones?: Record<string, unknown>) =>
    t(`restaurant.floor.${sufijo}`, opciones);
  const contenido = (
    <>
      <span className="flex items-start justify-between gap-2">
        {/* F10-TIPS-REG S12 (Carlos, 2026-12-01): el nombre grande, para que el
            mesero identifique la mesa de un vistazo; un nombre largo se parte
            en dos renglones en vez de empujar el estado fuera de la tarjeta. */}
        <span className="min-w-0 break-words font-bold text-xl leading-tight">{table.name}</span>
        <Badge variant={BADGE_DEL_ESTADO[table.state]}>{k(`state.${table.state}`)}</Badge>
      </span>
      {table.joinedTo !== null ? (
        // F9-RESTO-36: el tiempo, las personas y el total son de la cuenta
        // principal; se leen en su mesa, para no contarlos dos veces.
        <>
          <span className="text-sm">{k("joinedTo", { name: table.joinedTo.tableName })}</span>
          <span className="text-muted-foreground text-xs">{table.joinedTo.folio}</span>
        </>
      ) : table.order === null ? (
        <span className="text-muted-foreground text-sm">{k("seats", { count: table.seats })}</span>
      ) : (
        <>
          <span className="text-muted-foreground text-xs">{table.order.folio}</span>
          <span className="text-sm">
            {k("guests", { count: table.order.guests })} ·{" "}
            <span data-testid={`restaurant-table-elapsed-${table.id}`}>
              {tiempo(minutosDesde(table.order.openedAt, now), k)}
            </span>
          </span>
          <span className="mt-auto font-semibold tabular-nums">
            <Money value={table.order.estimatedTotal} />
          </span>
          <span className="text-muted-foreground text-xs">{k("estimated")}</span>
        </>
      )}
    </>
  );
  const clases = cn(TARJETA, BORDE_DEL_ESTADO[table.state]);
  // Una mesa unida lleva a la cuenta principal, la de la mesa a la que se unió.
  const cuenta = table.joinedTo?.orderId ?? table.order?.id ?? null;

  if (cuenta !== null) {
    return (
      <Link
        to="/restaurant/orders/$orderId"
        params={{ orderId: cuenta }}
        data-testid={`restaurant-table-${table.id}`}
        className={cn(clases, TOCABLE)}
      >
        {contenido}
      </Link>
    );
  }
  if (canAttend) {
    return (
      <button
        type="button"
        data-testid={`restaurant-table-${table.id}`}
        className={cn(clases, TOCABLE)}
        onClick={onOpen}
      >
        {contenido}
      </button>
    );
  }
  return (
    <div data-testid={`restaurant-table-${table.id}`} className={clases}>
      {contenido}
    </div>
  );
}

/** Los minutos enteros desde `openedAt`. Nunca negativos: el reloj del aparato puede ir atrasado. */
function minutosDesde(openedAt: string, now: number): number {
  return Math.max(0, Math.floor((now - new Date(openedAt).getTime()) / 60_000));
}

/** «25 min», «1 h 05 min»: cuánto lleva la mesa ocupada. */
function tiempo(
  minutos: number,
  k: (sufijo: string, opciones?: Record<string, unknown>) => string,
) {
  if (minutos < 60) {
    return k("elapsedMinutes", { minutes: minutos });
  }
  return k("elapsedHours", {
    hours: Math.floor(minutos / 60),
    minutes: String(minutos % 60).padStart(2, "0"),
  });
}

/**
 * Abrir una mesa libre: cuántos son, con botones para los números de la mesa
 * (se toca con una mano) o tecleado, de 1 a 30 (`GuestsForm`). Si otro mesero
 * la abrió primero, se entra a la cuenta que ya existe.
 */
function OpenTableDialog({ table, onClose }: { table: RestaurantTable; onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const openOrder = useOpenRestaurantOrder();
  const [error, setError] = useState<string | null>(null);

  const entrar = (orderId: string) =>
    navigate({ to: "/restaurant/orders/$orderId", params: { orderId } });

  const abrir = (cuantos: number) => {
    setError(null);
    openOrder.mutate(
      { tableId: table.id, guests: cuantos },
      {
        onSuccess: (order) => void entrar(order.id),
        onError: (apiError: ApiError) => {
          // Otro mesero ganó la carrera: en vez de un error sin salida, se
          // entra a la cuenta que ya está abierta en esa mesa.
          if (apiError.code === "restaurant.table_busy" && apiError.orderId) {
            void entrar(apiError.orderId);
            return;
          }
          setError(apiErrorMessage(t, apiError, "common.errors.server"));
        },
      },
    );
  };

  const title = t("restaurant.floor.open.title", { name: table.name });
  return (
    <Dialog open onClose={onClose} title={title}>
      <GuestsForm
        label={title}
        quick={table.seats}
        submitLabel={t("restaurant.floor.open.submit")}
        pending={openOrder.isPending}
        error={error}
        onPick={abrir}
        onCancel={onClose}
      />
    </Dialog>
  );
}
