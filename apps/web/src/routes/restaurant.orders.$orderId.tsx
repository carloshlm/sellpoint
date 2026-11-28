import { createFileRoute, Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { AppLayout } from "@/components/layout/app-layout";
import { RestaurantGate } from "@/components/restaurant/restaurant-gate";

export const Route = createFileRoute("/restaurant/orders/$orderId")({
  component: RestaurantOrderPage,
});

/**
 * F9-RESTO-19 — la cuenta de una mesa. El salón entra aquí al abrir una mesa
 * o al tocar una ocupada; ver y pedir lo llena F9-RESTO-23.
 */
function RestaurantOrderPage() {
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <RestaurantGate>
            <PermissionGate need="restaurant:read">
              <OrderContent />
            </PermissionGate>
          </RestaurantGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}

function OrderContent() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-4">
      <h1 className="font-semibold text-xl">{t("restaurant.order.title")}</h1>
      <Link
        to="/restaurant/tables"
        className="text-primary text-sm underline-offset-4 hover:underline"
      >
        {t("restaurant.order.back")}
      </Link>
    </div>
  );
}
