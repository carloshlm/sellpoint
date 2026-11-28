import { RESTAURANT_SEATS_MAX, type RestaurantTable } from "@sellpoint/shared";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Money } from "@/components/common/money";
import { NumberField } from "@/components/form/number-field";
import { WarehouseSelect } from "@/components/inventory/warehouse-select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import type { ApiError } from "@/lib/api";
import { apiErrorMessage } from "@/lib/api-error-message";
import { usePermissions } from "@/lib/auth/permissions";
import { usePlan } from "@/lib/billing/use-plan";
import { usePosWarehouses } from "@/lib/pos/hooks";
import { useOpenRestaurantOrder, useRestaurantTables } from "@/lib/restaurant/hooks";
import { cn } from "@/lib/utils";
import { useScopedWarehouses } from "@/lib/warehouses/hooks";

/** Cada cuánto se vuelve a pedir el salón: otro mesero pudo abrir o cerrar una mesa. */
export const FLOOR_REFRESH_MS = 10_000;

/** Cuántos botones de «cuántos son» se ofrecen antes de teclear el número. */
const QUICK_GUESTS_MAX = 8;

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
 * 10 s. Tocar una libre pregunta cuántos son y abre la cuenta; tocar una
 * ocupada entra a ella. Si otro mesero la abrió primero, el API responde 409
 * `restaurant.table_busy` con la cuenta que ya existe, y se entra a esa.
 *
 * La sucursal sale de la lista que el usuario puede leer: con
 * `warehouses:read`, la del inventario; el Cajero no lo tiene, y usa la de la
 * caja (`GET /pos/warehouses`), como «Abrir turno».
 */
export function TablesFloor() {
  const { t } = useTranslation();
  const { has } = usePermissions();
  const { canWrite } = usePlan();
  const canAttend = has("restaurant:attend") && canWrite;
  const leeSucursales = has("warehouses:read");
  const delInventario = useScopedWarehouses(leeSucursales);
  const deLaCaja = usePosWarehouses(!leeSucursales);
  const sucursales = leeSucursales ? delInventario : deLaCaja;

  const [warehouseId, setWarehouseId] = useState<string | null>(null);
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
          source={{ data: sucursales.data, isPending: sucursales.isPending }}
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

/** La tarjeta de una mesa. Ocupada es un enlace a su cuenta; libre, un botón para abrirla. */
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
        <span className="font-semibold">{table.name}</span>
        <Badge variant={BADGE_DEL_ESTADO[table.state]}>{k(`state.${table.state}`)}</Badge>
      </span>
      {table.order === null ? (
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

  if (table.order !== null) {
    return (
      <Link
        to="/restaurant/orders/$orderId"
        params={{ orderId: table.order.id }}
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
 * (se toca con una mano) o tecleado, de 1 a 30. Si otro mesero la abrió
 * primero, se entra a la cuenta que ya existe.
 */
function OpenTableDialog({ table, onClose }: { table: RestaurantTable; onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const openOrder = useOpenRestaurantOrder();
  const [guests, setGuests] = useState("");
  const [guestsError, setGuestsError] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const rapidos = Array.from({ length: Math.min(table.seats, QUICK_GUESTS_MAX) }, (_, i) => i + 1);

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

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cuantos = /^\d+$/.test(guests) ? Number(guests) : null;
    if (cuantos === null || cuantos < 1 || cuantos > RESTAURANT_SEATS_MAX) {
      setGuestsError(t("restaurant.floor.open.guestsInvalid", { max: RESTAURANT_SEATS_MAX }));
      return;
    }
    abrir(cuantos);
  };

  return (
    <Dialog open onClose={onClose} title={t("restaurant.floor.open.title", { name: table.name })}>
      <form
        onSubmit={submit}
        noValidate
        aria-label={t("restaurant.floor.open.title", { name: table.name })}
        className="flex flex-col gap-4"
      >
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-2 text-sm">{t("restaurant.floor.open.howMany")}</legend>
          <div className="flex flex-wrap gap-2">
            {rapidos.map((n) => (
              <Button
                key={n}
                type="button"
                variant="outline"
                className="h-11 min-w-11 text-base"
                disabled={openOrder.isPending}
                onClick={() => abrir(n)}
              >
                {n}
              </Button>
            ))}
          </div>
        </fieldset>
        <NumberField
          label={t("restaurant.floor.open.guests")}
          hint={t("restaurant.floor.open.guestsHint", { max: RESTAURANT_SEATS_MAX })}
          value={guests}
          error={guestsError}
          disabled={openOrder.isPending}
          onChange={(valor) => {
            setGuests(valor);
            setGuestsError(undefined);
          }}
        />
        {error && (
          <p
            role="alert"
            className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm"
          >
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="submit" disabled={openOrder.isPending}>
            {openOrder.isPending ? t("common.form.submitting") : t("restaurant.floor.open.submit")}
          </Button>
          <Button type="button" variant="outline" onClick={onClose} disabled={openOrder.isPending}>
            {t("common.form.cancel")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
