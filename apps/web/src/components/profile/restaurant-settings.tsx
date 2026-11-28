import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { SelectField } from "@/components/form/select-field";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { SuccessNotice } from "@/components/ui/success-notice";
import type { ApiError } from "@/lib/api";
import { apiErrorMessage } from "@/lib/api-error-message";
import { useActiveSaleChannels } from "@/lib/pos/hooks";
import type {
  RestaurantSettingsUpdate,
  RestaurantSettings as Settings,
} from "@/lib/restaurant/api";
import { useRestaurantSettings, useUpdateRestaurantSettings } from "@/lib/restaurant/hooks";
import { offeredByRule, restaurantOffered } from "@/lib/restaurant/offer";
import { useUpdateMyTenant } from "@/lib/tenant/hooks";
import type { AuthUser } from "@/stores/auth.store";

/**
 * F9-RESTO-27 — la tarjeta «Restaurante» en Mi perfil (molde: la del
 * consultorio y el interruptor de las órdenes de compra).
 *
 * El módulo viaja con el plan Plus y nace APAGADO: aquí se enciende con «Usar
 * mesas y cuentas» (`PATCH /tenants/me { usesRestaurant }`, que pide
 * `tenants:manage`). Ya encendido, se elige el «Canal de las ventas en mesa»
 * entre los canales ACTIVOS y si la cuenta se lleva por persona
 * (`PUT /restaurant/settings`, también `tenants:manage`).
 *
 * Quién la ve: a quien se le ofrecen las mesas (`restaurantOffered`) y puede
 * leerlas o cambiarlas. El Cajero (`restaurant:read`) la ve sin poder
 * cambiarla: así sabe por qué el salón pregunta, o no, a quién va cada cosa.
 *
 * F9-RESTO-34 — si la regla del negocio no se la ofrece, se le pregunta al API
 * (`offered`: ¿ya tiene mesas?). Solo con el módulo, porque sin él el API
 * responde 402 y abriría la vitrina de planes, y con `restaurant:read`, el
 * permiso de esa lectura.
 */
