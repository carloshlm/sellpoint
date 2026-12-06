import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { AppLayout } from "@/components/layout/app-layout";
import { ProductModelForm } from "@/components/product-models/product-model-form";
import { VariantsGate } from "@/components/product-models/variants-gate";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

/**
 * F10-VARIANT-09 — `/catalog/product-models/new`: «Agregar modelo».
 *
 * Pantalla completa y no una tarjeta dentro del listado: con dos ejes y la
 * vista previa de hasta 200 variantes, el formulario necesita la página
 * entera, su URL propia y el botón ATRÁS del navegador.
 *
 * `VariantsGate` va POR FUERA del permiso: sin el módulo (o con el
 * interruptor apagado) la pantalla ni se monta, y nada pide al API un 402.
 */
export const Route = createFileRoute("/catalog/product-models/new")({
  component: NewProductModelPage,
});

function NewProductModelPage() {
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <VariantsGate>
            <PermissionGate need="products:manage">
              <NewProductModelContent />
            </PermissionGate>
          </VariantsGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}

function NewProductModelContent() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1>{t("products.models.form.title")}</h1>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ProductModelForm
          onDone={(model) =>
            navigate({ to: "/catalog/product-models/$modelId", params: { modelId: model.id } })
          }
          onCancel={() => navigate({ to: "/catalog/products" })}
        />
      </CardContent>
    </Card>
  );
}
