import { BUSINESS_TYPES, type BusinessTypeFilter, NO_BUSINESS_TYPE } from "@sellpoint/shared";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Navigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { businessTypeLabelKey } from "@/business-types/labels";
import { BackofficeNeedsPasskey, needsPasskey } from "@/components/admin/backoffice-needs-passkey";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { AppLayout } from "@/components/layout/app-layout";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ApiError } from "@/lib/api";
import { type AdminTenants, getAdminTenants } from "@/lib/billing/api";
import { formatDeadline } from "@/lib/billing/dates";
import { formatBusinessDate } from "@/lib/inventory/format-date";
import { MODULE_NAV } from "@/lib/modules/nav";
import { useKeptState } from "@/lib/nav/kept-filters";
import { useAuthStore } from "@/stores/auth.store";

export const Route = createFileRoute("/admin/tenants/")({
  component: TenantsPage,
});

/**
 * F9-ADMIN-06 — «Negocios»: la lista del backoffice que abre el expediente.
 *
 * Se ve como los demás listados (Carlos, 2026-10-22, «como el catálogo de
 * productos»): título de página, el buscador y la tabla directa. Antes era una
 * tarjeta con su título chico y otra tabla adentro, con filas de 4 px.
 *
 * F10-BIZTYPE-04: la columna y el filtro del tipo de negocio, para saber a
 * quién ofrecerle un módulo. La lista ya está completa en memoria, así que el
 * filtro corre aquí, como el buscador; «Sin tipo» junta a los que no lo
 * eligieron (el API ya lee como `null` un código que no existe).
 */
function TenantsPage() {
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <TenantsContent />
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}

function TenantsContent() {
  const { t, i18n } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const locale = i18n.language === "en" ? "en" : "es";
  const [busqueda, setBusqueda] = useKeptState("query", "");
  const [tipo, setTipo] = useKeptState<BusinessTypeFilter | "">("businessType", "");
  const { data, error } = useQuery<AdminTenants, ApiError>({
    queryKey: ["admin", "billing", "tenants"],
    queryFn: getAdminTenants,
    enabled: user?.isPlatformAdmin === true,
  });
  const k = (sufijo: string) => t(`common.billing.admin.tenants.${sufijo}`);

  if (user && user.isPlatformAdmin !== true) {
    return <Navigate to="/dashboard" replace />;
  }
  if (needsPasskey(error)) {
    return <BackofficeNeedsPasskey />;
  }

  const texto = busqueda.trim().toLowerCase();
  const filas = (data?.tenants ?? []).filter(
    (fila) =>
      (texto === "" || fila.tenantName.toLowerCase().includes(texto)) &&
      (tipo === "" || (fila.businessType ?? NO_BUSINESS_TYPE) === tipo),
  );

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{k("title")}</h1>
      </header>
      <div className="flex flex-wrap items-end gap-4">
        <div className="flex flex-col gap-1 text-sm">
          <Label htmlFor="tenant-search">{k("search")}</Label>
          <Input
            id="tenant-search"
            value={busqueda}
            onChange={(event) => setBusqueda(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1 text-sm">
          <Label htmlFor="tenant-business-type">{k("filterBusinessType")}</Label>
          <select
            id="tenant-business-type"
            value={tipo}
            onChange={(event) => setTipo(event.target.value as BusinessTypeFilter | "")}
            className="h-9 rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="">{k("allBusinessTypes")}</option>
            <option value={NO_BUSINESS_TYPE}>{k("noBusinessType")}</option>
            {BUSINESS_TYPES.map((code) => (
              <option key={code} value={code}>
                {t(businessTypeLabelKey(code))}
              </option>
            ))}
          </select>
        </div>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{k("columns.tenant")}</TableHead>
            <TableHead>{k("columns.market")}</TableHead>
            <TableHead>{k("columns.businessType")}</TableHead>
            <TableHead>{k("columns.plan")}</TableHead>
            <TableHead>{k("columns.status")}</TableHead>
            <TableHead>{k("columns.modules")}</TableHead>
            <TableHead>{k("columns.dueAt")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {filas.map((fila) => (
            <TableRow
              key={fila.tenantId}
              className={fila.suspendedAt === null ? undefined : "text-muted-foreground"}
              data-testid={`tenant-row-${fila.tenantId}`}
            >
              <TableCell>
                <Link
                  to="/admin/tenants/$tenantId"
                  params={{ tenantId: fila.tenantId }}
                  search={{ tab: "overview" }}
                  className="font-medium text-primary hover:underline"
                >
                  {fila.tenantName}
                </Link>
              </TableCell>
              <TableCell>
                {fila.country ?? "—"} · {fila.currency}
              </TableCell>
              <TableCell>
                {fila.businessType === null
                  ? k("noBusinessType")
                  : t(businessTypeLabelKey(fila.businessType))}
              </TableCell>
              <TableCell>{fila.planName}</TableCell>
              <TableCell className="whitespace-nowrap">
                {fila.suspendedAt !== null ? (
                  `${k("suspended")} · ${formatBusinessDate(fila.suspendedAt, locale, fila.timezone)}`
                ) : fila.isInternal ? (
                  <Badge>{k("internal.badge")}</Badge>
                ) : (
                  t(`common.billing.me.status.${fila.status}`)
                )}
              </TableCell>
              <TableCell>
                {fila.modules.length === 0 ? (
                  "—"
                ) : (
                  <span className="flex flex-wrap gap-1">
                    {fila.modules.map((key) => (
                      <Badge key={key} variant="success">
                        {t(MODULE_NAV[key].labelKey)}
                      </Badge>
                    ))}
                  </span>
                )}
              </TableCell>
              <TableCell className="whitespace-nowrap">
                {fila.isInternal ? "—" : formatDeadline(fila.dueAt, fila.timezone, locale)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
