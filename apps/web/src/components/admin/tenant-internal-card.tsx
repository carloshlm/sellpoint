import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { TextAreaField } from "@/components/form/text-area-field";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { TenantInternalView } from "@/lib/admin/api";
import { useMarkTenantInternal, useUnmarkTenantInternal } from "@/lib/admin/hooks";
import type { ApiError } from "@/lib/api";
import { formatBusinessDate } from "@/lib/inventory/format-date";

const MOTIVO_MIN = 5;
const MOTIVO_MAX = 300;

/**
 * Cuenta interna (Carlos, 2026-12-20): un negocio de SellPointy —como el del
 * usuario del backoffice— no vence, no recibe correos de cobro y no cuenta en
 * el MRR. Poner y quitar la marca pide motivo, que queda en la bitácora.
 *
 * A diferencia de la zona de peligro, la tarjeta SÍ aparece en el propio
 * negocio del administrador: es justo el caso para el que existe.
 */
export function TenantInternalCard({
  tenantId,
  tenantName,
  timezone,
  internal,
}: {
  tenantId: string;
  tenantName: string;
  timezone: string;
  internal: TenantInternalView;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language === "en" ? "en" : "es";
  const mark = useMarkTenantInternal(tenantId);
  const unmark = useUnmarkTenantInternal(tenantId);
  const [abierto, setAbierto] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const k = (sufijo: string, vars?: Record<string, string | number>) =>
    t(`common.billing.admin.tenants.internal.${sufijo}`, vars);

  const accion = internal.isInternal ? unmark : mark;
  const cerrar = () => {
    setAbierto(false);
    setMotivo("");
    setError(null);
  };
  const motivoValido = motivo.trim().length >= MOTIVO_MIN && motivo.trim().length <= MOTIVO_MAX;

  return (
    <Card data-testid="tenant-internal-card">
      <CardHeader>
        <CardTitle>{k("title")}</CardTitle>
        <CardDescription>{k("intro")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {internal.isInternal && internal.markedAt && (
          <div className="rounded-md bg-muted px-3 py-2 text-sm">
            <p className="font-medium">
              {internal.markedBy
                ? k("since", {
                    date: formatBusinessDate(internal.markedAt, locale, timezone),
                    name: internal.markedBy.name,
                  })
                : k("sinceAnon", { date: formatBusinessDate(internal.markedAt, locale, timezone) })}
            </p>
            {internal.reason && (
              <p className="text-muted-foreground">{k("reason", { reason: internal.reason })}</p>
            )}
          </div>
        )}
        <div>
          <Button
            type="button"
            variant="outline"
            disabled={accion.isPending}
            onClick={() => {
              setError(null);
              setAbierto(true);
            }}
          >
            {internal.isInternal ? k("unmark") : k("mark")}
          </Button>
        </div>
      </CardContent>

      {abierto && (
        <ConfirmDialog
          data-testid="tenant-internal-dialog"
          title={k(internal.isInternal ? "unmarkTitle" : "markTitle", { name: tenantName })}
          body={k(internal.isInternal ? "unmarkBody" : "markBody")}
          confirmLabel={internal.isInternal ? k("unmark") : k("mark")}
          cancelLabel={t("common.form.cancel")}
          busy={accion.isPending}
          confirmDisabled={!motivoValido}
          error={error ?? undefined}
          onCancel={cerrar}
          onConfirm={() => {
            setError(null);
            accion.mutate(motivo.trim(), {
              onSuccess: cerrar,
              onError: (apiError: ApiError) => setError(apiError.message),
            });
          }}
        >
          <TextAreaField
            label={k("reasonLabel")}
            hint={k("reasonHint")}
            rows={3}
            maxLength={MOTIVO_MAX}
            value={motivo}
            onChange={(event) => setMotivo(event.target.value)}
          />
        </ConfirmDialog>
      )}
    </Card>
  );
}
