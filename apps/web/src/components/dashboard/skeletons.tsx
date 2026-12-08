import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Skeleton } from "@/components/ui/skeleton";
import { useAdminTenantScope } from "@/lib/admin/scope";
import { usePermissions } from "@/lib/auth/permissions";
import { cn } from "@/lib/utils";

/**
 * Las siluetas del panel mientras llegan sus datos (Carlos, 2026-12-08:
 * «cuando se entra en el panel tarda en cargar las graficas y cards, mientras
 * muestra la página en blanco»).
 *
 * Cada silueta copia el CONTENEDOR de su tarjeta —las mismas clases de la
 * rejilla y del recuadro— y la altura de cada renglón: así, cuando llega el
 * dato, la tarjeta ocupa el mismo lugar y nada brinca. Los renglones de texto
 * usan un recuadro un poco más bajo que su línea con margen vertical (por
 * ejemplo `my-0.5 h-4` para una línea `text-sm` de 20 px): miden lo mismo y
 * no se ven como un bloque macizo.
 *
 * Reglas que comparten todas (las vigilan `dashboard-skeletons.test.tsx` y
 * `dashboard-clinic-top.test.tsx`):
 * - La tarjeta decide si pinta su silueta: primero su guarda de permiso y de
 *   módulo; luego, si la consulta falló, nada; y solo si el dato no ha
 *   llegado, la silueta.
 * - El contenedor va con `aria-busy` y un «Cargando…» `sr-only`, uno por
 *   tarjeta. Sin `role="status"`: el lector anunciaría seis «Cargando…».
 * - Este archivo NO importa recharts: lo usan de respaldo los `Suspense` de las
 *   gráficas perezosas, y traerlo aquí rompería la carga perezosa.
 */

/** La piel de cada recuadro del panel: la misma `section` de las tarjetas. */
const TARJETA = "flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-4";

/** El contenedor de una silueta: ocupado para el lector, con su aviso escondido. */
function Cargando({
  testId,
  className,
  children,
}: {
  testId: string;
  className: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div data-testid={testId} aria-busy="true" className={className}>
      {/* `sr-only` es absoluto: no ocupa celda en la rejilla ni hueco en la columna. */}
      <span className="sr-only">{t("common.form.loading")}</span>
      {children}
    </div>
  );
}

/** El título de una tarjeta (`h2` en `text-sm`): una línea de 20 px. */
function Titulo({ className }: { className: string }) {
  return <Skeleton className={cn("my-0.5 h-4", className)} />;
}

/** `n` elementos con su llave estable. */
function veces(n: number): number[] {
  return Array.from({ length: n }, (_, i) => i);
}

/** Lo que lleva un mosaico de `KpiCard` además de su etiqueta y su número. */
interface FormaKpi {
  /** El nombre del mosaico en `KpiRow`, para la llave. */
  id: string;
  delta: boolean;
  /** Renglones de detalle: `KpiCard` pinta hasta dos. */
  renglones: 0 | 1 | 2;
  /** La barra de avance con su etiqueta: la meta o los gastos cubiertos. */
  barra: boolean;
}

/**
 * Cada mosaico de `KpiRow` con su forma: en el celular van en una columna y
 * cada uno mide lo suyo; en la rejilla, la fila se estira al más alto, el del
 * mes con su meta.
 */
const HOY: FormaKpi = { id: "today", delta: true, renglones: 0, barra: false };
const MES: FormaKpi = { id: "month", delta: true, renglones: 2, barra: true };
const UTILIDAD: FormaKpi = { id: "profit", delta: true, renglones: 1, barra: false };
const NETA: FormaKpi = { id: "net", delta: true, renglones: 1, barra: true };
const TICKETS: FormaKpi = { id: "tickets", delta: false, renglones: 1, barra: false };

