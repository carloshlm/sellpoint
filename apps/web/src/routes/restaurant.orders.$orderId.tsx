import { createFileRoute } from "@tanstack/react-router";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { AppLayout } from "@/components/layout/app-layout";
import { OrderScreen } from "@/components/restaurant/order-screen";
import { RestaurantGate } from "@/components/restaurant/restaurant-gate";

export const Route = createFileRoute("/restaurant/orders/$orderId")({
  component: RestaurantOrderPage,
});

/**
 * F9-RESTO-19 — la cuenta de una mesa. El salón entra aquí al abrir una mesa
 * o al tocar una ocupada. Verla es `restaurant:read`; lo que la cambia,
 * `restaurant:attend` (`OrderScreen`, F9-RESTO-23 a 25).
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
  const { orderId } = Route.useParams();
  // `key`: entrar a otra cuenta (el 409 de una mesa ocupada) monta una
  // pantalla nueva, sin arrastrar la ronda a medias de la anterior.
  return <OrderScreen key={orderId} orderId={orderId} />;
}
