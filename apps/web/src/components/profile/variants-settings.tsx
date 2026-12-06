import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { ApiError } from "@/lib/api";
import { apiErrorMessage } from "@/lib/api-error-message";
import { useUpdateMyTenant } from "@/lib/tenant/hooks";
import { variantsOffered } from "@/lib/variants/offer";
import type { AuthUser } from "@/stores/auth.store";

/**
 * F10-VARIANT-08 — la tarjeta «Modelos con tallas y colores» en Mi perfil,
 * «como las mesas» (molde: la tarjeta «Restaurante», F9-RESTO-27/33).
 *
 * El módulo `variants` viaja con el plan Plus y nace APAGADO: aquí se enciende
 * con «Usar modelos con tallas y colores» (`PATCH /tenants/me { usesVariants }`,
 * que pide `tenants:manage`; sin el módulo, 402). Apagarlo no borra modelos ni
 * productos.
 *
 * Quién la ve: a quien se le ofrecen los modelos (`variantsOffered`: el
 * módulo y, además, el rasgo `sellsVariants` o el interruptor ya encendido) y
 * administra el negocio, como las demás tarjetas del perfil. Con la
 * suscripción en solo lectura se ve sin poder cambiarla.
 */
export function VariantsSettings({ user }: { user: AuthUser }) {
  const { t } = useTranslation();
  const k = (sufijo: string) => t(`common.profile.variants.${sufijo}`);
  const visible = variantsOffered(user) && user.permissions.includes("tenants:manage");
  const canEdit = user.subscription.writeAccess;
  const updateTenant = useUpdateMyTenant();
  const [encendido, setEncendido] = useState(user.tenant.usesVariants);
  const [error, setError] = useState<string | null>(null);

  // El store trae el negocio fresco después de cada PATCH (`resyncSession`).
  useEffect(() => {
    setEncendido(user.tenant.usesVariants);
  }, [user.tenant.usesVariants]);

  if (!visible) {
    return null;
  }

  return (
    <Card data-testid="variants-settings">
      <CardHeader>
        <CardTitle>{k("title")}</CardTitle>
        <CardDescription>{k("subtitle")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex items-start justify-between gap-4 rounded-md border p-3">
          <div className="space-y-1">
            <Label htmlFor="uses-variants">{k("usesVariants")}</Label>
            <p className="text-muted-foreground text-xs">{k("usesVariantsHint")}</p>
          </div>
          <Checkbox
            id="uses-variants"
            aria-label={k("usesVariants")}
            checked={encendido}
            disabled={!canEdit || updateTenant.isPending}
            onCheckedChange={(checked) => {
              const next = checked === true;
              setError(null);
              setEncendido(next);
              updateTenant.mutate(
                { usesVariants: next },
                {
                  onError: (apiError: ApiError) => {
                    setEncendido(!next);
                    setError(apiErrorMessage(t, apiError, "common.errors.server"));
                  },
                },
              );
            }}
          />
        </div>
        {error && (
          <p
            role="alert"
            className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm"
          >
            {error}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
