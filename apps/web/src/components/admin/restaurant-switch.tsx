import { type BusinessType, businessTypeHasTrait } from "@sellpoint/shared";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { TextAreaField } from "@/components/form/text-area-field";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useSwitchRestaurant } from "@/lib/admin/hooks";

/** El motivo que acepta el API: de 3 a 500 caracteres. */
const MOTIVO_MIN = 3;
const MOTIVO_MAX = 500;

/**
 * F9-RESTO-34 — las mesas encendidas para UN negocio, desde el backoffice.
 *
 * Carlos (2026-11-27): «si en un futuro una ferretería me pide habilitar cobro
 * por mesa entonces habilitarlo por cliente específico sería fácil desde el
 * backoffice». El módulo viaja con el plan Plus (o pactado a uno menor), pero
 * Mi perfil solo se lo ofrece a quien atiende en mesa; aquí se enciende para
 * cualquiera que lo tenga, sin mirar su tipo. Por eso el aviso: si el tipo no
 * tiene el rasgo `tableService` (nunca se compara contra un código: barrera de
 * F10-BIZTYPE-07), el dueño no vería la tarjeta para encenderlo él mismo.
 *
 * Tocar el interruptor no cambia nada todavía: abre el diálogo del motivo, el
 * molde de las demás acciones del backoffice (desactivar un negocio). El
 * rechazo del API se cuenta dentro del diálogo y el interruptor se queda como
 * estaba.
 *
 * El 409 `billing.module_not_enabled` (el negocio ya no tiene el módulo, p. ej.
 * le quitaron el pacto en otra pestaña) trae el texto escrito para el DUEÑO
 * («Escríbenos para activarlo»); al administrador se le dice lo suyo: pactarlo
 * primero en la fila del módulo. Cualquier otro rechazo, su mensaje tal cual.
 */
export function RestaurantSwitch({
  tenantId,
  on,
  businessType,
}: {
  tenantId: string;
  on: boolean;
  businessType: BusinessType | null;
}) {
  const { t } = useTranslation();
  const k = (sufijo: string) => t(`restaurant.admin.${sufijo}`);
  const cambiar = useSwitchRestaurant(tenantId);
  const [encendido, setEncendido] = useState(on);
  /** A qué estado se pidió pasar; mientras no es `null`, el diálogo está abierto. */
  const [pedido, setPedido] = useState<boolean | null>(null);
  const [motivo, setMotivo] = useState("");
  const [error, setError] = useState<string | null>(null);

  // El expediente vuelve a leerse después de cada cambio: manda lo que diga.
  useEffect(() => {
    setEncendido(on);
  }, [on]);

  const motivoValido = motivo.trim().length >= MOTIVO_MIN && motivo.trim().length <= MOTIVO_MAX;
  const cerrar = () => {
    setPedido(null);
    setMotivo("");
    setError(null);
  };

  return (
    <div className="flex flex-col gap-2" data-testid="restaurant-switch">
      <div className="flex items-center gap-2">
        <Checkbox
          id="restaurant-switch"
          checked={encendido}
          disabled={cambiar.isPending || pedido !== null}
          onCheckedChange={(checked) => {
            setError(null);
            setPedido(checked === true);
          }}
        />
        <Label htmlFor="restaurant-switch">{k("switchLabel")}</Label>
      </div>
      {!businessTypeHasTrait(businessType, "tableService") && (
        <p className="text-muted-foreground text-xs">{k("notOffered")}</p>
      )}

      {pedido !== null && (
        <ConfirmDialog
          data-testid="restaurant-switch-dialog"
          title={pedido ? k("turnOnTitle") : k("turnOffTitle")}
          body={pedido ? k("turnOnBody") : k("turnOffBody")}
          confirmLabel={pedido ? k("turnOn") : k("turnOff")}
          cancelLabel={t("common.form.cancel")}
          busy={cambiar.isPending}
          confirmDisabled={!motivoValido}
          error={error ?? undefined}
          onCancel={cerrar}
          onConfirm={() => {
            setError(null);
            cambiar.mutate(
              { on: pedido, reason: motivo.trim() },
              {
                onSuccess: (resultado) => {
                  setEncendido(resultado.usesRestaurant);
                  cerrar();
                },
                onError: (apiError) =>
                  setError(
                    apiError.code === "billing.module_not_enabled"
                      ? k("moduleNotEnabled")
                      : apiError.message || t("common.errors.server"),
                  ),
              },
            );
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
    </div>
  );
}
