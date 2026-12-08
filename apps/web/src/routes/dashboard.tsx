import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { AlertsBlock } from "@/components/dashboard/alerts-block";
import { ControlCard } from "@/components/dashboard/control-card";
import { InventoryWidgets } from "@/components/dashboard/inventory-widgets";
import { KpiRow } from "@/components/dashboard/kpi-row";
import { PeriodFilter } from "@/components/dashboard/period-filter";
import { SellerPanel } from "@/components/dashboard/seller-panel";
import { PaymentDonutFallback, SalesChartsFallback } from "@/components/dashboard/skeletons";
import { TopProducts } from "@/components/dashboard/top-products";
import { ClinicTop } from "@/components/medical-clinic/clinic-top";
import type { DashboardPeriod } from "@/lib/dashboard/api";

/**
 * Las DOS piezas que importan recharts entran PEREZOSAS: la librería pesa, y
 * cargarla ansiosa metería sus cientos de módulos en la cadena de imports del
 * routeTree — cada pantalla (y cada test de rutas) la pagaría sin usarla.
 * Con lazy, solo el dashboard la trae, y después del primer pintado. Mientras
 * baja, el `Suspense` pinta su silueta (que no importa recharts y repite la
 * guarda de permiso de la tarjeta).
 */
const SalesCharts = lazy(() =>
  import("@/components/dashboard/sales-charts").then((m) => ({ default: m.SalesCharts })),
);
const PaymentDonut = lazy(() =>
  import("@/components/dashboard/payment-donut").then((m) => ({ default: m.PaymentDonut })),
);

import { ExpiringCard } from "@/components/inventory/expiring-card";
import { AppLayout } from "@/components/layout/app-layout";
import { usePermissions } from "@/lib/auth/permissions";
import { usePlan } from "@/lib/billing/use-plan";
import { useAuthStore } from "@/stores/auth.store";

export const Route = createFileRoute("/dashboard")({
  component: DashboardPage,
});

/** Ruta protegida + shell autenticado (F1-WEB-AUTH-09). */
function DashboardPage() {
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <DashboardContent />
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}

function DashboardContent() {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const { has } = usePermissions();
  const { hasModule } = usePlan();
  // El período del filtro global: gobierna tops y métodos de pago. Estado de
  // pantalla, no de URL — es una lente de lectura, no una navegación.
  const [period, setPeriod] = useState<DashboardPeriod>("month");
  // Y se pinta SOLO si gobierna algo (Carlos, 2026-09-12): a un vendedor sin
  // `reports:read` le salían las cuatro pestañas sobre una pantalla vacía —
  // un control que no controla nada es peor que ninguno.
  const gobiernaAlgo =
    has("reports:read") || (hasModule("medical_clinic") && has("medical_clinic:read"));

  return (
    <div className="flex flex-col gap-3">
      <h1 className="text-2xl font-semibold" data-testid="dashboard-title">
        {t("common.dashboard.title")}
      </h1>
      {user && (
        <p className="text-muted-foreground">
          {t("common.dashboard.welcome", { name: user.firstName })}
        </p>
      )}
      <SellerPanel />
      <KpiRow />
      <AlertsBlock />
      <Suspense fallback={<SalesChartsFallback />}>
        <SalesCharts />
      </Suspense>
      {gobiernaAlgo && <PeriodFilter value={period} onChange={setPeriod} />}
      <ControlCard period={period} />
      <TopProducts period={period} />
      <ClinicTop period={period} />
      <div className="grid gap-3 lg:grid-cols-2">
        <InventoryWidgets />
        <Suspense fallback={<PaymentDonutFallback />}>
          <PaymentDonut period={period} />
        </Suspense>
      </div>
      <ExpiringCard />
    </div>
  );
}
