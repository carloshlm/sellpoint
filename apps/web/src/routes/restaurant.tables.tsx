import { createFileRoute } from "@tanstack/react-router";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { AppLayout } from "@/components/layout/app-layout";
import { RestaurantGate } from "@/components/restaurant/restaurant-gate";
import { TablesFloor } from "@/components/restaurant/tables-floor";

export const Route = createFileRoute("/restaurant/tables")({
  component: RestaurantTablesPage,
});

/** F9-RESTO-19 — «Mesas»: el salón. Lo ve quien atiende o consulta (`restaurant:read`). */
function RestaurantTablesPage() {
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <RestaurantGate>
            <PermissionGate need="restaurant:read">
              <TablesFloor />
            </PermissionGate>
          </RestaurantGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}