/** Un mosaico de `KpiCard`: la etiqueta, el número y lo que su forma lleve. */
function MosaicoKpi({ forma }: { forma: FormaKpi }) {
  return (
    <div
      data-slot="kpi-skeleton-tile"
      className="flex flex-col gap-2 rounded-lg border bg-card p-4"
    >
      <Skeleton className="my-0.5 h-4 w-28" />
      <Skeleton className="my-1 h-6 w-36" />
      {forma.delta && <Skeleton className="my-0.5 h-4 w-16" />}
      {veces(forma.renglones).map((renglon) => (
        <Skeleton key={renglon} className={cn("my-0.5 h-3", renglon === 0 ? "w-32" : "w-24")} />
      ))}
      {forma.barra && (
        <div className="flex flex-col gap-1">
          <Skeleton className="h-1.5 w-full rounded-full" />
          <Skeleton className="my-0.5 h-3 w-20" />
        </div>
      )}
    </div>
  );
}

/**
 * Los mosaicos de `KpiRow`, en su misma rejilla: cuatro, o cinco con el
 * módulo de Gastos (la utilidad neta), en el mismo orden.
 */
function KpiRowSkeleton({ withNetProfit }: { withNetProfit: boolean }) {
  const formas = withNetProfit
    ? [HOY, MES, UTILIDAD, NETA, TICKETS]
    : [HOY, MES, UTILIDAD, TICKETS];
  return (
    <Cargando
      testId="kpi-row-skeleton"
      className={`grid gap-3 sm:grid-cols-2 ${withNetProfit ? "xl:grid-cols-5" : "xl:grid-cols-4"}`}
    >
      {formas.map((forma) => (
        <MosaicoKpi key={forma.id} forma={forma} />
      ))}
    </Cargando>
  );
}

/** Las dos gráficas de `SalesCharts`, con la altura de su dibujo (260 px). */
function SalesChartsSkeleton() {
  return (
    <Cargando testId="sales-charts-skeleton" className="grid gap-3 lg:grid-cols-2">
      {veces(2).map((i) => (
        <div key={i} className={TARJETA}>
          <Titulo className="w-48" />
          <Skeleton className="h-[260px] w-full" />
        </div>
      ))}
    </Cargando>
  );
}

/**
 * El donut de `PaymentDonut`: un anillo en su caja de 200 px (el de recharts
 * va del 60 % al 85 % del radio) y el renglón de porcentajes debajo.
 */
function PaymentDonutSkeleton() {
  return (
    <Cargando testId="payment-donut-skeleton" className={TARJETA}>
      <Titulo className="w-32" />
      <div className="flex h-[200px] items-center justify-center">
        <div className="relative size-[170px]">
          <Skeleton className="size-full rounded-full" />
          {/* El hueco del anillo: el fondo de la tarjeta, sin latir. */}
          <div className="absolute inset-[15%] rounded-full bg-card" />
        </div>
      </div>
      <div className="flex flex-wrap gap-3">
        <Skeleton className="my-0.5 h-4 w-24" />
        <Skeleton className="my-0.5 h-4 w-24" />
      </div>
    </Cargando>
  );
}

/**
 * Los renglones menores de cada contador de «Control»: los faltantes llevan
 * dos (los turnos y los sobrantes); los descuentos y las cancelaciones, uno.
 */
const RENGLONES_CONTROL = [
  { id: "shortage", renglones: 2 },
  { id: "discounts", renglones: 1 },
  { id: "cancellations", renglones: 1 },
] as const;

/**
 * «Control»: su título y los tres contadores en la rejilla de `ControlCard`,
 * cada uno con su etiqueta, el importe y sus renglones.
 */
function ControlCardSkeleton() {
  return (
    <Cargando
      testId="control-card-skeleton"
      className="flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4"
    >
      <Titulo className="w-20" />
      <div className="grid gap-2 sm:grid-cols-3">
        {RENGLONES_CONTROL.map(({ id, renglones }) => (
          <div key={id} className="flex min-w-0 flex-col rounded-md border p-3">
            <Skeleton className="my-0.5 h-3 w-24" />
            <Skeleton className="my-1 h-6 w-28" />
            {veces(renglones).map((renglon) => (
              <Skeleton
                key={renglon}
                className={cn("my-0.5 h-3", renglon === 0 ? "w-32" : "w-24")}
              />
            ))}
          </div>
        ))}
      </div>
    </Cargando>
  );
}

