import type * as React from "react";
import { useTranslation } from "react-i18next";
import { usePlan } from "@/lib/billing/use-plan";
import { useAuthStore } from "@/stores/auth.store";

/**
 * F9-RESTO-19 — la puerta de las pantallas del restaurante.
 *
 * Incluido en el plan no es encendido (invariante 10): sin el módulo, o con
 * «Usar mesas y cuentas» apagado en Mi perfil, el menú no muestra el grupo y
 * la URL tampoco abre. Como todo gate de la casa, NO redirige: dice qué pasó.
 *
 * Va POR FUERA de `PermissionGate` y de la pantalla: sin el módulo el API
 * responde 402 a todo, y un 402 abre la vitrina de planes. Con la puerta
 * cerrada, la pantalla ni se monta y no pide nada.
 */
export function RestaurantGate({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation();
  const { hasModule } = usePlan();
  const enabled = useAuthStore((state) => state.user?.tenant?.usesRestaurant ?? false);

  if (!hasModule("restaurant") || !enabled) {
    return (
      <div
        role="status"
        data-testid="restaurant-gate"
        className="flex flex-col items-center justify-center gap-2 rounded-lg border border-border bg-card p-8 text-center"
      >
        <p className="font-semibold text-lg">{t("restaurant.gate.title")}</p>
        <p className="text-muted-foreground text-sm">
          {hasModule("restaurant") ? t("restaurant.gate.off") : t("restaurant.gate.notIncluded")}
        </p>
      </div>
    );
  }

  return <>{children}</>;
}
