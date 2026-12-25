import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { DateField } from "@/components/form/date-field";
import { WarehouseSelect } from "@/components/inventory/warehouse-select";
import { AppLayout } from "@/components/layout/app-layout";
import { SupplierPicker } from "@/components/suppliers/supplier-picker";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Label } from "@/components/ui/label";
import { businessToday } from "@/lib/inventory/format-date";
import { useCreatePurchase } from "@/lib/purchases/hooks";
import { useAuthStore } from "@/stores/auth.store";

export const Route = createFileRoute("/purchases/new")({
  component: NewPurchasePage,
});

/**
 * F9-PURCH-10 — la compra nace con lo MÍNIMO: proveedor y la fecha del papel.
 * Las líneas se capturan en el detalle, que es donde vive el autoguardado.
 */
function NewPurchasePage() {
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <PermissionGate need="purchases:manage">
            <NewPurchaseContent />
          </PermissionGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}

function NewPurchaseContent() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const hoy = businessToday(useAuthStore((s) => s.user?.tenant.timezone));
  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [purchaseDate, setPurchaseDate] = useState(hoy);
  const [warehouseId, setWarehouseId] = useState<string | null>(null);
  const [warehouseError, setWarehouseError] = useState<string | null>(null);
  const almacenId = useId();
  const [error, setError] = useState<string | null>(null);
  const crear = useCreatePurchase();

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1>{t("purchases.new.title")}</h1>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            setError(null);
            if (supplierId === null) {
              setError(t("purchases.new.supplierRequired"));
              return;
            }
            if (warehouseId === null) {
              setWarehouseError(t("purchases.new.warehouseRequired"));
              return;
            }
            crear.mutate(
              { supplierId, warehouseId, purchaseDate },
              {
                onSuccess: (compra) =>
                  navigate({ to: "/purchases/$purchaseId", params: { purchaseId: compra.id } }),
                onError: (apiError) => setError(apiError.message),
              },
            );
          }}
        >
          {error !== null && <ErrorNotice>{error}</ErrorNotice>}
          <p className="text-muted-foreground text-sm">{t("purchases.new.intro")}</p>
          <div className="grid gap-4 sm:grid-cols-2">
            {/* Una factura es de ALGUIEN: se cambia, no se quita
                (Carlos, 2026-09-13). */}
            <SupplierPicker
              value={supplierId}
              clearable={false}
              onChange={(s) => setSupplierId(s?.id ?? null)}
              label={t("purchases.new.supplier")}
            />
            {/*
              El almacén ASIGNADO viene puesto; sin asignado, se elige
              (Carlos, 2026-09-13). Antes no había campo y el API respondía
              «elige en cuál se recibirá» a una pantalla sin nada que elegir:
              quien no tenía almacén asignado no podía crear nada. Solo los del
              ALCANCE del usuario — lo que el API aceptará.
            */}
            <div className="flex flex-col gap-2">
              <Label htmlFor={almacenId}>{t("purchases.new.warehouse")}</Label>
              <WarehouseSelect
                id={almacenId}
                scoped
                highlighted
                value={warehouseId}
                emptyMessage={t("purchases.new.warehouseEmpty")}
                onChange={(id) => {
                  setWarehouseId(id);
                  setWarehouseError(null);
                }}
              />
              {warehouseError !== null ? (
                <p role="alert" className="text-destructive text-xs">
                  {warehouseError}
                </p>
              ) : (
                <p className="text-muted-foreground text-xs">{t("purchases.new.warehouseHint")}</p>
              )}
            </div>
            <DateField
              label={t("purchases.new.date")}
              max={hoy}
              value={purchaseDate}
              onChange={(event) => setPurchaseDate(event.target.value)}
              required
            />
          </div>
          <div className="flex gap-2">
            <Button type="submit" disabled={crear.isPending}>
              {crear.isPending ? t("common.form.submitting") : t("purchases.new.create")}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => navigate({ to: "/purchases" })}
              disabled={crear.isPending}
            >
              {t("common.form.cancel")}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
