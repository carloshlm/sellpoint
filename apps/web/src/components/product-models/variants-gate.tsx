import type * as React from "react";
import { useTranslation } from "react-i18next";
import { usePlan } from "@/lib/billing/use-plan";
import { useVariantsEnabled } from "@/lib/product-models/hooks";

/**
 * F10-VARIANT-09 — la puerta de las pantallas de los modelos (el alta y la
 * ficha), con el molde de las mesas (`RestaurantGate`).
 *
 * Incluido en el plan no es encendido: sin el módulo `variants`, o con «Usar
 * modelos con tallas y colores» apagado en Mi perfil, la URL no abre. No
 * redirige: dice qué pasó y dónde se enciende.
 *
 * Va POR FUERA de `PermissionGate` y de la pantalla: sin el módulo el API
 * responde 402 a todo, y un 402 abre la vitrina de planes. Con la puerta
 * cerrada, la pantalla ni se monta y no pide nada.
 */
export function VariantsGate({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation();
  const { hasModule } = usePlan();
  const enabled = useVariantsEnabled();

  if (!enabled) {
    return (
      <div
        role="status"
        data-testid="variants-gate"
        className="flex flex-col items-center justify-center gap-2 rounded-lg border border-border bg-card p-8 text-center"
      >
        <p className="font-semibold text-lg">{t("products.models.gate.title")}</p>
        <p className="text-muted-foreground text-sm">
          {hasModule("variants")
            ? t("products.models.gate.off")
            : t("products.models.gate.notIncluded")}
        </p>
      </div>
    );
  }

  return <>{children}</>;
}
