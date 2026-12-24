import { fullName } from "@sellpoint/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TextField } from "@/components/form/text-field";
import { TEXT_LIMITS } from "@/components/form/text-limits";
import { AccessRule } from "@/components/system/access-rule";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import type { ApiError } from "@/lib/api";
import type { DeviceSettings, TrustedDevice } from "@/lib/devices/api";
import { useUsers } from "@/lib/rbac/hooks";

/** Las mutaciones de equipos responden la lista completa; al diálogo solo le importa que terminó. */
interface Saving {
  isPending: boolean;
  error: ApiError | null;
}

function DialogError({ error }: { error: ApiError | null }) {
  const { t } = useTranslation();
  return error ? (
    <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm">
      {error.statusCode === 0 ? t("common.errors.network") : error.message}
    </p>
  ) : null;
}

/** Autorizar, aprobar y editar piden lo mismo: cómo se llama el equipo y quién entra desde él. */
export function DeviceForm({
  device,
  suggestedUserIds = [],
  submitLabel,
  saving,
  onSubmit,
  onCancel,
  children,
}: {
  /** El equipo que se edita. Sin él, es uno que se está autorizando. */
  device?: TrustedDevice;
  /** Quiénes vienen marcados al limitarlo: al aprobar, quien lo pidió. */
  suggestedUserIds?: string[];
  submitLabel: string;
  saving: Saving;
  onSubmit: (settings: DeviceSettings) => void;
  onCancel: () => void;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const listed = device?.users ?? null;
  const [name, setName] = useState(device?.name ?? "");
  const [limited, setLimited] = useState(listed !== null);
  const [chosen, setChosen] = useState(listed?.map(({ id }) => id) ?? suggestedUserIds);
  const leavesSomeoneOut =
    device !== undefined &&
    limited &&
    (listed === null || listed.some(({ id }) => !chosen.includes(id)));

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit({ name: name.trim(), userIds: limited ? chosen : null });
      }}
    >
      <DialogError error={saving.error} />
      {children}
      <TextField
        label={t("users.devices.nameLabel")}
        hint={t("users.devices.nameHint")}
        className="sm:max-w-sm"
        autoComplete="off"
        maxLength={TEXT_LIMITS.deviceName}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <AccessRule
        id="device-limited"
        label={t("users.devices.people.only")}
        hint={t("users.devices.people.onlyHint")}
        checked={limited}
        onChange={setLimited}
      />
      {limited && <DevicePeople listed={listed ?? []} chosen={chosen} onChange={setChosen} />}
      {leavesSomeoneOut && (
        <p role="status" className="text-sm">
          {t("users.devices.people.closes")}
        </p>
      )}
      <DialogFooter>
        <Button
          type="submit"
          disabled={saving.isPending || name.trim() === "" || (limited && chosen.length === 0)}
        >
          {saving.isPending ? t("common.form.submitting") : submitLabel}
        </Button>
        <Button type="button" variant="outline" disabled={saving.isPending} onClick={onCancel}>
          {t("common.form.cancel")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** F10-PASSKEY-07 — a quiénes se deja entrar desde el equipo. */
function DevicePeople({
  listed,
  chosen,
  onChange,
}: {
  /** Quienes ya estaban: se muestran aunque los hayan suspendido, para poder quitarlos. */
  listed: { id: string; name: string }[];
  chosen: string[];
  onChange: (next: string[]) => void;
}) {
  const { t } = useTranslation();
  const { data: users, isPending, isError } = useUsers();
  const known = new Set(listed.map(({ id }) => id));
  const people = [
    ...listed,
    ...(users ?? [])
      .filter((user) => user.status !== "suspended" && !known.has(user.id))
      .map((user) => ({ id: user.id, name: fullName(user) })),
  ].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="font-medium text-sm">{t("users.devices.people.legend")}</legend>
      {isPending && (
        <p className="text-muted-foreground text-sm">{t("users.devices.people.loading")}</p>
      )}
      {isError && (
        <p role="alert" className="text-destructive text-sm">
          {t("users.devices.people.error")}
        </p>
      )}
      <div className="flex max-h-56 flex-col gap-2 overflow-y-auto">
        {people.map(({ id, name }) => (
          <div key={id} className="flex items-center gap-2">
            <Checkbox
              id={`device-user-${id}`}
              checked={chosen.includes(id)}
              onCheckedChange={(next) =>
                onChange(next === true ? [...chosen, id] : chosen.filter((other) => other !== id))
              }
            />
            <Label htmlFor={`device-user-${id}`}>{name}</Label>
          </div>
        ))}
      </div>
      <p className="text-muted-foreground text-xs">{t("users.devices.people.note")}</p>
    </fieldset>
  );
}

/** Quitar un equipo o rechazar una solicitud: dice qué pasa antes del botón. */
export function ConfirmDeviceRemoval({
  submitLabel,
  saving,
  onConfirm,
  onCancel,
  children,
}: {
  submitLabel: string;
  saving: Saving;
  onConfirm: () => void;
  onCancel: () => void;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-4">
      <DialogError error={saving.error} />
      {children}
      <DialogFooter>
        <Button type="button" variant="destructive" disabled={saving.isPending} onClick={onConfirm}>
          {saving.isPending ? t("common.form.submitting") : submitLabel}
        </Button>
        <Button type="button" variant="outline" disabled={saving.isPending} onClick={onCancel}>
          {t("common.form.cancel")}
        </Button>
      </DialogFooter>
    </div>
  );
}
