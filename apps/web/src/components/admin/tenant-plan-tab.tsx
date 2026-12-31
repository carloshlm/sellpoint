import {
  MODULE_KEYS,
  type ModuleKey,
  PLAN_CODES,
  type PlanCode,
  planIncludesModule,
} from "@sellpoint/shared";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { RestaurantSwitch } from "@/components/admin/restaurant-switch";
import { VariantsSwitch } from "@/components/admin/variants-switch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SuccessNotice } from "@/components/ui/success-notice";
import type { TenantOverview } from "@/lib/admin/api";
import { useDisableModule, useEnableModule, useUpdateCustomPrice } from "@/lib/admin/hooks";
import { useAdminTenantScope } from "@/lib/admin/scope";
import type { ApiError } from "@/lib/api";
import { MODULE_NAV } from "@/lib/modules/nav";

/**
 * F9-ADMIN-09 — el plan y los módulos avanzados del negocio.
 *
 * Activar un módulo vuelve al negocio Premium con precio pactado (lo hace el
 * server vía `changePlan`); desactivar el último NO degrada el plan, y el
 * copy lo dice. Sin suscripción no hay nada que activar: primero un plan o
 * un pago (no se inventa la fila desde acá).
 */
/** Un importe con hasta 2 decimales, como lo acepta el API (`money` del DTO). */
const IMPORTE = /^\d+(\.\d{1,2})?$/;