export function RestaurantSettings({ user }: { user: AuthUser }) {
  const { t } = useTranslation();
  const k = (sufijo: string) => t(`restaurant.settings.${sufijo}`);
  const puedeLeer =
    user.permissions.includes("restaurant:read") || user.permissions.includes("tenants:manage");
  const preguntar =
    user.subscription.modules.includes("restaurant") &&
    user.permissions.includes("restaurant:read") &&
    !offeredByRule(user);
  const configuracion = useRestaurantSettings(preguntar);
  const visible = restaurantOffered(user, configuracion.data?.offered) && puedeLeer;
  const canEdit = user.permissions.includes("tenants:manage") && user.subscription.writeAccess;
  const updateTenant = useUpdateMyTenant();
  const [encendido, setEncendido] = useState(user.tenant.usesRestaurant);
  const [error, setError] = useState<string | null>(null);

  // El store trae el negocio fresco después de cada PATCH (`resyncSession`).
  useEffect(() => {
    setEncendido(user.tenant.usesRestaurant);
  }, [user.tenant.usesRestaurant]);

  if (!visible) {
    return null;
  }

  return (
    <Card data-testid="restaurant-settings">
      <CardHeader>
        <CardTitle>{k("title")}</CardTitle>
        <CardDescription>{k("subtitle")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!canEdit && <p className="text-muted-foreground text-xs">{k("readOnly")}</p>}
        <div className="flex items-start justify-between gap-4 rounded-md border p-3">
          <div className="space-y-1">
            <Label htmlFor="uses-restaurant">{k("usesRestaurant")}</Label>
            <p className="text-muted-foreground text-xs">{k("usesRestaurantHint")}</p>
          </div>
          <Checkbox
            id="uses-restaurant"
            aria-label={k("usesRestaurant")}
            checked={encendido}
            disabled={!canEdit || updateTenant.isPending}
            onCheckedChange={(checked) => {
              const next = checked === true;
              setError(null);
              setEncendido(next);
              updateTenant.mutate(
                { usesRestaurant: next },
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
        {encendido && <RestaurantOptions canEdit={canEdit} />}
      </CardContent>
    </Card>
  );
}

/**
 * Con las mesas encendidas: el canal de las ventas en mesa y si la cuenta se
 * lleva por persona. Guardar manda SOLO lo que cambió.
 */
function RestaurantOptions({ canEdit }: { canEdit: boolean }) {
  const { t } = useTranslation();
  const k = (sufijo: string) => t(`restaurant.settings.${sufijo}`);
  const { data, isError } = useRestaurantSettings();
  const canales = useActiveSaleChannels();
  const update = useUpdateRestaurantSettings();
  const [valores, setValores] = useState<Settings | null>(null);
  const [guardado, setGuardado] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (data !== undefined) {
      setValores(data);
    }
  }, [data]);

  if (isError) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {k("loadFailed")}
      </p>
    );
  }
  if (valores === null || data === undefined) {
    return (
      <p role="status" className="text-muted-foreground text-sm">
        {t("common.form.loading")}
      </p>
    );
  }

  const activos = canales.data ?? [];
  // Un canal que se desactivó después de elegirlo sigue elegido: se nombra
  // para que se note y se cambie, en vez de aparentar «Sin canal».
  const perdido =
    valores.dineInChannelId !== null && !activos.some((c) => c.id === valores.dineInChannelId);
  const opciones = [
    { value: "", label: k("noChannel") },
    ...activos.map((canal) => ({ value: canal.id, label: canal.name })),
    ...(perdido ? [{ value: valores.dineInChannelId as string, label: k("channelInactive") }] : []),
  ];

  const cambios = (): RestaurantSettingsUpdate => ({
    ...(valores.useSeats !== data.useSeats && { useSeats: valores.useSeats }),
    ...(valores.dineInChannelId !== data.dineInChannelId && {
      dineInChannelId: valores.dineInChannelId,
    }),
  });

  return (
    <form
      aria-label={k("optionsLabel")}
      className="flex flex-col gap-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        setGuardado(false);
        const diff = cambios();
        if (Object.keys(diff).length === 0) return;
        update.mutate(diff, {
          onSuccess: () => setGuardado(true),
          onError: (apiError: ApiError) =>
            setError(apiErrorMessage(t, apiError, "common.errors.server")),
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          label={k("dineInChannel")}
          hint={
            activos.length === 0 && !canales.isPending ? k("noChannels") : k("dineInChannelHint")
          }
          value={valores.dineInChannelId ?? ""}
          options={opciones}
          disabled={!canEdit || update.isPending}
          onChange={(event) =>
            setValores((previos) =>
              previos === null
                ? previos
                : {
                    ...previos,
                    dineInChannelId: event.target.value === "" ? null : event.target.value,
                  },
            )
          }
        />
      </div>
      <div className="flex items-start gap-3">
        <Checkbox
          id="restaurant-use-seats"
          checked={valores.useSeats}
          disabled={!canEdit || update.isPending}
          onCheckedChange={(checked) =>
            setValores((previos) =>
              previos === null ? previos : { ...previos, useSeats: checked === true },
            )
          }
        />
        <div className="flex flex-col gap-1">
          <Label htmlFor="restaurant-use-seats">{k("useSeats")}</Label>
          <p className="text-muted-foreground text-xs">{k("useSeatsHint")}</p>
        </div>
      </div>
      {error && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm">
          {error}
        </p>
      )}
      {guardado && <SuccessNotice testId="restaurant-settings-saved">{k("saved")}</SuccessNotice>}
      {canEdit && (
        <div>
          <Button type="submit" disabled={update.isPending}>
            {update.isPending ? t("common.form.submitting") : t("common.form.save")}
          </Button>
        </div>
      )}
    </form>
  );
}
