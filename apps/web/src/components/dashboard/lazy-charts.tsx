import { CatchBoundary, lazyRouteComponent } from "@tanstack/react-router";
import { type ComponentType, Suspense } from "react";
import { PaymentDonutFallback, SalesChartsFallback } from "@/components/dashboard/skeletons";
import type { DashboardPeriod } from "@/lib/dashboard/api";
import { reportError } from "@/lib/sentry";

/**
 * Las DOS piezas que importan recharts entran PEREZOSAS: la librería pesa, y
 * cargarla ansiosa metería sus cientos de módulos en la cadena de imports del
 * routeTree — cada pantalla (y cada test de rutas) la pagaría sin usarla. Con
 * esto solo el Panel la trae, y después del primer pintado. Mientras baja, el
 * `Suspense` pinta su silueta (que no importa recharts y repite la guarda de
 * permiso de la tarjeta).
 *
 * F10-SCREENERR — `lazyRouteComponent` y no el `lazy` de React: cada
 * actualización cambia el nombre de los archivos, y una pestaña abierta desde
 * antes pide los que ya no existen. El del enrutador recarga la página UNA vez
 * por archivo perdido, igual que las pantallas; el de React solo truena, y
 * tumbaba todo el Panel con su menú (cliente, 2026-12-25).
 *
 * Si aun recargada no llega, o si la gráfica truena al dibujarse, falta solo
 * ella: es el mismo silencio de cuando falla su consulta. La falla se manda al
 * registro, porque en pantalla no se nota.
 */
export function lazyChart<TProps extends object>(
  load: () => Promise<Record<string, ComponentType<TProps>>>,
  exportName: string,
  Fallback: ComponentType,
) {
  const Chart = lazyRouteComponent(load, exportName) as ComponentType<TProps>;

  return function LazyChart(props: TProps) {
    return (
      <CatchBoundary
        getResetKey={() => exportName}
        errorComponent={MissingChart}
        onCatch={reportError}
      >
        <Suspense fallback={<Fallback />}>
          <Chart {...props} />
        </Suspense>
      </CatchBoundary>
    );
  };
}

function MissingChart() {
  return null;
}

export const SalesCharts = lazyChart<object>(
  () => import("@/components/dashboard/sales-charts"),
  "SalesCharts",
  SalesChartsFallback,
);

export const PaymentDonut = lazyChart<{ period: DashboardPeriod }>(
  () => import("@/components/dashboard/payment-donut"),
  "PaymentDonut",
  PaymentDonutFallback,
);
