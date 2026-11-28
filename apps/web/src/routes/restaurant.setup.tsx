import { createFileRoute } from "@tanstack/react-router";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { AppLayout } from "@/components/layout/app-layout";
import { RestaurantGate } from "@/components/restaurant/restaurant-gate";
import { TablesSetupScreen } from "@/components/restaurant/tables-setup-screen";

export const Route = createFileRoute("/restaurant/setup")({
  component: RestaurantSetupPage,
});

/**
 * F9-RESTO-19 — «Configurar mesas»: dar de alta, acomodar y desactivar las
 * mesas de cada sucursal. Es `restaurant:manage`, que el Cajero no tiene.
 */
function RestaurantSetupPage() {
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <RestaurantGate>
            <PermissionGate need="restaurant:manage">
              <TablesSetupScreen />
            </PermissionGate>
          </RestaurantGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}
