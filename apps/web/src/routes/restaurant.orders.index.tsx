import { createFileRoute } from "@tanstack/react-router";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { AppLayout } from "@/components/layout/app-layout";
import { OrdersList } from "@/components/restaurant/orders-list";
import { RestaurantGate } from "@/components/restaurant/restaurant-gate";

export const Route = createFileRoute("/restaurant/orders/")({
  component: RestaurantOrdersPage,
});

/** F9-RESTO-19/28 — «Cuentas»: el historial de las cuentas de las mesas. */
function RestaurantOrdersPage() {
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <RestaurantGate>
            <PermissionGate need="restaurant:read">
              <OrdersList />
            </PermissionGate>
          </RestaurantGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}