/** Un renglón de lista en `text-sm`: el número, el nombre y el importe. */
function RenglonDeLista() {
  return (
    <div className="flex items-center gap-2">
      <Skeleton className="my-0.5 h-4 w-5" />
      <Skeleton className="my-0.5 h-4 min-w-0 flex-1" />
      <Skeleton className="my-0.5 h-4 w-20" />
    </div>
  );
}

/**
 * «Más vendidos» y «Mayor utilidad», lado a lado como en `TopProducts`, con
 * los diez renglones que manda el API a un negocio que ya vende.
 */
function TopProductsSkeleton() {
  return (
    <Cargando testId="top-products-skeleton" className="grid gap-3 lg:grid-cols-2">
      {veces(2).map((i) => (
        <div key={i} className={TARJETA}>
          <Titulo className="w-28" />
          <div className="flex flex-col gap-1">
            {veces(10).map((renglon) => (
              <RenglonDeLista key={renglon} />
            ))}
          </div>
        </div>
      ))}
    </Cargando>
  );
}

/**
 * «Inventario»: los contadores en la rejilla de `InventoryWidgets` (con el del
 * valor solo si el API lo va a mandar, es decir, con `reports:read`), el
 * subtítulo de «Requieren atención» y unos renglones de la lista.
 */
function InventoryWidgetsSkeleton({ withValue }: { withValue: boolean }) {
  const contadores = withValue ? 3 : 2;
  return (
    <Cargando
      testId="inventory-widgets-skeleton"
      className="@container flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4"
    >
      <Titulo className="w-24" />
      <div className="grid grid-cols-2 gap-2 @lg:grid-cols-3">
        {veces(contadores).map((i) => (
          <div
            key={i}
            className={cn(
              "flex min-w-0 flex-col rounded-md border p-3",
              // El del valor ocupa su renglón hasta que caben tres, como el real.
              i === 2 && "col-span-2 @lg:col-span-1",
            )}
          >
            <Skeleton className="my-1 h-6 w-14" />
            <Skeleton className="my-0.5 h-3 w-24" />
          </div>
        ))}
      </div>
      <Skeleton className="my-0.5 h-3 w-36" />
      <div className="flex flex-col gap-1">
        {veces(2).map((renglon) => (
          <Skeleton key={renglon} className="my-0.5 h-4 w-full" />
        ))}
      </div>
    </Cargando>
  );
}

/**
 * Las tres listas del consultorio, en la rejilla de `ClinicTop`: cada renglón
 * es de dos líneas, el nombre y debajo las unidades con el importe.
 */
function ClinicTopSkeleton() {
  return (
    <Cargando testId="clinic-top-skeleton" className="grid gap-3 lg:grid-cols-3">
      {veces(3).map((i) => (
        <div key={i} className={TARJETA}>
          <Titulo className="w-28" />
          <div className="flex flex-col gap-2">
            {veces(3).map((renglon) => (
              <div key={renglon} className="flex flex-col">
                <Skeleton className="my-0.5 h-4 w-full" />
                <Skeleton className="my-0.5 h-3 w-1/2" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </Cargando>
  );
}

/**
 * La guarda de las tarjetas de dinero: `reports:read`, o el expediente del
 * backoffice, que ya pasó la suya. Es la MISMA de `SalesCharts` y de
 * `PaymentDonut`.
 */
function useSeesReports(): boolean {
  const { has } = usePermissions();
  const { forcePermission } = useAdminTenantScope();
  return forcePermission || has("reports:read");
}

/**
 * El respaldo del `Suspense` de las gráficas perezosas. Se pinta mientras
 * baja el código de recharts, ANTES de que la tarjeta revise su permiso: por
 * eso repite su guarda. Sin `reports:read`, nada, como la tarjeta.
 */
function SalesChartsFallback() {
  return useSeesReports() ? <SalesChartsSkeleton /> : null;
}

/** El respaldo del `Suspense` del donut de pagos, con la misma guarda. */
function PaymentDonutFallback() {
  return useSeesReports() ? <PaymentDonutSkeleton /> : null;
}

export {
  ClinicTopSkeleton,
  ControlCardSkeleton,
  InventoryWidgetsSkeleton,
  KpiRowSkeleton,
  PaymentDonutFallback,
  PaymentDonutSkeleton,
  SalesChartsFallback,
  SalesChartsSkeleton,
  TopProductsSkeleton,
};
