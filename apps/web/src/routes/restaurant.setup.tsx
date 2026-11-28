import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { AppLayout } from "@/components/layout/app-layout";
import { RestaurantGate } from "@/components/restaurant/restaurant-gate";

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
              <SetupContent />
            </PermissionGate>
          </RestaurantGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}

function SetupContent() {
  const { t } = useTranslation();
  return <h1 className="font-semibold text-xl">{t("restaurant.setup.title")}</h1>;
}
