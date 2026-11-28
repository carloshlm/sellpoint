import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { AppLayout } from "@/components/layout/app-layout";
import { RestaurantGate } from "@/components/restaurant/restaurant-gate";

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
              <TablesContent />
            </PermissionGate>
          </RestaurantGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}

function TablesContent() {
  const { t } = useTranslation();
  return <h1 className="font-semibold text-xl">{t("restaurant.floor.title")}</h1>;
}
