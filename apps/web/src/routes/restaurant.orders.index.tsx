import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { AppLayout } from "@/components/layout/app-layout";
import { RestaurantGate } from "@/components/restaurant/restaurant-gate";

export const Route = createFileRoute("/restaurant/orders/")({
  component: RestaurantOrdersPage,
});

/** F9-RESTO-19 — «Cuentas»: el historial de cuentas (lo llena F9-RESTO-28). */
function RestaurantOrdersPage() {
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <RestaurantGate>
            <PermissionGate need="restaurant:read">
              <OrdersContent />
            </PermissionGate>
          </RestaurantGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}

function OrdersContent() {
  const { t } = useTranslation();
  return <h1 className="font-semibold text-xl">{t("restaurant.orders.title")}</h1>;
}
