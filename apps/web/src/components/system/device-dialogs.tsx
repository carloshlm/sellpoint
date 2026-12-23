import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TextField } from "@/components/form/text-field";
import { TEXT_LIMITS } from "@/components/form/text-limits";
import { Button } from "@/components/ui/button";
import type { ApiError } from "@/lib/api";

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

/** Autorizar, aprobar y renombrar piden lo mismo: cómo se llama el equipo. */
export function DeviceNameForm({
  initialName = "",
  submitLabel,
  saving,
  onSubmit,
  onCancel,
  children,
}: {
  initialName?: string;
  submitLabel: string;
  saving: Saving;
  onSubmit: (name: string) => void;
  onCancel: () => void;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initialName);

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(name.trim());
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
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={saving.isPending || name.trim() === ""}>
          {saving.isPending ? t("common.form.submitting") : submitLabel}
        </Button>
        <Button type="button" variant="outline" disabled={saving.isPending} onClick={onCancel}>
          {t("common.form.cancel")}
        </Button>
      </div>
    </form>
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
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="destructive" disabled={saving.isPending} onClick={onConfirm}>
          {saving.isPending ? t("common.form.submitting") : submitLabel}
        </Button>
        <Button type="button" variant="outline" disabled={saving.isPending} onClick={onCancel}>
          {t("common.form.cancel")}
        </Button>
      </div>
    </div>
  );
}
