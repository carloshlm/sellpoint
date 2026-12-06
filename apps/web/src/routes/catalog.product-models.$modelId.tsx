import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { WarehouseSelect } from "@/components/inventory/warehouse-select";
import { AppLayout } from "@/components/layout/app-layout";
import { ModelPricesForm } from "@/components/product-models/model-prices-form";
import { ModelStockTable } from "@/components/product-models/model-stock-table";
import { ModelValuesEditor } from "@/components/product-models/model-values-editor";
import { VariantsGate } from "@/components/product-models/variants-gate";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { apiErrorMessage } from "@/lib/api-error-message";
import { usePermissions } from "@/lib/auth/permissions";
import { usePlan } from "@/lib/billing/use-plan";
import { useProductModel, useProductModelStock } from "@/lib/product-models/hooks";

/**
 * F10-VARIANT-10 — `/catalog/product-models/$modelId`: la ficha del modelo.
 *
 * Tres tarjetas, en el orden en que una tienda de ropa las usa:
 * 1. la EXISTENCIA como tabla de sus ejes (talla por color), por sucursal o
 *    sumando las del alcance, con cada celda enlazada a su variante;
 * 2. los VALORES de cada eje: agregar una talla o quitar un color;
 * 3. el PRECIO Y COSTO EN BLOQUE, para todas o para las elegidas.
 *
 * Las dos últimas son de quien administra productos (`products:manage`);
 * quien solo lee ve la existencia y los valores. Cada variante sigue siendo
 * un producto completo: su ficha, su kardex y su código de barras viven en
 * Productos.
 */
export const Route = createFileRoute("/catalog/product-models/$modelId")({
  component: ProductModelPage,
});

function ProductModelPage() {
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <VariantsGate>
            <PermissionGate need="products:read">
              <ProductModelContent />
            </PermissionGate>
          </VariantsGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}

function ProductModelContent() {
  const { t } = useTranslation();
  const { modelId } = Route.useParams();
  const navigate = useNavigate();
  const { has } = usePermissions();
  const { canWrite } = usePlan();
  const canManage = has("products:manage") && canWrite;
  const [warehouseId, setWarehouseId] = useState<string | null>(null);
  const { data: model, isPending, error } = useProductModel(modelId);
  const stock = useProductModelStock(modelId, warehouseId);

  if (isPending) {
    return <p role="status">{t("common.form.loading")}</p>;
  }
  if (!model) {
    return (
      <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm">
        {apiErrorMessage(t, error, "common.errors.server")}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-semibold text-2xl">{model.name}</h1>
          <p className="text-muted-foreground text-sm">
            {t("products.models.detail.code", { code: model.code })}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" asChild>
            <Link to="/catalog/products" search={{ model: model.id }}>
              {t("products.models.detail.viewVariants")}
            </Link>
          </Button>
          <Button variant="outline" onClick={() => navigate({ to: "/catalog/products" })}>
            {t("products.models.detail.back")}
          </Button>
        </div>
      </header>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{t("products.models.stock.title")}</h2>
          </CardTitle>
          <CardDescription>{t("products.models.stock.hint")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {/* Sin `warehouses:read` no hay lista que ofrecer: la tabla suma las
              sucursales de su alcance, que es lo que el API hace sin filtro. */}
          {has("warehouses:read") && (
            <div className="flex max-w-xs flex-col gap-2">
              <Label htmlFor="model-stock-warehouse">{t("inventory.warehouse.label")}</Label>
              <WarehouseSelect
                id="model-stock-warehouse"
                scoped
                allowAll
                value={warehouseId}
                onChange={(id) => setWarehouseId(id === "" ? null : id)}
              />
            </div>
          )}
          {stock.data ? (
            <ModelStockTable stock={stock.data} />
          ) : stock.isPending ? (
            <p role="status">{t("common.form.loading")}</p>
          ) : (
            <p role="alert" className="text-destructive text-sm">
              {apiErrorMessage(t, stock.error, "common.errors.server")}
            </p>
          )}
        </CardContent>
      </Card>

      <ModelValuesEditor model={model} canManage={canManage} />
      {canManage && <ModelPricesForm key={model.id} model={model} />}
    </div>
  );
}
