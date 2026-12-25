import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { AppLayout } from "@/components/layout/app-layout";
import { CustomerForm } from "@/components/reception/customer-form";
import { ReceptionItemGate } from "@/components/reception/reception-item-gate";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useOpenScreen } from "@/lib/nav/open-screen";
import type { Customer } from "@/lib/reception/api";
import { customerSearchKey } from "@/lib/reception/search-key";
import { useReceptionEntity } from "@/lib/reception/settings";

export const Route = createFileRoute("/reception/customers/new")({
  component: NewCustomerPage,
});

/**
 * F9-RECEP-12 — alta de cliente en pantalla completa; Guardar vuelve al listado.
 * En tarjeta, como el formulario de Servicios (Carlos, 2026-09-02): el fondo
 * gris es del listado, capturar datos se hace sobre blanco.
 */
function NewCustomerPage() {
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <PermissionGate need="reception:manage">
            <ReceptionItemGate item="customers">
              <NewCustomerContent />
            </ReceptionItemGate>
          </PermissionGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}

function NewCustomerContent() {
  const { t } = useTranslation();
  const entidad = useReceptionEntity();
  const navigate = useNavigate();
  useOpenScreen({ name: t("reception.form.createTitle", entidad.vars) });
  // Guardar vuelve al listado filtrado por el cliente guardado; Cancelar, al
  // listado tal cual (Carlos, 2026-09-08).
  const volver = (customer?: Customer) =>
    navigate({
      to: "/reception/customers",
      search: customer ? { q: customerSearchKey(customer) } : {},
    });
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1>{t("reception.form.createTitle", entidad.vars)}</h1>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <CustomerForm onDone={volver} onCancel={() => volver()} />
      </CardContent>
    </Card>
  );
}