export function TenantPlanTab({ overview }: { overview: TenantOverview; tenantId: string }) {
  const { t } = useTranslation();
  const k = (sufijo: string) => t(`common.billing.admin.tenants.plan.${sufijo}`);
  const [customPrice, setCustomPrice] = useState(overview.subscription.customPrice ?? "");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [precioGuardado, setPrecioGuardado] = useState<string | null>(null);
  const sinSuscripcion = overview.subscription.status === "none";
  const tenantId = useAdminTenantScope().tenantId ?? "";
  const guardarPrecio = useUpdateCustomPrice(tenantId);
  /**
   * ── El precio pactado se guarda solo (Carlos, 2026-11-14) ─────────────
   *
   * «Me debe dejar cambiar el precio pactado sin necesidad de desactivar o
   * activar módulos.» Antes el precio solo viajaba al ACTIVAR un módulo. El
   * botón usa el mismo motivo de la bitácora y solo se habilita si el número
   * cambió y es un importe. Vacío quita el pactado (el API lo rechaza en un
   * plan sin precio publicado, como Premium).
   */
  const precioEscrito = customPrice.trim();
  const precioActual = overview.subscription.customPrice ?? "";
  const precioCambio =
    precioEscrito === "" || precioActual === ""
      ? precioEscrito !== precioActual
      : Number(precioEscrito) !== Number(precioActual);
  const precioValido = precioEscrito === "" || IMPORTE.test(precioEscrito);
  const activos = new Set<ModuleKey>(overview.modules);
  // F9-CLINIC-NOM024-06 — en producción, el Consultorio espera su certificación.
  const esperan = new Set<ModuleKey>(overview.awaitingCertification);
  // F9-PLANMOD-05 — el plan CONTRATADO decide qué módulos ya vienen incluidos
  // (`plan-modules.ts`); esos no se activan ni se apagan desde aquí.
  const planContratado = (PLAN_CODES as readonly string[]).includes(overview.subscription.planCode)
    ? (overview.subscription.planCode as PlanCode)
    : null;
  const nombreDelPlan = overview.subscription.planName ?? overview.subscription.planCode;

  return (
    <div className="flex flex-col gap-4" data-testid="tenant-plan">
      <Card>
        <CardHeader>
          <CardTitle>{k("currentPlan")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-1 text-sm">
          <p>
            <span className="font-medium">
              {overview.subscription.planName ?? overview.subscription.planCode}
            </span>
            {" · "}
            {t(`common.billing.me.status.${overview.subscription.status}`)}
          </p>
          {overview.subscription.customPrice && (
            <p className="text-muted-foreground">
              {t("common.billing.admin.tenants.plan.customPriceCurrent", {
                amount: overview.subscription.customPrice,
                currency: overview.tenant.currency,
              })}
            </p>
          )}
          {sinSuscripcion && <p className="text-warning">{k("noSubscriptionHint")}</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{k("modules")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-muted-foreground text-sm">{k("enableHint")}</p>
          {error && (
            <p
              role="alert"
              className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm"
            >
              {error}
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="module-price">{k("customPrice")}</Label>
              <Input
                id="module-price"
                inputMode="decimal"
                value={customPrice}
                onChange={(event) => setCustomPrice(event.target.value)}
                disabled={sinSuscripcion}
              />
            </div>
            <div>
              <Label htmlFor="module-reason">{k("reason")}</Label>
              <Input
                id="module-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                disabled={sinSuscripcion}
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              size="sm"
              disabled={
                sinSuscripcion ||
                guardarPrecio.isPending ||
                !precioCambio ||
                !precioValido ||
                reason.trim() === ""
              }
              onClick={() => {
                setError(null);
                setPrecioGuardado(null);
                guardarPrecio.mutate(
                  {
                    customPrice: precioEscrito === "" ? null : precioEscrito,
                    reason: reason.trim(),
                  },
                  {
                    onSuccess: () => setPrecioGuardado(precioEscrito),
                    onError: (apiError) => setError(apiError.message),
                  },
                );
              }}
            >
              {k("saveCustomPrice")}
            </Button>
            <span className="text-muted-foreground text-xs">{k("saveCustomPriceHint")}</span>
          </div>
          {precioGuardado !== null && (
            <SuccessNotice testId="custom-price-saved">
              {precioGuardado === ""
                ? k("customPriceRemoved")
                : t("common.billing.admin.tenants.plan.customPriceSaved", {
                    amount: precioGuardado,
                    currency: overview.tenant.currency,
                  })}
            </SuccessNotice>
          )}
          <ul className="divide-y rounded-md border">
            {MODULE_KEYS.map((key) => {
              const incluidoEnPlan =
                planContratado !== null && planIncludesModule(planContratado, key);
              return (
                <ModuleRow
                  key={key}
                  moduleKey={key}
                  activo={activos.has(key)}
                  esElUltimo={activos.has(key) && activos.size === 1}
                  incluidoEnPlan={incluidoEnPlan}
                  esperaCertificacion={esperan.has(key)}
                  nombreDelPlan={nombreDelPlan}
                  deshabilitado={sinSuscripcion || reason.trim() === ""}
                  customPrice={customPrice.trim()}
                  reason={reason.trim()}
                  onError={(apiError) => setError(apiError.message)}
                  onOk={() => setError(null)}
                >
                  {/* F9-RESTO-34 — con el módulo (por plan o por pacto), las
                      mesas se encienden aquí para este negocio. Sin él no se
                      ofrece: el API respondería 409. */}
                  {key === "restaurant" && (incluidoEnPlan || activos.has(key)) && (
                    <RestaurantSwitch
                      tenantId={tenantId}
                      on={overview.tenant.usesRestaurant === true}
                      businessType={overview.tenant.businessType}
                    />
                  )}
                  {/* F10-VARIANT-08 — lo mismo para los modelos con tallas y
                      colores: con el módulo, se encienden aquí. */}
                  {key === "variants" && (incluidoEnPlan || activos.has(key)) && (
                    <VariantsSwitch
                      tenantId={tenantId}
                      on={overview.tenant.usesVariants === true}
                      businessType={overview.tenant.businessType}
                    />
                  )}
                </ModuleRow>
              );
            })}
          </ul>
          <p className="text-muted-foreground text-xs">{k("propagationHint")}</p>
        </CardContent>
      </Card>
    </div>
  );
}

function ModuleRow({
  moduleKey,
  activo,
  esElUltimo,
  incluidoEnPlan,
  esperaCertificacion,
  nombreDelPlan,
  deshabilitado,
  customPrice,
  reason,
  onError,
  onOk,
  children,
}: {
  moduleKey: ModuleKey;
  activo: boolean;
  esElUltimo: boolean;
  /** F9-PLANMOD-05: el plan contratado ya lo trae — ni Activar ni Desactivar. */
  incluidoEnPlan: boolean;
  /** F9-CLINIC-NOM024-06: no se activa; si ya estaba activo, solo se puede apagar. */
  esperaCertificacion: boolean;
  nombreDelPlan: string;
  deshabilitado: boolean;
  customPrice: string;
  reason: string;
  onError: (error: ApiError) => void;
  onOk: () => void;
  /** Lo propio de un módulo, debajo de su fila (las mesas del restaurante). */
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const k = (sufijo: string) => t(`common.billing.admin.tenants.plan.${sufijo}`);
  const tenantId = useTenantIdFromContext();
  const enable = useEnableModule(tenantId);
  const disable = useDisableModule(tenantId);
  const busy = enable.isPending || disable.isPending;

  return (
    <li className="flex flex-col gap-3 p-3" data-testid={`module-${moduleKey}`}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="font-medium text-sm">{t(MODULE_NAV[moduleKey].labelKey)}</span>
          <Badge variant={incluidoEnPlan || activo ? "success" : "default"}>
            {incluidoEnPlan ? k("included") : activo ? k("enabled") : k("disabled")}
          </Badge>
        </div>
        {incluidoEnPlan ? (
          <span className="text-muted-foreground text-xs">
            {t("common.billing.admin.tenants.plan.includedInPlan", { plan: nombreDelPlan })}
          </span>
        ) : activo ? (
          <div className="flex flex-col items-end gap-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={deshabilitado || busy}
              onClick={() => {
                onOk();
                disable.mutate({ moduleKey, reason }, { onError });
              }}
            >
              {k("disable")}
            </Button>
            {esElUltimo && (
              <span className="text-muted-foreground text-xs">{k("lastModuleHint")}</span>
            )}
          </div>
        ) : esperaCertificacion ? null : (
          <Button
            type="button"
            size="sm"
            disabled={deshabilitado || busy}
            onClick={() => {
              onOk();
              enable.mutate(
                { moduleKey, reason, ...(customPrice ? { customPrice } : {}) },
                { onError },
              );
            }}
          >
            {k("enable")}
          </Button>
        )}
      </div>
      {esperaCertificacion && (
        <p className={activo ? "text-sm text-warning" : "text-muted-foreground text-sm"}>
          {activo ? k("activeWithoutCertification") : k("awaitingCertification")}
        </p>
      )}
      {children}
    </li>
  );
}

/** El negocio del expediente llega por el alcance que la ruta provee. */
function useTenantIdFromContext(): string {
  return useAdminTenantScope().tenantId ?? "";
}
